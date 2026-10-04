// Troca de tipo no composer — sem diálogo de confirmação (trocar de tipo é
// exploratório; um modal ali mataria a experiência de "menu pra experimentar").
//
// Regras (da spec aprovada):
//  - title/footer sempre sobrevivem — nunca entram no stash.
//  - reply ↔ cta ↔ pix: o `label` de cada botão é carregado; os campos
//    específicos (id/url/copyCode/dados PIX) nascem vazios, com erro visível.
//  - reply → list: cada botão vira uma linha de uma seção única "Opções".
//  - list → reply: as 3 primeiras linhas da primeira seção viram botões; se
//    havia mais, retorna `loss` pra UI avisar ("N opções não cabem em
//    botões — as últimas serão descartadas").
//  - qualquer outro par: a forma antiga vai pro stash[oldKind]; se o novo
//    tipo já tinha algo no stash, restaura verbatim; senão nasce vazio
//    (INTERACTIVE_KINDS[to].makeEmpty()).
//
// Só frontend — não tem espelho no backend (migração de tipo é conceito de
// edição, não de envio).

import { INTERACTIVE_KINDS } from './kinds'
import type { InteractiveKind, InteractiveMessage, ReplyButton, UrlButton, CopyButton, PixButton, ListRow } from './types'

export type InteractiveStash = Partial<Record<InteractiveKind, InteractiveMessage>>

export interface SwitchKindResult {
  next: InteractiveMessage
  stash: InteractiveStash
  loss?: { count: number; label: string }
}

let genCounter = 0
function genId(prefix: string): string {
  genCounter += 1
  return `${prefix}_${genCounter}`
}

const LABEL_CARRY_KINDS: InteractiveKind[] = ['reply', 'cta', 'pix']

function extractLabels(msg: InteractiveMessage): string[] {
  return (msg.buttons ?? []).map(b => b.label).filter(Boolean)
}

function buildButtonsForKind(kind: 'reply' | 'cta' | 'pix', labels: string[]): (ReplyButton | UrlButton | CopyButton | PixButton)[] {
  if (labels.length === 0) labels = ['Opção']
  if (kind === 'reply') {
    return labels.slice(0, 3).map(label => ({ kind: 'reply', label, id: genId('opt') } as ReplyButton))
  }
  if (kind === 'cta') {
    return labels.slice(0, 2).map(label => ({ kind: 'url', label, url: '' } as UrlButton))
  }
  // pix: só 1 botão faz sentido
  return [{ kind: 'pix', label: labels[0], currency: 'BRL', merchantName: '', keyType: 'random', key: '' } as PixButton]
}

export function switchKind(
  value: InteractiveMessage | null,
  to: InteractiveKind,
  stash: InteractiveStash,
): SwitchKindResult {
  const title = value?.title
  const footer = value?.footer
  const from = value?.kind

  // reply ↔ cta ↔ pix — carrega os labels, campos específicos nascem vazios.
  if (from && LABEL_CARRY_KINDS.includes(from) && LABEL_CARRY_KINDS.includes(to)) {
    const labels = extractLabels(value!)
    return {
      next: { v: 1, kind: to, title, footer, buttons: buildButtonsForKind(to as 'reply' | 'cta' | 'pix', labels) },
      stash,
    }
  }

  // reply → list: cada botão vira uma linha de uma seção única.
  if (from === 'reply' && to === 'list') {
    const rows: ListRow[] = (value!.buttons ?? [])
      .filter((b): b is ReplyButton => b.kind === 'reply')
      .map(b => ({ title: b.label, rowId: b.id }))
    return {
      next: { v: 1, kind: 'list', title, footer, list: { buttonText: 'Ver opções', sections: [{ title: 'Opções', rows }] } },
      stash,
    }
  }

  // list → reply: as 3 primeiras linhas da primeira seção viram botões.
  if (from === 'list' && to === 'reply') {
    const allRows = (value!.list?.sections ?? []).flatMap(s => s.rows)
    const kept = allRows.slice(0, 3)
    const buttons: ReplyButton[] = kept.map(r => ({ kind: 'reply', label: r.title, id: r.rowId || genId('opt') }))
    const result: SwitchKindResult = {
      next: { v: 1, kind: 'reply', title, footer, buttons: buttons.length > 0 ? buttons : buildButtonsForKind('reply', []) },
      stash,
    }
    if (allRows.length > 3) {
      result.loss = { count: allRows.length - 3, label: `${allRows.length - 3} opções não cabem em botões — as últimas serão descartadas.` }
    }
    return result
  }

  // Qualquer outro par: guarda a forma antiga no stash, restaura o destino se já existia lá.
  //
  // Achado HIGH da auditoria 2026-10-02: `restored` guarda o title/footer de
  // QUANDO o stash foi gravado, não o valor atual -- só os pares sem branch
  // dedicado (list↔cta, list↔pix) caíam aqui. Cenário real: usuário edita
  // título em 'list', troca pra 'cta' (stash['list'] grava o título antigo),
  // edita o título DE NOVO em 'cta', volta pra 'list' -- `restored` trazia o
  // título desatualizado do passo 1, descartando silenciosamente a edição
  // mais recente. Viola o invariante documentado no topo do arquivo
  // ("title/footer sempre sobrevivem") -- `restored` precisa ser atualizado
  // com o title/footer ATUAL (capturado no topo desta função), não o
  // congelado no stash.
  const newStash: InteractiveStash = from ? { ...stash, [from]: value! } : stash
  const restored = newStash[to]
  const next = restored ? { ...restored, title, footer } : { ...INTERACTIVE_KINDS[to].makeEmpty(), title, footer }
  return { next, stash: newStash }
}
