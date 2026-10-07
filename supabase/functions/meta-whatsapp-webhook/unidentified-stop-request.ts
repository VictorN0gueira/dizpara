// Aviso à org quando alguém que NÃO conseguimos identificar pede para parar (Task 30
// do plano docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md, achado MEDIUM da
// revisão de segurança).
//
// Cenário: o lead tem telefone P, recebeu mensagens e depois adotou username. Se o par
// BSUID <-> telefone ainda não foi capturado (a captura por status é o último
// interruptor a ser ligado) e ele responde "PARAR" só com o BSUID, não há como achar o
// lead: a mensagem é descartada e o lead continua contactável por telefone (reclamação,
// queda de qualidade na Meta, risco LGPD). Não dá para descadastrar quem não se acha;
// o que dá é AVISAR a org para ela agir.
//
// A notificação NÃO leva nenhum dado pessoal (nem BSUID, username, wamid ou telefone):
// só diz que houve um pedido que não pôde ser associado a um lead.

export const UNIDENTIFIED_STOP_TITLE = '🚫 Um contato sem telefone visível pediu para parar'
export const UNIDENTIFIED_STOP_BODY =
  'Alguém que ocultou o telefone no WhatsApp pediu para parar de receber mensagens, mas não foi possível ' +
  'identificar de qual lead. Se você enviou mensagens recentes, confira as respostas dos seus leads e marque como ' +
  'descadastrado quem pediu para parar.'

/** Best-effort: nunca lança e checa o `.error` (data e error do PostgREST são mutuamente exclusivos). */
export async function notifyUnidentifiedStopRequest(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  orgId: string,
): Promise<void> {
  try {
    const { error } = await supabase.from('notifications').insert({
      org_id: orgId,
      title: UNIDENTIFIED_STOP_TITLE,
      body: UNIDENTIFIED_STOP_BODY,
      type: 'warning',
      link: '/leads',
      category: 'leads',
    })
    if (error) console.warn(`[meta-whatsapp-webhook] aviso de PARAR não identificado falhou code=${error.code ?? 'n/a'}`)
  } catch (e) {
    console.warn(`[meta-whatsapp-webhook] aviso de PARAR não identificado lançou ${e instanceof Error ? e.name : 'erro'}`)
  }
}
