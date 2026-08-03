# Toggle de aviso de opt-out no rodapé — Design

## Contexto

Hoje, `send-whatsapp/index.ts` anexa incondicionalmente (exceto pra grupos) o rodapé `"Para não receber mais mensagens, responda PARAR."` em toda mensagem de WhatsApp enviada (`appendOptOutFooter`, `_shared/message-vars.ts`). Esse rodapé foi adicionado na Fase 3.4 da auditoria completa (2026-07-28) porque a base legal do DizPara pra campanhas de WhatsApp é "legítimo interesse" (LGPD Art. 7º IX), que exige um "direito de oposição facilitado" (Art. 18 §2).

O usuário viu esse rodapé numa conversa real e pediu pra torná-lo configurável, no mesmo padrão das "Configurações anti-ban" já existentes em `CampaignCreateModal.tsx` (velocidade de envio, limite diário, intervalo aleatório, horário de trabalho — todas colunas em `campaigns`).

**Achado importante da investigação:** o bloqueio automático que ocorre quando um lead responde exatamente "PARAR"/"SAIR"/"STOP"/etc (regex `OPT_OUT` em `whatsapp-webhook/index.ts`, que seta `leads.unsubscribed_whatsapp = true` permanentemente) **já é incondicional hoje** — roda em toda mensagem inbound, independente do rodapé ter sido enviado ou não. O modelo mental inicial do usuário ("só bloqueia se o toggle estiver ligado") não corresponde ao comportamento atual do sistema.

## Decisão (aprovada pelo usuário)

O toggle desta feature controla **apenas** se o rodapé de aviso é anexado às mensagens enviadas. **Não** controla o bloqueio automático ao responder "PARAR" — esse continua sempre ativo, ligado ou não, porque é uma obrigação legal (direito de oposição) que não deveria depender de uma configuração de anti-ban. Isso limita o risco jurídico da plataforma: mesmo que uma org desligue o aviso, um lead que responder "PARAR" espontaneamente continua sendo descadastrado corretamente.

## Escopo: por campanha

Nova coluna `campaigns.send_optout_footer boolean not null default true`, no mesmo padrão de armazenamento de `send_speed`/`daily_limit`/`random_interval`/`work_hours_start`/`work_hours_end` (todas já são colunas de `campaigns`, lidas e escritas via `antiBanPayload` em `CampaignCreateModal.tsx`).

**Por que por campanha, não por org/instância:** o objeto `campaign` (join `campaign_recipients` → `campaigns`) já está carregado nos dois pontos exatos onde `appendOptOutFooter(...)` é chamado hoje em `send-whatsapp/index.ts` (multi-instância e legado) — mesma fonte de dados que `send_speed`/`daily_limit` já usam ali. Uma coluna por campanha não exige nenhuma tabela nova, nenhuma RPC nova, nenhum novo ponto de leitura — só estende o objeto que já existe. Uma configuração por org/instância exigiria plumbing novo nesses dois pontos e fugiria do padrão "mesma tela, mesma campanha" que o usuário pediu.

**Default `true`:** toda campanha nova nasce com o comportamento atual (rodapé enviado, compliant), seguindo o mesmo padrão de segurança-por-padrão já usado em `dailyLimitEnabled`/`randomInterval` (ambos `true` por padrão em campanha nova, comentário existente: "Defaults mais seguros... reduz o risco de banimento sem exigir que o usuário conheça as boas práticas anti-ban de antemão"). Campanhas existentes (linha já gravada antes desta migration) recebem `true` via `DEFAULT true` da migration — nenhuma muda de comportamento pra quem já está rodando.

## Backend: `send-whatsapp/index.ts`

Nos dois pontos onde `appendOptOutFooter(body, isGroup)` roda hoje:

```ts
// multi-instância (~linha 1422)
const body = appendOptOutFooter(interpolateMessageBody(rawBody, isGroupMulti ? null : lead, isGroupMulti, now), isGroupMulti)

// legado (~linha 2295)
const body = appendOptOutFooter(interpolateMessageBody(rawBody, isGroupLegacy ? null : lead, isGroupLegacy, now), isGroupLegacy)
```

`appendOptOutFooter` ganha um terceiro parâmetro `shouldSend: boolean`, e passa a checar esse flag ANTES de checar `isGroup` (grupo continua nunca recebendo o rodapé, independente do toggle — grupo não tem opt-out individual, regra já existente e inalterada):

```ts
export function appendOptOutFooter(body: string, isGroup: boolean, shouldSend: boolean): string {
  return (isGroup || !shouldSend) ? body : `${body}${OPT_OUT_FOOTER}`
}
```

Cada call site passa `campaign.send_optout_footer` (a coluna já estará no objeto `campaign` carregado por ambos os fluxos, junto com `send_speed` etc.):

```ts
const body = appendOptOutFooter(interpolateMessageBody(rawBody, isGroupMulti ? null : lead, isGroupMulti, now), isGroupMulti, campaign.send_optout_footer !== false)
```

(`!== false` em vez de checagem direta de truthy — protege contra `null`/`undefined` em linhas antigas que a migration ainda não tocou por algum motivo, tratando como "enviar" por padrão, nunca como "não enviar" por ausência de dado.)

## Backend: `whatsapp-webhook/index.ts`

**Nenhuma mudança.** O regex `OPT_OUT` (linha ~312) e a atualização de `unsubscribed_whatsapp` continuam rodando exatamente como hoje, incondicional, pra qualquer lead que responda "PARAR"/"SAIR"/"STOP"/etc — com ou sem o rodapé, com ou sem esse toggle.

## Frontend: `CampaignCreateModal.tsx`

Novo estado `const [sendOptOutFooter, setSendOptOutFooter] = useState(prefill?.send_optout_footer ?? true)`, incluído em `antiBanPayload` junto aos demais campos.

Novo toggle na seção "Configurações anti-ban" (mesmo padrão visual dos existentes: ícone + label + descrição curta à esquerda, switch à direita), posicionado logo abaixo do de "Intervalo aleatório":

- Label: "Aviso de opt-out no rodapé"
- Descrição: "Anexa 'Para não receber mais mensagens, responda PARAR.' em cada mensagem"
- Quando desligado, exibe um banner âmbar (mesmo padrão estrutural do banner vermelho de "Modo Livre ativo", cor âmbar por ser risco jurídico/reputacional, não risco de banimento):
  > "Sem o aviso, o lead tem menos facilidade pra exercer o direito de oposição do LGPD. O risco pela ausência do aviso é seu."

O botão "Aplicar recomendação" (que já seta a configuração anti-ban mais conservadora — `muito_lento`, `randomInterval=true`, `dailyLimitEnabled=true`, `workHoursEnabled=true`) passa a também setar `setSendOptOutFooter(true)`, consistente com sua filosofia de "configuração mais segura".

## Achado 16.4 (duplicar campanha)

A correção do achado 16.4 (duplicar campanha não copiava `send_speed`/`daily_limit`/`random_interval`/`work_hours`) precisa incluir `send_optout_footer` no mesmo bloco de campos copiados — senão reintroduzo exatamente o mesmo bug que essa correção resolveu, agora pra um campo novo.

## Migration

Nova migration (próximo número sequencial) com:

```sql
ALTER TABLE public.campaigns
  ADD COLUMN send_optout_footer boolean NOT NULL DEFAULT true;
```

Sem backfill necessário — `DEFAULT true` já cobre todas as linhas existentes com o comportamento atual (compliant).

## Testes

- Unit em `supabase/functions/_shared/message-vars.test.ts` (arquivo já existe com testes de `interpolateMessageBody`, mas nenhum de `appendOptOutFooter` ainda — precisam ser adicionados do zero, não atualizados): `appendOptOutFooter(body, isGroup, shouldSend)` — 4 casos (grupo+true, grupo+false, individual+true, individual+false) confirmando que grupo NUNCA recebe o rodapé independente de `shouldSend`, e individual respeita o flag.
- Integração/manual: campanha nova com o toggle desligado enviando uma mensagem real de teste — confirmar que o corpo NÃO tem o rodapé, e que responder "PARAR" na mesma conversa AINDA assim marca `unsubscribed_whatsapp = true` (a parte que não pode quebrar).
- Verificar que campanhas antigas (antes da migration) continuam mandando o rodapé sem nenhuma ação manual.
