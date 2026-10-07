// supabase/functions/_shared/whatsapp/record-outbound.ts
//
// Grava a mensagem OUTBOUND enviada via Meta em whatsapp_messages -- mesmo
// INSERT que já existia duplicado nos 2 loops de send-whatsapp/index.ts
// (linhas ~1739-1744 multi, ~2719-2724 legado: org_id, instance_id, lead_id,
// phone, direction, body, external_id, status, sent_at), agora
// compartilhado. Corrige o achado real do plano macro: `body` grava aqui o
// texto REAL enviado (renderedText de dispatchMetaMessage), nunca o
// body_text genérico da campanha -- pra um template "Olá {{1}}, ..." o
// histórico/IA passa a mostrar "Olá Maria, ..." de verdade, não o template
// cru com placeholder. Também é a primeira vez que interactive_sent (jsonb,
// migration 307) é gravada de fato -- só quando a mensagem livre usou uma
// interativa (nunca pra template, que não suporta interativa).
//
// Nunca lança -- mesmo padrão de tolerância a falha de log já usado no
// INSERT original (erro só é logado via console.error, o envio em si já
// aconteceu e não deve ser desfeito por uma falha de gravação de histórico).
//
// Bloco 7 (Fase 3): `interactive` grava o payload REAL da interativa enviada
// (objeto InteractiveMessage), não um booleano -- a estratégia de resolução
// de origem do webhook (Bloco 7, meta-whatsapp-webhook, Nível 2 da cascata)
// depende de reconstruir a estrutura interactiveJson a partir daqui pra
// automações/fluxos (que não passam por campaign_recipients, só por
// whatsapp_messages.interactive_sent). Bug real corrigido aqui: até esta
// task o campo se chamava `hasInteractive: boolean` e gravava o literal
// `true` -- nem batia com o tipo declarado em database.ts
// (InteractiveMessage | null), e não dava pra reconstruir nada a partir de
// um booleano. Os 2 call sites reais (send-whatsapp/index.ts) ainda não
// montam uma InteractiveMessage de verdade pro envio Meta (dispatchMetaMessage
// não recebe `interactive` nesses pontos -- fora do escopo deste bloco, que
// é só o lado do webhook), então na prática continuam passando `null` --
// mas a função já fica correta pra quando esse envio existir.
import type { InteractiveMessage } from '../interactive-types.ts'

export interface RecordOutboundParams {
  // deno-lint-ignore no-explicit-any
  supabase: any
  orgId: string
  instanceId: string
  leadId: string
  // `null`/`undefined` só para lead SEM telefone (usuário com username, enviado
  // por BSUID -- Task 20 do plano docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md).
  // Todos os chamadores de hoje continuam passando o telefone.
  phone?: string | null
  /** BSUID do destinatário (grava `contact_bsuid`). Só quando houver; ausente = payload idêntico ao de sempre. */
  bsuid?: string | null
  /** BSUID pai do destinatário (grava `contact_parent_bsuid`). */
  parentBsuid?: string | null
  renderedText: string
  waMessageId: string | null
  variant: 'template' | 'free'
  /** Objeto real da interativa enviada nesta chamada (null quando não houve
   * interativa, ou quando variant==='template' -- template nunca suporta
   * interativa). */
  interactive: InteractiveMessage | null
}

export async function recordOutbound(params: RecordOutboundParams): Promise<void> {
  const payload: Record<string, unknown> = {
    org_id: params.orgId,
    instance_id: params.instanceId,
    lead_id: params.leadId,
    phone: params.phone,
    direction: 'outbound',
    body: params.renderedText || '[mídia]',
    external_id: params.waMessageId,
    status: 'delivered',
    sent_at: new Date().toISOString(),
    variant: params.variant,
  }
  // interactive_sent só é preenchido no caso real (free + interativa de fato
  // enviada) -- omitir a chave nos demais casos preserva o comportamento de
  // sempre (coluna fica NULL, nunca grava um valor explícito por engano).
  if (params.variant === 'free' && params.interactive) {
    payload.interactive_sent = params.interactive
  }
  // Colunas de contato por BSUID (migration 602): só quando houver BSUID -- sem
  // ele o INSERT tem exatamente as mesmas chaves de sempre.
  if (params.bsuid || params.parentBsuid) {
    payload.contact_bsuid = params.bsuid ?? null
    payload.contact_parent_bsuid = params.parentBsuid ?? null
  }
  const { error } = await params.supabase.from('whatsapp_messages').insert(payload)
  // Achado silent-failure-hunter 2026-09-30: continua sem lançar de propósito
  // (o envio já aconteceu, não desfazer por falha de histórico -- comentário
  // original no topo do arquivo) mas o texto do log agora deixa explícito
  // que `variant` é fonte de verdade da estimativa de cota grátis mensal
  // exibida ao cliente -- uma falha aqui também sub-conta esse consumo, não
  // é só "perder uma linha de histórico".
  if (error) console.error(`[record-outbound] falha ao gravar outbound em whatsapp_messages (variant=${params.variant}) -- além do histórico, isso também sub-conta a cota grátis mensal exibida ao cliente:`, error)
}
