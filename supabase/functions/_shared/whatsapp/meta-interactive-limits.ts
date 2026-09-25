// supabase/functions/_shared/whatsapp/meta-interactive-limits.ts
//
// Limites das mensagens interativas LIVRES (fora de template, dentro da
// janela de 24h) da Meta Cloud API -- DIFERENTES dos limites da Evolution
// (INTERACTIVE_LIMITS em ../interactive-types.ts). Marcado item a item se
// foi confirmado ao vivo no Bloco 0 (F1-F5,
// docs/superpowers/specs/2026-09-23-meta-fase3-spikes.md) ou se vem só da
// documentação oficial da Meta, ainda não testado.

import type { InteractiveKind } from '../interactive-types.ts'

export const META_INTERACTIVE_LIMITS = {
  footerChars: 60, // mesmo valor documentado oficialmente pra `interactive.footer.text`
  bodyChars: 1024,
  reply: { minButtons: 1, maxButtons: 3, labelChars: 20 }, // confirmado ao vivo (F1: 3 botões aceitos)
  cta: { maxButtons: 1, labelChars: 20 }, // Meta livre só aceita 1 cta_url e NUNCA copy_code (confirmado ao vivo F3 + doc oficial) -- diferente da Evolution, que aceita até 2 (url OU copy)
  list: {
    buttonTextChars: 20,
    minSections: 1, maxSections: 10,
    // Achado do plano macro: a Meta limita o TOTAL de linhas somando todas
    // as seções a 10 -- diferente da Evolution, que limita por SEÇÃO (até
    // 10 seções x 10 linhas = 100 linhas possíveis). Confirmado ao vivo só
    // com 3 linhas (F2, abaixo do teto) -- o teto de 10 é documentação
    // oficial, não testado no limite exato.
    minRowsTotal: 1, maxRowsTotal: 10,
    rowTitleChars: 24, rowDescriptionChars: 72,
  },
  carousel: {
    minCards: 2, maxCards: 10, // mínimo confirmado ao vivo (F4/F5 com 2 cards); máximo é documentação oficial
    // Confirmado ao vivo: F4 usou só botão cta_url em AMBOS os cards, F5
    // usou só quick_reply em AMBOS -- nunca testamos misturar tipos nem
    // mais de 1 botão por card. Ficar conservador até novo spike.
    maxButtonsPerCard: 1,
    uniformButtonKind: true,
    cardBodyChars: 160, // ⚠️ não confirmado ao vivo -- valor do plano macro ("GA a confirmar" na doc oficial)
  },
} as const

// Kinds que a Meta simplesmente não suporta em NENHUMA forma (livre ou
// template) -- decisão de produto do plano macro da Fase 3 ("PIX e
// Enquete escondidos no canal Meta"): PIX exigiria código dinâmico via
// PSP (fora de escopo) e a Cloud API não tem conceito de enquete.
export const META_UNSUPPORTED_KINDS: readonly InteractiveKind[] = ['pix', 'poll']
