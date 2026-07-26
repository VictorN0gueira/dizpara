# Unificação da cota de IA — generate-message e transcrição Whisper

## Contexto

Uma auditoria da Fase 7.3 do plano de melhorias de Leads (regra: "cota tem que ser reservada ANTES da chamada cara") encontrou dois caminhos que chamam provedores de IA pagos sem nunca passar por `increment_ai_quota`:

1. **`generate-message`** (Gerar mensagens com IA) — chama `gpt-4.1-mini` ou `claude-haiku-4-5`, só tem rate limit de 20 req/min por org, sem teto de uso total.
2. **Transcrição Whisper em `whatsapp-webhook`** — chama `whisper-1` (OpenAI) sempre que um lead manda áudio no WhatsApp. Disparado pelo lead, não pela org. Tem teto de 5MB por arquivo (evita um único arquivo caro), mas nenhum teto de frequência.

Ambos violam a regra central do plano: "tudo que precisa rodar automaticamente [ou sob demanda barata] tem que ser determinístico e grátis, OU passar por cota". Isso é exposição financeira real da plataforma, não do cliente.

Durante a investigação, um segundo problema foi encontrado no mesmo sistema: o retorno de `increment_ai_quota` inclui sinalizadores `notify_80`/`notify_100` para avisar o cliente ao cruzar 80%/100% da cota semanal, mas **só `trigger-processor` (ação `ai_qualify_lead`) trata esses sinais**. `qualify-leads-manual` e `classify-lead-responses` chamam a RPC e ignoram os sinalizadores — o cliente nunca é avisado quando esgota a cota por essas duas vias. Mesma classe do bug do filtro de export duplicado 3x (Fase 1): lógica que devia ser única, copiada (ou esquecida) em cada chamador.

## Decisões (já validadas com o usuário)

- `generate-message` e a transcrição Whisper passam a consumir a **mesma cota semanal de IA** já usada por qualificação/classificação — não criam um teto separado.
- Pesos fracionários por tipo de ação, refletindo custo relativo real — não custam 1 unidade cheia como uma qualificação.
- A transcrição Whisper consome da cota **sem exceção**, mesmo sendo disparada pelo lead (risco aceito explicitamente pelo usuário).
- A correção do bug de notificação inconsistente (80%/100%) entra no mesmo trabalho — evita repetir a mesma lógica uma terceira e quarta vez.
- O plano **Inicial** (limite de IA = 0) perde a transcrição de áudio Whisper de forma silenciosa e permanente com esta mudança — antes, todo áudio de lead era transcrito independente do plano; agora `ai_quota_limit_for_plan('inicial') = 0` bloqueia via `plan_not_allowed` e a mensagem é salva apenas como `[áudio]`, sem aviso ao cliente. Decisão explícita: aceitar esse comportamento — IA sempre foi feature paga (o próprio `generate-message` já exige Pro/Business) — sem criar um teto separado para o Inicial.

## Pesos

| Ação | Peso | Por quê |
|---|---|---|
| Qualificação de lead (`gpt-4o-mini`, prompt maior) | **1.0** | Linha de base, sem mudança |
| Gerar mensagem com IA (`gpt-4.1-mini`/Claude Haiku, saída ≤512 tokens) | **0.3** | Chamada bem mais barata que qualificação |
| Transcrever áudio (Whisper, arquivo já limitado a 5MB) | **0.2** | Custo já é limitado por arquivo; peso fixo evita complexidade de pesar por duração |

Esses números são um ponto de partida razoável, não uma medição exata de custo por API — ajustáveis depois de observar uso real.

## Mudanças

### 1. Schema (nova migration)

- `ai_weekly_quota.count`: `INT` → `NUMERIC(10,2)`.
- `increment_ai_quota(p_org_id UUID, p_weight NUMERIC DEFAULT 1)`: novo parâmetro opcional. Chamadores existentes (sem o parâmetro) continuam incrementando exatamente 1 — comportamento idêntico ao de hoje.
- Toda lógica de comparação com `v_limit` (que continua `INT`, o limite do plano) funciona igual com `v_count` numérico — `NUMERIC >= INT` é uma comparação válida em Postgres.
- `get_my_ai_quota` (RPC de leitura, usada pelo frontend) passa a arredondar o `count` retornado para exibição.

### 2. Helper compartilhado (`supabase/functions/_shared/aiQuota.ts`)

Nova função `checkAndConsumeAiQuota(sb: SupabaseClient, orgId: string, weight = 1)`:

- Chama `increment_ai_quota(p_org_id, p_weight)`.
- Se `notify_80` vier `true`: insere notificação "Cota de IA em 80%" (mesmo texto/formato hoje só em `trigger-processor`).
- Se `notify_100` vier `true`: insere notificação "Cota de IA esgotada" **e** dispara `send-transactional-email` tipo `ai_quota_exhausted` (mesmo bloco hoje só em `trigger-processor`).
- Retorna `{ ok, count, limit, reason, from_extras, extra_remaining }` pro chamador decidir se segue ou bloqueia.

### 3. Migrar os 3 chamadores existentes para o helper

- `trigger-processor` (`ai_qualify_lead`): troca a chamada direta + bloco de notificação inline pelo helper. Comportamento observável idêntico (mesmas notificações, mesmo e-mail).
- `qualify-leads-manual`: troca a chamada direta (sem notificação hoje) pelo helper — **ganha** as notificações de 80%/100% que faltavam.
- `classify-lead-responses`: idem.

### 4. `generate-message` (novo consumidor)

Antes da chamada a `api.openai.com`/`api.anthropic.com`:

```ts
const quota = await checkAndConsumeAiQuota(sbService, profile.org_id, 0.3)
if (!quota.ok) {
  return new Response(JSON.stringify({
    error: 'Cota de IA esgotada esta semana.',
    reason: quota.reason,
  }), { status: 402, headers: { ...CORS, 'Content-Type': 'application/json' } })
}
```

O rate limit de 20 req/min existente **continua** — cota e rate limit resolvem problemas diferentes (frequência de abuso vs. teto de custo total).

### 5. Transcrição Whisper em `whatsapp-webhook` (novo consumidor)

Antes da chamada ao Whisper, dentro da função de transcrição:

```ts
const quota = await checkAndConsumeAiQuota(sbService, orgId, 0.2)
if (!quota.ok) {
  console.warn(`[transcribe] cota de IA esgotada — org=${orgId}, salvando sem transcrição`)
  return null // caminho já existente: mensagem é salva sem transcrição, sem custo Whisper
}
```

Reaproveita o `return null` que a função já usa nos outros early-returns (arquivo grande demais, base64 ausente) — o chamador já trata `null` como "sem transcrição disponível" e salva a mensagem normalmente. Nenhuma mudança no fluxo de salvamento da mensagem em si.

### 6. Frontend

- `get_my_ai_quota`: `count` retornado já vem arredondado (ver item 1).
- Nenhuma mudança visual em `/billing` ou no Header — eles já formatam o número recebido, só passam a receber um inteiro arredondado em vez de um inteiro puro do banco.

## Testes / verificação

1. Rodar uma qualificação, uma geração de mensagem e uma transcrição de áudio reais (ou via `psql` simulando) e confirmar que `ai_weekly_quota.count` soma exatamente `1 + 0.3 + 0.2 = 1.5`.
2. Forçar a cota a cruzar 80% via geração de mensagens (peso fracionário) e confirmar que a notificação dispara exatamente uma vez, não repetida a cada chamada.
3. Forçar a cota a esgotar (100%) via transcrição e confirmar que a mensagem do lead ainda é salva (sem transcrição), sem erro pro lead.
4. Confirmar que `qualify-leads-manual` e `classify-lead-responses` agora disparam notificação de 80%/100% (comportamento novo, hoje ausente).
5. Confirmar que os 3 chamadores existentes continuam incrementando exatamente 1 unidade por chamada (sem regressão de comportamento).
6. Verificar exibição em `/billing` e no Header com contagem fracionária acumulada (ex.: `23.5` deve mostrar `24` ou `23`, decidir arredondamento pra baixo ou pra cima na implementação — recomendação: `ROUND()` padrão, sem casos especiais).
