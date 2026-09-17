# Observabilidade de envios transacionais (e-mail + WhatsApp) — Design

## Contexto

O card "E-mail" de `/admin/sistema` (`EmailHealthSection` em `AdminSystem.tsx`, alimentado pela RPC `admin_email_health()`, migration 432) mostra "enviados/falharam" nas últimas 24h/7d — mas essa contagem vem inteiramente de `campaign_recipients WHERE channel='email'`, ou seja, **só cobre e-mail de campanha (disparo em massa pra leads)**. E-mail **transacional** (boas-vindas, redefinição de senha, convite de membro, fatura/recibo, troca de plano, suspensão de conta, aviso de carência, exclusão de conta, direitos LGPD, cota esgotada, etc.) é disparado hoje de forma "atire e esqueça": **nenhum sucesso é persistido em lugar nenhum**, e a persistência de falha é inconsistente (3 padrões diferentes nos ~10 pontos de disparo, alguns só com `console.error`).

WhatsApp já tem bastante detalhe de **conexão** por instância (`WhatsAppHealthGrid.tsx`, RPC `admin_whatsapp_health()`, migration 431 — status, warmup, risco, `messages_today` vindo de `whatsapp_messages`), mas mensagens disparadas por **automação** (Gatilhos/Fluxos respondendo a eventos, não campanha em massa) só logam **falha** (via `platform_error_log`) — sucesso nunca fica registrado, e nada disso aparece hoje no `messages_today` do card de conexão (que só reflete o inbox/webhook, não os disparos automáticos).

Mapeamento completo feito nesta sessão (arquivo:linha de cada ponto de disparo) confirma que **o próprio painel de observabilidade que já existe é cego a esse volume inteiro** — motivador direto desta feature.

## Decisão de escopo (Q&A desta sessão)

1. **E-mail**: instrumentar tudo, incluindo os 3 gatilhos disparados via SQL/cron (`grace_warning`, `account_reactivated`, `cleanup_warning`). Verificado que os 3 chamam o mesmo segredo `transactional_url` do Vault → o mesmo endpoint `send-transactional-email` que todo o resto usa. **Isso reduz o trabalho de "~10 pontos de disparo" pra 2 pontos de código reais**: o endpoint central `send-transactional-email/index.ts` (cobre automaticamente admin-actions, stripe-webhook, delete-account, data-subject-request, collect-leads, aiQuota.ts, send-whatsapp e os 3 gatilhos SQL) e `invite-member/index.ts` (único que faz SMTP direto, sem passar pelo endpoint central).
2. **Fora de escopo, estruturalmente impossível**: redefinição de senha (`/auth/v1/recover`) e confirmação de cadastro (`/auth/v1/signup`) passam pelo GoTrue do próprio Supabase — não há nenhum ponto no nosso código-fonte que veja esses envios.
3. **WhatsApp**: instrumentar sucesso + falha de mensagens automatizadas (Gatilhos via `trigger-processor`, Fluxos via `flow-processor`), mesma tabela do e-mail com uma coluna `channel`. Campanha de WhatsApp em massa já é coberta por `campaign_recipients` (fora de escopo, não muda).
4. **Retenção**: 90 dias.
5. **UI**: card resumido (mesmo formato 24h/7d já usado), clicável, abrindo uma lista detalhada paginada/filtrável — pros dois canais.

## Arquitetura

### Tabela nova: `transactional_send_log`

Mesmo padrão de "log granular por chamada, público só-superadmin" já usado em `ai_usage_log` (migration 464) e `places_api_usage_log` (migration 433) — RLS com única policy de `SELECT` gateada por `is_platform_admin()`, escrita por **insert direto do Edge Function via cliente service_role** (não RPC de escrita), nunca lida diretamente pelo frontend (só via RPC agregadora).

```sql
CREATE TABLE public.transactional_send_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  send_type text NOT NULL,
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  recipient text,
  status text NOT NULL CHECK (status IN ('sent', 'failed')),
  error_message text,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_transactional_send_log_created ON public.transactional_send_log (created_at DESC);
CREATE INDEX idx_transactional_send_log_channel ON public.transactional_send_log (channel, created_at DESC);
CREATE INDEX idx_transactional_send_log_org ON public.transactional_send_log (org_id, created_at DESC);
ALTER TABLE public.transactional_send_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "platform_admins_read_transactional_send_log" ON public.transactional_send_log
  FOR SELECT USING (is_platform_admin());
REVOKE ALL ON public.transactional_send_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.transactional_send_log TO authenticated;  -- só funciona por causa da RLS acima
GRANT INSERT ON public.transactional_send_log TO service_role;
ALTER PUBLICATION supabase_realtime ADD TABLE public.transactional_send_log;
```

`recipient` é texto livre (endereço de e-mail ou telefone), não FK — mesmo espírito de `org_activity_log.entity_name` (rótulo descritivo, não normalizado). Justificativa: nem todo envio tem um `profiles.id` limpo pra referenciar (ex. WhatsApp automatizado vai pro `leads.phone`, não pra um usuário do sistema), e essa PII já é visível ao superadmin em outras telas do próprio painel (ex. `AdminOrgDetail`) — não é uma superfície de exposição nova. `org_id` fica nullable (`ON DELETE SET NULL`, mesmo padrão de `ai_usage_log`) porque nem todo tipo tem org associada de forma óbvia (ex. `platform_admin_change`).

`send_type` é texto livre, não enum fechado — os tipos de e-mail já são 19 (ver lista de templates) e crescem; um `CHECK IN (...)` exigiria migration toda vez que um template novo aparecer, sem ganho real de segurança (a coluna é só descritiva, não motor de nenhuma decisão). Valores esperados: os 19 nomes de `_shared/transactional-templates.ts` pro canal `email`, mais `team_invite` (invite-member, não usa o helper de template); `trigger_action`/`flow_action` pro canal `whatsapp`.

### Helper de escrita: `_shared/log-transactional-send.ts`

Cópia estrutural de `_shared/log-ai-usage.ts` — nunca lança, uma falha ao gravar o log não pode derrubar o envio real que já aconteceu (ou já falhou por outro motivo).

```ts
export type TransactionalChannel = 'email' | 'whatsapp'
export interface LogTransactionalSendParams {
  channel: TransactionalChannel
  sendType: string
  orgId: string | null
  recipient: string | null
  status: 'sent' | 'failed'
  errorMessage?: string
  metadata?: Record<string, unknown>
}
// deno-lint-ignore no-explicit-any
export async function logTransactionalSend(supabase: any, params: LogTransactionalSendParams): Promise<void> {
  try {
    const { error } = await supabase.from('transactional_send_log').insert({
      channel: params.channel,
      send_type: params.sendType,
      org_id: params.orgId,
      recipient: params.recipient,
      status: params.status,
      error_message: params.errorMessage ?? null,
      metadata: params.metadata ?? {},
    })
    if (error) console.warn('[logTransactionalSend] insert retornou erro:', error.message ?? error)
  } catch (e) {
    console.error('[logTransactionalSend] falha ao gravar log:', e instanceof Error ? e.message : String(e))
  }
}
```

### Pontos de instrumentação (escrita)

1. **`supabase/functions/send-transactional-email/index.ts`** (~linhas 333-360) — logar `channel: 'email'` no sucesso (logo após `transporter.sendMail(...)` retornar) e na falha (dentro do `catch` que já existe, ao lado do `console.error`/`logError` atuais — não substitui, complementa). `sendType` = o `type` recebido no payload. `orgId` = `org_id` do payload. `recipient` = `recipientEmail`.
2. **`supabase/functions/invite-member/index.ts`** — mesma coisa dentro/ao redor de `sendInviteEmail()` (~linhas 31-49, chamada ~292-297). `sendType: 'team_invite'`.
3. **`supabase/functions/trigger-processor/index.ts`**, `actionSendWhatsApp()` (~linhas 736-891) — logar `channel: 'whatsapp'`, `sendType: 'trigger_action'`, no sucesso e na falha (a falha já lança `Error`, capturada em `executeSingleAction`; o log de sucesso precisa ser adicionado logo após a chamada HTTP retornar OK).
4. **`supabase/functions/flow-processor/index.ts`**, equivalente de envio de WhatsApp (~linhas 1004-1044) — mesma coisa, `sendType: 'flow_action'`.

Nenhum outro arquivo precisa ser tocado — confirmado que todo o resto (admin-actions, stripe-webhook, delete-account, data-subject-request, collect-leads, aiQuota.ts, send-whatsapp, os 3 gatilhos SQL) chama `send-transactional-email`, então fica coberto pelo ponto 1 automaticamente.

### RPCs de leitura

Padrão de sempre: `SECURITY DEFINER`, `SET search_path = public`, guarda `is_platform_admin()`, `REVOKE ALL FROM PUBLIC, anon` + `GRANT EXECUTE TO authenticated`.

```sql
admin_transactional_health(p_channel text)
  RETURNS TABLE(sent_24h bigint, failed_24h bigint, sent_7d bigint, failed_7d bigint)
  -- espelha admin_email_health(), trocando a fonte de campaign_recipients pra
  -- transactional_send_log WHERE channel = p_channel

admin_transactional_send_log(p_channel text, p_status text DEFAULT NULL, p_send_type text DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
  RETURNS TABLE(id uuid, send_type text, org_id uuid, org_name text, recipient text, status text, error_message text, created_at timestamptz, total_count bigint)
  -- lista paginada pro modal de detalhe, LEFT JOIN organizations pro nome,
  -- total_count via window function (mesmo padrão já usado em admin_org_margin,
  -- Bloco Financeiro) pra alimentar "Carregar mais" sem um segundo round-trip
```

### UI (`/admin/sistema`)

**Correção feita após revisão visual do usuário (screenshot da tela real)**: `AdminSystem.tsx` hoje só tem UMA linha em grid de 2 colunas — `SectionCard "E-mail"` pareado com `SectionCard "Banco / Backup"` (linhas 205-212). Todas as outras seções (Crons, WhatsApp, Erros, Places API, Pipeline de Campanhas, Custo de IA) já são `SectionCard` de linha inteira, uma por vez. Acrescentar um 3º item nessa única linha de grid quebraria o layout (o item extra cai numa linha nova, sozinho — o "Banco / Backup" fica desalinhado/solto). Dois ajustes pra evitar isso:

- **E-mail**: em vez de um card novo ao lado, o `SectionCard "E-mail"` existente cresce **por dentro** — mostra dois blocos (Campanha, já existente sem mudar o dado; Transacional, novo), cada um com seu 24h/7d e clicável independentemente. O grid de 2 colunas continua com exatamente 2 células (`E-mail` | `Banco / Backup`), sem nenhuma mudança de estrutura — só o conteúdo interno do card "E-mail" fica mais alto.
- **WhatsApp**: o `SectionCard "WhatsApp"` já existe como linha própria, full-width, antes do grid de 2 colunas (linhas 185-187, hoje só com `WhatsAppHealthGrid`). O card de automação entra **dentro dessa mesma seção**, abaixo/ao lado do grid de conexão por instância — não mexe no grid de 2 colunas de jeito nenhum.

Componentes:
- `TransactionalSendHealthSection.tsx`, parametrizado por `channel: 'email' | 'whatsapp'` (reusado pros dois, forma de dado idêntica) — mesmo layout 24h/7d já usado hoje, clicável (o bloco inteiro é um `<button>`/`onClick`).
- `TransactionalSendLogModal.tsx` — `Dialog` com tabela paginada (quando, tipo, org, destinatário, status, motivo do erro se falhou), filtro por status (todos/enviado/falhou) e por tipo (`CustomSelect`), paginação `PAGE_SIZE`/`limit`/"Carregar mais" no mesmo padrão de `AdminAudit.tsx`.
- `EmailHealthSection` (a existente) ganha um rótulo "Campanha" pra deixar claro o recorte (o dado que ela mostra não muda) e passa a ficar lado a lado com o bloco novo "Transacional", dentro do mesmo `SectionCard "E-mail"`.

### Retenção — correção feita durante o design (achado real, não estava no design aprovado originalmente)

A opção aprovada foi "90 dias, via `cleanup_old_data()` já existente". Ao ler a definição **viva** da função (`427_fix_cleanup_old_data_isolation.sql`, prática já exigida pelo CLAUDE.md antes de qualquer `CREATE OR REPLACE`), confirmei que as outras 10 tabelas dessa função são **gateadas por org** (`WHERE o.next_cleanup_at <= NOW()`, pra não interromper uma org com campanha `status='enviando'`) — esse gate não faz sentido pra uma tabela de observabilidade só-superadmin, sem relação com o ciclo de campanhas de uma org, e deixaria de fora linhas de orgs já excluídas (`org_id IS NULL`) ou orgs que nunca batem o gate.

A própria função já tem o precedente certo pra esse caso: o purge de `rate_limit_counters` (linhas 42-48) roda **sem gate de org**, direto no topo, antes de qualquer coisa. `transactional_send_log` deve seguir esse mesmo padrão ungated — um bloco `BEGIN ... DELETE FROM transactional_send_log WHERE created_at < NOW() - INTERVAL '90 days' ... EXCEPTION WHEN OTHERS THEN RAISE WARNING ... END;` ao lado do de `rate_limit_counters`, e um contador novo (`v_transactional_send_log`) somado ao `jsonb_build_object` de retorno. Retenção continua 90 dias — só o mecanismo de aplicação foi corrigido pra bater com a natureza real do dado.

**Implicação pro plano**: a migration que altera `cleanup_old_data()` precisa colar o corpo inteiro da versão viva (`pg_get_functiondef` ou a migration 427 na íntegra) e só acrescentar o bloco novo — mesma disciplina já documentada no CLAUDE.md pra `plan_resource_limit()`/`prevent_profile_sensitive_update()` (funções que perderam lógica em reescritas anteriores).

## Fora de escopo (explícito)

- Redefinição de senha e confirmação de cadastro (GoTrue) — impossível instrumentar por este código.
- Qualquer alerta ativo (e-mail/push quando a taxa de falha passa de X%) — só painel, igual ao Bloco Financeiro.
- Mudar o comportamento de envio em si (retry, fallback de provedor) — só observabilidade, não resiliência.
- Migrar `admin_email_health()`/`admin_whatsapp_health()` pra usar a tabela nova — ficam como estão, medindo campanha/conexão.

## Verificação (resumo — detalhado no plano)

- Toda migration: dry-run `BEGIN;`/`ROLLBACK;` antes de aplicar.
- `has_function_privilege` ao vivo pras 3 roles em cada RPC nova.
- Teste funcional real (não só revisão de código) de cada ponto de instrumentação — este projeto já teve 2 RPCs que passaram por revisão completa e só quebraram no primeiro uso real (migrations 500/501, `current_role` na migration 503) — nenhuma RPC nova fecha sem uma chamada de verdade contra produção.
- Confirmar que o insert de log nunca derruba o envio real (nem em teste de falha proposital do insert).
