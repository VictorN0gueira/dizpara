# Detecção de pedido de parar + aviso ao cliente + preferências de notificação

**Versão dos termos:** 2026-10d-accept (bump obrigatório).
**Vale para:** WhatsApp Evolution, WhatsApp Meta Oficial, e-mail inbound (reply ao `track`).
**Rotina do fluxo:** continua respeitando `pode_contatar(lead, canal)` — nenhuma mudança em `send-whatsapp`, `trigger-processor` ou `flow-processor`.
**Instrução verbatim do dono:**
> *"Vamos melhorar tudo que der para melhorar, isso precisa estar perfeito... e sobre as palavras, vamos cobrir muito mais, não pode haver erros e nem falhas, ainda mais com a nossa nova função de novas colunas e regras no pipeline e também follow-up."*
> *"E lembre-se que os emails devem ser seguros, nao vazer informacoes de outras orgs, e ser inteligente para sbaer quais mandar e quais nao mandar de acordo com a escolha do usuario, alem de ter templates bonitos."*

## 1. Problema

O detector determinístico (`_shared/optOutDetection.ts`) é usado por `whatsapp-webhook`, `meta-whatsapp-webhook` e cria um estado reversível de **pausa** quando acha uma frase de "pedido direto". Hoje:

1. **Casa por substring** (`text.includes('chega')` casa "chegada"). Em 05/10 isso pausou o envio de WhatsApp da lead *Erica de Cassia* por causa de "ordem de **chega**da" em mensagem recebida.
2. **O rodapé do próprio DizPara é gatilho:** uma lead citou "responda PARAR" (do rodapé que o sistema envia). Pausou por engano em 27/09.
3. Hoje há **11 leads pausados em produção, 0 confirmados como pedido real** (6 por "parar", 3 por "chega", 2 por "basta").
4. A notificação diz só `pedido_direto`, sem palavra nem trecho da mensagem.
5. Nenhuma visibilidade no funil: um cliente que não olhe o sino nunca percebe que uma lead pediu para parar.
6. **E-mail inbound** não tem detector — só WhatsApp.
7. Falso positivo e falso negativo "pesam igual" para o dono (resposta do brainstorming): o atual pende demais para o lado do falso positivo.

## 2. Fora de escopo

- Mudanças em `send-whatsapp`, `trigger-processor`, `flow-processor` ou `pode_contatar()` — o bloqueio já funciona.
- Mover lead de etapa no funil automaticamente.
- Nova coluna "Descadastrados" (descartada pelo dono).
- Compressão/anonimização de mensagens inbound — fora de escopo.
- Reversão em lote dos 11 leads pausados — depende de autorização explícita do dono, feita por SQL manual, não entra em migration automatizada.

## 3. Decisões arquiteturais

### 3.1 Três níveis de confiança, bem explícitos

| Nível | O que faz | Reversível? | Nome interno |
|---|---|---|---|
| **DESCADASTRA** | Grava `unsubscribed_whatsapp=true`, nota no lead, notificação com selo 🚫 | Só por "Reativar WhatsApp" na tela do lead (já existe) | `optout` |
| **PAUSA** | Grava `contact_pause_at`, pausa envios automáticos, notificação com selo ⏸️ | "Foi engano" / "Confirmar opt-out" na tela | `pause` |
| **SINALIZA** | Grava `contact_flag_at`, só avisa | "Foi engano" / "Confirmar opt-out" | `flag` |

### 3.2 Dicionário fechado, versionado, com testes

Arquivo único: `_shared/optOut/dictionary.ts`. Cada entrada é
```ts
{ phrase: string, kind: 'exact-word' | 'substring', level: 'optout' | 'pause' | 'flag', category: string }
```

- `exact-word`: só casa como palavra inteira (`\b` nas duas pontas, após `normalize`). Default para expressões curtas.
- `substring`: pode aparecer no meio. Default para expressões de 2+ palavras onde a composição já define intenção (`me descadastra`, `para de me mandar`).

Cada entrada tem **1+ testes de caso positivo e 1+ de caso negativo** em `optOutDetection.test.ts`. Dicionário cresce com confiança, porque o teste pega regressão.

### 3.3 Remoção do rodapé do próprio DizPara antes de analisar

`_shared/optOut/strip-dizpara-footer.ts` remove da mensagem recebida qualquer trecho que seja o rodapé que a plataforma anexa aos envios (procura por marcadores claros: "Para não receber mais mensagens, responda PARAR", "DizPara", links `dizpara.com/descadastrar`). Resolve o caso de 27/09.

### 3.4 Suba a ameaça legal de PAUSA para DESCADASTRA

Resposta espontânea do cliente mencionando `procon`, `vou denunciar`, `advogado` ou `lgpd` é intenção forte. Hoje só pausa.

### 3.5 Palavras ambíguas (`basta`, `me deixa em paz`) descem de PAUSA para SINALIZA

`basta` isolado em pt-BR pode ser desabafo ou pedido real; na dúvida, não trava o envio. O cliente é notificado para revisar.

### 3.6 E-mail inbound

Hoje o `track/index.ts` já tem opt-out por link clicado. Para e-mail-reply, o detector roda **antes** da nossa automação de resposta, no handler que recebe e-mail inbound. Ponto preciso de implementação: na função `email-reply-webhook` (ou equivalente — a confirmar na fase de plano se já existe; se não, criar).

### 3.7 Visual no Kanban (selo no card)

- `LeadCardParts.tsx` já recebe `unsubscribed_whatsapp` e `unsubscribed_email`. Adiciono renderização condicional:
  - 🚫 vermelho se `unsubscribed_whatsapp` **ou** `unsubscribed_email`.
  - ⏸️ laranja se `contact_pause_at IS NOT NULL`.
  - Tooltip mostra motivo e canal.
- Zero mudança de layout: fica num `<span>` ao lado dos outros ícones de contato.

### 3.8 Notificação informativa

A notificação criada hoje passa a ter:
- Título: `⏸️ {Nome} pode ter pedido pra parar`
- Corpo: `Mensagem recebida: "{trecho de 100 chars da mensagem}". Palavra detectada: "{phrase}". Clique para revisar.`
- `metadata.detected_phrase`, `metadata.message_excerpt`, `metadata.channel`.

### 3.9 Avisos (os dois novos canais)

- **Toast em tempo real:** `src/features/notifications/components/LiveToastListener.tsx` já escuta `notifications` por Realtime, só precisa ligar categoria `leads` para toast. Zero dado novo.
- **E-mail diário resumo:** cron diário em horário escolhido pela org (padrão 20:00 BRT). Só envia se:
  - A preferência `digest_leads_daily` da org estiver ligada (default **ligada**).
  - Houve ao menos 1 DESCADASTRA ou PAUSA nas últimas 24 h.
  - **Dia 100% vazio = sem e-mail.** Zero flood.
- Template novo: `leads_daily_digest`.
- Função nova: `send-leads-digest`, chamada por `pg_cron` a cada hora (horário por org); verifica a janela e manda.

### 3.10 Nova tela: Configurações → Preferências de notificação

- Rota `/configuracoes/notificacoes`.
- Toggles por tipo. Cada toggle = linha em `user_notification_preferences` (nova tabela).
- **Toggles por canal (push/sino, e-mail, toast):**
  - **Alertas de leads** (descadastro, pausa, sinalização) — **ligado por padrão.**
  - **Resumo diário de leads** — **ligado por padrão** (e-mail).
  - **Avisos de sistema** (manutenção, incidentes, suspensão) — **ligado por padrão.**
  - **Atualizações do produto** (novidades, releases) — **ligado por padrão.**
  - **Promoções e marketing** — **desligado por padrão** (opt-in explícito; LGPD).
- Toggle de "Alertas de leads" NÃO desliga o sino, só o som/toast — o aviso **sempre existe no histórico**. Confirmação visual na UI quando o cliente desliga.
- Hora do resumo diário: `select` com opções de hora cheia.

### 3.11 Segurança de e-mail (requisito explícito do dono)

**Nenhum e-mail pode vazar informação de outra org.** Regras pétreas:

1. **Query do digest escopada por `org_id` do destinatário**, usando `WHERE l.org_id = p_org_id` (nunca `my_org_id()`, que é NULL em `service_role`). Teste de pacoreira que roda duas orgs ao mesmo tempo e confere separação.
2. **Relê as preferências do destinatário dentro da MESMA transação do envio**, nunca o estado "enfileirado" — pelo mesmo motivo da reconciliação (migration 598): preferência mudada entre o cron e o envio tem que valer.
3. **Falha fechada**: se a leitura das preferências falhar, não envia (loga `warning`, retenta na próxima hora).
4. **Nunca manda nome/telefone/email de leads de outra org no corpo**, nem sequer agregados — zero `JOIN` sem `org_id`.
5. **Rate limit:** `send-leads-digest` é chamado por cron a cada hora, mas cada `user_id` recebe no máximo 1 digest por janela de 24 h (`leads_digest_last_sent_at` em `user_notification_preferences`).
6. **"Zero flood":** sem evento no dia = nenhuma linha gerada = e-mail nunca sai.
7. **Desinscrição com 1 clique no rodapé do próprio e-mail** (`email-unsubscribe-footer.ts` já existe) — leva direto à tela de preferências já logado.
8. **Checagem de assinatura ativa**: se a org não está em `check_subscription_active = 'ok'`, não manda digest (coerente com o portão de pagamento).
9. **PII mínima no e-mail**: nome e primeiro contato do lead, nada de histórico de mensagens. Link para o lead abre no app.
10. **CSP e assinatura DKIM**: já herda da infra atual, mas o template vai usar `wrap()` existente para seguir o CSP.

### 3.12 Template bonito (requisito explícito do dono)

Templates HTML seguem o mesmo `wrap()` do `_shared/transactional-templates.ts`, com paleta DizPara. Para o digest:

- **Topo:** logo do DizPara, "Resumo de {dd/mm/aaaa}" em Brasília, cumprimento com nome do usuário.
- **Cartão de destaque:** "N leads pediram pra parar hoje" em número grande.
- **Cards 1 por lead:** avatar/ícone, nome, canal, trecho da mensagem (100 chars), palavra detectada em tag, botão "Revisar no app" (link `/leads?id={lead_id}`).
- **Rodapé:** total do mês, link para "Preferências de notificação", unsubscribe de 1 clique.
- **Visual**: cards com sombra suave, cores da identidade (`--color-dizpara-primary`), tipografia Inter já carregada no app, atenção a dark/light pelo cliente de e-mail. Mínimo de imagens para não cair em spam.

### 3.13 Textos legais (2026-10d-accept)

- **Termos §4 (Uso aceitável) ou §5 (Risco WhatsApp):** acrescentar uma frase sobre a detecção automática em 3 níveis e o direito do destinatário de ser respeitado.
- **Política §3 (comunicações transacionais):** acrescentar o resumo diário de leads e sua base legal.
- **Política §6 (direitos do titular):** acrescentar que pedidos para parar enviados por mensagem são registrados automaticamente.
- Lista "O que mudou" ganha 2 itens.
- Datas atualizadas em Termos, Política, LGPD e `TERMS_PUBLISHED_AT`.

## 4. Modelo de dados

### 4.1 Tabela nova: `user_notification_preferences`

```sql
CREATE TABLE public.user_notification_preferences (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,

  -- Alertas de lead (opt-out detectado)
  bell_lead_alerts boolean NOT NULL DEFAULT true,  -- sempre no histórico; off aqui = sem toast/som
  toast_lead_alerts boolean NOT NULL DEFAULT true,
  email_lead_alerts boolean NOT NULL DEFAULT false, -- individual, não default (vem o resumo)

  -- Resumo diário
  email_daily_digest boolean NOT NULL DEFAULT true,
  digest_hour_brt smallint NOT NULL DEFAULT 20 CHECK (digest_hour_brt BETWEEN 6 AND 22),
  leads_digest_last_sent_at timestamptz, -- rate limit anti-dupla

  -- Avisos de sistema
  bell_system boolean NOT NULL DEFAULT true,
  email_system boolean NOT NULL DEFAULT true,

  -- Atualizações do produto
  bell_product_updates boolean NOT NULL DEFAULT true,
  email_product_updates boolean NOT NULL DEFAULT false,

  -- Marketing (LGPD: opt-in explícito)
  email_marketing boolean NOT NULL DEFAULT false,

  updated_at timestamptz NOT NULL DEFAULT now()
);
```

RLS: user só lê/edita a sua. Policy do portão de pagamento com upsert por UPSERT no primeiro login.

### 4.2 Dicionário de palavras

Fica em código versionado, não em banco. Trocar palavras exige PR e teste. Isso **é intencional**: dicionário em banco por org abriria vetor de confusão (dono muda e esquece do porquê). Se um dia pedirem, viramos tabela.

## 5. Impacto nos dois webhooks + no e-mail

- `whatsapp-webhook/index.ts` e `meta-whatsapp-webhook/index.ts`:
  - Importam `_shared/optOut/detect.ts` (novo), que exporta `detectOptOutSignal(rawText)` com shape `{ level, category, phrase, excerpt }`.
  - `signal.level === 'optout'` dispara o mesmo fluxo do opt-out exato (gravar `unsubscribed_whatsapp`, nota, notificação).
  - `signal.level === 'pause'` grava `contact_pause_at` e notifica com corpo informativo.
  - `signal.level === 'flag'` grava `contact_flag_at` e notifica (não pausa).
  - **O regex exato `OPT_OUT` sai do index.ts** e vira a entrada "level: optout, kind: exact-word" no dicionário. Fonte única.
- Função de e-mail-inbound (verificar na fase de plano se existe; se não, acrescentar que o `track` ou um webhook recebe reply e passa pelo mesmo detector).

## 6. Verificação e provas (end-to-end)

1. **Testes unitários** (Deno) para TODAS as entradas do dicionário, com positivo e negativo. Mínimo esperado: ~100 testes novos.
2. **Teste de regressão** com os 11 leads pausados hoje: nenhum pausa com o detector novo (porque "chegada" / "preparar" / rodapé etc. não casam mais). Os 11 ficam registrados em `optOut.regression.test.ts`.
3. **Vitest** da tela do Kanban: selo aparece quando `unsubscribed_whatsapp` ou `contact_pause_at` presentes.
4. **Vitest** da nova tela de preferências: toggles persistem, respeitam defaults e LGPD (marketing desligado).
5. **Dry-run SQL** da migration da tabela nova: `BEGIN;…ROLLBACK;`.
6. **Teste de segurança do digest** (OBRIGATÓRIO):
   - Criar 2 orgs em tempo de teste (fake storage/supabase); gerar 1 opt-out em cada org no mesmo dia; chamar `sendLeadsDigest` para o user A; conferir que o e-mail A **não contém** dados do lead da org B. Teste quebra se cross-org vazar.
   - Teste "preferência desligada no último segundo": muda `email_daily_digest` para `false` entre o cron e o envio; o send não envia e grava `skipped: preference_off`.
   - Teste "org cancelada não recebe": seta `subscription_status='canceled'`; não envia.
   - Teste "zero flood": 0 opt-out no dia = 0 e-mail.
   - Teste "rate limit 24h": chamada 2x no mesmo dia manda só 1.
7. **Prova ao vivo** (conta de teste): mandar inbound "ordem de chegada" (não pausa), "basta" (só sinaliza), "me descadastra" (descadastra), "quero reclamar no procon" (descadastra); conferir toast, selo no card e nenhum e-mail disparado antes do horário do digest.
8. **Prova do digest:** org sem lead pausado = sem e-mail; org com 1 pausado = e-mail às 20:00 BRT.
9. **Prova ao vivo do modal 10d:** mesmo roteiro 13/13 da 10b/10c.
10. **Prova visual do template:** render HTML no scratchpad e abrir no browser para conferir que fica bonito em claro/escuro, mobile e Gmail.

## 7. Riscos conhecidos

- **Dicionário mais amplo pode criar novos falsos positivos.** Mitigação: teste de regressão com casos reais, nível SINALIZA é o default seguro quando a frase não é inequívoca.
- **A tabela de preferências nasce vazia** para quem já tem conta. Mitigação: função `get_notification_preferences(user_id)` devolve defaults se não existe linha, sem exigir INSERT.
- **E-mail diário pode cair em caixa de spam** se mandado em volume. Mitigação: template reaproveita o `wrap()` existente e manda do mesmo SMTP das outras transacionais; mesma reputação.
- **Resumo diário cross-org:** usuário pertence a 1 org, OK — mas o teste de segurança do item 6.6 é obrigatório.
- **Opus 4.7 é o modelo atual, custa mais.** Para esta spec+plano+execução, o custo é justificado por mexer com texto legal e detecção determinística de LGPD. Para a execução por tarefas, cada subagente pode cair para Sonnet.

## 8. Resumo de arquivos

**Novo:**
- `supabase/functions/_shared/optOut/dictionary.ts`
- `supabase/functions/_shared/optOut/detect.ts`
- `supabase/functions/_shared/optOut/strip-dizpara-footer.ts`
- `supabase/functions/_shared/optOut/detect.test.ts`
- `supabase/functions/_shared/optOut/regression-reais.test.ts`
- `supabase/functions/send-leads-digest/index.ts`
- `supabase/functions/send-leads-digest/index.test.ts`
- `supabase/functions/send-leads-digest/security.test.ts`  ← cross-org, rate limit, zero-flood
- `supabase/migrations/602_user_notification_preferences.sql`
- `supabase/migrations/603_cron_leads_daily_digest.sql`
- `src/features/settings/NotificationPreferences.tsx` + `.test.tsx`
- `src/features/pipeline/components/LeadCardBadges.tsx` + `.test.tsx`

**Modificado:**
- `supabase/functions/whatsapp-webhook/index.ts`
- `supabase/functions/meta-whatsapp-webhook/index.ts`
- `supabase/functions/_shared/optOutDetection.ts` → **removido**, substituído por `optOut/*`
- `supabase/functions/_shared/transactional-templates.ts` (template `leads_daily_digest`)
- `supabase/functions/send-transactional-email/index.ts` (tipo novo no union)
- `src/features/pipeline/components/LeadCardParts.tsx` (importa `LeadCardBadges`)
- `src/features/notifications/components/*` (toast listener para `leads`)
- `src/features/settings/SettingsPage.tsx` (link para `/configuracoes/notificacoes`)
- `src/app/App.tsx` (rota nova)
- `src/features/legal/Termos.tsx`, `Privacidade.tsx`, `LGPD.tsx`
- `src/shared/lib/termsVersion.ts` (`2026-10d-accept`, data, `TERMS_CHANGES`)
- `src/shared/lib/termsVersion.test.ts` (lista `PUBLISHED_VERSIONS`)
- `src/shared/components/TermsGate.test.tsx` (lista "O que mudou")
- `supabase/tests/terms_acceptance_monotonic_test.sql` (casos da 10d)
- `CLAUDE.md` (lições novas: substring é vilã, rodapé é gatilho, defaults LGPD, cross-org no e-mail)
