# Monitoramento de Custo de IA — Design

## Contexto

O painel `/admin/sistema` já mostra o gasto real com a Google Places API (`PlacesApiUsagePanel.tsx`, RPC `admin_places_api_usage`, migration 433): chamadas reais, cache hits, custo estimado em USD/BRL, economia, breakdown por org, tendência diária. Não existe nada equivalente para o gasto com IA — nenhum dos pontos que usam nossa própria chave de API grava tokens ou custo hoje.

## Objetivo

Dar visibilidade em tempo real, só pro superadmin em `/admin/sistema`, de quanto a DizPara gasta com IA usando **as próprias chaves da plataforma** (`OPENAI_API_KEY`), por ponto de uso e por org — no mesmo padrão já estabelecido (tabela de log → RPC `SECURITY DEFINER` → painel com poll + Realtime).

### Fora do escopo (decisão explícita, confirmada com o usuário)

- **Visão para o dono da própria org.** Só o superadmin vê isso, por enquanto — nada muda em Configurações/Billing das orgs.
- **Nó "Agente de IA" dos fluxos** (`flow-processor`/`ai-agent-handler.ts`). Usa credencial própria de cada org via Vault (`get_ai_agent_key`, valida `p_org_id`) — não é gasto nosso, é gasto da org com a própria chave dela. Continua de fora.
- **Caminho Claude em `generate-message`.** O código aceita `model: 'claude' | 'openai'` e lê `ANTHROPIC_API_KEY` (configurada, é chave nossa), mas o frontend nunca envia `'claude'` — é código morto na prática. Não entra na tabela de preço agora; adicionar depois é uma linha a mais no módulo de preço, não uma mudança estrutural.
- **Alertas automáticos de limite de gasto.** Só visibilidade nesta entrega. Sem baseline real de gasto normal ainda, definir um teto agora seria chutar um número.
- **Mudança no painel de Places existente.** Continua exatamente como está, cobrindo só o gasto com o Google.

## Levantamento: todos os pontos que usam chave própria

Varredura completa de `Deno.env.get('*_API_KEY')` em `supabase/functions/` — 7 pontos usando `OPENAI_API_KEY`, três formatos de cobrança diferentes:

| # | `usage_site` | Função | Modelo (literal no código) | Cobrança |
|---|---|---|---|---|
| 1 | `qualify_leads_manual` | `qualify-leads-manual` | `gpt-4o-mini` | tokens entrada + saída |
| 2 | `classify_lead_responses` | `classify-lead-responses` | `gpt-4o-mini` | tokens entrada + saída |
| 3 | `trigger_processor_ai_qualify` | `trigger-processor` (nó `ai_qualify_lead`) | `gpt-4o` | tokens entrada + saída |
| 4 | `generate_blog_post` | `generate-blog-post` | `gpt-4o` | tokens entrada + saída |
| 5 | `generate_message` | `generate-message` | `gpt-4.1-mini` | tokens entrada + saída |
| 6 | `places_cache_embedding` | `collect-leads` (embedding do nicho pro cache semântico) | `text-embedding-3-small` | só tokens de entrada |
| 7 | `whatsapp_audio_transcription` | `whatsapp-webhook` (transcrição Whisper) | `whisper-1` | por segundo de áudio (proporcional, nunca arredondado pra minuto cheio) |

Nenhum dos 7 lê `usage` da resposta hoje — é descartado.

`generate-blog-post` não tem conceito de `org_id`/`profile` — é ferramenta interna (gera conteúdo pro blog público da DizPara, não é ação de uma org cliente). Nesse ponto `org_id` grava `null`, o que a coluna já suporta (FK nullable) — não é um caso de erro, é o esperado.

## Arquitetura

### 1. Tabela `ai_usage_log` (migration nova)

```sql
CREATE TABLE public.ai_usage_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  usage_site text NOT NULL CHECK (usage_site IN (
    'qualify_leads_manual', 'classify_lead_responses', 'trigger_processor_ai_qualify',
    'generate_blog_post', 'generate_message', 'places_cache_embedding', 'whatsapp_audio_transcription'
  )),
  provider text NOT NULL,
  model text NOT NULL,
  input_tokens integer,
  output_tokens integer,
  audio_seconds real,
  cost_usd numeric(14,8) NOT NULL DEFAULT 0,
  cost_known boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_ai_usage_log_created ON public.ai_usage_log (created_at DESC);
CREATE INDEX idx_ai_usage_log_org ON public.ai_usage_log (org_id, created_at DESC);

ALTER TABLE public.ai_usage_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "platform_admins_read_ai_usage" ON public.ai_usage_log
  FOR SELECT USING (is_platform_admin());
REVOKE ALL ON public.ai_usage_log FROM anon, authenticated;
GRANT SELECT ON public.ai_usage_log TO authenticated; -- gated pela RLS acima
GRANT INSERT ON public.ai_usage_log TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.ai_usage_log;
```

Mesmo padrão de `places_api_usage_log` (migration 433): log granular por chamada (não contador agregado) — permite tendência diária e investigar retroativamente qual chamada pesou mais. `cost_usd` guarda o custo calculado **no momento da chamada**, com o preço vigente naquela hora — é o jeito certo de registrar gasto real (igual uma nota fiscal: não se reescreve o valor pago se o preço mudar depois). `cost_known = false` sinaliza quando o modelo não estava na tabela de preço — nesse caso `cost_usd` fica `0` mas o painel precisa deixar claro que é "sem preço" e não "gasto zero real", pra nunca mentir um número.

`input_tokens`/`output_tokens`/`audio_seconds` são nullable porque cada `usage_site` preenche só o que se aplica ao seu formato de cobrança (chat preenche os dois tokens, embedding só `input_tokens`, Whisper só `audio_seconds`).

### 2. Módulo de preço: `_shared/ai-pricing.ts`

Preços confirmados na doc oficial da OpenAI (`developers.openai.com/api/docs/pricing`) em 2026-09-03:

| Modelo | Input /1M | Output /1M |
|---|---|---|
| `gpt-4o` | US$2.50 | US$10.00 |
| `gpt-4o-mini` | US$0.15 | US$0.60 |
| `gpt-4.1-mini` | US$0.40 | US$1.60 |
| `text-embedding-3-small` | US$0.02 | — |
| `whisper-1` | — | US$0.006/min |

```ts
export interface AiPricing {
  inputPerMillionUsd?: number
  outputPerMillionUsd?: number
  perMinuteAudioUsd?: number
}

// Preços conferidos em developers.openai.com/api/docs/pricing (2026-09-03).
// Reconferir aqui antes de mudar — preço da OpenAI já cortou 2x este ano.
export const AI_PRICING: Record<string, AiPricing> = {
  'gpt-4o': { inputPerMillionUsd: 2.50, outputPerMillionUsd: 10.00 },
  'gpt-4o-mini': { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.60 },
  'gpt-4.1-mini': { inputPerMillionUsd: 0.40, outputPerMillionUsd: 1.60 },
  'text-embedding-3-small': { inputPerMillionUsd: 0.02 },
  'whisper-1': { perMinuteAudioUsd: 0.006 },
}

export function calculateAiCost(
  model: string,
  usage: { inputTokens?: number; outputTokens?: number; audioSeconds?: number },
): { costUsd: number; costKnown: boolean } {
  const pricing = AI_PRICING[model]
  if (!pricing) return { costUsd: 0, costKnown: false }
  let cost = 0
  if (usage.inputTokens && pricing.inputPerMillionUsd) {
    cost += (usage.inputTokens / 1_000_000) * pricing.inputPerMillionUsd
  }
  if (usage.outputTokens && pricing.outputPerMillionUsd) {
    cost += (usage.outputTokens / 1_000_000) * pricing.outputPerMillionUsd
  }
  if (usage.audioSeconds && pricing.perMinuteAudioUsd) {
    cost += (usage.audioSeconds / 60) * pricing.perMinuteAudioUsd
  }
  return { costUsd: cost, costKnown: true }
}
```

**Decisão importante:** a chave de busca na tabela é o **literal exato pedido na chamada** (ex: `'gpt-4o-mini'`), não o valor de `data.model` ecoado na resposta da OpenAI — a API costuma devolver um snapshot datado (ex: `gpt-4o-mini-2024-07-18`), o que quebraria o match. Como os 5 pontos de chat/embedding/Whisper usam modelo fixo no código (não configurável pelo usuário, diferente do nó de fluxo que fica fora do escopo), sempre sabemos exatamente qual string foi pedida — gravamos essa, não a ecoada.

### 3. Helper: `_shared/log-ai-usage.ts`

```ts
export async function logAiUsage(
  supabase: ReturnType<typeof createClient>,
  params: {
    orgId: string | null
    usageSite: string
    provider: string
    model: string
    inputTokens?: number
    outputTokens?: number
    audioSeconds?: number
  },
): Promise<void> {
  try {
    const { costUsd, costKnown } = calculateAiCost(params.model, params)
    await supabase.from('ai_usage_log').insert({
      org_id: params.orgId,
      usage_site: params.usageSite,
      provider: params.provider,
      model: params.model,
      input_tokens: params.inputTokens ?? null,
      output_tokens: params.outputTokens ?? null,
      audio_seconds: params.audioSeconds ?? null,
      cost_usd: costUsd,
      cost_known: costKnown,
    })
  } catch (e) {
    console.error('[logAiUsage] falha ao gravar uso de IA:', e instanceof Error ? e.message : String(e))
  }
}
```

Nunca lança — mesmo contrato de `logError`/`logPlacesApiUsage`: uma falha ao gravar métrica de custo não pode derrubar a chamada de IA que já foi feita e já vai ser cobrada de qualquer forma.

### 4. Instrumentação dos 7 pontos

**Atenção — dois formatos de endpoint diferentes entre os pontos de chat**, confirmado lendo cada `fetch(...)` real (não presumir que todos usam o mesmo):

- `qualify-leads-manual`, `classify-lead-responses`, `trigger-processor`, `generate-message` chamam `/v1/chat/completions` → `usage.prompt_tokens` / `usage.completion_tokens`.
- `generate-blog-post` chama `/v1/responses` (Responses API, formato mais novo, resposta diferente) → `usage.input_tokens` / `usage.output_tokens`, **não** `prompt_tokens`/`completion_tokens`.

Cada um dos 5 lê o campo certo pro seu formato (já vêm na resposta, só não são lidos hoje) e chama `logAiUsage` logo após o `fetch` responder — sucesso ou erro leve de parsing não deve impedir o resultado principal da função de seguir seu fluxo normal.

`collect-leads` (embedding): lê `usage.prompt_tokens` (embeddings só têm tokens de entrada) da resposta de `/v1/embeddings`, loga com `outputTokens` ausente.

`whatsapp-webhook` (Whisper) — **único que precisa de mudança de comportamento, não só leitura**: hoje pede só `{text}` de volta (`form.append` não seta `response_format`). Precisa passar `response_format: 'verbose_json'` pra API devolver `duration` (segundos, decimal) — sem custo ou latência extra, é o mesmo request. Extrai `whisperJson.duration` e loga em `audio_seconds`.

### 5. RPC `admin_ai_usage()`

Mesmo padrão de `admin_places_api_usage` (`SECURITY DEFINER` + `is_platform_admin()`, grant a `authenticated`):

```sql
CREATE OR REPLACE FUNCTION public.admin_ai_usage(p_days int DEFAULT 30)
RETURNS TABLE (
  total_cost_usd numeric,
  total_calls bigint,
  calls_unknown_price bigint,
  per_site jsonb,
  per_org jsonb,
  daily_trend jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    COALESCE(SUM(l.cost_usd), 0),
    COUNT(*),
    COUNT(*) FILTER (WHERE NOT l.cost_known),
    (
      SELECT jsonb_agg(jsonb_build_object(
        'usage_site', s.usage_site, 'calls', s.calls, 'cost_usd', s.cost_usd
      ) ORDER BY s.cost_usd DESC)
      FROM (
        SELECT sub.usage_site, COUNT(*) AS calls, COALESCE(SUM(sub.cost_usd), 0) AS cost_usd
        FROM public.ai_usage_log sub
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY sub.usage_site
      ) s
    ) AS per_site,
    (
      SELECT jsonb_agg(jsonb_build_object(
        'org_id', o.org_id, 'org_name', o.org_name, 'calls', o.calls, 'cost_usd', o.cost_usd
      ) ORDER BY o.cost_usd DESC)
      FROM (
        SELECT org.id AS org_id, org.name AS org_name, COUNT(sub.id) AS calls, COALESCE(SUM(sub.cost_usd), 0) AS cost_usd
        FROM public.ai_usage_log sub
        JOIN public.organizations org ON org.id = sub.org_id
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY org.id, org.name
      ) o
    ) AS per_org,
    (
      SELECT jsonb_agg(jsonb_build_object('date', d.date, 'cost_usd', d.cost_usd) ORDER BY d.date)
      FROM (
        SELECT DATE(sub.created_at) AS date, COALESCE(SUM(sub.cost_usd), 0) AS cost_usd
        FROM public.ai_usage_log sub
        WHERE sub.created_at > now() - (p_days || ' days')::interval
        GROUP BY DATE(sub.created_at)
      ) d
    ) AS daily_trend
  FROM public.ai_usage_log l
  WHERE l.created_at > now() - (p_days || ' days')::interval;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_ai_usage(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_ai_usage(int) TO authenticated;
```

`calls_unknown_price` no topo dá visibilidade imediata se algum modelo novo ficou sem preço mapeado (ex: alguém trocou o modelo de um dos 5 pontos fixos e esqueceu de atualizar `AI_PRICING`).

### 6. Painel `AiUsagePanel.tsx`

Mesmo esqueleto de `PlacesApiUsagePanel.tsx`: `useQuery` com `refetchInterval` de 15s (igual ao painel de Pipeline de Campanhas, mais recente que os 30s do painel de Places) + `useEffect` com canal Realtime escutando `INSERT` em `ai_usage_log` pra invalidar a query na hora. Cards de total (US$ convertido pra BRL com a mesma constante `USD_TO_BRL` já usada no painel de Places) e contagem de chamadas, tabela "por ponto de uso" (rótulo amigável por `usage_site`, ex: "Qualificação manual de leads"), tabela "por organização", gráfico de tendência diária (reaproveita o componente de barras já existente, adaptado pra uma série só de custo em vez de duas séries reais/cache). Se `calls_unknown_price > 0`, mostra um aviso visível (não um erro — só um "N chamadas sem preço mapeado, custo pode estar subestimado").

Nova seção `SectionCard` em `AdminSystem.tsx`, logo depois da seção "Pipeline de Campanhas".

## Segurança

Mesmo modelo já usado em todo `/admin/sistema`: RLS com `is_platform_admin()`, função `SECURITY DEFINER` com o mesmo guard interno, grant a `authenticated` (chamada com o JWT do próprio usuário logado, não `service_role`). Nenhuma chave de API é exposta em lugar nenhum — só contagens de token e valores em dólar já calculados.

## Testes

- `_shared/ai-pricing.ts`: testes unitários (Deno test) de `calculateAiCost` — modelo conhecido com só input, com input+output, com áudio; modelo desconhecido retorna `costKnown: false`; zero tokens retorna custo zero.
- `_shared/log-ai-usage.ts`: teste confirmando que uma falha no insert não lança (mesmo padrão de teste que `logError` já tem).
- Migration: dry-run `BEGIN;`/`ROLLBACK;` via SSH antes de aplicar, mesmo runbook de sempre.
- Verificação ao vivo pós-deploy: disparar uma qualificação manual real e uma mensagem gerada real, confirmar que aparecem no painel dentro do intervalo de poll/Realtime, com custo != 0 e `cost_known = true`.

## Resumo do que muda

- 1 migration nova (tabela + RPC).
- 2 módulos novos em `_shared/` (`ai-pricing.ts`, `log-ai-usage.ts`).
- 7 Edge Functions tocadas: 6 só leem `usage` que já ignoravam (os 5 pontos de chat + `collect-leads`/embedding); `whatsapp-webhook` além disso muda o `response_format` do Whisper pra pegar a duração do áudio.
- 1 componente novo (`AiUsagePanel.tsx`) + 1 linha nova em `AdminSystem.tsx`.
- Painel de Places existente: inalterado.
