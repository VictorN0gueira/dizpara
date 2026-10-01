// Helper compartilhado entre trigger-processor e flow-processor pra validar
// um status de lead contra o modelo de pipeline dinâmico (migration 546/547):
// os 5 estágios de sistema são sempre válidos (sem round-trip), qualquer
// outro valor precisa ser um estágio customizado ATIVO da própria org.
//
// Sem isso, os dois motores continuariam com VALID_LEAD_STATUSES fixo nos 5
// valores antigos -- a ação "mudar status para <customizado>" de uma
// automação configurada pelo usuário seria silenciosamente ignorada
// (console.error + return/throw), mesmo com o estágio existindo de verdade
// no Kanban da org.
//
// A autoridade real continua sendo o trigger validate_lead_status() no banco
// (migration 547) -- este helper só evita um round-trip de escrita fadado a
// falhar e produz um log mais claro no motor. Fail-closed em erro de
// consulta: mantém o mesmo comportamento de hoje (status desconhecido =
// ação pulada), nunca mais permissivo que antes.

// Exportado pra quem precisa do mesmo atalho "é estágio de sistema, sem
// round-trip" fora deste helper (ex.: ai-tools-executors.ts, que precisa
// classificar separadamente erro de infra vs. "estágio não existe" -- ver
// achado HIGH da review do Plano 2/3, Task 22).
export const SYSTEM_LEAD_STATUSES = new Set(['novo', 'em_contato', 'qualificado', 'descartado', 'vendido'])

export async function isAllowedLeadStatus(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  orgId: string,
  status: string,
): Promise<boolean> {
  if (SYSTEM_LEAD_STATUSES.has(status)) return true

  const { data, error } = await supabase
    .from('pipeline_stages')
    .select('status')
    .eq('org_id', orgId)
    .eq('status', status)
    .is('deleted_at', null)
    .maybeSingle()

  if (error) {
    // Achado MEDIUM dos reviews: sem orgId/status, uma falha de infra (RLS,
    // rede) ficava impossível de correlacionar com qual automação/org foi
    // afetada.
    console.error(`[pipeline-stages] isAllowedLeadStatus falhou ao consultar estágio customizado (org=${orgId}, status=${status}, fail-closed):`, error.message)
    return false
  }
  return !!data
}
