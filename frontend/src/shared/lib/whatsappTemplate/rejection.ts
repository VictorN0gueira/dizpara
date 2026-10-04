// src/shared/lib/whatsappTemplate/rejection.ts
//
// Espelho frontend de supabase/functions/_shared/whatsapp/template-rejection.ts.
//
// Traduz rejected_reason (enum oficial da Graph API) pra pt-BR com dica de
// correção -- usado pelo TemplateRejectionPanel (Bloco 4).

const REJECTION_MESSAGES: Record<string, { label: string; hint: string }> = {
  ABUSIVE_CONTENT: { label: 'Conteúdo abusivo', hint: 'Remova linguagem ofensiva, discriminatória ou que viole os padrões da comunidade do WhatsApp.' },
  INVALID_FORMAT: { label: 'Formato inválido', hint: 'Revise a estrutura do template — variáveis, botões ou mídia fora do formato esperado pela Meta.' },
  PROMOTIONAL: { label: 'Conteúdo promocional em categoria errada', hint: 'Este conteúdo parece marketing — mude a categoria para MARKETING ou ajuste o texto se for realmente utilitário.' },
  TAG_CONTENT_MISMATCH: { label: 'Categoria não bate com o conteúdo', hint: 'A categoria escolhida não corresponde ao conteúdo real da mensagem — ajuste a categoria ou reescreva o texto.' },
  SCAM: { label: 'Suspeita de golpe', hint: 'Evite linguagem que pareça phishing/golpe (urgência excessiva, pedido de dados sensíveis, links suspeitos).' },
  INCORRECT_CATEGORY: { label: 'Categoria incorreta', hint: 'Escolha a categoria (MARKETING/UTILITY/AUTHENTICATION) que melhor descreve o propósito real da mensagem.' },
  NONE: { label: 'Sem motivo informado', hint: 'A Meta não informou um motivo específico — revise o conteúdo geral ou conteste diretamente no WhatsApp Manager.' },
}

export function translateRejectionReason(reason: string | null): { label: string; hint: string } {
  if (!reason) return { label: 'Motivo não informado', hint: 'Reenvie a análise ou contate o suporte da Meta pelo WhatsApp Manager.' }
  return REJECTION_MESSAGES[reason] ?? { label: reason, hint: 'Motivo não reconhecido — consulte o WhatsApp Manager para detalhes.' }
}
