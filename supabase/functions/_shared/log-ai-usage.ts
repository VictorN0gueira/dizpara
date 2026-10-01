// Grava uso/custo de IA feito com chave PRÓPRIA da plataforma em
// ai_usage_log (migration 464), visível no painel /admin/sistema. Nunca
// lança — mesmo contrato de log-error.ts/logPlacesApiUsage: uma falha ao
// gravar métrica de custo não pode derrubar a chamada de IA que já foi
// feita e já vai ser cobrada de qualquer forma. Ver
// docs/superpowers/specs/2026-09-03-monitoramento-custo-ia-design.md.
import { calculateAiCost } from './ai-pricing.ts'

export type AiUsageSite =
  | 'qualify_leads_manual'
  | 'classify_lead_responses'
  | 'trigger_processor_ai_qualify'
  | 'generate_blog_post'
  | 'generate_blog_post_manual'
  | 'generate_message'
  | 'places_cache_embedding'
  | 'whatsapp_audio_transcription'

export interface LogAiUsageParams {
  orgId: string | null
  usageSite: AiUsageSite
  provider: string
  model: string
  inputTokens?: number
  outputTokens?: number
  audioSeconds?: number
  // IA qualificadora por ferramentas (migration 551): nomes das tools
  // executadas nesta chamada. undefined = chamada fora do modo ferramentas
  // (coluna fica NULL); [] = modo ferramentas sem nenhuma tool chamada.
  toolsCalled?: string[]
}

// deno-lint-ignore no-explicit-any
export async function logAiUsage(supabase: any, params: LogAiUsageParams): Promise<void> {
  try {
    const { costUsd, costKnown } = calculateAiCost(params.model, params)
    const { error } = await supabase.from('ai_usage_log').insert({
      org_id: params.orgId,
      usage_site: params.usageSite,
      provider: params.provider,
      model: params.model,
      input_tokens: params.inputTokens ?? null,
      output_tokens: params.outputTokens ?? null,
      audio_seconds: params.audioSeconds ?? null,
      cost_usd: costUsd,
      cost_known: costKnown,
      // Só envia a coluna quando definida: os outros 7 usage_sites seguem
      // gravando exatamente a mesma linha de antes, e um deploy deste
      // arquivo antes da migration 551 não quebra o log de custo deles.
      ...(params.toolsCalled !== undefined ? { tools_called: params.toolsCalled } : {}),
    })
    if (error) console.warn('[logAiUsage] insert retornou erro:', error.message ?? error)
  } catch (e) {
    console.error('[logAiUsage] falha ao gravar uso de IA:', e instanceof Error ? e.message : String(e))
  }
}
