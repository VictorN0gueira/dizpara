import type { AllowedMedia, MediaDropReason } from '../_shared/media-url-guard.ts'

const REAL_EFFECT_RESOURCES = new Set(['lead', 'tag', 'group', 'campaign', 'whatsapp', 'email'])

// resource === 'http' sempre executa de verdade (única forma de validar a integração);
// os demais recursos com efeito externo real são pulados quando isRealExecution é false.
export function shouldSkipRealEffect(resource: string, isRealExecution: boolean): boolean {
  if (isRealExecution) return false
  return REAL_EFFECT_RESOURCES.has(resource)
}

// Aviso do "testar nó": a simulação não envia nada, mas consulta o guard de mídia para dizer ao usuário, ANTES do
// envio real, que o anexo seria descartado (e a mensagem sairia só com o texto). Sem isso o teste "passava" e o
// problema só aparecia em produção. Vazio quando a mídia está liberada ou não existe.
const MOTIVO_NO_AVISO: Record<MediaDropReason, string> = {
  blocked: 'o endereço não é uma URL pública (ou usa uma porta diferente de 80 e 443, ou traz usuário e senha na URL)',
  protocol: 'o endereço não é uma URL http(s) válida',
  unresolved: 'não foi possível verificar o endereço (DNS sem resposta)',
}

export function dryRunMediaOutput(media: AllowedMedia): Record<string, unknown> {
  if (!media.blocked) return {}
  const motivo: MediaDropReason = media.reason ?? 'blocked'
  return {
    media_dropped: true,
    media_drop_reason: motivo,
    media_aviso: `No envio real, a mídia seria descartada: ${MOTIVO_NO_AVISO[motivo]}. A mensagem sairia só com o texto.`,
  }
}
