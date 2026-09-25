# WhatsApp Oficial Fase 3 — Bloco 2b: Mensagens interativas no canal Meta — Plano de Implementação

> **Para quem for executar:** use `subagent-driven-development` (recomendado) ou `executing-plans`. Passos usam checkbox (`- [ ]`).

**Objetivo:** hoje, 100% das 8 mensagens interativas (`InteractiveKind`) são exclusivas do canal Evolution — `_shared/whatsapp/provider.ts` (`sendViaMetaOfficial`) não tem nenhuma noção de botão/lista/carrossel/etc., e `send-whatsapp/index.ts` descarta silenciosamente a interativa configurada quando o chip é `meta_official` (nem envia, nem gera fallback de texto). Este bloco cria os módulos PUROS (+ 2 helpers de I/O de upload) que sabem validar e montar uma `InteractiveMessage` (o MESMO modelo canônico já usado pela Evolution) pro formato de mensagem livre da Meta Cloud API — sem ainda religar `send-whatsapp/index.ts` (isso é Bloco 6, que consome estes módulos).

**Contexto herdado (mapeamento completo feito antes deste plano, ver seção "Estado atual" abaixo):** o módulo `_shared/interactive-*.ts` ↔ `src/shared/lib/interactive/*.ts` já existe, maduro, testado, usado só pela Evolution. `INTERACTIVE_LIMITS`/`validateInteractive`/`buildInteractivePayload` são 100% Evolution-específicos hoje (comentado explicitamente nos arquivos). Este bloco ESTENDE esse módulo (nunca duplica o modelo `InteractiveMessage`) com uma segunda implementação de limites/validação/construção para a Meta, escondida atrás de um parâmetro de provider onde faz sentido ter 1 entrypoint só.

**Arquitetura:**
- `InteractiveMessage`/`InteractiveKind`/etc. (`interactive-types.ts`) continuam sendo o modelo canônico único — só ganham 1 campo novo opcional (`CarouselCard.videoUrl`).
- `validateInteractive(msg, opts?)` (existente) ganha um 2º parâmetro opcional `{provider?: 'evolution' | 'meta_official'}` (default `'evolution'`, comportamento 100% preservado) que despacha pra `validateInteractiveForMeta` quando o provider é Meta — mesma função, mesmo nome, um só entrypoint pros dois canais (decisão explícita: `import type` é usado pro lado que fecharia o ciclo, então não há dependência circular real em tempo de execução).
- `buildInteractivePayload` (Evolution, existente) e `buildMetaInteractiveMessage` (novo) continuam SEPARADOS — formatos de retorno genuinamente diferentes (`{path,payload}` da Evolution vs. corpo pronto da Graph API) não justificam unificar atrás do mesmo nome.
- Novo: `meta-interactive-limits.ts`, `meta-interactive-validate.ts`, `meta-interactive-build.ts`, `meta-interactive-providers.ts` (backend) + espelho frontend `src/shared/lib/interactive/{meta,providers}.ts`.
- Novo, só backend (I/O real, sem espelho frontend): `meta-media.ts` (upload de mídia — 2 fluxos confirmados ao vivo no Bloco 0).
- `window-check.ts` ganha fallback por `lead_id` opcional.
- `provider.ts` (`MetaSendParams`/`sendViaMetaOfficial`) ganha um campo `interactiveBody` pronto pra mesclar no payload de envio.

**Tech Stack:** TypeScript/Deno (backend, testável com `deno test` sem rede — I/O mockado via `fetchImpl` injetável), TypeScript/Vitest (frontend).

**Fontes de verdade usadas neste plano (nunca inventadas — todo shape de JSON abaixo é cópia literal de uma chamada real aceita pela Graph API no Bloco 0):**
- `docs/superpowers/specs/2026-09-23-meta-fase3-spikes.md` (seção "S2 / S4-livre").
- Script real usado no spike, ainda no scratchpad da sessão que rodou o teste: os payloads `f1_reply_buttons`, `f2_list`, `f3_cta_url`, `f4_carousel_cta`, `f5_carousel_qr` (todos com HTTP 200 e `wamid` reais devolvidos) — colados literalmente nas Tasks 4 e 4-testes abaixo.

## Estado atual (não reler — já mapeado, use como verdade)

- `InteractiveKind = 'reply'|'cta'|'pix'|'list'|'carousel'|'poll'|'location'|'contact'` (`_shared/interactive-types.ts:20-28`).
- `CarouselCard { body: string; footer?: string; imageUrl: string; buttons: (UrlButton|CopyButton|ReplyButton)[] }` — **sem** campo de vídeo.
- `INTERACTIVE_LIMITS` é um objeto único (`as const`), hardcoded pros limites da Evolution — sem qualquer dimensão de provider.
- `validateInteractive(msg: InteractiveMessage): ValidationIssue[]` (backend `interactive-validate.ts:108`, frontend `validate.ts:103`) — sem parâmetro de provider hoje.
- `ValidationIssue { path: string; message: string; severity: 'error'|'warning' }` está definido em `interactive-validate.ts` (não em `interactive-types.ts`).
- `buildInteractivePayload(msg, phone, bodyText, delayMs): EvoSendRequest` (`interactive-build.ts:55`) — só Evolution, 6 paths (`sendButtons`/`sendList`/`sendCarousel`/`sendPoll`/`sendLocation`/`sendContact`).
- `buildFallbackText(body, msg): string` e `interpolateInteractive(msg, lead, isGroup, now): InteractiveMessage` já são agnósticos de provider — reutilizáveis sem alteração.
- **Drift real achado no mapeamento** (não é bug de Meta, é bug pré-existente da Evolution): o case `'pix'` do backend `interactive-validate.ts` (linhas 146-153) tem uma checagem "`merchantName` obrigatório" que o espelho frontend `validate.ts` (linhas 135-144) NÃO tem — os dois lados deviam ter os mesmos casos e divergiram. Corrigido de carona na Task 5 (mesmo arquivo que já vamos editar pra adicionar o parâmetro de provider).
- `send-whatsapp/index.ts` é a ÚNICA function que consome o módulo interativo hoje; `_shared/whatsapp/provider.ts` (`sendViaMetaOfficial`) tem **zero** ocorrência da palavra "interactive".
- `whatsapp_messages` (migration 014) já tem coluna `lead_id uuid` + índice `idx_wa_messages_lead(lead_id, sent_at desc)` (sem filtro de `direction`/`instance_id`) — mais o índice dedicado da 521, `idx_whatsapp_messages_instance_phone_inbound(instance_id, phone, sent_at desc) WHERE direction='inbound'`, usado hoje por `isWithin24hWindow`.

## Fora de escopo deste bloco (registrado — não é esquecimento)

- `meta-dispatch.ts` + `recordOutbound` (roteamento `template`/`free`/`combined` entre os 3 motores, com escrita real em `whatsapp_messages`/`campaign_recipients`) — o macro plano listava isso em "Bloco 2", mas depende de schema de campanha/recipient já coberto no Bloco 1 e só faz sentido no momento em que os motores de fato passam a chamá-lo. **Decisão de escopo**: fica pro Bloco 6 (wizard+pipeline), que é quem religa os 3 motores de qualquer forma — Bloco 2b entrega só os módulos puros que o Bloco 6 vai consumir (mesmo padrão já usado pra decidir a divisão 2a/2b).
- `resolveMedia` como abstração genérica de "decide se usa link ou id" — especulativo demais agora (YAGNI); este bloco entrega só os 2 primitivos de upload de I/O confirmados ao vivo (`resumableUpload`, `uploadMediaViaPhoneEndpoint`), e quem decide QUANDO usar cada um é o Bloco 4 (template) ou Bloco 6 (envio).
- `location`/`contact` no builder da Meta seguem só a documentação oficial — **nunca testados ao vivo** (os spikes do Bloco 0 cobriram F1-F7, nenhum deles era location/contact). Marcado explicitamente no código com comentário; recomenda-se 1 spike real antes de expor esses 2 kinds na UI (Bloco 6/8).
- Nenhuma migration de banco neste bloco (o fallback por `lead_id` em `window-check.ts` reusa o índice já existente por `lead_id`, sem índice dedicado — ver Task 8).

---

## Task 1: `CarouselCard.videoUrl` — campo novo (backend + frontend)

**Arquivos:**
- Modificar: `supabase/functions/_shared/interactive-types.ts`
- Modificar: `src/shared/lib/interactive/types.ts`

- [x] **Passo 1:** Em `supabase/functions/_shared/interactive-types.ts`, achar a interface `CarouselCard` (linhas ~82-90) e adicionar o campo `videoUrl` opcional, com o mesmo comentário de proveniência que os outros campos da interface já usam:

```ts
export interface CarouselCard {
  body: string
  footer?: string
  /** Baixada pela própria Evolution — validar com isPublicHttpUrl() antes do envio (SSRF). */
  imageUrl: string
  /** Fase 3 (Bloco 2b): header de vídeo, só usado hoje pelo canal Meta
   * (Cloud API aceita header de vídeo em carrossel de template E livre;
   * Evolution não usa este campo — buildInteractivePayload ignora). */
  videoUrl?: string
  /** Cards do mesmo carrossel podem misturar tipos de botão (confirmado no probe:
   * um card com 'url', outro com 'reply', no mesmo carrossel). */
  buttons: (UrlButton | CopyButton | ReplyButton)[]
}
```

- [x] **Passo 2:** Repetir exatamente a mesma edição em `src/shared/lib/interactive/types.ts` (espelho literal).

- [x] **Passo 3:** `deno check` do backend, `pnpm build` do frontend — confirmar que a adição de um campo opcional não quebra nenhum consumidor existente (`CarouselEditor.tsx`, `interactive-build.ts`, `interactive-validate.ts` — nenhum deles lê `videoUrl`, então nenhum deveria reportar erro de tipo por causa disso).

---

## Task 2: `meta-interactive-limits.ts` — limites da mensagem livre da Meta

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/meta-interactive-limits.ts`

- [x] **Passo 1: Escrever o arquivo**

```ts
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
```

- [x] **Passo 2: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/meta-interactive-limits.ts
```

---

## Task 3: `meta-interactive-validate.ts` — validação pro canal Meta

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/meta-interactive-validate.ts`
- Teste: `supabase/functions/_shared/whatsapp/meta-interactive-validate.test.ts`

- [x] **Passo 1: Escrever o validador**

```ts
// supabase/functions/_shared/whatsapp/meta-interactive-validate.ts
//
// Validação de InteractiveMessage pro canal Meta (mensagem LIVRE, fora de
// template, dentro da janela de 24h). Reusa o MESMO InteractiveMessage/
// ValidationIssue da Evolution (../interactive-types.ts,
// ../interactive-validate.ts), mas contra limites diferentes
// (meta-interactive-limits.ts) e com regras estruturais próprias da Meta:
// kind não suportado vira erro (não warning), carrossel exige botão
// uniforme entre cards, cta livre só aceita 1 link (nunca copy_code).
//
// ValidationIssue é importado com `import type` de propósito: essa é a
// metade do ciclo que fica só em tipo (apagada na compilação), porque
// interactive-validate.ts importa desta função em tempo de EXECUÇÃO
// (ver Task 5) -- sem isso os dois arquivos formariam um ciclo real.

import type { InteractiveMessage, ReplyButton, UrlButton, CopyButton } from '../interactive-types.ts'
import type { ValidationIssue } from '../interactive-validate.ts'
import { META_INTERACTIVE_LIMITS, META_UNSUPPORTED_KINDS } from './meta-interactive-limits.ts'

function pushError(issues: ValidationIssue[], path: string, message: string): void {
  issues.push({ path, message, severity: 'error' })
}

function codePointLength(value: string): number {
  return [...value].length
}

function checkMaxChars(issues: ValidationIssue[], path: string, value: string | undefined, max: number, label: string): void {
  if (value && codePointLength(value) > max) {
    pushError(issues, path, `${label} excede ${max} caracteres (tem ${codePointLength(value)}).`)
  }
}

export function validateInteractiveForMeta(msg: InteractiveMessage): ValidationIssue[] {
  const issues: ValidationIssue[] = []

  if (META_UNSUPPORTED_KINDS.includes(msg.kind)) {
    const label = msg.kind === 'pix' ? 'PIX' : 'Enquete'
    pushError(issues, 'kind', `"${label}" não é suportado no canal WhatsApp Oficial (Meta) — disponível só na conexão via QR Code.`)
    return issues
  }

  checkMaxChars(issues, 'footer', msg.footer, META_INTERACTIVE_LIMITS.footerChars, 'Rodapé')

  switch (msg.kind) {
    case 'reply': {
      const buttons = (msg.buttons ?? []).filter((b): b is ReplyButton => b.kind === 'reply')
      const { minButtons, maxButtons, labelChars } = META_INTERACTIVE_LIMITS.reply
      if (buttons.length < minButtons || buttons.length > maxButtons) {
        pushError(issues, 'buttons', `Respostas rápidas exigem entre ${minButtons} e ${maxButtons} botões (tem ${buttons.length}).`)
      }
      buttons.forEach((b, i) => checkMaxChars(issues, `buttons[${i}].label`, b.label, labelChars, 'Texto do botão'))
      break
    }

    case 'cta': {
      const urlButtons = (msg.buttons ?? []).filter((b): b is UrlButton => b.kind === 'url')
      const copyButtons = (msg.buttons ?? []).filter((b): b is CopyButton => b.kind === 'copy')
      if (copyButtons.length > 0) {
        pushError(issues, 'buttons', 'Botão de copiar código não é suportado em mensagem livre da Meta — só em template aprovado.')
      }
      if (urlButtons.length !== META_INTERACTIVE_LIMITS.cta.maxButtons) {
        pushError(issues, 'buttons', `CTA livre da Meta exige exatamente ${META_INTERACTIVE_LIMITS.cta.maxButtons} botão de link (tem ${urlButtons.length}).`)
      }
      urlButtons.forEach((b, i) => checkMaxChars(issues, `buttons[${i}].label`, b.label, META_INTERACTIVE_LIMITS.cta.labelChars, 'Texto do botão'))
      break
    }

    case 'list': {
      const list = msg.list
      const lim = META_INTERACTIVE_LIMITS.list
      if (!list) { pushError(issues, 'list', 'Lista não configurada.'); break }
      checkMaxChars(issues, 'list.buttonText', list.buttonText, lim.buttonTextChars, 'Texto do botão')
      if (list.sections.length < lim.minSections || list.sections.length > lim.maxSections) {
        pushError(issues, 'list.sections', `Lista exige entre ${lim.minSections} e ${lim.maxSections} seções (tem ${list.sections.length}).`)
      }
      const totalRows = list.sections.reduce((sum, s) => sum + s.rows.length, 0)
      if (totalRows < lim.minRowsTotal || totalRows > lim.maxRowsTotal) {
        pushError(issues, 'list.sections', `Lista livre da Meta aceita entre ${lim.minRowsTotal} e ${lim.maxRowsTotal} linhas NO TOTAL somando todas as seções (tem ${totalRows}) — diferente do limite por seção da conexão via QR Code.`)
      }
      list.sections.forEach((section, si) => {
        section.rows.forEach((row, ri) => {
          checkMaxChars(issues, `list.sections[${si}].rows[${ri}].title`, row.title, lim.rowTitleChars, 'Título da linha')
          checkMaxChars(issues, `list.sections[${si}].rows[${ri}].description`, row.description, lim.rowDescriptionChars, 'Descrição da linha')
        })
      })
      break
    }

    case 'carousel': {
      const cards = msg.carousel?.cards ?? []
      const lim = META_INTERACTIVE_LIMITS.carousel
      if (cards.length < lim.minCards || cards.length > lim.maxCards) {
        pushError(issues, 'carousel.cards', `Carrossel livre da Meta exige entre ${lim.minCards} e ${lim.maxCards} cards (tem ${cards.length}).`)
      }
      const kinds = new Set(cards.flatMap(c => c.buttons.map(b => b.kind)))
      const unsupportedKinds = [...kinds].filter(k => k !== 'reply' && k !== 'url')
      if (unsupportedKinds.length > 0) {
        pushError(issues, 'carousel.cards', `Carrossel livre da Meta só aceita botão de resposta rápida ou de link (achado no card: ${unsupportedKinds.join(', ')}).`)
      } else if (lim.uniformButtonKind && kinds.size > 1) {
        pushError(issues, 'carousel.cards', 'Carrossel livre da Meta exige o MESMO tipo de botão em todos os cards (todos resposta rápida, ou todos link) — não é possível misturar.')
      }
      cards.forEach((card, i) => {
        const path = `carousel.cards[${i}]`
        checkMaxChars(issues, `${path}.body`, card.body, lim.cardBodyChars, 'Texto do card')
        if (!card.imageUrl && !card.videoUrl) {
          pushError(issues, `${path}.header`, 'Card precisa de imagem ou vídeo no cabeçalho.')
        }
        if (card.buttons.length === 0) {
          pushError(issues, `${path}.buttons`, 'Card de carrossel livre da Meta precisa de exatamente 1 botão.')
        } else if (card.buttons.length > lim.maxButtonsPerCard) {
          pushError(issues, `${path}.buttons`, `Máx. ${lim.maxButtonsPerCard} botão por card em carrossel livre da Meta (tem ${card.buttons.length}).`)
        }
      })
      break
    }

    case 'location': {
      const loc = msg.location
      if (!loc) { pushError(issues, 'location', 'Localização não configurada.'); break }
      if (!Number.isFinite(loc.latitude) || loc.latitude < -90 || loc.latitude > 90) {
        pushError(issues, 'location.latitude', 'Latitude precisa estar entre -90 e 90.')
      }
      if (!Number.isFinite(loc.longitude) || loc.longitude < -180 || loc.longitude > 180) {
        pushError(issues, 'location.longitude', 'Longitude precisa estar entre -180 e 180.')
      }
      break
    }

    case 'contact': {
      const contacts = msg.contact?.contacts ?? []
      if (contacts.length === 0) pushError(issues, 'contact.contacts', 'Adicione pelo menos 1 contato.')
      break
    }

    default:
      pushError(issues, 'kind', `Tipo desconhecido: "${msg.kind}".`)
  }

  return issues
}
```

- [x] **Passo 2: Testes**

```ts
// supabase/functions/_shared/whatsapp/meta-interactive-validate.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { validateInteractiveForMeta } from './meta-interactive-validate.ts'
import type { InteractiveMessage } from '../interactive-types.ts'

function issuePaths(msg: InteractiveMessage): string[] {
  return validateInteractiveForMeta(msg).map(i => i.path)
}

Deno.test('validateInteractiveForMeta - PIX é sempre rejeitado (kind não suportado pela Meta)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'X', keyType: 'cpf', key: '123' }] }
  const issues = validateInteractiveForMeta(msg)
  assertEquals(issues.length, 1)
  assertEquals(issues[0].path, 'kind')
})

Deno.test('validateInteractiveForMeta - Enquete é sempre rejeitada (kind não suportado pela Meta)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'poll', poll: { question: 'Q?', options: [{ id: '1', text: 'a' }, { id: '2', text: 'b' }], selectableCount: 1 } }
  assertEquals(issuePaths(msg), ['kind'])
})

Deno.test('validateInteractiveForMeta - reply com 3 botões (fixture real F1) é válido', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [
      { kind: 'reply', label: 'Tenho interesse', id: 'dzp1.0.interessado' },
      { kind: 'reply', label: 'Talvez depois', id: 'dzp1.1.-' },
      { kind: 'reply', label: 'Id longo', id: 'dzp1.0.' + 'x'.repeat(243) },
    ],
  }
  assertEquals(validateInteractiveForMeta(msg), [])
})

Deno.test('validateInteractiveForMeta - reply com 4 botões excede o máximo de 3 da Meta', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [
      { kind: 'reply', label: 'a', id: '1' }, { kind: 'reply', label: 'b', id: '2' },
      { kind: 'reply', label: 'c', id: '3' }, { kind: 'reply', label: 'd', id: '4' },
    ],
  }
  assertEquals(issuePaths(msg), ['buttons'])
})

Deno.test('validateInteractiveForMeta - cta com botão de copiar código é sempre rejeitado (Meta livre não suporta)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'copy', label: 'Copiar', copyCode: 'X' }] }
  const issues = validateInteractiveForMeta(msg)
  assertEquals(issues.some(i => i.message.includes('copiar código')), true)
})

Deno.test('validateInteractiveForMeta - cta com exatamente 1 botão de link (fixture real F3) é válido', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'url', label: 'Abrir site', url: 'https://dizpara.com' }] }
  assertEquals(validateInteractiveForMeta(msg), [])
})

Deno.test('validateInteractiveForMeta - cta com 2 botões de link excede o máximo de 1 da Meta (Evolution aceitaria)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'url', label: 'a', url: 'https://a.com' }, { kind: 'url', label: 'b', url: 'https://b.com' }] }
  assertEquals(issuePaths(msg), ['buttons'])
})

Deno.test('validateInteractiveForMeta - lista com 3 linhas em 2 seções (fixture real F2) é válida', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'list',
    list: {
      buttonText: 'Ver opcoes',
      sections: [
        { title: 'Planos', rows: [{ title: 'Basico', description: 'Plano de entrada', rowId: 'dzp1.0.basico' }, { title: 'Pro', rowId: 'dzp1.1.pro' }] },
        { title: 'Outros', rows: [{ title: 'Nao quero', rowId: 'dzp1.2.parar' }] },
      ],
    },
  }
  assertEquals(validateInteractiveForMeta(msg), [])
})

Deno.test('validateInteractiveForMeta - lista com 11 linhas no total excede o limite da Meta (Evolution aceitaria, por seção)', () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({ title: `Item ${i}`, rowId: `id${i}` }))
  const msg: InteractiveMessage = { v: 1, kind: 'list', list: { buttonText: 'Ver', sections: [{ title: 'Tudo', rows }] } }
  assertEquals(issuePaths(msg).includes('list.sections'), true)
})

Deno.test('validateInteractiveForMeta - carrossel com 2 cards, todos cta_url (fixture real F4) é válido', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://dizpara.com/?c=0' }] },
      { body: 'Card 2', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://dizpara.com/?c=1' }] },
    ] },
  }
  assertEquals(validateInteractiveForMeta(msg), [])
})

Deno.test('validateInteractiveForMeta - carrossel com 2 cards, todos quick_reply (fixture real F5) é válido', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'dzp1.0.quero' }] },
      { body: 'Card 2', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'dzp1.1.quero' }] },
    ] },
  }
  assertEquals(validateInteractiveForMeta(msg), [])
})

Deno.test('validateInteractiveForMeta - carrossel misturando url e reply entre cards é rejeitado (Evolution aceitaria)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: 'https://x.com/a.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] },
      { body: 'Card 2', imageUrl: 'https://x.com/b.png', buttons: [{ kind: 'reply', label: 'Quero', id: '1' }] },
    ] },
  }
  assertEquals(issuePaths(msg).includes('carousel.cards'), true)
})

Deno.test('validateInteractiveForMeta - carrossel com 2 botões no mesmo card excede o máximo de 1 da Meta', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: 'https://x.com/a.png', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }, { kind: 'url', label: 'b', url: 'https://y.com' }] },
      { body: 'Card 2', imageUrl: 'https://x.com/b.png', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
    ] },
  }
  assertEquals(issuePaths(msg).includes('carousel.cards[0].buttons'), true)
})

Deno.test('validateInteractiveForMeta - carrossel com card sem imagem nem vídeo é rejeitado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: '', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
      { body: 'Card 2', imageUrl: 'https://x.com/b.png', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
    ] },
  }
  assertEquals(issuePaths(msg).includes('carousel.cards[0].header'), true)
})

Deno.test('validateInteractiveForMeta - carrossel com card usando videoUrl (sem imageUrl) é aceito', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: '', videoUrl: 'https://x.com/v.mp4', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
      { body: 'Card 2', imageUrl: 'https://x.com/b.png', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
    ] },
  }
  assertEquals(issuePaths(msg).includes('carousel.cards[0].header'), false)
})

Deno.test('validateInteractiveForMeta - location com coordenadas válidas é aceita', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: -8.05, longitude: -34.9 } }
  assertEquals(validateInteractiveForMeta(msg), [])
})

Deno.test('validateInteractiveForMeta - location com latitude fora do intervalo é rejeitada', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: 200, longitude: 0 } }
  assertEquals(issuePaths(msg).includes('location.latitude'), true)
})

Deno.test('validateInteractiveForMeta - contact sem nenhum contato é rejeitado', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'contact', contact: { contacts: [] } }
  assertEquals(issuePaths(msg).includes('contact.contacts'), true)
})
```

- [x] **Passo 3: Rodar os testes** — esperado 18 `ok`.

---

## Task 4: `meta-interactive-build.ts` — construção do payload livre da Meta

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/meta-interactive-build.ts`
- Teste: `supabase/functions/_shared/whatsapp/meta-interactive-build.test.ts`

- [x] **Passo 1: Escrever o builder**

```ts
// supabase/functions/_shared/whatsapp/meta-interactive-build.ts
//
// Traduz o InteractiveMessage canônico (mesmo modelo usado pela Evolution,
// ../interactive-types.ts) pro payload de mensagem LIVRE (fora de janela
// de template) da Meta Cloud API. Formatos de reply/list/cta_url/carousel
// confirmados ao vivo no Bloco 0 (F1-F5,
// docs/superpowers/specs/2026-09-23-meta-fase3-spikes.md) -- location/
// contact seguem só a documentação oficial da Meta, NUNCA testados ao
// vivo (fora do escopo dos spikes F1-F7 -- ver nota no case abaixo).
//
// Diferente de buildInteractivePayload (Evolution, interactive-build.ts),
// que devolve {path, payload} porque a Evolution tem endpoints distintos
// por tipo de mensagem, a Meta usa sempre o MESMO endpoint
// (POST /{phone_number_id}/messages) -- esta função devolve só o CORPO da
// mensagem (sem messaging_product/to/recipient_type, que o chamador --
// sendViaMetaOfficial em provider.ts -- já adiciona).

import type { InteractiveMessage, ReplyButton, UrlButton, CarouselCard } from '../interactive-types.ts'

export interface MetaCarouselCardMedia {
  format: 'image' | 'video'
  id?: string
  link?: string
}

export type MetaInteractiveBody = Record<string, unknown>

function textHeaderAndFooter(msg: InteractiveMessage): Record<string, unknown> {
  const extra: Record<string, unknown> = {}
  if (msg.title) extra.header = { type: 'text', text: msg.title }
  if (msg.footer) extra.footer = { text: msg.footer }
  return extra
}

export function buildMetaInteractiveMessage(
  msg: InteractiveMessage,
  bodyText: string,
  cardMedia: (MetaCarouselCardMedia | undefined)[] = [],
): MetaInteractiveBody {
  switch (msg.kind) {
    case 'reply': {
      const buttons = (msg.buttons ?? []).filter((b): b is ReplyButton => b.kind === 'reply')
      return {
        type: 'interactive',
        interactive: {
          type: 'button',
          ...textHeaderAndFooter(msg),
          body: { text: bodyText },
          action: { buttons: buttons.map(b => ({ type: 'reply', reply: { id: b.id, title: b.label } })) },
        },
      }
    }

    case 'list': {
      const list = msg.list
      return {
        type: 'interactive',
        interactive: {
          type: 'list',
          ...textHeaderAndFooter(msg),
          body: { text: bodyText },
          action: {
            button: list?.buttonText ?? '',
            sections: (list?.sections ?? []).map(s => ({
              title: s.title,
              rows: s.rows.map(r => ({ id: r.rowId, title: r.title, ...(r.description ? { description: r.description } : {}) })),
            })),
          },
        },
      }
    }

    case 'cta': {
      const button = (msg.buttons ?? []).find((b): b is UrlButton => b.kind === 'url')
      return {
        type: 'interactive',
        interactive: {
          type: 'cta_url',
          ...textHeaderAndFooter(msg),
          body: { text: bodyText },
          action: { name: 'cta_url', parameters: { display_text: button?.label ?? '', url: button?.url ?? '' } },
        },
      }
    }

    case 'carousel': {
      const cards = msg.carousel?.cards ?? []
      // uniformButtonKind (ver meta-interactive-limits.ts): todos os cards
      // usam o MESMO tipo de botão -- validateInteractiveForMeta já
      // garante isso antes de chegar aqui, então decidir pelo primeiro
      // card com botão é seguro.
      const firstButtonKind = cards.find(c => c.buttons.length > 0)?.buttons[0]?.kind
      return {
        type: 'interactive',
        interactive: {
          type: 'carousel',
          body: { text: bodyText },
          action: { cards: cards.map((card, i) => buildCarouselCard(card, i, firstButtonKind, cardMedia[i])) },
        },
      }
    }

    case 'location': {
      const loc = msg.location
      return {
        type: 'location',
        location: {
          latitude: loc?.latitude ?? 0,
          longitude: loc?.longitude ?? 0,
          ...(loc?.name ? { name: loc.name } : {}),
          ...(loc?.address ? { address: loc.address } : {}),
        },
      }
    }

    case 'contact': {
      // Formato oficial da Meta pra `contacts[]` -- NUNCA testado ao vivo
      // (fora do escopo dos spikes F1-F7 do Bloco 0). Antes de habilitar
      // este kind na UI (Bloco 6/8), recomenda-se 1 spike real de
      // confirmação, mesmo padrão já usado pros outros 6 tipos.
      const contacts = msg.contact?.contacts ?? []
      return {
        type: 'contacts',
        contacts: contacts.map(c => ({
          name: { formatted_name: c.fullName, first_name: c.fullName.split(' ')[0] || c.fullName },
          phones: [{ phone: c.phone }],
          ...(c.organization ? { org: { company: c.organization } } : {}),
          ...(c.email ? { emails: [{ email: c.email }] } : {}),
        })),
      }
    }

    default:
      throw new Error(`buildMetaInteractiveMessage: kind "${msg.kind}" não suportado pela Meta`)
  }
}

function buildCarouselCard(
  card: CarouselCard,
  index: number,
  buttonKind: 'reply' | 'url' | 'copy' | 'pix' | undefined,
  media: MetaCarouselCardMedia | undefined,
): Record<string, unknown> {
  const format = media?.format ?? (card.videoUrl && !card.imageUrl ? 'video' : 'image')
  const header = {
    type: format,
    [format]: media?.id ? { id: media.id } : { link: media?.link ?? (format === 'video' ? card.videoUrl : card.imageUrl) },
  }

  if (buttonKind === 'reply') {
    const button = card.buttons.find((b): b is ReplyButton => b.kind === 'reply')
    return {
      card_index: index,
      type: 'button',
      header,
      body: { text: card.body },
      action: { buttons: button ? [{ type: 'quick_reply', quick_reply: { id: button.id, title: button.label } }] : [] },
    }
  }
  const button = card.buttons.find((b): b is UrlButton => b.kind === 'url')
  return {
    card_index: index,
    type: 'cta_url',
    header,
    body: { text: card.body },
    action: { name: 'cta_url', parameters: { display_text: button?.label ?? '', url: button?.url ?? '' } },
  }
}
```

- [x] **Passo 2: Testes — comparação BYTE-A-BYTE contra os payloads reais aceitos no Bloco 0**

```ts
// supabase/functions/_shared/whatsapp/meta-interactive-build.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { buildMetaInteractiveMessage } from './meta-interactive-build.ts'
import type { InteractiveMessage } from '../interactive-types.ts'

// Todas as fixtures abaixo são o campo `interactive`/`type` exatamente como
// enviado (e aceito com HTTP 200 + wamid real) no spike F1-F5 do Bloco 0
// (scratchpad/spike_sends.py, função FREE) -- só omitindo
// messaging_product/recipient_type/to, que buildMetaInteractiveMessage não
// produz (são adicionados pelo chamador, sendViaMetaOfficial).

Deno.test('buildMetaInteractiveMessage - reply produz exatamente o payload aceito no spike F1', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [
      { kind: 'reply', label: 'Tenho interesse', id: 'dzp1.0.interessado' },
      { kind: 'reply', label: 'Talvez depois', id: 'dzp1.1.-' },
      { kind: 'reply', label: 'Id longo', id: 'dzp1.0.' + 'x'.repeat(243) },
    ],
  }
  const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F1: botoes livres (3).')
  assertEquals(result, {
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: 'Spike DizPara F1: botoes livres (3).' },
      action: { buttons: [
        { type: 'reply', reply: { id: 'dzp1.0.interessado', title: 'Tenho interesse' } },
        { type: 'reply', reply: { id: 'dzp1.1.-', title: 'Talvez depois' } },
        { type: 'reply', reply: { id: 'dzp1.0.' + 'x'.repeat(243), title: 'Id longo' } },
      ] },
    },
  })
})

Deno.test('buildMetaInteractiveMessage - list produz exatamente o payload aceito no spike F2', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'list',
    list: {
      buttonText: 'Ver opcoes',
      sections: [
        { title: 'Planos', rows: [{ title: 'Basico', description: 'Plano de entrada', rowId: 'dzp1.0.basico' }, { title: 'Pro', rowId: 'dzp1.1.pro' }] },
        { title: 'Outros', rows: [{ title: 'Nao quero', rowId: 'dzp1.2.parar' }] },
      ],
    },
  }
  const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F2: lista livre.')
  assertEquals(result, {
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: 'Spike DizPara F2: lista livre.' },
      action: {
        button: 'Ver opcoes',
        sections: [
          { title: 'Planos', rows: [{ id: 'dzp1.0.basico', title: 'Basico', description: 'Plano de entrada' }, { id: 'dzp1.1.pro', title: 'Pro' }] },
          { title: 'Outros', rows: [{ id: 'dzp1.2.parar', title: 'Nao quero' }] },
        ],
      },
    },
  })
})

Deno.test('buildMetaInteractiveMessage - cta produz exatamente o payload aceito no spike F3', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'url', label: 'Abrir site', url: 'https://dizpara.com' }] }
  const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F3: botao de link livre.')
  assertEquals(result, {
    type: 'interactive',
    interactive: {
      type: 'cta_url',
      body: { text: 'Spike DizPara F3: botao de link livre.' },
      action: { name: 'cta_url', parameters: { display_text: 'Abrir site', url: 'https://dizpara.com' } },
    },
  })
})

Deno.test('buildMetaInteractiveMessage - carousel cta_url produz exatamente o payload aceito no spike F4', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1 do carrossel livre.', imageUrl: 'https://dizpara.com/og-image.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://dizpara.com/?c=0' }] },
      { body: 'Card 2 do carrossel livre.', imageUrl: 'https://dizpara.com/og-image.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://dizpara.com/?c=1' }] },
    ] },
  }
  const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F4: carrossel livre com link.')
  assertEquals(result, {
    type: 'interactive',
    interactive: {
      type: 'carousel',
      body: { text: 'Spike DizPara F4: carrossel livre com link.' },
      action: { cards: [
        { card_index: 0, type: 'cta_url', header: { type: 'image', image: { link: 'https://dizpara.com/og-image.png' } }, body: { text: 'Card 1 do carrossel livre.' }, action: { name: 'cta_url', parameters: { display_text: 'Ver', url: 'https://dizpara.com/?c=0' } } },
        { card_index: 1, type: 'cta_url', header: { type: 'image', image: { link: 'https://dizpara.com/og-image.png' } }, body: { text: 'Card 2 do carrossel livre.' }, action: { name: 'cta_url', parameters: { display_text: 'Ver', url: 'https://dizpara.com/?c=1' } } },
      ] },
    },
  })
})

Deno.test('buildMetaInteractiveMessage - carousel quick_reply produz exatamente o payload aceito no spike F5', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1 com botao.', imageUrl: 'https://dizpara.com/og-image.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'dzp1.0.quero' }] },
      { body: 'Card 2 com botao.', imageUrl: 'https://dizpara.com/og-image.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'dzp1.1.quero' }] },
    ] },
  }
  const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F5: carrossel livre com resposta rapida.')
  assertEquals(result, {
    type: 'interactive',
    interactive: {
      type: 'carousel',
      body: { text: 'Spike DizPara F5: carrossel livre com resposta rapida.' },
      action: { cards: [
        { card_index: 0, type: 'button', header: { type: 'image', image: { link: 'https://dizpara.com/og-image.png' } }, body: { text: 'Card 1 com botao.' }, action: { buttons: [{ type: 'quick_reply', quick_reply: { id: 'dzp1.0.quero', title: 'Quero' } }] } },
        { card_index: 1, type: 'button', header: { type: 'image', image: { link: 'https://dizpara.com/og-image.png' } }, body: { text: 'Card 2 com botao.' }, action: { buttons: [{ type: 'quick_reply', quick_reply: { id: 'dzp1.1.quero', title: 'Quero' } }] } },
      ] },
    },
  })
})

Deno.test('buildMetaInteractiveMessage - carousel usa media.id quando fornecido, em vez de link', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] },
      { body: 'Card 2', imageUrl: 'https://dizpara.com/y.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://y.com' }] },
    ] },
  }
  const result = buildMetaInteractiveMessage(msg, 'texto', [{ format: 'image', id: 'media123' }])
  const cards = (result.interactive as { action: { cards: { header: unknown }[] } }).action.cards
  assertEquals(cards[0].header, { type: 'image', image: { id: 'media123' } })
})

Deno.test('buildMetaInteractiveMessage - card com videoUrl (sem imageUrl) usa header de vídeo', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: '', videoUrl: 'https://dizpara.com/v.mp4', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] },
      { body: 'Card 2', imageUrl: 'https://dizpara.com/y.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://y.com' }] },
    ] },
  }
  const result = buildMetaInteractiveMessage(msg, 'texto')
  const cards = (result.interactive as { action: { cards: { header: unknown }[] } }).action.cards
  assertEquals(cards[0].header, { type: 'video', video: { link: 'https://dizpara.com/v.mp4' } })
})

Deno.test('buildMetaInteractiveMessage - title/footer viram header de texto / footer.text quando presentes', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'reply', title: 'Título', footer: 'Rodapé', buttons: [{ kind: 'reply', label: 'Ok', id: '1' }] }
  const result = buildMetaInteractiveMessage(msg, 'corpo')
  const interactive = result.interactive as Record<string, unknown>
  assertEquals(interactive.header, { type: 'text', text: 'Título' })
  assertEquals(interactive.footer, { text: 'Rodapé' })
})

Deno.test('buildMetaInteractiveMessage - location monta o formato oficial (não testado ao vivo)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: -8.05, longitude: -34.9, name: 'Recife' } }
  const result = buildMetaInteractiveMessage(msg, 'corpo')
  assertEquals(result, { type: 'location', location: { latitude: -8.05, longitude: -34.9, name: 'Recife' } })
})

Deno.test('buildMetaInteractiveMessage - contact monta o formato oficial (não testado ao vivo)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'contact', contact: { contacts: [{ fullName: 'Maria Silva', phone: '5581999999999', email: 'a@b.com' }] } }
  const result = buildMetaInteractiveMessage(msg, 'corpo')
  assertEquals(result, {
    type: 'contacts',
    contacts: [{ name: { formatted_name: 'Maria Silva', first_name: 'Maria' }, phones: [{ phone: '5581999999999' }], emails: [{ email: 'a@b.com' }] }],
  })
})

Deno.test('buildMetaInteractiveMessage - kind não suportado (pix) lança erro explícito', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [] }
  let threw = false
  try { buildMetaInteractiveMessage(msg, 'x') } catch { threw = true }
  assertEquals(threw, true)
})
```

- [x] **Passo 3: Rodar os testes** — esperado 11 `ok`. Os 5 primeiros são a prova de equivalência byte-a-byte com o que a Graph API já aceitou de verdade.

---

## Task 5: `validateInteractive` ganha parâmetro de provider + corrige drift do PIX (backend + frontend)

**Arquivos:**
- Modificar: `supabase/functions/_shared/interactive-validate.ts`
- Modificar: `supabase/functions/_shared/interactive-validate.test.ts` (arquivo já existe — ler antes de editar pra não duplicar describe/imports)
- Modificar: `src/shared/lib/interactive/validate.ts`
- Modificar: `src/shared/lib/interactive/__tests__/validate.test.ts`

- [x] **Passo 1:** Em `supabase/functions/_shared/interactive-validate.ts`, adicionar o import e trocar a assinatura de `validateInteractive`:

```ts
// Adicionar ao topo, junto dos outros imports:
import { validateInteractiveForMeta } from './whatsapp/meta-interactive-validate.ts'

// Trocar a assinatura (linha 108) de:
// export function validateInteractive(msg: InteractiveMessage): ValidationIssue[] {
// para:
export function validateInteractive(msg: InteractiveMessage, opts?: { provider?: 'evolution' | 'meta_official' }): ValidationIssue[] {
  // Fase 3 (Bloco 2b): despacha pro validador da Meta quando o provider é
  // meta_official -- comportamento por default (sem opts, ou
  // provider='evolution') é 100% idêntico ao que já existia antes desta
  // mudança, verificado pela suíte de testes original sem alteração.
  if (opts?.provider === 'meta_official') {
    return validateInteractiveForMeta(msg)
  }

  const issues: ValidationIssue[] = []
  // ... resto do corpo EXATAMENTE como está hoje (linhas 109-291), sem
  // nenhuma outra mudança
```

- [x] **Passo 2:** No mesmo arquivo, corrigir o drift real achado no mapeamento: NÃO É NECESSÁRIO mudar nada aqui — o backend já tem o check de `merchantName` obrigatório (linhas 146-153, caso `pix`). A correção do drift é só no frontend (Passo 4 abaixo).

- [x] **Passo 3:** Rodar a suíte de testes EXISTENTE de `interactive-validate.test.ts` sem nenhuma alteração nela — confirma que a mudança de assinatura não quebrou nenhum caso antigo:
```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/interactive-validate.test.ts
```
Esperado: mesma contagem de testes `ok` que antes desta task (nenhuma regressão).

- [x] **Passo 4:** Em `src/shared/lib/interactive/validate.ts`, fazer a MESMA mudança de assinatura, importando `validateInteractiveForMeta` de `./meta` (arquivo criado na Task 6 abaixo). **Ordem de execução**: fazer esta Task 5 DEPOIS da Task 6 (a Task 6 cria `src/shared/lib/interactive/meta.ts`, que este passo importa) — reordenar a execução se estiver seguindo o plano com um executor estritamente sequencial: implemente a Task 6 primeiro, depois volte pra terminar esta Task 5's Passo 4 em diante.

Import a adicionar no topo de `validate.ts`:
```ts
import { validateInteractiveForMeta } from './meta'
```
Mesma troca de assinatura do Passo 1 (adaptando o nome do arquivo de import).

**Correção do drift real do PIX** — no case `'pix'` de `src/shared/lib/interactive/validate.ts` (linhas ~135-144 hoje, só com `checkMaxChars` pro `merchantName`), adicionar a checagem de obrigatoriedade que o backend já tem, deixando os dois lados idênticos:
```ts
// Adicionar dentro do case 'pix', no loop que já existe sobre os botões PIX (mesma estrutura do backend, interactive-validate.ts:146-153):
buttons.forEach((b, i) => {
  if (b.kind === 'pix') {
    if (!b.merchantName || b.merchantName.trim().length === 0) {
      pushError(issues, `buttons[${i}].merchantName`, 'Nome do favorecido é obrigatório.')
    }
    checkMaxChars(issues, `buttons[${i}].merchantName`, b.merchantName, INTERACTIVE_LIMITS.pix.merchantNameChars, 'Nome do favorecido')
  }
})
```
(Ler o arquivo real primeiro pra confirmar o nome exato das funções auxiliares locais — `pushError`/`checkMaxChars` — antes de colar; devem ter os mesmos nomes do backend por ser espelho, mas confirmar.)

- [x] **Passo 5:** Adicionar ao arquivo de teste do frontend (`src/shared/lib/interactive/__tests__/validate.test.ts`, ler primeiro pra usar a sintaxe exata de import/describe já usada) um caso novo cobrindo o drift corrigido:
```ts
it('rejeita PIX sem nome do favorecido (paridade com o backend)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: '', keyType: 'cpf', key: '123' }] }
  const issues = validateInteractive(msg)
  expect(issues.some(i => i.path === 'buttons[0].merchantName' && i.message.includes('obrigatório'))).toBe(true)
})
```

- [x] **Passo 6:** `pnpm vitest run src/shared/lib/interactive` — confirmar que TODOS os testes existentes + o novo passam, zero regressão.

---

## Task 6: `meta-interactive-providers.ts` (backend) + `src/shared/lib/interactive/{meta,providers}.ts` (frontend)

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/meta-interactive-providers.ts`
- Teste: `supabase/functions/_shared/whatsapp/meta-interactive-providers.test.ts`
- Criar: `src/shared/lib/interactive/meta.ts` (espelho combinado de `meta-interactive-limits.ts` + `meta-interactive-validate.ts` + `meta-interactive-build.ts` — um arquivo só no frontend, já que nenhum consumidor frontend precisa importar as 3 peças separadamente)
- Criar: `src/shared/lib/interactive/providers.ts`
- Criar: `src/shared/lib/interactive/__tests__/{meta,providers}.test.ts`

- [x] **Passo 1: Escrever o módulo de providers (backend)**

```ts
// supabase/functions/_shared/whatsapp/meta-interactive-providers.ts
//
// Abstração fina sobre "qual provider suporta qual kind de interativa" --
// usada por composers/wizards (Bloco 6/8) pra saber o que mostrar/permitir
// sem espalhar `if (provider === 'meta_official')` pela UI toda.

import type { InteractiveKind, InteractiveMessage } from '../interactive-types.ts'
import { META_UNSUPPORTED_KINDS } from './meta-interactive-limits.ts'

export type WhatsAppProvider = 'evolution' | 'meta_official'

const ALL_KINDS: InteractiveKind[] = ['reply', 'cta', 'pix', 'list', 'carousel', 'poll', 'location', 'contact']

export const INTERACTIVE_KINDS_BY_PROVIDER: Record<WhatsAppProvider, InteractiveKind[]> = {
  evolution: ALL_KINDS,
  meta_official: ALL_KINDS.filter(k => !META_UNSUPPORTED_KINDS.includes(k)),
}

export interface CoerceResult {
  message: InteractiveMessage | null
  warning?: string
}

// Nunca deixa uma interativa incompatível "sumir calada" -- se o kind não é
// suportado pelo provider alvo, devolve null + um aviso explícito (quem
// chama decide o que fazer: stash, toast, remover do form).
export function coerceForProvider(msg: InteractiveMessage | null, provider: WhatsAppProvider): CoerceResult {
  if (!msg) return { message: null }
  if (INTERACTIVE_KINDS_BY_PROVIDER[provider].includes(msg.kind)) {
    return { message: msg }
  }
  return {
    message: null,
    warning: `O tipo de mensagem interativa "${msg.kind}" não é suportado pelo canal ${provider === 'meta_official' ? 'WhatsApp Oficial (Meta)' : 'WhatsApp via QR Code'} — foi removido ao trocar de conexão.`,
  }
}
```

- [x] **Passo 2: Testes**

```ts
// supabase/functions/_shared/whatsapp/meta-interactive-providers.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { INTERACTIVE_KINDS_BY_PROVIDER, coerceForProvider } from './meta-interactive-providers.ts'
import type { InteractiveMessage } from '../interactive-types.ts'

Deno.test('INTERACTIVE_KINDS_BY_PROVIDER - evolution tem os 8 kinds, meta_official tem 6 (sem pix/poll)', () => {
  assertEquals(INTERACTIVE_KINDS_BY_PROVIDER.evolution.length, 8)
  assertEquals(INTERACTIVE_KINDS_BY_PROVIDER.meta_official.length, 6)
  assertEquals(INTERACTIVE_KINDS_BY_PROVIDER.meta_official.includes('pix'), false)
  assertEquals(INTERACTIVE_KINDS_BY_PROVIDER.meta_official.includes('poll'), false)
  assertEquals(INTERACTIVE_KINDS_BY_PROVIDER.meta_official.includes('carousel'), true)
})

Deno.test('coerceForProvider - kind compatível passa direto, sem aviso', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'reply', buttons: [{ kind: 'reply', label: 'Ok', id: '1' }] }
  const result = coerceForProvider(msg, 'meta_official')
  assertEquals(result.message, msg)
  assertEquals(result.warning, undefined)
})

Deno.test('coerceForProvider - kind incompatível (pix) vira null + aviso explícito, nunca some calado', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'X', keyType: 'cpf', key: '1' }] }
  const result = coerceForProvider(msg, 'meta_official')
  assertEquals(result.message, null)
  assertEquals(typeof result.warning, 'string')
  assertEquals(result.warning!.includes('pix'), true)
})

Deno.test('coerceForProvider - null de entrada devolve null sem aviso', () => {
  assertEquals(coerceForProvider(null, 'meta_official'), { message: null })
})

Deno.test('coerceForProvider - evolution aceita qualquer kind, inclusive pix/poll', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'poll', poll: { question: 'Q', options: [{ id: '1', text: 'a' }, { id: '2', text: 'b' }], selectableCount: 1 } }
  assertEquals(coerceForProvider(msg, 'evolution').message, msg)
})
```

- [x] **Passo 3: Rodar os testes** — esperado 5 `ok`.

- [x] **Passo 4: Espelho frontend `meta.ts`** — arquivo único combinando as 3 peças backend (`meta-interactive-limits.ts` + `meta-interactive-validate.ts` + `meta-interactive-build.ts`), com os imports ajustados pra `./types` em vez de `../interactive-types.ts`. Exporta: `META_INTERACTIVE_LIMITS`, `META_UNSUPPORTED_KINDS`, `validateInteractiveForMeta`, `buildMetaInteractiveMessage`, `MetaCarouselCardMedia`, `MetaInteractiveBody`.

- [x] **Passo 5: Espelho frontend `providers.ts`** — mesma lógica de `meta-interactive-providers.ts`, importando `META_UNSUPPORTED_KINDS` de `./meta` (o arquivo combinado do Passo 4) em vez de um módulo de limits separado. Adicionalmente, usar `INTERACTIVE_KINDS` de `./kinds` (já existe no frontend) pra gerar o aviso do `coerceForProvider` com o `label` amigável em vez do `kind` cru:
```ts
import { INTERACTIVE_KINDS } from './kinds'
// dentro de coerceForProvider, ao montar o warning:
const label = INTERACTIVE_KINDS[msg.kind]?.label ?? msg.kind
```

- [x] **Passo 6:** Portar os 2 arquivos de teste (`meta.test.ts`, `providers.test.ts`) pra Vitest em `src/shared/lib/interactive/__tests__/`, seguindo a sintaxe já usada em `validate.test.ts` do mesmo diretório (ler antes de escrever).

- [x] **Passo 7:** `pnpm build` + `pnpm vitest run src/shared/lib/interactive` — confirmar 0 erro novo e todos os testes (existentes + novos) passando.

- [x] **Passo 8: Commit** (Tasks 1-6 juntas — módulo puro completo)
```bash
git add supabase/functions/_shared/interactive-types.ts supabase/functions/_shared/interactive-validate.ts supabase/functions/_shared/interactive-validate.test.ts supabase/functions/_shared/whatsapp/meta-interactive-limits.ts supabase/functions/_shared/whatsapp/meta-interactive-validate.ts supabase/functions/_shared/whatsapp/meta-interactive-validate.test.ts supabase/functions/_shared/whatsapp/meta-interactive-build.ts supabase/functions/_shared/whatsapp/meta-interactive-build.test.ts supabase/functions/_shared/whatsapp/meta-interactive-providers.ts supabase/functions/_shared/whatsapp/meta-interactive-providers.test.ts src/shared/lib/interactive/
git commit -m "feat(whatsapp-oficial): modulo puro de interativa livre para o canal Meta (validate/build/providers) + corrige drift do PIX entre frontend e backend"
```

---

## Task 7: `meta-media.ts` — helpers de I/O de upload (só backend)

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/meta-media.ts`
- Teste: `supabase/functions/_shared/whatsapp/meta-media.test.ts`

- [x] **Passo 1: Escrever o módulo**

```ts
// supabase/functions/_shared/whatsapp/meta-media.ts
//
// Helpers de I/O pra upload de mídia na Graph API -- dois fluxos DISTINTOS
// confirmados ao vivo no Bloco 0 (docs/superpowers/specs/2026-09-23-meta-
// fase3-spikes.md):
//
// 1. resumableUpload: Resumable Upload API (/{APP_ID}/uploads ->
//    /upload:{id}) -- única forma de gerar o `header_handle` exigido na
//    CRIAÇÃO/EDIÇÃO de um template com header de mídia (S1). Usado pelo
//    Bloco 4 (estúdio de templates).
// 2. uploadMediaViaPhoneEndpoint: upload direto (/{phone_number_id}/media)
//    -- gera um media_id reutilizável por 30 dias, usado no ENVIO (de
//    template ou de mensagem livre) quando se prefere `id` em vez de
//    `link` (T2/F7 do Bloco 0). Usado pelo Bloco 6 (pipeline de envio).
//
// `fetchImpl` é injetável (mesmo padrão de whatsapp-deliver.ts) pra
// permitir teste sem rede real.

const GRAPH_BASE = 'https://graph.facebook.com/v21.0'

export interface MetaUploadResult {
  ok: boolean
  handle?: string // "h" devolvido pelo Resumable Upload -- vira example.header_handle
  mediaId?: string // "id" devolvido pelo /media -- vira image.id / video.id no envio
  rawError?: string
}

export async function resumableUpload(
  appId: string,
  accessToken: string,
  file: Uint8Array,
  fileName: string,
  fileType: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MetaUploadResult> {
  const startRes = await fetchImpl(
    `${GRAPH_BASE}/${appId}/uploads?file_name=${encodeURIComponent(fileName)}&file_length=${file.byteLength}&file_type=${encodeURIComponent(fileType)}`,
    { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` } },
  )
  if (!startRes.ok) {
    return { ok: false, rawError: await startRes.text() }
  }
  const startBody = await startRes.json() as { id?: string }
  if (!startBody.id) {
    return { ok: false, rawError: 'Resposta do início de upload sem id de sessão' }
  }

  const uploadRes = await fetchImpl(`${GRAPH_BASE}/${startBody.id}`, {
    method: 'POST',
    headers: { Authorization: `OAuth ${accessToken}`, file_offset: '0' },
    body: file,
  })
  if (!uploadRes.ok) {
    return { ok: false, rawError: await uploadRes.text() }
  }
  const uploadBody = await uploadRes.json() as { h?: string }
  if (!uploadBody.h) {
    return { ok: false, rawError: 'Resposta do upload sem handle (h)' }
  }
  return { ok: true, handle: uploadBody.h }
}

export async function uploadMediaViaPhoneEndpoint(
  phoneNumberId: string,
  accessToken: string,
  file: Uint8Array,
  mimeType: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MetaUploadResult> {
  const form = new FormData()
  form.append('messaging_product', 'whatsapp')
  form.append('type', mimeType)
  form.append('file', new Blob([file], { type: mimeType }))

  const res = await fetchImpl(`${GRAPH_BASE}/${phoneNumberId}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
  })
  if (!res.ok) {
    return { ok: false, rawError: await res.text() }
  }
  const body = await res.json() as { id?: string }
  if (!body.id) {
    return { ok: false, rawError: 'Resposta do upload de mídia sem id' }
  }
  return { ok: true, mediaId: body.id }
}
```

- [x] **Passo 2: Testes com `fetchImpl` mockado**

```ts
// supabase/functions/_shared/whatsapp/meta-media.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { resumableUpload, uploadMediaViaPhoneEndpoint } from './meta-media.ts'

function fakeFetch(responses: { ok: boolean; body: unknown }[]): typeof fetch {
  let call = 0
  // deno-lint-ignore no-explicit-any
  return (async (..._args: any[]) => {
    const r = responses[call++]
    return {
      ok: r.ok,
      json: async () => r.body,
      text: async () => JSON.stringify(r.body),
      // deno-lint-ignore no-explicit-any
    } as any
  }) as typeof fetch
}

Deno.test('resumableUpload - fluxo de 2 passos com sucesso devolve o handle', async () => {
  const fetchImpl = fakeFetch([
    { ok: true, body: { id: 'upload:abc123' } },
    { ok: true, body: { h: '4:xyz:handle' } },
  ])
  const result = await resumableUpload('app1', 'token1', new Uint8Array([1, 2, 3]), 'img.png', 'image/png', fetchImpl)
  assertEquals(result, { ok: true, handle: '4:xyz:handle' })
})

Deno.test('resumableUpload - falha no passo 1 (início de sessão) propaga o erro sem tentar o passo 2', async () => {
  const fetchImpl = fakeFetch([{ ok: false, body: { error: 'boom' } }])
  const result = await resumableUpload('app1', 'token1', new Uint8Array([1]), 'x.png', 'image/png', fetchImpl)
  assertEquals(result.ok, false)
  assertEquals(typeof result.rawError, 'string')
})

Deno.test('resumableUpload - passo 1 sem id de sessão é tratado como falha', async () => {
  const fetchImpl = fakeFetch([{ ok: true, body: {} }])
  const result = await resumableUpload('app1', 'token1', new Uint8Array([1]), 'x.png', 'image/png', fetchImpl)
  assertEquals(result.ok, false)
})

Deno.test('resumableUpload - passo 2 sem handle (h) é tratado como falha', async () => {
  const fetchImpl = fakeFetch([{ ok: true, body: { id: 'upload:abc' } }, { ok: true, body: {} }])
  const result = await resumableUpload('app1', 'token1', new Uint8Array([1]), 'x.png', 'image/png', fetchImpl)
  assertEquals(result.ok, false)
})

Deno.test('uploadMediaViaPhoneEndpoint - sucesso devolve o media id', async () => {
  const fetchImpl = fakeFetch([{ ok: true, body: { id: 'media123' } }])
  const result = await uploadMediaViaPhoneEndpoint('phone1', 'token1', new Uint8Array([1, 2]), 'image/png', fetchImpl)
  assertEquals(result, { ok: true, mediaId: 'media123' })
})

Deno.test('uploadMediaViaPhoneEndpoint - falha de rede/API propaga o erro', async () => {
  const fetchImpl = fakeFetch([{ ok: false, body: { error: 'boom' } }])
  const result = await uploadMediaViaPhoneEndpoint('phone1', 'token1', new Uint8Array([1]), 'image/png', fetchImpl)
  assertEquals(result.ok, false)
})
```

- [x] **Passo 3: Rodar os testes** — esperado 6 `ok`.

- [x] **Passo 4: `deno check`**

- [x] **Passo 5: Commit**
```bash
git add supabase/functions/_shared/whatsapp/meta-media.ts supabase/functions/_shared/whatsapp/meta-media.test.ts
git commit -m "feat(whatsapp-oficial): helpers de upload de midia para a Graph API (resumable upload + upload por telefone)"
```

---

## Task 8: `window-check.ts` — fallback por `lead_id`

**Arquivos:**
- Modificar: `supabase/functions/_shared/whatsapp/window-check.ts`
- Teste: `supabase/functions/_shared/whatsapp/window-check.test.ts` (criar — arquivo não existia antes)

**Contexto de schema já confirmado** (não precisa reconferir): `whatsapp_messages` (migration 014) já tem `lead_id uuid` + índice `idx_wa_messages_lead(lead_id, sent_at desc)` (sem filtro de `direction`/`instance_id`). Não vamos criar índice novo nesta task — o fallback por `lead_id` só roda quando a busca primária por telefone (que usa o índice dedicado da 521) não encontra nada, caminho raro, sobre poucas linhas por lead.

- [x] **Passo 1:** Reescrever `isWithin24hWindow` pra aceitar um `leadId` opcional como 4º parâmetro:

```ts
// supabase/functions/_shared/whatsapp/window-check.ts
//
// Janela de 24h da Meta Cloud API (Customer Service Window): mensagem de
// texto/interativa livre só pode ser enviada dentro de 24h da ÚLTIMA
// mensagem que o LEAD mandou pra empresa. Fora da janela, só template
// passa -- texto livre fora da janela é rejeitado pela Meta com o erro
// 131047 (já mapeado como 'outside_24h_window' em
// _shared/whatsapp/meta-errors.ts). Esta checagem roda ANTES do envio
// (proativa) pra nunca desperdiçar uma chamada de rede que a Meta
// rejeitaria de qualquer forma -- índice dedicado criado na migration 521
// (idx_whatsapp_messages_instance_phone_inbound).
//
// Fase 3 (Bloco 2b): `leadId` opcional -- fallback quando a busca por
// telefone não acha nada (formatação de telefone pode divergir entre o
// registro do lead e o que chegou de fato no webhook). Só roda no caminho
// raro em que a busca primária (indexada) já retornou vazio -- sem índice
// dedicado novo, reusa idx_wa_messages_lead(lead_id, sent_at desc) já
// existente (migration 014) e filtra instance_id/direction em memória
// sobre poucas linhas por lead.

const WINDOW_HOURS = 24

// deno-lint-ignore no-explicit-any
async function lastInboundAt(supabase: any, filter: { instanceId: string; phone?: string; leadId?: string }): Promise<string | null | undefined> {
  let query = supabase
    .from('whatsapp_messages')
    .select('sent_at')
    .eq('instance_id', filter.instanceId)
    .eq('direction', 'inbound')
  query = filter.leadId ? query.eq('lead_id', filter.leadId) : query.eq('phone', filter.phone)
  const { data, error } = await query.order('sent_at', { ascending: false }).limit(1).maybeSingle()
  if (error) {
    console.error('[window-check] falha ao consultar última mensagem inbound (fail-open):', error.message)
    return undefined // undefined = erro (fail-open); null = sem linha; string = achou
  }
  return data?.sent_at ?? null
}

// deno-lint-ignore no-explicit-any
export async function isWithin24hWindow(supabase: any, instanceId: string, phone: string, leadId?: string): Promise<boolean> {
  const byPhone = await lastInboundAt(supabase, { instanceId, phone })
  if (byPhone === undefined) return true // fail-open em erro de query (mesma filosofia de sempre)
  if (byPhone) return isRecentEnough(byPhone)

  if (leadId) {
    const byLead = await lastInboundAt(supabase, { instanceId, leadId })
    if (byLead === undefined) return true
    if (byLead) return isRecentEnough(byLead)
  }

  return false
}

function isRecentEnough(sentAt: string): boolean {
  const lastInboundMs = new Date(sentAt).getTime()
  const cutoffMs = Date.now() - WINDOW_HOURS * 60 * 60 * 1000
  return lastInboundMs >= cutoffMs
}
```

- [x] **Passo 2:** Escrever `window-check.test.ts` (arquivo não existia antes desta task — o módulo nunca tinha teste próprio):

```ts
// supabase/functions/_shared/whatsapp/window-check.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { isWithin24hWindow } from './window-check.ts'

const NOW = Date.now()
const RECENT = new Date(NOW - 2 * 60 * 60 * 1000).toISOString() // 2h atrás
const OLD = new Date(NOW - 30 * 60 * 60 * 1000).toISOString() // 30h atrás

function fakeSupabase(byPhoneResult: { data: unknown; error: unknown } | 'no-call', byLeadResult?: { data: unknown; error: unknown }) {
  return {
    from: () => ({
      select: () => ({
        eq: (col: string, val: string) => {
          const filters: Record<string, string> = { [col]: val }
          const chain = {
            eq: (c2: string, v2: string) => { filters[c2] = v2; return chain },
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => {
              if (filters.lead_id) {
                if (byLeadResult) return byLeadResult
                throw new Error('não deveria consultar por lead_id nesta chamada')
              }
              if (byPhoneResult === 'no-call') throw new Error('não deveria consultar por phone nesta chamada')
              return byPhoneResult
            },
          }
          return chain
        },
      }),
    }),
  }
}

Deno.test('isWithin24hWindow - mensagem inbound recente por telefone -> dentro da janela', async () => {
  const supabase = fakeSupabase({ data: { sent_at: RECENT }, error: null })
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999'), true)
})

Deno.test('isWithin24hWindow - mensagem inbound antiga por telefone -> fora da janela', async () => {
  const supabase = fakeSupabase({ data: { sent_at: OLD }, error: null })
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999'), false)
})

Deno.test('isWithin24hWindow - sem nenhuma mensagem e sem leadId -> fora da janela', async () => {
  const supabase = fakeSupabase({ data: null, error: null })
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999'), false)
})

Deno.test('isWithin24hWindow - erro na consulta por telefone -> fail-open (true)', async () => {
  const supabase = fakeSupabase({ data: null, error: { message: 'boom' } })
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999'), true)
})

Deno.test('isWithin24hWindow - busca por telefone vazia, fallback por leadId encontra recente -> dentro da janela', async () => {
  const supabase = fakeSupabase({ data: null, error: null }, { data: { sent_at: RECENT }, error: null })
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999', 'lead-1'), true)
})

Deno.test('isWithin24hWindow - busca por telefone vazia, fallback por leadId também vazio -> fora da janela', async () => {
  const supabase = fakeSupabase({ data: null, error: null }, { data: null, error: null })
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999', 'lead-1'), false)
})

Deno.test('isWithin24hWindow - achou por telefone -> NUNCA consulta por leadId (caminho rápido preservado)', async () => {
  const supabase = fakeSupabase({ data: { sent_at: RECENT }, error: null }) // sem byLeadResult -- lança se for chamado
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999', 'lead-1'), true)
})

Deno.test('isWithin24hWindow - sem leadId fornecido, busca por telefone vazia -> nunca tenta fallback', async () => {
  const supabase = fakeSupabase({ data: null, error: null }) // sem byLeadResult -- lança se tentar consultar por lead_id
  assertEquals(await isWithin24hWindow(supabase, 'inst1', '5581999999999'), false)
})
```

- [x] **Passo 3: Rodar os testes** — esperado 8 `ok`.

- [x] **Passo 4:** Grep por `isWithin24hWindow(` em `supabase/functions/` — confirmar que os 2 call sites existentes em `send-whatsapp/index.ts` (linhas ~1709 e ~2693) continuam compilando sem alteração (chamada com 3 argumentos continua válida, `leadId` é opcional) — **não precisa editar esses call sites nesta task**, isso é trabalho do Bloco 6 (que vai passar o `leadId` real do recipient).

- [x] **Passo 5: `deno check` do arquivo + de `send-whatsapp/index.ts`** (confirmar que o call site existente ainda compila):
```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/window-check.ts supabase/functions/send-whatsapp/index.ts
```

- [x] **Passo 6: Commit**
```bash
git add supabase/functions/_shared/whatsapp/window-check.ts supabase/functions/_shared/whatsapp/window-check.test.ts
git commit -m "feat(whatsapp-oficial): window-check aceita fallback por lead_id quando busca por telefone nao acha nada"
```

---

## Task 9: `provider.ts` — `MetaSendParams.interactiveBody`

**Arquivos:**
- Modificar: `supabase/functions/_shared/whatsapp/provider.ts`
- Modificar: `supabase/functions/_shared/whatsapp/provider.test.ts` (arquivo já existe — ler antes de editar)

- [x] **Passo 1:** Em `provider.ts`, adicionar o campo novo à interface `MetaSendParams` (logo abaixo de `template?: MetaTemplateParams`):

```ts
export interface MetaSendParams {
  instanceId: string
  phoneNumberId: string
  to: string
  text?: string
  mediaUrl?: string
  mediaType?: 'image' | 'video' | 'document' | 'audio'
  template?: MetaTemplateParams
  // Fase 3 (Bloco 2b): corpo pronto de buildMetaInteractiveMessage
  // (meta-interactive-build.ts) -- mesclado direto no payload de envio,
  // tem prioridade sobre template/mediaUrl/text quando presente (o
  // chamador nunca deve preencher mais de um desses ao mesmo tempo).
  interactiveBody?: Record<string, unknown>
}
```

- [x] **Passo 2:** Na função `sendViaMetaOfficial`, adicionar o branch de `interactiveBody` ANTES do branch de `template` (mesma função, sem duplicar a montagem de `body`/chamada de rede que já existe):

```ts
// Trocar o bloco:
//   const body: Record<string, unknown> = { messaging_product: 'whatsapp', to: params.to }
//   if (params.template) { ... } else if (params.mediaUrl && params.mediaType) { ... } else { ... }
// para:
const body: Record<string, unknown> = { messaging_product: 'whatsapp', to: params.to }
if (params.interactiveBody) {
  Object.assign(body, params.interactiveBody)
} else if (params.template) {
  // ... corpo EXATAMENTE como está hoje, sem alteração
} else if (params.mediaUrl && params.mediaType) {
  // ... corpo EXATAMENTE como está hoje, sem alteração
} else {
  // ... corpo EXATAMENTE como está hoje, sem alteração
}
```

- [x] **Passo 3:** Adicionar um teste novo em `provider.test.ts` (ler o arquivo primeiro pra usar o mesmo padrão de mock de `supabase.rpc`/`fetch` já usado nos testes existentes):
```ts
Deno.test('sendViaMetaOfficial - interactiveBody é mesclado direto no payload, ignorando text/template/mediaUrl', async () => {
  // usar o mesmo helper de mock de supabase/fetch já existente no arquivo
  // (ver os outros testes de sendViaMetaOfficial pra copiar o padrão exato)
  // e verificar que o body enviado pro metaGraphPost contém
  // messaging_product, to, e os campos de params.interactiveBody
  // espalhados na raiz -- sem `type: 'text'`/`template` sobrando.
})
```
(O implementador deve olhar os testes existentes de `sendViaMetaOfficial` no mesmo arquivo pra replicar o padrão exato de mock — não inventar uma estrutura de mock nova quando já existe uma.)

- [x] **Passo 4: Rodar TODA a suíte do módulo (regressão completa)**
```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/
```
Esperado: 0 erros de tipo; nenhum teste pré-existente quebrado; todos os novos passando.

- [x] **Passo 5: Commit**
```bash
git add supabase/functions/_shared/whatsapp/provider.ts supabase/functions/_shared/whatsapp/provider.test.ts
git commit -m "feat(whatsapp-oficial): MetaSendParams aceita interactiveBody pronto (mensagem interativa livre)"
```

---

## Task 10: Verificação final do Bloco 2b + atualização do plano macro

- [x] **Passo 1: Regressão completa**
```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/
pnpm build
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/
pnpm vitest run src/shared/lib/interactive
```
Esperado: 0 erro de tipo novo; `pnpm build` limpo; suíte deno crescendo em ~48 testes novos (18+11+5+6+8+~alguns de provider.test.ts) sem nenhuma regressão nos ~497 já existentes; vitest do frontend com os testes de `meta.ts`/`providers.ts`/o caso novo de `validate.test.ts` passando.

- [x] **Passo 2:** Marcar todas as checkboxes deste plano como `[x]`.

- [x] **Passo 3:** Editar `~/.claude/plans/eventual-toasting-diffie.md` — na seção "### Bloco 2 — Módulos compartilhados puros (L)", logo abaixo da linha já adicionada do Bloco 2a, adicionar: "✅ Bloco 2b (interativa livre no canal Meta) CONCLUÍDO 2026-09-25 — ver `docs/superpowers/plans/2026-09-25-whatsapp-oficial-fase3-bloco2b-meta-interactive.md`. `meta-dispatch.ts`/`recordOutbound` foram REALOCADOS pro Bloco 6 (decisão de escopo registrada no próprio plano do 2b) — Bloco 2 está encerrado, os módulos puros que faltavam (template + interativa) estão prontos." Não mexer em mais nada do arquivo.

- [x] **Passo 4:** Commit final:
```bash
git add docs/superpowers/plans/2026-09-25-whatsapp-oficial-fase3-bloco2b-meta-interactive.md
git commit -m "docs(whatsapp-oficial): marca Bloco 2b como concluido no plano"
```

- [x] **Passo 5:** Nenhum deploy de Edge Function nem frontend neste bloco — mesma justificativa do Bloco 2a: estes módulos não têm consumidor real (`send-whatsapp/index.ts` continua sem usá-los) até o Bloco 6 religar os 3 motores. Confirmar isso explicitamente no relatório final, não é esquecimento.
