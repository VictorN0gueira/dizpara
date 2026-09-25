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
// evento não precisa resolver phoneNumberId pra ROTEAR com segurança: o
// próprio meta_template_id já identifica uma linha única em qualquer
// org/instância, então roteá-lo sem depender do gate de phoneNumberId é
// seguro por construção (mesmo raciocínio de handleStatuses sobre
// wa_message_id, só que aqui a unicidade é garantida por índice, não por
// reforço de query). Isso NÃO significa que o evento fica isento de
// rate-limit -- ver Achado 3 abaixo: instance_id é resolvido mesmo assim,
// só que pra alimentar check_webhook_rate_limit, não pro roteamento.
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
import { translateRejectionReason } from '../_shared/whatsapp/template-rejection.ts'
import { resumeCampaignsWaitingForTemplate } from '../_shared/campaign-template-resume.ts'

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

  // Achado 3 (auditoria LOW, 2026-09-23): resolve instance_id ANTES do
  // UPDATE (SELECT separado, sem .update() -- mesmo raciocínio do comentário
  // do cabeçalho: data/error do postgrest-js são mutuamente exclusivos, não
  // dá pra reaproveitar o retorno de uma mutação que pode falhar). Este
  // evento é endereçado só por meta_template_id (índice único parcial
  // global, migration 516) e por isso nunca passa pelo gate de
  // phoneNumberId do laço principal em index.ts -- ficava sem NENHUM teto de
  // rate-limit por instância. O mesmo `tpl` resolvido aqui é reaproveitado
  // no branch de erro abaixo em vez de refazer o SELECT (antes desta
  // correção, o branch de erro fazia essa mesma consulta de novo).
  // Bloco 6a (Fase 3), Task 7: `id` (não só instance_id) agora também é
  // lido aqui -- é a PK interna (whatsapp_templates.id) que
  // campaigns.whatsapp_template_id referencia, precisa dela pro fast-path
  // de retomada logo abaixo (resumeCampaignsWaitingForTemplate espera o id
  // interno, nunca o meta_template_id numérico da Meta).
  const { data: tpl, error: tplLookupErr } = await supabase.from('whatsapp_templates')
    .select('id, instance_id')
    .eq('meta_template_id', String(v.message_template_id))
    .maybeSingle()
  if (tplLookupErr) {
    console.error('[meta-whatsapp-webhook][template-status] falha ao resolver instance_id do template:', tplLookupErr.message)
  }

  if (tpl?.instance_id) {
    const { data: rateOk, error: rateErr } = await supabase.rpc('check_webhook_rate_limit', {
      p_instance_id: tpl.instance_id, p_kind: 'meta_template_status', p_limit: 30,
    })
    if (rateErr) {
      // Fail-open -- mesmo raciocínio de account-update.ts: uma falha
      // transitória no rate limiter nunca deve suprimir uma atualização
      // real de status de template (aprovação/rejeição).
      console.error('[meta-whatsapp-webhook][template-status] check_webhook_rate_limit falhou:', rateErr.message)
    } else if (rateOk === false) {
      console.warn(`[meta-whatsapp-webhook][template-status] rate limit excedido pra instância ${tpl.instance_id} -- evento ignorado`)
      return
    }
  }

  // Fase 3 (Bloco 4a): traduz o motivo de rejeição pra pt-BR com dica de
  // correção (translateRejectionReason, Bloco 2a) e limpa appeal_requested_at
  // sempre que o status muda PRA FORA de 'rejected' (reaprovado, voltou a
  // pending etc.) -- passar `undefined` aqui faz o supabase-js OMITIR o
  // campo do payload JSON quando o status continua 'rejected' (nunca mexe no
  // valor existente); só quando muda pra outra coisa é que o campo entra
  // como `null` de verdade. "Contestação em andamento" só faz sentido
  // enquanto o template continua rejeitado.
  const rejectionInfo = status === 'rejected' && v.reason ? translateRejectionReason(v.reason) : null
  const { error } = await supabase.from('whatsapp_templates')
    .update({
      status,
      rejection_reason: v.reason ?? null,
      rejection_recommendation: rejectionInfo?.hint ?? null,
      appeal_requested_at: status === 'rejected' ? undefined : null,
    })
    .eq('meta_template_id', String(v.message_template_id))
  if (error) {
    console.error('[meta-whatsapp-webhook] falha ao gravar message_template_status_update:', error.message)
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
    return
  }

  // Bloco 6a (Fase 3), Task 7: fast-path de retomada -- sem isso, uma
  // campanha só retoma na próxima vez que o cron auto-resume-campaigns
  // rodar (até 1min de espera, trigger next_batch). Mesma função usada por
  // auto-resume-campaigns (Task 6), só que já escopada a ESTE template (o
  // evento que acabou de chegar), sem precisar varrer todos os templates
  // pendentes do banco.
  if (tpl?.id) {
    await resumeCampaignsWaitingForTemplate(supabase, tpl.id, status)
  }
}
