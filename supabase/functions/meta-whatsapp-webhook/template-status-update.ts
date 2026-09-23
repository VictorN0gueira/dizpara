// Tratamento do evento message_template_status_update da Meta Cloud API.
// Extraído de index.ts (Bloco 7, Fase 2, achado de revisão HIGH pós-commit
// 252f21a) pro mesmo motivo de account-update.ts: index.ts chama
// `Deno.serve(...)` no escopo do módulo, e importar esse arquivo num teste
// exige `--allow-net` (Deno.serve tenta abrir a porta assim que o módulo é
// importado) -- permissão que o comando de teste padrão deste projeto não
// concede. Mantendo a lógica testável separada, `deno test --allow-env`
// (sem --allow-net) continua funcionando, igual ao padrão já usado por
// account-update.ts/extract-meta.ts.
//
// meta_template_id tem índice único parcial GLOBAL (idx_whatsapp_templates_
// meta_template_id, migration 516) -- diferente de account_update, este
// evento não precisa resolver phoneNumberId/instância nenhuma: o próprio
// meta_template_id já identifica uma linha única em qualquer org/instância,
// então roteá-lo sem depender do gate de phoneNumberId é seguro por
// construção (mesmo raciocínio de handleStatuses sobre wa_message_id, só
// que aqui a unicidade é garantida por índice, não por reforço de query).
//
// Bloco 7 (Fase 2): meta_template_id tem UNIQUE INDEX parcial global -- o
// .eq() abaixo só pode bater 1 linha em todo o banco, então NÃO há
// ambiguidade cross-tenant na escrita em si. A lacuna real era só de
// observabilidade: ao contrário de handleMessages/handleStatuses/
// handleAccountUpdate no mesmo arquivo, este handler nunca resolvia/logava a
// org afetada em caso de erro. Resolve org_id via um SELECT SEPARADO (não
// pelo retorno do próprio UPDATE que falhou) só pra enriquecer o log com
// logError (visível em /admin/sistema) -- não muda a lógica de match do
// UPDATE.
//
// ACHADO REAL DE REVISÃO (HIGH, corrigido antes de ir pra produção, commit
// 252f21a): a primeira versão deste handler tentava reaproveitar o retorno
// do próprio UPDATE (`.select('id, instance_id').maybeSingle()` encadeado no
// UPDATE que falhou) pra resolver a instância/org. No postgrest-js
// (`PostgrestBuilder.processResponse`, confirmado por leitura do
// código-fonte real em node_modules), `data` e `error` são MUTUAMENTE
// EXCLUSIVOS por construção -- todo branch que popula `error` deixa
// `data = null` (nunca os dois preenchidos ao mesmo tempo, mesmo com
// `.select()` encadeado depois do `.update()`). Ou seja: dentro do
// `if (error)`, o dado do UPDATE que falhou era SEMPRE `null` -- o join pra
// resolver org_id nunca executava, virando um no-op silencioso (orgId
// sempre null em toda falha real), exatamente a classe de bug documentada no
// CLAUDE.md deste projeto. Fix: SELECT separado (sem `.update()`) na mesma
// tabela/filtro, que funciona independente do resultado do UPDATE.
// template-status-update.test.ts cobre esse caminho especificamente (o
// teste falhava com a versão antiga, prova de que o bug era real).
import { logError } from '../_shared/log-error.ts'

// deno-lint-ignore no-explicit-any
export async function handleTemplateStatusUpdate(supabase: any, value: Record<string, unknown>): Promise<void> {
  const v = value as { message_template_id?: number; event?: string; reason?: string }
  if (!v.message_template_id) return
  const statusMap: Record<string, string> = {
    APPROVED: 'approved', REJECTED: 'rejected', PENDING: 'pending',
    PAUSED: 'paused', DISABLED: 'disabled',
  }
  const status = v.event ? (statusMap[v.event] ?? null) : null
  if (!status) {
    console.warn(`[meta-whatsapp-webhook] message_template_status_update com event não mapeado: "${v.event}"`)
    return
  }
  const { error } = await supabase.from('whatsapp_templates')
    .update({ status, rejection_reason: v.reason ?? null })
    .eq('meta_template_id', String(v.message_template_id))
  if (error) {
    console.error('[meta-whatsapp-webhook] falha ao gravar message_template_status_update:', error.message)
    // SELECT separado (sem .update()) -- funciona independente do resultado
    // do UPDATE acima, ao contrário da tentativa anterior de reaproveitar o
    // retorno do próprio UPDATE que falhou (ver comentário do cabeçalho).
    const { data: tpl } = await supabase.from('whatsapp_templates')
      .select('instance_id')
      .eq('meta_template_id', String(v.message_template_id))
      .maybeSingle()
    let orgId: string | null = null
    if (tpl?.instance_id) {
      const { data: inst } = await supabase.from('whatsapp_instances').select('org_id').eq('id', tpl.instance_id).maybeSingle()
      orgId = inst?.org_id ?? null
    }
    await logError(supabase, {
      functionName: 'meta-whatsapp-webhook/handleTemplateStatusUpdate',
      error: error instanceof Error ? error : new Error(error?.message ?? String(error)),
      context: { metaTemplateId: v.message_template_id, event: v.event },
      orgId,
      severity: 'error',
    })
  }
}
