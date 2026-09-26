// Bloco 7 (Fase 3, Webhook: paridade de cliques entre Meta e Evolution):
// módulo compartilhado que concentra a resolução de intenção declarada num
// clique de botão/lista de interativa -- lógica que hoje só existe (e só é
// usada de verdade) do lado Evolution (whatsapp-webhook/extract.ts +
// whatsapp-webhook/index.ts). O lado Meta (meta-whatsapp-webhook/index.ts)
// tinha uma CÓPIA MORTA de applyDeclaredIntentUpdate (sem nenhum call site) --
// eliminada nesta task, substituída por este import compartilhado, que passa
// a ser usado de verdade pelos DOIS webhooks.
//
// As 4 funções abaixo são PROVIDER-AGNÓSTICAS -- operam só sobre o jsonb
// `interactive` salvo em campaigns/campaign_steps (resolveButtonIntent,
// getInteractiveOptionLabels, resolveDegradedNumericReply) ou sobre
// leads/notifications via Supabase (applyDeclaredIntentUpdate), nunca sobre o
// formato cru de mensagem de nenhum provider específico -- por isso podem
// ser compartilhadas sem alteração. `extractInteractiveReply` do lado
// Evolution NÃO se move pra cá: é específica do formato Baileys
// (msg.message.buttonsResponseMessage/listResponseMessage), continua em
// whatsapp-webhook/extract.ts. O equivalente do lado Meta
// (extractInteractiveReply em extract-meta.ts, Task 4) também fica no seu
// próprio arquivo, pelo mesmo motivo.
//
// Corpo das 4 funções copiado EXATO de extract.ts:232-294 (as 3 primeiras) e
// whatsapp-webhook/index.ts:907-943 (applyDeclaredIntentUpdate) -- incluindo
// todos os comentários, que documentam achados reais de revisão anteriores
// (ex. a guarda de irreversibilidade abaixo). Não simplificado nem
// "melhorado" -- é refactor puro de onde o código mora.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { logError } from './log-error.ts'

// ── Helpers de negócio sobre o jsonb `interactive` salvo em campanhas/steps ──
// (Camadas 3/5/7 do contexto de IA — Fases 6/7 da feature de interativas.)
// Lidos intencionalmente sem tipar contra InteractiveMessage inteiro — o shape
// que interessa é só "tem buttons/list? cada botão tem id/intent/label?", e
// ficar solto evita acoplar este arquivo à forma completa de todos os 8 kinds.

/** Só reply tem `intent` (ver src/shared/lib/interactive/types.ts ReplyButton.intent) — list rows não têm. */
export function resolveButtonIntent(
  interactiveJson: unknown,
  buttonId: string,
): 'interessado' | 'sem_interesse' | 'talvez' | 'falar_humano' | 'parar' | null {
  if (!interactiveJson || typeof interactiveJson !== 'object') return null
  const obj = interactiveJson as { kind?: string; buttons?: { kind?: string; id?: string; intent?: string }[] }
  if (obj.kind !== 'reply' || !Array.isArray(obj.buttons)) return null
  const btn = obj.buttons.find(b => b.kind === 'reply' && b.id === buttonId)
  const intent = btn?.intent
  if (intent === 'interessado' || intent === 'sem_interesse' || intent === 'talvez' || intent === 'falar_humano' || intent === 'parar') {
    return intent
  }
  return null
}

/**
 * Camada 3 do contexto de IA: linha compacta com os rótulos oferecidos, nunca
 * o menu numerado inteiro (estouraria os 400 chars de sanitizeMsg em
 * trigger-processor e — mais importante — o prompt lista "menu numerado com
 * opções digitáveis" como sinal de bot). MESMA ordem que
 * _shared/interactive-fallback.ts (buildFallbackText) usa pra numerar o texto
 * de degradação — resolveDegradedNumericReply depende dessa equivalência.
 */
export function getInteractiveOptionLabels(interactiveJson: unknown): string[] {
  if (!interactiveJson || typeof interactiveJson !== 'object') return []
  const obj = interactiveJson as {
    kind?: string
    buttons?: { label?: string }[]
    list?: { sections?: { rows?: { title?: string }[] }[] }
    poll?: { options?: { text?: string }[] }
    carousel?: { cards?: { body?: string }[] }
  }
  if (obj.kind === 'list') {
    return (obj.list?.sections ?? []).flatMap(s => s.rows ?? []).map(r => r.title ?? '').filter(Boolean)
  }
  // Fase 24.4 (ALTO): a lista abaixo tinha que casar EXATAMENTE com o que
  // buildFallbackText (interactive-fallback.ts) numera no texto degradado —
  // divergia em 4 dos 8 kinds:
  //   - cta/pix: o fallback NÃO numera (lista os botões com ícone 🔗/📋, ou
  //     mostra a chave PIX em prosa) — antes, o branch default abaixo
  //     retornava obj.buttons.map(label) mesmo assim, e resolveDegradedNumericReply
  //     mapeava "1" pro primeiro botão como se fosse uma escolha numerada
  //     real, sobrescrevendo rawBody com um clique que nunca existiu.
  //   - poll/carousel: o fallback NUMERA (poll.options, carousel.cards), mas
  //     nenhum dos dois tem `buttons` na raiz — o branch default retornava
  //     [] pra ambos, então uma resposta numérica legítima nunca resolvia.
  if (obj.kind === 'cta' || obj.kind === 'pix') return []
  if (obj.kind === 'poll') return (obj.poll?.options ?? []).map(o => o.text ?? '').filter(Boolean)
  if (obj.kind === 'carousel') return (obj.carousel?.cards ?? []).map(c => c.body ?? '').filter(Boolean)
  return (obj.buttons ?? []).map(b => b.label ?? '').filter(Boolean)
}

/**
 * Camada 7 do contexto de IA: resolve "3" contra a MESMA ordem de opções que
 * buildFallbackText usou pra numerar o texto de degradação. `n` já vem como
 * string só de dígitos (validado pelo chamador antes de chegar aqui).
 */
export function resolveDegradedNumericReply(interactiveJson: unknown, n: string): string | null {
  const labels = getInteractiveOptionLabels(interactiveJson)
  const idx = parseInt(n, 10) - 1
  if (idx < 0 || idx >= labels.length) return null
  return labels[idx] || null
}

// Qualificação determinística por clique (Camada 5) — sem chamar a IA, sem
// gastar cota. Mesma regra de irreversibilidade do actionAiQualifyLead em
// trigger-processor: 'descartado'/'vendido' só mudam por ação humana.
// 'talvez' deliberadamente não muda status — é hesitação, não sinal forte o
// bastante pra qualificar ou descartar automaticamente (ver Camada 4).
export async function applyDeclaredIntentUpdate(
  supabase: ReturnType<typeof createClient>,
  leadId: string,
  orgId: string,
  intent: 'interessado' | 'sem_interesse' | 'talvez' | 'falar_humano',
) {
  try {
    if (intent === 'interessado') {
      await supabase.from('leads').update({ status: 'qualificado' })
        .eq('id', leadId).neq('status', 'descartado').neq('status', 'vendido')
      await supabase.rpc('increment_lead_score', { p_lead_id: leadId, p_delta: 30, p_factor: 'botao_interessado' })
        .then(() => {}, (e: unknown) => console.error('[declared-intent] increment_lead_score falhou:', e))
    } else if (intent === 'sem_interesse') {
      // Fase 8.7 (Ultimate Code Review, ALTO): faltava a mesma guarda que o
      // ramo 'interessado' já tem — sem ela, um clique em "sem interesse"
      // sobrescrevia um lead já marcado 'vendido', contrariando a regra de
      // irreversibilidade documentada acima da função.
      await supabase.from('leads').update({ status: 'descartado' })
        .eq('id', leadId).neq('status', 'vendido')
    } else if (intent === 'falar_humano') {
      const { data: leadRow } = await supabase.from('leads').select('name').eq('id', leadId).maybeSingle()
      const { error: notifErr } = await supabase.from('notifications').insert({
        org_id: orgId,
        title: `💬 ${leadRow?.name ?? 'Lead'} quer falar com um humano`,
        body: 'Clicou em um botão de "falar com atendente" numa campanha de WhatsApp.',
        type: 'info',
        link: `/leads?id=${leadId}`,
        category: 'leads',
      })
      if (notifErr) console.error('[declared-intent] falha ao notificar falar_humano:', notifErr.message)
    }
    // 'talvez': sem escrita — clique já registrado em campaign_button_events.
  } catch (e) {
    await logError(supabase, { functionName: 'whatsapp-webhook', error: e, orgId: orgId })
    console.error(`[declared-intent] falha ao aplicar intent=${intent} lead=${leadId}:`, e)
  }
}
