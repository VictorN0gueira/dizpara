# Aviso de 30 dias e data de vigência dos Termos/Política — Plano de Implementação

> **Para quem executa:** SUB-SKILL OBRIGATÓRIA: `superpowers:subagent-driven-development` (recomendado) ou `superpowers:executing-plans`. Os passos usam checkbox (`- [ ]`).

**Objetivo:** fazer o produto cumprir a seção 10 da Política (aviso por e-mail com 30 dias para mudança relevante, bloqueio só na data de vigência), com prova do aviso, **sem mudar o comportamento atual até alguém ligar a mecânica**.

**Arquitetura:** `TERMS_RELEASE` (versão, tipo, data de publicação e de vigência) alimenta uma função pura `termsGateState` → `ok | notice | blocking`. O `TermsGate` ganha o modo `optional` e um banner não bloqueante aparece no estado `notice`. Uma Edge Function interna (`send-terms-notice`) envia o e-mail uma vez por pessoa e versão (reserva antes de enviar) e grava a prova em `terms_notices`.

**Stack:** React 18 + Vite + Vitest (frontend); Deno + Supabase Edge Functions + Postgres (backend); nodemailer via `send-transactional-email` existente.

**Spec:** `docs/superpowers/specs/2026-10-07-aviso-vigencia-termos-design.md`

## Decisões e diferenças em relação ao spec (rulings deste plano)

| # | Decisão | Por quê / custo se errada |
|---|---|---|
| R1 | **A versão atual (`2026-10d`) entra como `informativa`** (vigência = publicação). Nada muda para ninguém no deploy. Aplicar o aviso de 30 dias à `10d` é um passo **separado**, só com ordem expressa do dono e texto do e-mail aprovado por advogado humano. | Evita mexer, sem ordem, na conta de cliente pagante. Custo: a regularização retroativa não sai neste plano. |
| R2 | Retenção da prova: enquanto a conta existir (`ON DELETE CASCADE` em `profiles`). | Sem nova base legal. Custo: a prova some junto com a conta excluída. |
| R3 | Destinatários: todo usuário com perfil e `terms_version` não nula. | É o que "avisamos você por e-mail" sugere. |
| R4 | **`terms_notices.status` ganha `'sending'`** (reserva antes de enviar), com índice único parcial em `('sending','sent')`. Reserva presa por mais de 10 min é liberada. | Duas chamadas simultâneas nunca mandam 2 e-mails à mesma pessoa. Custo: um estado a mais. |
| R5 | `send-terms-notice` **não recebe `published_at`** (não é usado no e-mail). | Menos superfície. |
| R6 | Envio real exige `TERMS_NOTICE_TEXT_APPROVED=yes` no ambiente da função (senão 412). `dry_run` e `test_recipient` não exigem. | Trava de processo: o texto do e-mail precisa de advogado humano antes do primeiro envio real. |
| R7 | O contexto expõe só `termsState`; não expõe `termsEffectiveAt` (os componentes leem `TERMS_RELEASE`). | YAGNI. |

## Global Constraints

- Versão de aceite: `AAAA-MM[letra]-accept` (`/^\d{4}-\d{2}[a-z]?-accept$/`), comparada como **texto bit a bit** (servidor `COLLATE "C"`, cliente `<`/`>`). Letra, **nunca** sufixo de dia.
- Tudo que o cliente lê fala **horário de Brasília** (`America/Sao_Paulo`); nunca "UTC".
- **Nenhum e-mail real durante os testes.** Testes de envio usam `dry_run` ou `test_recipient` (endereço dado pelo dono). Nunca a cliente real.
- Migrations: aplicar com `psql -v ON_ERROR_STOP=1`, sem `BEGIN/COMMIT` no arquivo; **dry-run antes** (`BEGIN; … ROLLBACK;`); `REVOKE ALL … FROM PUBLIC, anon, authenticated` nomeando as três; conferir com `has_table_privilege`.
- Checar tipos com `pnpm exec tsc -b` (nunca `tsc --noEmit -p .`).
- Commits com **pathspec explícito** (`git commit -m … -- <arquivos>`), nunca `git commit -a`; **nunca** commitar `deno.lock`/`supabase/functions/deno.lock`. Rodapé: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Deploy de função: subir os `_shared` **antes** do `index.ts` (comparar `md5sum` com CRLF normalizado); baseline de saúde de todas as funções antes e depois.
- Comentários em português, explicando o porquê.
- **Não alterar o texto da seção 10** da Política (alterá-lo seria, ele mesmo, mudança relevante).
- Padrão de teste do frontend: `react-dom/client` + `act` (sem `@testing-library`); do backend: `deno test` com `std@0.208.0/testing/asserts.ts`.

## Review Focus (modos de falha que nenhuma tarefa exercitaria por acaso)

1. `now` **exatamente igual** a `effectiveAt` → `blocking`; `effectiveAt` inválido → `blocking` (falha fechada = comportamento de hoje). *(testes na Task 2)*
2. Quem **nunca aceitou nada** (`accepted_terms_at` nulo) fica `blocking` mesmo antes da vigência. *(Task 2)*
3. Duas chamadas simultâneas de envio, ou queda depois da reserva: no máximo 1 e-mail por pessoa; reserva presa é liberada depois de 10 min. *(Tasks 7 e 9)*
4. Texto de `changes` com HTML (`<script>`) sai **escapado** no e-mail; usuário sem e-mail vira `failed` e **não** impede os demais. *(Tasks 8 e 9)*
5. Modo `optional` **não trava a rolagem** e sai com Escape/"Decidir depois"; modo `blocking` continua **exatamente** como hoje (rolagem travada, Escape ignorado). *(Task 4)*

---

## Task 1: `TERMS_RELEASE` e datas derivadas

**Files:**
- Modify: `src/shared/lib/termsVersion.ts`
- Modify (test): `src/shared/lib/termsVersion.test.ts`

**Interfaces:**
- Produces: `TermsReleaseKind`, `TermsRelease`, `TERMS_NOTICE_DAYS = 30`, `TERMS_RELEASE`, `formatTermsDate(iso): string` (`dd/mm/aaaa` em Brasília), `TERMS_PUBLISHED_AT` (agora derivado), `termsEffectiveLine(release?): string | null`.

- [ ] **Step 1: testes (RED).** Em `termsVersion.test.ts`, trocar a linha de import por:

```ts
import {
  formatTermsDate, isTermsVersionAccepted, termsChangesForDisplay, termsChangesSince, termsEffectiveLine,
  TERMS_CHANGES, TERMS_CHANGES_COLLAPSED_COUNT, TERMS_NOTICE_DAYS, TERMS_PUBLISHED_AT, TERMS_RELEASE, TERMS_VERSION,
  type TermsRelease,
} from './termsVersion'
```

e acrescentar no fim do arquivo:

```ts
// Data de VIGÊNCIA (separada da de publicação): a seção 10 da Política promete e-mail 30 dias antes e bloqueio só na vigência.
describe('TERMS_RELEASE (data de vigência)', () => {
  const DAY = 24 * 60 * 60 * 1000

  it('as datas são ISO válidas com fuso, e a vigência nunca vem antes da publicação', () => {
    for (const iso of [TERMS_RELEASE.publishedAt, TERMS_RELEASE.effectiveAt]) {
      expect(Number.isNaN(Date.parse(iso))).toBe(false)
      expect(iso).toMatch(/[+-]\d{2}:\d{2}$/)
    }
    expect(Date.parse(TERMS_RELEASE.effectiveAt)).toBeGreaterThanOrEqual(Date.parse(TERMS_RELEASE.publishedAt))
  })

  it('relevante: vigência >= publicação + 30 dias; informativa: vigência = publicação', () => {
    const diff = Date.parse(TERMS_RELEASE.effectiveAt) - Date.parse(TERMS_RELEASE.publishedAt)
    if (TERMS_RELEASE.kind === 'relevante') expect(diff).toBeGreaterThanOrEqual(TERMS_NOTICE_DAYS * DAY)
    else expect(diff).toBe(0)
  })

  it('TERMS_PUBLISHED_AT é a data de publicação em Brasília (dd/mm/aaaa)', () => {
    expect(TERMS_PUBLISHED_AT).toBe(formatTermsDate(TERMS_RELEASE.publishedAt))
    expect(TERMS_PUBLISHED_AT).toBe('07/10/2026')
  })

  it('formatTermsDate usa Brasília, não UTC', () => {
    expect(formatTermsDate('2026-10-07T00:30:00-03:00')).toBe('07/10/2026')
    expect(formatTermsDate('2026-10-07T02:30:00Z')).toBe('06/10/2026') // 23:30 de 06/10 em Brasília
  })

  it('termsEffectiveLine só aparece quando a vigência é DEPOIS da publicação', () => {
    const informativa: TermsRelease = { kind: 'informativa', publishedAt: '2026-10-07T00:00:00-03:00', effectiveAt: '2026-10-07T00:00:00-03:00' }
    const relevante: TermsRelease = { kind: 'relevante', publishedAt: '2026-10-07T00:00:00-03:00', effectiveAt: '2026-11-06T00:00:00-03:00' }
    expect(termsEffectiveLine(informativa)).toBeNull()
    expect(termsEffectiveLine(relevante)).toBe('Em vigor a partir de 06/11/2026')
  })

  it('a versão atual entra como INFORMATIVA (R1): sem mudar o comportamento de hoje', () => {
    expect(TERMS_RELEASE.kind).toBe('informativa')
  })
})
```

- [ ] **Step 2: ver falhar.** `pnpm exec vitest run src/shared/lib/termsVersion.test.ts` → FAIL (`formatTermsDate`/`TERMS_RELEASE` não existem).

- [ ] **Step 3: implementar.** Em `termsVersion.ts`, substituir a linha `export const TERMS_PUBLISHED_AT = '07/10/2026'` por (e ajustar o comentário acima dela, que manda "atualizar os DOIS": agora `TERMS_PUBLISHED_AT` é derivado):

```ts
// Duas datas por versão (seção 10 da Política): PUBLICAÇÃO (o texto fica visível) e VIGÊNCIA (o modal passa a bloquear).
//  - 'relevante': e-mail 30 dias antes + vigência >= publicação + 30 dias (nova espécie de dado, nova finalidade, novo subprocessador,
//    menos direito do titular ou mais retenção). Para os testes que travam isso, ver termsVersion.test.ts.
//  - 'informativa': vigência = publicação (comportamento anterior): reescrita/esclarecimento, sem e-mail.
// Datas em ISO COM fuso de Brasília. A versão atual entra como 'informativa' (nada muda até alguém marcar a próxima como 'relevante').
export type TermsReleaseKind = 'relevante' | 'informativa'
export interface TermsRelease {
  readonly kind: TermsReleaseKind
  readonly publishedAt: string
  readonly effectiveAt: string
}
export const TERMS_NOTICE_DAYS = 30
export const TERMS_RELEASE: TermsRelease = {
  kind: 'informativa',
  publishedAt: '2026-10-07T00:00:00-03:00',
  effectiveAt: '2026-10-07T00:00:00-03:00',
}

// dd/mm/aaaa no fuso de Brasília (Intl, não "agora − 3 h"): o servidor e o navegador podem estar em UTC.
export function formatTermsDate(iso: string): string {
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso))
}

export const TERMS_PUBLISHED_AT = formatTermsDate(TERMS_RELEASE.publishedAt)

// Linha das páginas públicas ("Em vigor a partir de …"): só quando a vigência é depois da publicação.
export function termsEffectiveLine(release: TermsRelease = TERMS_RELEASE): string | null {
  return Date.parse(release.effectiveAt) > Date.parse(release.publishedAt) ? `Em vigor a partir de ${formatTermsDate(release.effectiveAt)}` : null
}
```

- [ ] **Step 4: ver passar.** `pnpm exec vitest run src/shared/lib/termsVersion.test.ts` → todos verdes (os testes antigos de `TERMS_PUBLISHED_AT` continuam valendo).

- [ ] **Step 5: tipos e commit.** `pnpm exec tsc -b`; `git add -- src/shared/lib/termsVersion.ts src/shared/lib/termsVersion.test.ts`; `git commit -m "feat(termos): TERMS_RELEASE — data de publicacao separada da de vigencia" -- src/shared/lib/termsVersion.ts src/shared/lib/termsVersion.test.ts`

---

## Task 2: `termsGateState` (função pura)

**Files:**
- Create: `src/shared/lib/termsGate.ts`
- Create (test): `src/shared/lib/termsGate.test.ts`

**Interfaces:**
- Consumes: `isTermsVersionAccepted`, `TERMS_RELEASE`, `TERMS_VERSION`, `TermsRelease` (Task 1).
- Produces: `type TermsGateState = 'ok' | 'notice' | 'blocking'`; `termsGateState(input: TermsGateInput): TermsGateState`.

- [ ] **Step 1: teste (RED)** — `src/shared/lib/termsGate.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { termsGateState } from './termsGate'
import type { TermsRelease } from './termsVersion'

// Estado do gate de termos como função pura (mesmo padrão de paymentGate.ts): ok | notice (aviso, não bloqueia) | blocking (modal).
// Relógio do NAVEGADOR de propósito: o gate é UX, não segurança (o banco não bloqueia por termos).

const CURRENT = '2026-10d-accept'
const RELEVANTE: TermsRelease = { kind: 'relevante', publishedAt: '2026-10-07T00:00:00-03:00', effectiveAt: '2026-11-06T00:00:00-03:00' }
const BEFORE = new Date('2026-10-20T12:00:00-03:00')
const AFTER = new Date('2026-11-06T00:00:01-03:00')
const AT_EFFECTIVE = new Date('2026-11-06T00:00:00-03:00')

const base = { hasEverAccepted: true, release: RELEVANTE, currentVersion: CURRENT }

describe('termsGateState', () => {
  it('quem aceitou a versão atual ou uma mais nova está ok, antes e depois da vigência', () => {
    expect(termsGateState({ ...base, acceptedVersion: CURRENT, now: BEFORE })).toBe('ok')
    expect(termsGateState({ ...base, acceptedVersion: CURRENT, now: AFTER })).toBe('ok')
    expect(termsGateState({ ...base, acceptedVersion: '2026-11-accept', now: BEFORE })).toBe('ok')
  })

  it('aceitou uma versão anterior e a vigência ainda não chegou: aviso, SEM bloquear', () => {
    expect(termsGateState({ ...base, acceptedVersion: '2026-10c-accept', now: BEFORE })).toBe('notice')
    expect(termsGateState({ ...base, acceptedVersion: '2026-09-accept', now: BEFORE })).toBe('notice')
  })

  it('na hora exata da vigência e depois dela: bloqueia (>=)', () => {
    expect(termsGateState({ ...base, acceptedVersion: '2026-10c-accept', now: AT_EFFECTIVE })).toBe('blocking')
    expect(termsGateState({ ...base, acceptedVersion: '2026-10c-accept', now: AFTER })).toBe('blocking')
  })

  it('quem NUNCA aceitou nada (convidado novo) é bloqueado mesmo antes da vigência', () => {
    expect(termsGateState({ ...base, acceptedVersion: null, hasEverAccepted: false, now: BEFORE })).toBe('blocking')
    expect(termsGateState({ ...base, acceptedVersion: undefined, hasEverAccepted: false, now: BEFORE })).toBe('blocking')
  })

  it('valor de backfill (sem "-accept") bloqueia como hoje: nunca conta como aceite real', () => {
    expect(termsGateState({ ...base, acceptedVersion: '2026-05', now: BEFORE })).toBe('blocking')
    expect(termsGateState({ ...base, acceptedVersion: '2026-12b', now: BEFORE })).toBe('blocking')
  })

  it('vigência inválida: falha FECHADA (bloqueia, como antes desta mecânica)', () => {
    const quebrado: TermsRelease = { ...RELEVANTE, effectiveAt: 'amanhã' }
    expect(termsGateState({ ...base, release: quebrado, acceptedVersion: '2026-10c-accept', now: BEFORE })).toBe('blocking')
  })

  it('versão informativa (vigência = publicação, já passou): bloqueia na hora, como sempre foi', () => {
    const informativa: TermsRelease = { kind: 'informativa', publishedAt: '2026-10-07T00:00:00-03:00', effectiveAt: '2026-10-07T00:00:00-03:00' }
    expect(termsGateState({ ...base, release: informativa, acceptedVersion: '2026-10c-accept', now: BEFORE })).toBe('blocking')
  })

  it('SEM passar release/versão (padrões do projeto): o comportamento de hoje — versão anterior bloqueia', () => {
    expect(termsGateState({ acceptedVersion: '2026-10c-accept', hasEverAccepted: true, now: new Date('2026-12-01T00:00:00Z') })).toBe('blocking')
  })
})
```

- [ ] **Step 2: ver falhar.** `pnpm exec vitest run src/shared/lib/termsGate.test.ts` → FAIL (módulo não existe).

- [ ] **Step 3: implementar** — `src/shared/lib/termsGate.ts`:

```ts
import { isTermsVersionAccepted, TERMS_RELEASE, TERMS_VERSION, type TermsRelease } from './termsVersion'

// Estado do gate de termos da TELA, como função pura (mesmo padrão de app/providers/paymentGate.ts).
//   ok       — aceitou a versão vigente (ou uma mais nova)
//   notice   — aceitou uma versão ANTERIOR e a vigência da nova ainda não chegou: aviso não bloqueante
//   blocking — modal bloqueante (vigência chegou, primeiro aceite, backfill ou data de vigência inválida)
// Falha FECHADA: qualquer dúvida cai em 'blocking', que é exatamente o comportamento anterior a esta mecânica.
export type TermsGateState = 'ok' | 'notice' | 'blocking'

export interface TermsGateInput {
  /** `profile.terms_version`. */
  acceptedVersion: string | null | undefined
  /** `profile.accepted_terms_at` não nulo: já houve um aceite real de alguma versão. */
  hasEverAccepted: boolean
  now: Date
  release?: TermsRelease
  currentVersion?: string
}

const RECOGNIZABLE_VERSION = /^\d{4}-\d{2}[a-z]?-accept$/

export function termsGateState(input: TermsGateInput): TermsGateState {
  const { acceptedVersion, hasEverAccepted, now, release = TERMS_RELEASE, currentVersion = TERMS_VERSION } = input
  if (isTermsVersionAccepted(acceptedVersion, currentVersion)) return 'ok'
  // Primeiro aceite é sempre bloqueante: quem nunca aceitou nada não está "avisado de uma mudança", está entrando.
  if (!hasEverAccepted) return 'blocking'
  // Backfill (migration 093, sem '-accept') nunca conta como aceite real.
  if (!acceptedVersion || !RECOGNIZABLE_VERSION.test(acceptedVersion)) return 'blocking'
  // `now < NaN` é false: data de vigência quebrada cai em 'blocking'.
  return now.getTime() < Date.parse(release.effectiveAt) ? 'notice' : 'blocking'
}
```

- [ ] **Step 4: ver passar.** `pnpm exec vitest run src/shared/lib/termsGate.test.ts` → 8 passed.

- [ ] **Step 5: commit.** `pnpm exec tsc -b`; `git add -- src/shared/lib/termsGate.ts src/shared/lib/termsGate.test.ts`; `git commit -m "feat(termos): termsGateState — ok | notice | blocking como funcao pura" -- src/shared/lib/termsGate.ts src/shared/lib/termsGate.test.ts`

---

## Task 3: `OrgContext` expõe `termsState`

**Files:**
- Modify: `src/app/providers/OrgContext.tsx`

**Interfaces:**
- Consumes: `termsGateState`, `TermsGateState` (Task 2).
- Produces: `useOrg().termsState: TermsGateState`. `termsAccepted` **permanece** (compatibilidade).

- [ ] **Step 1: editar** (4 trocas, cada âncora é única; se alguma não casar, parar e investigar):

1. Import — logo abaixo de `import { TERMS_VERSION, isTermsVersionAccepted } from '@/shared/lib/termsVersion'` acrescentar:
```ts
import { termsGateState, type TermsGateState } from '@/shared/lib/termsGate'
```
2. Interface — trocar
```ts
  termsAccepted: boolean
  acceptTerms: () => Promise<void>
```
por
```ts
  termsAccepted: boolean
  // ok | notice (aviso, não bloqueia) | blocking (modal). Ver shared/lib/termsGate.ts.
  termsState: TermsGateState
  acceptTerms: () => Promise<void>
```
3. Cálculo — logo abaixo de `const termsAccepted = !loading && isTermsVersionAccepted(profile?.terms_version)` acrescentar:
```ts
  // Sem perfil carregado não há o que avisar nem bloquear (mesma razão do guard do TermsGate: não abrir modal para quem já aceitou).
  const termsState: TermsGateState = loading || !profile
    ? 'ok'
    : termsGateState({
        acceptedVersion: profile.terms_version,
        hasEverAccepted: !!profile.accepted_terms_at,
        now: new Date(),
      })
```
4. Valor do provider — trocar `      termsAccepted,\n      acceptTerms,` por `      termsAccepted,\n      termsState,\n      acceptTerms,`.

- [ ] **Step 2: verificar.** `pnpm exec tsc -b` (limpo). Não há teste unitário do `OrgContext`; a cobertura vem das Tasks 2, 4 e 5 e da checagem da Task 12.

- [ ] **Step 3: commit.** `git add -- src/app/providers/OrgContext.tsx`; `git commit -m "feat(termos): OrgContext expoe termsState" -- src/app/providers/OrgContext.tsx`

---

## Task 4: `TermsGate` com modo `optional`

**Files:**
- Modify: `src/shared/components/TermsGate.tsx`
- Modify (test): `src/shared/components/TermsGate.test.tsx`

**Interfaces:**
- Consumes: `useOrg().termsState` (Task 3), `TERMS_RELEASE`, `formatTermsDate` (Task 1).
- Produces: `<TermsGate optionalOpen?: boolean onCloseOptional?: () => void />`. Sem props = comportamento atual (`blocking`).

- [ ] **Step 1: migrar os mocks do teste existente.** O teste usa `termsAccepted`; passa a usar `termsState`. Rodar este script (aborta se sobrar `termsAccepted`):

```bash
py -3 - <<'PYX'
import io
p = 'src/shared/components/TermsGate.test.tsx'
s = io.open(p, encoding='utf-8', newline='').read()
nl = '\r\n' if '\r\n' in s else '\n'
s = s.replace('\r\n', '\n')
s = s.replace("termsAccepted: boolean", "termsState: 'ok' | 'notice' | 'blocking'")
s = s.replace("termsAccepted: false", "termsState: 'blocking'").replace("termsAccepted: true", "termsState: 'ok'")
assert 'termsAccepted' not in s, 'sobrou termsAccepted no teste'
io.open(p, 'w', encoding='utf-8', newline='').write(s.replace('\n', nl))
print('ok')
PYX
```

Rodar `pnpm exec vitest run src/shared/components/TermsGate.test.tsx` → ainda **FAIL** (o componente ainda lê `termsAccepted`). Isso é o RED da migração.

- [ ] **Step 2: testes novos (RED)** — acrescentar ao fim de `TermsGate.test.tsx` (ajustar o import de `termsVersion` para incluir `formatTermsDate, TERMS_RELEASE`):

```tsx
function renderWith(props: { optionalOpen?: boolean; onCloseOptional?: () => void }) {
  act(() => root.render(<TermsGate {...props} />))
}

describe('TermsGate — aviso não bloqueante (estado notice, modo optional)', () => {
  beforeEach(() => {
    orgState = { loading: false, termsState: 'notice', profile: { accepted_terms_at: '2026-10-05T00:00:00Z', terms_version: '2026-10c-accept' } }
  })

  it('em notice, sem o usuário abrir, NÃO aparece nada', () => {
    render()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })

  it('aberto pelo usuário: mostra o mesmo conteúdo, SEM travar a rolagem da página', () => {
    renderWith({ optionalOpen: true, onCloseOptional: vi.fn() })
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.body.style.overflow).toBe('')
    expect(container.querySelector('#terms-gate-title')?.textContent).toBe('Nossos termos serão atualizados')
    expect(container.textContent).toContain(formatTermsDate(TERMS_RELEASE.effectiveAt))
    expect(Array.from(container.querySelectorAll('button')).some(b => b.textContent?.includes('Aceitar e entrar'))).toBe(true)
  })

  it('"Decidir depois" fecha o aviso', () => {
    const onClose = vi.fn()
    renderWith({ optionalOpen: true, onCloseOptional: onClose })
    const depois = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Decidir depois')) as HTMLButtonElement
    act(() => depois.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape fecha o aviso opcional', () => {
    const onClose = vi.fn()
    renderWith({ optionalOpen: true, onCloseOptional: onClose })
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('em ok, abrir não faz nada (nada a aceitar)', () => {
    orgState = { loading: false, termsState: 'ok', profile: { accepted_terms_at: '2026-10-07T00:00:00Z', terms_version: '2026-10d-accept' } }
    renderWith({ optionalOpen: true, onCloseOptional: vi.fn() })
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })
})

describe('TermsGate — modo blocking continua EXATAMENTE como antes (Review Focus 5)', () => {
  it('trava a rolagem e IGNORA o Escape, mesmo se alguém passar optionalOpen', () => {
    const onClose = vi.fn()
    orgState = { loading: false, termsState: 'blocking', profile: { accepted_terms_at: '2026-09-01T00:00:00Z', terms_version: OLD_VERSION } }
    renderWith({ optionalOpen: true, onCloseOptional: onClose })
    expect(document.body.style.overflow).toBe('hidden')
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(onClose).not.toHaveBeenCalled()
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(Array.from(container.querySelectorAll('button')).some(b => b.textContent?.includes('Decidir depois'))).toBe(false)
  })
})
```

`pnpm exec vitest run src/shared/components/TermsGate.test.tsx` → FAIL (RED).

- [ ] **Step 3: implementar** em `TermsGate.tsx` (6 trocas; âncoras únicas):

1. Import — trocar
`import { TERMS_CHANGES_COLLAPSED_COUNT, TERMS_PUBLISHED_AT, termsChangesForDisplay } from '@/shared/lib/termsVersion'`
por
`import { formatTermsDate, TERMS_CHANGES_COLLAPSED_COUNT, TERMS_PUBLISHED_AT, TERMS_RELEASE, termsChangesForDisplay } from '@/shared/lib/termsVersion'`
2. Assinatura — trocar
```tsx
export function TermsGate() {
  const { loading, termsAccepted, acceptTerms, profile } = useOrg()
```
por
```tsx
interface TermsGateProps {
  /** Estado `notice` (aviso não bloqueante): o usuário abriu o aviso e pode aceitar agora ou decidir depois. */
  optionalOpen?: boolean
  onCloseOptional?: () => void
}

export function TermsGate({ optionalOpen = false, onCloseOptional }: TermsGateProps = {}) {
  const { loading, termsState, acceptTerms, profile } = useOrg()
```
3. Visibilidade — trocar `  const isVisible = !loading && !!profile && !termsAccepted && !accepted` por:
```tsx
  // 'blocking' = modal bloqueante (como sempre foi). 'optional' = só no estado `notice` E depois que o usuário abre o aviso.
  const mode: 'blocking' | 'optional' | null = loading || !profile || accepted
    ? null
    : termsState === 'blocking' ? 'blocking'
    : termsState === 'notice' && optionalOpen ? 'optional'
    : null
  const isVisible = mode !== null
```
4. Efeitos — substituir os dois `useEffect` (trava de rolagem e bloqueio do Escape) por:
```tsx
  // Só o modo BLOQUEANTE trava a rolagem do body; o aviso opcional deixa a página rolar.
  useEffect(() => {
    if (mode === 'blocking') {
      document.body.style.overflow = 'hidden'
      return () => { document.body.style.overflow = '' }
    }
  }, [mode])

  // Escape: no modo bloqueante é ignorado (não há como fechar sem aceitar ou sair); no opcional fecha o aviso.
  useEffect(() => {
    if (!isVisible) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      if (mode === 'optional') onCloseOptional?.()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [isVisible, mode, onCloseOptional])
```
5. Título e subtítulo — logo depois da linha `const shownChanges = …` (antes de `return (`) acrescentar:
```tsx
  const title = mode === 'optional'
    ? 'Nossos termos serão atualizados'
    : isVersionChange ? 'Nossos termos foram atualizados' : 'Bem-vindo à plataforma'
  const subtitle = mode === 'optional'
    ? `Atualizamos os Termos de Uso e a Política de Privacidade em ${TERMS_PUBLISHED_AT}. Os novos textos passam a valer em ${formatTermsDate(TERMS_RELEASE.effectiveAt)}. Você pode aceitar agora ou até essa data.`
    : isVersionChange
      ? `Atualizamos os Termos de Uso e a Política de Privacidade em ${TERMS_PUBLISHED_AT}. Para continuar usando o DizPara, precisamos do seu novo aceite.`
      : 'Antes de continuar, precisamos do seu aceite dos Termos de Uso e Política de Privacidade.'
```
e no JSX trocar `{isVersionChange ? 'Nossos termos foram atualizados' : 'Bem-vindo à plataforma'}` por `{title}` e o bloco `{isVersionChange\n                ? \`Atualizamos … novo aceite.\`\n                : 'Antes de continuar, … Privacidade.'}` por `{subtitle}`.
6. Botão "Decidir depois" — inserir **antes** do parágrafo que começa em `<p style={{ textAlign: 'center', fontSize: '11px', color: '#9ca3af', margin: '10px 0 0', lineHeight: 1.5 }}>` (o "Ao aceitar, registramos…"):
```tsx
          {mode === 'optional' && (
            <button
              type="button"
              onClick={onCloseOptional}
              style={{
                display: 'block',
                margin: '10px auto 0',
                background: 'none',
                border: 'none',
                padding: '4px 8px',
                fontSize: '12px',
                fontWeight: 600,
                color: '#6b7280',
                cursor: 'pointer',
                textDecoration: 'underline',
              }}
            >
              Decidir depois
            </button>
          )}
```

- [ ] **Step 4: ver passar.** `pnpm exec vitest run src/shared/components/TermsGate.test.tsx` → tudo verde (testes antigos + novos).

- [ ] **Step 5: lint, tipos, commit.** `pnpm exec eslint src/shared/components/TermsGate.tsx src/shared/components/TermsGate.test.tsx`; `pnpm exec tsc -b`; `git add -- src/shared/components/TermsGate.tsx src/shared/components/TermsGate.test.tsx`; `git commit -m "feat(termos): TermsGate com modo optional (aviso nao bloqueante)" -- src/shared/components/TermsGate.tsx src/shared/components/TermsGate.test.tsx`

---

## Task 5: banner `TermsNoticeBanner` e ligação no `AppLayout`

**Files:**
- Create: `src/shared/components/TermsNoticeBanner.tsx`
- Create (test): `src/shared/components/TermsNoticeBanner.test.tsx`
- Modify: `src/shared/components/layout/AppLayout.tsx`

**Interfaces:**
- Consumes: `useOrg().{loading, termsState, profile}`, `TERMS_RELEASE`, `formatTermsDate`.
- Produces: `<TermsNoticeBanner onOpen={() => void} />` (só renderiza em `notice`).

- [ ] **Step 1: teste (RED)** — `src/shared/components/TermsNoticeBanner.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// Aviso NÃO bloqueante do estado `notice` (vigência dos novos termos ainda não chegou). Mesmo padrão dos outros testes de componente.
interface OrgState { loading: boolean; termsState: 'ok' | 'notice' | 'blocking'; profile: { accepted_terms_at: string | null } | null }
let orgState: OrgState
vi.mock('@/app/providers/OrgContext', () => ({ useOrg: () => orgState }))

import { TermsNoticeBanner } from './TermsNoticeBanner'
import { formatTermsDate, TERMS_RELEASE } from '@/shared/lib/termsVersion'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  orgState = { loading: false, termsState: 'notice', profile: { accepted_terms_at: '2026-10-05T00:00:00Z' } }
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (onOpen = vi.fn()) => act(() => root.render(<TermsNoticeBanner onOpen={onOpen} />))

describe('TermsNoticeBanner', () => {
  it('aparece só no estado notice, com a data de vigência em Brasília', () => {
    render()
    expect(container.querySelector('[role="status"]')).not.toBeNull()
    expect(container.textContent).toContain(formatTermsDate(TERMS_RELEASE.effectiveAt))
  })

  it.each(['ok', 'blocking'] as const)('não aparece em %s', state => {
    orgState = { ...orgState, termsState: state }
    render()
    expect(container.querySelector('[role="status"]')).toBeNull()
  })

  it('não aparece enquanto carrega nem sem perfil', () => {
    orgState = { ...orgState, loading: true }
    render()
    expect(container.querySelector('[role="status"]')).toBeNull()
    orgState = { ...orgState, loading: false, profile: null }
    render()
    expect(container.querySelector('[role="status"]')).toBeNull()
  })

  it('"Ver o que mudou e aceitar" chama onOpen', () => {
    const onOpen = vi.fn()
    render(onOpen)
    const abrir = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Ver o que mudou')) as HTMLButtonElement
    act(() => abrir.click())
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('pode ser dispensado na sessão', () => {
    render()
    const fechar = container.querySelector('button[aria-label="Dispensar aviso"]') as HTMLButtonElement
    act(() => fechar.click())
    expect(container.querySelector('[role="status"]')).toBeNull()
  })
})
```

`pnpm exec vitest run src/shared/components/TermsNoticeBanner.test.tsx` → FAIL.

- [ ] **Step 2: implementar** — `src/shared/components/TermsNoticeBanner.tsx`:

```tsx
import { useState } from 'react'
import { X } from '@phosphor-icons/react'
import { useOrg } from '@/app/providers/OrgContext'
import { formatTermsDate, TERMS_RELEASE } from '@/shared/lib/termsVersion'

// Aviso NÃO bloqueante: os novos Termos/Política já estão publicados, mas só passam a valer na data de vigência (seção 10 da
// Política: aviso 30 dias antes, novo aceite a partir da vigência). Dispensável na sessão; volta no próximo carregamento até o
// usuário aceitar ou a vigência chegar (aí o TermsGate passa a bloquear sozinho).
export function TermsNoticeBanner({ onOpen }: { onOpen: () => void }) {
  const { loading, termsState, profile } = useOrg()
  const [dismissed, setDismissed] = useState(false)
  if (loading || !profile || termsState !== 'notice' || dismissed) return null

  return (
    <div
      role="status"
      className="flex items-center gap-3 px-5 py-2 bg-blue-500/10 dark:bg-blue-500/15 border-b border-blue-500/30 flex-shrink-0 print:hidden"
    >
      <p className="text-xs text-blue-800 dark:text-blue-200 flex-1">
        Atualizamos os Termos de Uso e a Política de Privacidade. Os novos textos valem a partir de{' '}
        <strong>{formatTermsDate(TERMS_RELEASE.effectiveAt)}</strong>.{' '}
        <button type="button" onClick={onOpen} className="font-semibold underline underline-offset-2">
          Ver o que mudou e aceitar
        </button>
      </p>
      <button
        type="button"
        aria-label="Dispensar aviso"
        onClick={() => setDismissed(true)}
        className="text-blue-800/70 dark:text-blue-200/70 hover:text-blue-900 dark:hover:text-blue-100"
      >
        <X size={14} weight="bold" />
      </button>
    </div>
  )
}
```

- [ ] **Step 3: ligar no `AppLayout.tsx`** (4 trocas):
1. Depois de `import { TermsGate } from '@/shared/components/TermsGate'` acrescentar `import { TermsNoticeBanner } from '@/shared/components/TermsNoticeBanner'`.
2. Depois de `const [drawerOpen, setDrawerOpen] = useState(false)` acrescentar `  const [termsNoticeOpen, setTermsNoticeOpen] = useState(false)` (**antes** de qualquer `return` antecipado: regra dos hooks).
3. Trocar `<TermsGate />` por `<TermsGate optionalOpen={termsNoticeOpen} onCloseOptional={() => setTermsNoticeOpen(false)} />`.
4. Logo depois do bloco
```tsx
        <div className="print:hidden">
          <Header />
        </div>
```
acrescentar `        <TermsNoticeBanner onOpen={() => setTermsNoticeOpen(true)} />`.

- [ ] **Step 4: verificar.** `pnpm exec vitest run src/shared/components/TermsNoticeBanner.test.tsx src/shared/components/TermsGate.test.tsx` verdes; `pnpm exec eslint` nos arquivos tocados; `pnpm exec tsc -b`.

- [ ] **Step 5: commit.** `git add -- src/shared/components/TermsNoticeBanner.tsx src/shared/components/TermsNoticeBanner.test.tsx src/shared/components/layout/AppLayout.tsx`; `git commit -m "feat(termos): banner nao bloqueante do aviso de vigencia" -- src/shared/components/TermsNoticeBanner.tsx src/shared/components/TermsNoticeBanner.test.tsx src/shared/components/layout/AppLayout.tsx`

---

## Task 6: linha "Em vigor a partir de" nas páginas públicas

**Files:**
- Modify: `src/features/legal/Termos.tsx`, `src/features/legal/Privacidade.tsx`, `src/features/legal/LGPD.tsx`

**Interfaces:** Consumes `termsEffectiveLine` (Task 1). A função já é testada na Task 1; aqui a verificação é `tsc` + build (a linha só aparece com `relevante`, o que hoje não acontece: **nenhuma mudança visível**).

- [ ] **Step 1: editar os 3 arquivos** com este script (âncoras únicas, aborta se não casar):

```bash
py -3 - <<'PYX'
import io, re
for rel, pat in [
    ('src/features/legal/Termos.tsx', r'^(\s*)(<p className="text-white/60">Última atualização: 07 de outubro de 2026</p>)$'),
    ('src/features/legal/Privacidade.tsx', r'^(\s*)(<p className="text-white/60">Última atualização: 07 de outubro de 2026</p>)$'),
    ('src/features/legal/LGPD.tsx', r'^(\s*)(<p className="text-white/60 mt-4">Última atualização: 07 de outubro de 2026</p>)$'),
]:
    raw = io.open(rel, encoding='utf-8', newline='').read()
    nl = '\r\n' if '\r\n' in raw else '\n'
    s = raw.replace('\r\n', '\n')
    assert len(re.findall(pat, s, re.M)) == 1, rel
    s = re.sub(pat, lambda m: m.group(1) + m.group(2) + '\n' + m.group(1) + '{termsEffectiveLine() && <p className="text-white/60">{termsEffectiveLine()}</p>}', s, count=1, flags=re.M)
    anchor = "import { useMeta } from '@/shared/hooks/useMeta'"
    assert s.count(anchor) == 1, rel
    s = s.replace(anchor, anchor + "\nimport { termsEffectiveLine } from '@/shared/lib/termsVersion'")
    io.open(rel, 'w', encoding='utf-8', newline='').write(s.replace('\n', nl))
    print('ok', rel)
PYX
```

- [ ] **Step 2: verificar.** `pnpm exec tsc -b`; `pnpm exec eslint src/features/legal/Termos.tsx src/features/legal/Privacidade.tsx src/features/legal/LGPD.tsx`.

- [ ] **Step 3: commit.** `git add -- src/features/legal/Termos.tsx src/features/legal/Privacidade.tsx src/features/legal/LGPD.tsx`; `git commit -m "feat(termos): linha 'Em vigor a partir de' nas paginas publicas (so quando a vigencia e depois da publicacao)" -- src/features/legal/Termos.tsx src/features/legal/Privacidade.tsx src/features/legal/LGPD.tsx`

---

## Task 7: migration 604 (`terms_notices`) e teste SQL

**Files:**
- Create: `supabase/migrations/604_terms_notices.sql`
- Create (test): `supabase/tests/terms_notices_test.sql`
- Modify: `supabase/tests/README.md` (1 linha), `docs/superpowers/specs/2026-10-07-aviso-vigencia-termos-design.md` (alinhar a tabela da seção 7 com R4)

**Interfaces:** Produces a tabela `public.terms_notices` (só `service_role`).

- [ ] **Step 1: escrever o teste SQL primeiro** — `supabase/tests/terms_notices_test.sql`:

```sql
-- ============================================================
-- terms_notices (migration 604) — prova do aviso de mudança dos Termos/Política
--   P1  anon e authenticated NÃO têm nenhum privilégio; service_role tem SELECT/INSERT/UPDATE (o DELETE do service_role vem do default privileges do Supabase e não é testado)
--   R1  RLS ligada (sem política: só service_role/superusuário alcançam)
--   U1  duas reservas ('sending') da mesma pessoa e versão => a segunda dá 23505
--   U2  reserva liberada ('failed') => nova reserva é aceita
--   U3  aviso 'sent' => nova reserva dá 23505
--   U4  falhas repetidas ('failed') são permitidas
--   V1  versão mal formada (sufixo de dia) => check_violation (23514)
--   C1  FK de user_id é ON DELETE CASCADE (a exclusão de conta em cascata continua funcionando)
--   A1  authenticated tentando inserir => 42501
-- Usa SÓ a conta de teste (org "DizPara Admin"). Tudo em BEGIN ... ROLLBACK. Rodar: psql -At -v ON_ERROR_STOP=1 -f terms_notices_test.sql
-- ============================================================
BEGIN;
CREATE TEMP TABLE _r (id text, status text, msg text);

INSERT INTO _r
SELECT 'P1',
  CASE WHEN NOT (has_table_privilege('anon','public.terms_notices','SELECT') OR has_table_privilege('anon','public.terms_notices','INSERT')
              OR has_table_privilege('authenticated','public.terms_notices','SELECT') OR has_table_privilege('authenticated','public.terms_notices','INSERT')
              OR has_table_privilege('authenticated','public.terms_notices','UPDATE') OR has_table_privilege('authenticated','public.terms_notices','DELETE'))
        AND has_table_privilege('service_role','public.terms_notices','SELECT') AND has_table_privilege('service_role','public.terms_notices','INSERT')
        AND has_table_privilege('service_role','public.terms_notices','UPDATE')
       THEN 'PASS' ELSE 'FAIL' END,
  'privilégios por role';

INSERT INTO _r SELECT 'R1', CASE WHEN relrowsecurity THEN 'PASS' ELSE 'FAIL' END, 'RLS ligada' FROM pg_class WHERE oid = 'public.terms_notices'::regclass;

INSERT INTO _r SELECT 'C1', CASE WHEN confdeltype = 'c' THEN 'PASS' ELSE 'FAIL' END, 'FK user_id ON DELETE CASCADE'
FROM pg_constraint WHERE conrelid = 'public.terms_notices'::regclass AND contype = 'f' AND confrelid = 'public.profiles'::regclass;

DO $$
DECLARE
  u constant uuid := '55d5c7d9-c499-4f2a-90e8-f91317190eb2';
  v_state text;
  v_a1 text;
BEGIN
  -- U1
  INSERT INTO public.terms_notices (user_id, version, effective_at, status) VALUES (u, '2026-11-accept', now(), 'sending');
  BEGIN
    INSERT INTO public.terms_notices (user_id, version, effective_at, status) VALUES (u, '2026-11-accept', now(), 'sending');
    INSERT INTO _r VALUES ('U1', 'FAIL', 'segunda reserva foi aceita');
  EXCEPTION WHEN unique_violation THEN
    INSERT INTO _r VALUES ('U1', 'PASS', 'segunda reserva bloqueada (23505)');
  END;
  -- U2: a reserva falha e é liberada; nova reserva entra
  UPDATE public.terms_notices SET status = 'failed', error = 'teste' WHERE user_id = u AND version = '2026-11-accept';
  BEGIN
    INSERT INTO public.terms_notices (user_id, version, effective_at, status) VALUES (u, '2026-11-accept', now(), 'sending');
    INSERT INTO _r VALUES ('U2', 'PASS', 'reserva liberada aceita nova reserva');
  EXCEPTION WHEN unique_violation THEN
    INSERT INTO _r VALUES ('U2', 'FAIL', 'nova reserva foi bloqueada depois de failed');
  END;
  -- U3: virou 'sent' => ninguém reserva de novo
  UPDATE public.terms_notices SET status = 'sent', message_id = 'm1' WHERE user_id = u AND version = '2026-11-accept' AND status = 'sending';
  BEGIN
    INSERT INTO public.terms_notices (user_id, version, effective_at, status) VALUES (u, '2026-11-accept', now(), 'sending');
    INSERT INTO _r VALUES ('U3', 'FAIL', 'reserva aceita com aviso já enviado');
  EXCEPTION WHEN unique_violation THEN
    INSERT INTO _r VALUES ('U3', 'PASS', 'aviso enviado bloqueia nova reserva');
  END;
  -- U4: falhas repetidas em outra versão
  INSERT INTO public.terms_notices (user_id, version, effective_at, status, error) VALUES (u, '2026-12-accept', now(), 'failed', 'a');
  INSERT INTO public.terms_notices (user_id, version, effective_at, status, error) VALUES (u, '2026-12-accept', now(), 'failed', 'b');
  INSERT INTO _r VALUES ('U4', 'PASS', 'falhas repetidas permitidas');
  -- V1
  BEGIN
    INSERT INTO public.terms_notices (user_id, version, effective_at, status) VALUES (u, '2026-10-05-accept', now(), 'failed');
    INSERT INTO _r VALUES ('V1', 'FAIL', 'versão com sufixo de dia foi aceita');
  EXCEPTION WHEN check_violation THEN
    INSERT INTO _r VALUES ('V1', 'PASS', 'versão mal formada recusada (23514)');
  END;
  -- A1: authenticated não insere. O resultado fica numa variável e só é gravado em _r DEPOIS do RESET ROLE
  -- (a tabela temporária _r é do superusuário: como `authenticated` o INSERT nela daria "permission denied").
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', '{"sub":"55d5c7d9-c499-4f2a-90e8-f91317190eb2","role":"authenticated"}', true);
  BEGIN
    INSERT INTO public.terms_notices (user_id, version, effective_at, status) VALUES (u, '2027-01-accept', now(), 'failed');
    v_a1 := 'FAIL authenticated inseriu';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    v_a1 := CASE WHEN v_state = '42501' THEN 'PASS' ELSE 'FAIL' END || ' authenticated: ' || v_state;
  END;
  RESET ROLE;
  INSERT INTO _r VALUES ('A1', split_part(v_a1, ' ', 1), v_a1);
END $$;

SELECT id || ' ' || status || ' — ' || msg FROM _r ORDER BY id;
SELECT 'RESUMO: ' || count(*) FILTER (WHERE status = 'PASS') || ' PASS, ' || count(*) FILTER (WHERE status = 'FAIL') || ' FAIL' FROM _r;
ROLLBACK;
```

- [ ] **Step 2: ver falhar.** Rodar o teste **contra o banco de produção** pelo mesmo helper de SSH/psql usado em `apply_602_603.py` (`psql -At -v ON_ERROR_STOP=1`): falha porque a tabela não existe (`relation "public.terms_notices" does not exist`). É o RED.

- [ ] **Step 3: escrever a migration** — `supabase/migrations/604_terms_notices.sql` (cabeçalho: aplicar com `psql -v ON_ERROR_STOP=1`, **sem** `BEGIN/COMMIT`):

```sql
-- 604 — terms_notices: prova do aviso de mudança dos Termos/Política (seção 10 da Política: e-mail 30 dias antes da vigência).
-- Aplicar com: psql -v ON_ERROR_STOP=1 (o runbook usa `cat | psql`, que SEGUE depois de um erro). NÃO colocar BEGIN/COMMIT aqui.
--
-- Uma linha por (usuário, versão) com 3 estados:
--   'sending' = reserva feita ANTES de enviar (duas chamadas simultâneas nunca mandam 2 e-mails à mesma pessoa)
--   'sent'    = e-mail aceito pelo SMTP (message_id guardado)
--   'failed'  = envio falhou ou reserva abandonada; libera nova tentativa
-- O índice único parcial vale para ('sending','sent'): falhas se repetem à vontade (histórico).
-- Só service_role escreve/lê (Edge Function interna). RLS ligada, SEM política. ON DELETE CASCADE: a exclusão de conta continua
-- funcionando (nenhum trigger BEFORE DELETE aqui — lição da migration 594).

SET lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.terms_notices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  version      text NOT NULL CHECK (version ~ '^\d{4}-\d{2}[a-z]?-accept$'),
  effective_at timestamptz NOT NULL,
  sent_at      timestamptz NOT NULL DEFAULT now(),
  status       text NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  message_id   text,
  error        text
);

ALTER TABLE public.terms_notices ENABLE ROW LEVEL SECURITY;
-- O default privileges do schema public dá ALL a anon/authenticated em tabela nova: nomear as TRÊS roles (CLAUDE.md).
REVOKE ALL ON public.terms_notices FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.terms_notices TO service_role;

CREATE UNIQUE INDEX IF NOT EXISTS terms_notices_one_active_per_user_version
  ON public.terms_notices (user_id, version) WHERE status IN ('sending', 'sent');
CREATE INDEX IF NOT EXISTS terms_notices_version_status_idx ON public.terms_notices (version, status);

COMMENT ON TABLE public.terms_notices IS
  'Prova do aviso por e-mail de mudança dos Termos/Política (1 linha ativa por usuário e versão). Só service_role. Some com a conta (CASCADE).';

DO $$
BEGIN
  IF has_table_privilege('anon', 'public.terms_notices', 'SELECT') OR has_table_privilege('anon', 'public.terms_notices', 'INSERT')
     OR has_table_privilege('authenticated', 'public.terms_notices', 'SELECT') OR has_table_privilege('authenticated', 'public.terms_notices', 'INSERT')
     OR has_table_privilege('authenticated', 'public.terms_notices', 'UPDATE') OR has_table_privilege('authenticated', 'public.terms_notices', 'DELETE') THEN
    RAISE EXCEPTION '604: terms_notices com privilegio indevido para anon/authenticated';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.terms_notices', 'INSERT') THEN
    RAISE EXCEPTION '604: service_role sem INSERT em terms_notices';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.terms_notices'::regclass) THEN
    RAISE EXCEPTION '604: RLS desligada em terms_notices';
  END IF;
END $$;

RESET lock_timeout;
NOTIFY pgrst, 'reload schema';
```

- [ ] **Step 4: dry-run em transação** (helper de SSH/psql da sessão, `-v ON_ERROR_STOP=1`): `BEGIN;` + conteúdo da migration + conteúdo do teste **sem o próprio `BEGIN;`** + `ROLLBACK;` (o teste termina em `ROLLBACK;`, então só reaproveitar o corpo do teste dentro da transação do dry-run, como em `bsuid_dryrun_602_603.py`). Esperado: `RESUMO: 9 PASS, 0 FAIL` e, depois, `to_regclass('public.terms_notices')` = NULL (nada persistiu).

- [ ] **Step 5: alinhar docs.** Em `supabase/tests/README.md` acrescentar a linha do `terms_notices_test.sql` (mesmo formato das vizinhas). No spec, seção 7, trocar `status text not null check (status in ('sent','failed'))` por `('sending','sent','failed')`, o índice por `where status in ('sending','sent')` e acrescentar uma frase: "reserva antes de enviar (R4 do plano)". Seção 8: remover `published_at` da entrada de `send-terms-notice`.

- [ ] **Step 6: aplicar em produção (ordem importa: a tabela vem antes da função).** Só depois do dry-run verde: aplicar com `-v ON_ERROR_STOP=1` (sem transação), conferir `has_table_privilege` nas 4 roles e rodar o teste SQL contra o banco real (termina em `ROLLBACK`): `RESUMO: 9 PASS, 0 FAIL`.

- [ ] **Step 7: commit.** `git add -- supabase/migrations/604_terms_notices.sql supabase/tests/terms_notices_test.sql supabase/tests/README.md docs/superpowers/specs/2026-10-07-aviso-vigencia-termos-design.md`; `git commit -m "feat(termos): terms_notices — prova do aviso de mudanca (migration 604)" -- <esses 4 arquivos>`

---

## Task 8: tipo de e-mail `terms_update_notice` (template + `send-transactional-email`)

**Files:**
- Modify: `supabase/functions/_shared/transactional-templates.ts`
- Modify (test): `supabase/functions/_shared/transactional-templates.test.ts`
- Modify: `supabase/functions/send-transactional-email/index.ts`

**Interfaces:**
- Produces: `termsUpdateNoticeTemplate(opts: { userName: string; effectiveAt: string; changes: readonly string[]; isTest?: boolean }): { subject: string; html: string }`; tipo `terms_update_notice` aceito por `send-transactional-email` com `to_email` (sem `org_id`).

- [ ] **Step 1: testes (RED).** Em `transactional-templates.test.ts` acrescentar `termsUpdateNoticeTemplate` ao import e, no fim do arquivo:

```ts
// Aviso de mudança dos Termos/Política (seção 10): e-mail com 30 dias de antecedência. O TEXTO precisa de aprovação de advogado humano
// antes do primeiro envio real (trava: TERMS_NOTICE_TEXT_APPROVED na função send-terms-notice).
Deno.test('terms_update_notice: data de vigência em horário de Brasília, nunca "UTC"', () => {
  // 02:30 UTC de 06/11 = 23:30 de 05/11 em Brasília
  const r = termsUpdateNoticeTemplate({ userName: 'Ana', effectiveAt: '2026-11-06T02:30:00Z', changes: ['Item A'] })
  assertStringIncludes(r.html, '05 de novembro de 2026')
  assertStringIncludes(r.subject, '05/11/2026')
  assert(!/\bUTC\b/.test(r.html))
})

Deno.test('terms_update_notice: lista o que mudou e linka os textos completos e o contato', () => {
  const r = termsUpdateNoticeTemplate({ userName: 'Ana', effectiveAt: '2026-11-06T00:00:00-03:00', changes: ['Item A', 'Item B'] })
  assertStringIncludes(r.html, 'Item A')
  assertStringIncludes(r.html, 'Item B')
  assertStringIncludes(r.html, 'https://dizpara.com/termos')
  assertStringIncludes(r.html, 'https://dizpara.com/privacidade')
  assertStringIncludes(r.html, 'contato@vnone.com.br')
  assertStringIncludes(r.html, 'seção 10')
})

Deno.test('terms_update_notice: texto de mudança e nome são ESCAPADOS (sem HTML injetado)', () => {
  const r = termsUpdateNoticeTemplate({ userName: '<b>Ana</b>', effectiveAt: '2026-11-06T00:00:00-03:00', changes: ['<script>alert(1)</script>'] })
  assert(!r.html.includes('<script>'))
  assertStringIncludes(r.html, '&lt;script&gt;')
  assert(!r.html.includes('<b>Ana</b>'))
})

Deno.test('terms_update_notice: modo teste prefixa o assunto com [TESTE]', () => {
  const real = termsUpdateNoticeTemplate({ userName: 'Ana', effectiveAt: '2026-11-06T00:00:00-03:00', changes: ['x'] })
  const teste = termsUpdateNoticeTemplate({ userName: 'Ana', effectiveAt: '2026-11-06T00:00:00-03:00', changes: ['x'], isTest: true })
  assert(!real.subject.startsWith('[TESTE]'))
  assert(teste.subject.startsWith('[TESTE] '))
})
```

`cd supabase/functions && deno test --no-check -A --quiet _shared/transactional-templates.test.ts` → FAIL (função não existe).

- [ ] **Step 2: implementar o template.** Em `transactional-templates.ts`: (a) acrescentar `import { brtDateKey } from './brt-time.ts'` depois do import existente de `./plan-features.ts`; (b) acrescentar ao fim do arquivo:

```ts
// ── Aviso de mudança dos Termos/Política (seção 10 da Política) ───────────────────────────────────────────────────────────────
// Mudança RELEVANTE: e-mail ao menos 30 dias antes da vigência; o modal de aceite só bloqueia a partir dela.
// TEXTO PENDENTE DE APROVAÇÃO DE ADVOGADO HUMANO — o envio real fica travado em send-terms-notice até TERMS_NOTICE_TEXT_APPROVED=yes.
export function termsUpdateNoticeTemplate(opts: {
  userName: string
  effectiveAt: string
  changes: readonly string[]
  isTest?: boolean
}): { subject: string; html: string } {
  const effective = formatBrazilianDate(opts.effectiveAt)
  const [y, m, d] = brtDateKey(new Date(opts.effectiveAt)).split('-')
  const effectiveShort = `${d}/${m}/${y}`
  const items = opts.changes.map(c => `<li style="margin:0 0 8px">${escapeHtml(c)}</li>`).join('')
  const p = 'color:#3f3f46;line-height:1.6;margin:0 0 16px;font-size:15px'
  const body = `
    <p style="${p}">Olá <strong>${escapeHtml(opts.userName)}</strong>. Atualizamos os Termos de Uso e a Política de Privacidade do DizPara. Os novos textos passam a valer em <strong>${escapeHtml(effective)}</strong>.</p>
    <p style="${p};margin-bottom:8px"><strong>O que mudou</strong></p>
    <ul style="color:#3f3f46;line-height:1.6;margin:0 0 20px;padding-left:20px;font-size:14px">${items}</ul>
    <p style="${p}">Até essa data você continua usando o DizPara normalmente. A partir dela, pediremos o seu novo aceite no primeiro acesso à plataforma.</p>
    <p style="${p}">Se não concordar, você pode cancelar a assinatura e exportar ou excluir os seus dados antes da data de vigência (ou assim que tomar conhecimento da mudança), conforme a seção 10 da Política de Privacidade.</p>
    <p style="color:#71717a;line-height:1.6;margin:0;font-size:13px">Textos completos: <a href="https://dizpara.com/termos">dizpara.com/termos</a> e <a href="https://dizpara.com/privacidade">dizpara.com/privacidade</a>. Dúvidas: <a href="mailto:contato@vnone.com.br">contato@vnone.com.br</a>.</p>
  `
  return {
    subject: `${opts.isTest ? '[TESTE] ' : ''}Atualização dos Termos de Uso e da Política de Privacidade — valem a partir de ${effectiveShort}`,
    html: wrap({
      preheader: `Os novos textos valem a partir de ${effective}.`,
      heading: 'Atualizamos nossos Termos e a Política de Privacidade',
      bodyHtml: body,
      ctaLabel: 'Ler a Política de Privacidade',
      ctaUrl: 'https://dizpara.com/privacidade',
      accent: 'blue',
    }),
  }
}
```

`deno test … _shared/transactional-templates.test.ts` → verde.

- [ ] **Step 3: ligar em `send-transactional-email/index.ts`** (5 trocas; âncoras únicas, abortar se alguma não casar):
1. Em `EMAIL_TYPES`, depois de `'payment_blocked',` acrescentar `  // Aviso de mudança dos Termos/Política (seção 10 da Política; função send-terms-notice)\n  'terms_update_notice',`.
2. Import: depois de `  htmlToPlainText,` acrescentar `  termsUpdateNoticeTemplate,` (dentro da lista importada de `../_shared/transactional-templates.ts`).
3. `Payload`: antes de `  // data_subject_confirmation specific` acrescentar:
```ts
  // terms_update_notice specific (sem org_id; usa to_email)
  effective_at?: string
  changes?: string[]
  is_test?: boolean
```
4. Validação de campos: trocar `if (!type || (!org_id && type !== 'data_subject_confirmation' && type !== 'platform_admin_change')) {` por `if (!type || (!org_id && type !== 'data_subject_confirmation' && type !== 'platform_admin_change' && type !== 'terms_update_notice')) {` e `if ((type === 'data_subject_confirmation' || type === 'platform_admin_change') && !body.to_email) {` por `if ((type === 'data_subject_confirmation' || type === 'platform_admin_change' || type === 'terms_update_notice') && !body.to_email) {`.
5. Dois pontos: (a) na busca de plano, trocar `&& type !== 'platform_admin_change') {` (a linha `if ((!plan || !currentPeriodEnd) && type !== 'account_deletion' && …`) por `&& type !== 'platform_admin_change' && type !== 'terms_update_notice') {`; (b) no `switch`, antes de `case 'data_subject_confirmation':` acrescentar:
```ts
    case 'terms_update_notice':
      if (!body.effective_at || !Array.isArray(body.changes) || body.changes.length === 0) {
        return jsonResponse({ error: 'terms_update_notice requer effective_at e changes' }, 400)
      }
      rendered = termsUpdateNoticeTemplate({
        userName,
        effectiveAt: body.effective_at,
        changes: body.changes.map(String),
        isTest: body.is_test === true,
      })
      break
```

- [ ] **Step 4: verificar.** `cd supabase/functions && deno check send-transactional-email/index.ts` (sem erros novos em relação ao baseline) e `deno test --no-check -A --quiet _shared/transactional-templates.test.ts`.

- [ ] **Step 5: commit.** `git add -- supabase/functions/_shared/transactional-templates.ts supabase/functions/_shared/transactional-templates.test.ts supabase/functions/send-transactional-email/index.ts`; `git commit -m "feat(termos): e-mail terms_update_notice (aviso de 30 dias)" -- <esses 3 arquivos>`

---

## Task 9: orquestração `_shared/terms-notice-run.ts` (dependências injetadas)

**Files:**
- Create: `supabase/functions/_shared/terms-notice-run.ts`
- Create (test): `supabase/functions/_shared/terms-notice-run.test.ts`

**Interfaces:**
- Produces:
  - `NOTICE_MIN_DAYS = 30`; `parseNoticeRequest(body: unknown, nowMs: number): { ok: true; value: NoticeRequest } | { ok: false; status: number; error: string }`
  - `needsNotice(userVersion: string | null, version: string): boolean`; `maskEmail(email: string): string`
  - `NoticeDeps`, `NoticeResult`, `runNotice(req, deps): Promise<NoticeResult>` (dry-run e envio real), `runTestSend(req, deps): Promise<{ ok: boolean; error?: string }>`.

- [ ] **Step 1: testes (RED)** — `supabase/functions/_shared/terms-notice-run.test.ts`:

```ts
import { assert, assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  maskEmail, needsNotice, NOTICE_MIN_DAYS, parseNoticeRequest, runNotice, runTestSend,
  type NoticeDeps, type NoticeRequest, type NoticeUser,
} from './terms-notice-run.ts'

// Aviso de mudança dos Termos/Política (seção 10 da Política). As regras que importam: nunca avisar quem já está na versão nova,
// 1 e-mail por pessoa e versão, falha de um não derruba os outros, orçamento de 50 s (o runtime mata aos 60 s), dry_run sem efeito.

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-10-10T12:00:00Z')
const EFFECTIVE_OK = new Date(NOW + 31 * DAY).toISOString()
const VERSION = '2026-11-accept'

// ── parseNoticeRequest ──────────────────────────────────────────────────────────────────────────────────────────────────────────
function ok(over: Record<string, unknown> = {}) {
  return parseNoticeRequest({ version: VERSION, effective_at: EFFECTIVE_OK, changes: ['Item A'], ...over }, NOW)
}

Deno.test('parse: pedido válido', () => {
  const r = ok()
  assert(r.ok)
  if (r.ok) assertEquals(r.value, { version: VERSION, effectiveAt: EFFECTIVE_OK, changes: ['Item A'], dryRun: false, testRecipient: null })
})

Deno.test('parse: a vigência precisa ser >= agora + 30 dias, com limite INCLUSIVO (relógio do servidor)', () => {
  assert(ok({ effective_at: new Date(NOW + NOTICE_MIN_DAYS * DAY).toISOString() }).ok)
  const r = ok({ effective_at: new Date(NOW + NOTICE_MIN_DAYS * DAY - 1).toISOString() })
  assert(!r.ok)
  if (!r.ok) { assertEquals(r.status, 422); assert(r.error.includes('30 dias')) }
})

Deno.test('parse: versão fora do formato AAAA-MM[letra]-accept é recusada (sufixo de dia, maiúscula, vazia)', () => {
  for (const version of ['2026-10-05-accept', '2026-10D-accept', '2026-10', '', 42, null]) {
    const r = ok({ version })
    assert(!r.ok, String(version))
    if (!r.ok) assertEquals(r.status, 422)
  }
})

Deno.test('parse: vigência inválida e lista de mudanças vazia/enorme/mal formada são recusadas', () => {
  assert(!ok({ effective_at: 'amanhã' }).ok)
  assert(!ok({ changes: [] }).ok)
  assert(!ok({ changes: 'texto' }).ok)
  assert(!ok({ changes: ['  '] }).ok)
  assert(!ok({ changes: ['x'.repeat(501)] }).ok)
  assert(!ok({ changes: Array.from({ length: 21 }, () => 'x') }).ok)
})

Deno.test('parse: dry_run + test_recipient juntos é ambíguo; e-mail de teste inválido é recusado', () => {
  assert(!ok({ dry_run: true, test_recipient: 'a@b.com' }).ok)
  assert(!ok({ test_recipient: 'sem-arroba' }).ok)
  const r = ok({ test_recipient: 'a@b.com' })
  assert(r.ok)
  if (r.ok) assertEquals(r.value.testRecipient, 'a@b.com')
})

// ── helpers puros ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
Deno.test('needsNotice: só quem aceitou uma versão ANTERIOR (null = nunca aceitou, não é avisado por e-mail)', () => {
  assertEquals(needsNotice('2026-10c-accept', VERSION), true)
  assertEquals(needsNotice('2026-05', VERSION), true)            // backfill: usuário antigo, será bloqueado
  assertEquals(needsNotice(VERSION, VERSION), false)
  assertEquals(needsNotice('2026-12-accept', VERSION), false)    // já na versão mais nova
  assertEquals(needsNotice(null, VERSION), false)
})

Deno.test('maskEmail: nunca devolve o endereço inteiro', () => {
  assertEquals(maskEmail('joao@dominio.com'), 'j***@dominio.com')
  assertEquals(maskEmail('a@b.co'), 'a***@b.co')
  assertEquals(maskEmail('sem-arroba'), '***')
})

// ── runNotice ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
interface Harness {
  deps: NoticeDeps
  sent: { to: string; name: string; isTest: boolean }[]
  claims: string[]
  finished: { userId: string; status: string; error?: string }[]
}

function req(over: Partial<NoticeRequest> = {}): NoticeRequest {
  return { version: VERSION, effectiveAt: EFFECTIVE_OK, changes: ['Item A'], dryRun: false, testRecipient: null, ...over }
}

function harness(opts: {
  users: NoticeUser[]
  emails: Record<string, string | null>
  notified?: string[]
  failFor?: string[]
  truncated?: boolean
  clockStepMs?: number
}): Harness {
  const h: Harness = { deps: null as unknown as NoticeDeps, sent: [], claims: [], finished: [] }
  const claimed = new Set(opts.notified ?? [])
  let clock = 0
  h.deps = {
    listUsers: () => Promise.resolve({ users: opts.users, truncated: opts.truncated ?? false }),
    notifiedUserIds: () => Promise.resolve(new Set(opts.notified ?? [])),
    getEmail: id => Promise.resolve(opts.emails[id] ?? null),
    claim: id => {
      h.claims.push(id)
      if (claimed.has(id)) return Promise.resolve('already')
      claimed.add(id)
      return Promise.resolve('claimed')
    },
    send: a => {
      clock += opts.clockStepMs ?? 0
      if (opts.failFor?.includes(a.to)) return Promise.resolve({ ok: false, error: 'SMTP recusou' })
      h.sent.push({ to: a.to, name: a.name, isTest: a.isTest })
      return Promise.resolve({ ok: true, messageId: `m-${h.sent.length}` })
    },
    finish: (userId, r) => {
      h.finished.push({ userId, status: r.status, error: r.status === 'failed' ? r.error : undefined })
      return Promise.resolve()
    },
    nowMs: () => clock,
  }
  return h
}

const U = (id: string, terms_version: string | null, name = id): NoticeUser => ({ id, name, terms_version })

Deno.test('runNotice: avisa só quem precisa, 1 e-mail cada, e registra o resultado', async () => {
  const h = harness({
    users: [U('a', '2026-10c-accept'), U('b', VERSION), U('c', null), U('d', '2026-09-accept')],
    emails: { a: 'a@x.com', b: 'b@x.com', c: 'c@x.com', d: 'd@x.com' },
  })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.sent.map(s => s.to), ['a@x.com', 'd@x.com'])
  assertEquals(r.eligible, 2)
  assertEquals(r.sent, 2)
  assertEquals(r.failed, 0)
  assertEquals(r.pending, 0)
  assertEquals(h.finished.map(f => f.status), ['sent', 'sent'])
})

Deno.test('runNotice: segunda execução não reenvia a quem já foi avisado', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' }, notified: ['a'] })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.sent.length, 0)
  assertEquals(r.sent, 0)
  assertEquals(r.eligible, 0)
})

Deno.test('runNotice: reserva perdida para outra chamada simultânea => não envia e não conta como falha', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' } })
  h.deps.notifiedUserIds = () => Promise.resolve(new Set()) // a listagem ainda não viu a outra chamada…
  h.deps.claim = () => Promise.resolve('already')           // …mas a reserva atômica viu
  const r = await runNotice(req(), h.deps)
  assertEquals(h.sent.length, 0)
  assertEquals(r.alreadyClaimed, 1)
  assertEquals(r.failed, 0)
})

Deno.test('runNotice: usuário sem e-mail vira failed e NÃO impede os demais', async () => {
  const h = harness({
    users: [U('a', '2026-10c-accept'), U('b', '2026-10c-accept')],
    emails: { a: null, b: 'b@x.com' },
  })
  const r = await runNotice(req(), h.deps)
  assertEquals(h.sent.map(s => s.to), ['b@x.com'])
  assertEquals(r.failed, 1)
  assertEquals(r.sent, 1)
  assertEquals(h.finished[0].status, 'failed')
})

Deno.test('runNotice: falha de SMTP de um destinatário registra failed e segue', async () => {
  const h = harness({
    users: [U('a', '2026-10c-accept'), U('b', '2026-10c-accept')],
    emails: { a: 'a@x.com', b: 'b@x.com' },
    failFor: ['a@x.com'],
  })
  const r = await runNotice(req(), h.deps)
  assertEquals(r.failed, 1)
  assertEquals(r.sent, 1)
  assertEquals(h.finished.find(f => f.userId === 'a')?.error, 'SMTP recusou')
})

Deno.test('runNotice: orçamento de tempo — para antes de estourar e devolve pending (nova chamada continua)', async () => {
  const users = ['a', 'b', 'c', 'd'].map(id => U(id, '2026-10c-accept'))
  const emails = Object.fromEntries(users.map(u => [u.id, `${u.id}@x.com`]))
  // cada envio "gasta" 25 s: depois do 1º (25 s), 25 + 20 s de pior caso <= 50 s ainda cabe; depois do 2º (50 s) não cabe mais
  const h = harness({ users, emails, clockStepMs: 25_000 })
  const r = await runNotice(req(), h.deps)
  assertEquals(r.sent, 2)
  assertEquals(r.pending, 2)
})

Deno.test('runNotice: dry_run não reserva, não envia, não grava — só conta e mascara', async () => {
  const h = harness({
    users: [U('a', '2026-10c-accept'), U('b', '2026-09-accept'), U('c', '2026-10c-accept')],
    emails: { a: 'ana@x.com', b: null, c: 'cris@y.com' },
    notified: ['c'],
  })
  const r = await runNotice(req({ dryRun: true }), h.deps)
  assertEquals(h.claims.length, 0)
  assertEquals(h.sent.length, 0)
  assertEquals(h.finished.length, 0)
  assertEquals(r.eligible, 2)
  assertEquals(r.pending, 2)
  assertEquals(r.masked, ['a***@x.com', '(sem e-mail)'])
  assert(!JSON.stringify(r).includes('ana@x.com'))
})

Deno.test('runNotice: lista truncada é sinalizada', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' }, truncated: true })
  assertEquals((await runNotice(req(), h.deps)).truncated, true)
})

// ── runTestSend ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
Deno.test('runTestSend: manda UMA mensagem rotulada de teste ao endereço informado, sem reservar nem gravar nada', async () => {
  const h = harness({ users: [U('a', '2026-10c-accept')], emails: { a: 'a@x.com' } })
  const r = await runTestSend(req({ testRecipient: 'dono@x.com' }), h.deps)
  assertEquals(r.ok, true)
  assertEquals(h.sent, [{ to: 'dono@x.com', name: 'Teste', isTest: true }])
  assertEquals(h.claims.length, 0)
  assertEquals(h.finished.length, 0)
})

Deno.test('runTestSend: falha do SMTP é devolvida', async () => {
  const h = harness({ users: [], emails: {}, failFor: ['dono@x.com'] })
  const r = await runTestSend(req({ testRecipient: 'dono@x.com' }), h.deps)
  assertEquals(r.ok, false)
})
```

`deno test --no-check -A --quiet _shared/terms-notice-run.test.ts` → FAIL (módulo não existe).

- [ ] **Step 2: implementar** — `supabase/functions/_shared/terms-notice-run.ts`:

```ts
// Aviso de mudança dos Termos/Política (seção 10 da Política: e-mail 30 dias antes da vigência). Este módulo é o FLUXO, com as
// dependências injetadas para ser testável sem rede; a Edge Function `send-terms-notice` só liga Supabase/SMTP e chama daqui.
//
// Regras que o fluxo garante (cada uma tem teste):
//  - a vigência tem de ficar a >= 30 dias do envio, pelo relógio do SERVIDOR (limite inclusivo);
//  - só recebe quem aceitou uma versão ANTERIOR (quem já está na nova ou nunca aceitou nada não é avisado por e-mail);
//  - 1 e-mail por pessoa e versão: a RESERVA (claim) acontece ANTES do envio — duas chamadas simultâneas não mandam 2 e-mails;
//  - falha de um destinatário (sem e-mail, SMTP) é registrada e NÃO derruba os demais;
//  - orçamento de 50 s (o runtime mata a função aos 60 s sem log): para antes de estourar e devolve `pending`; uma nova chamada continua;
//  - `dry_run` não reserva, não envia, não grava e só devolve e-mails MASCARADOS.

export const NOTICE_MIN_DAYS = 30
const MAX_CHANGES = 20
const MAX_CHANGE_CHARS = 500
const VERSION_RE = /^\d{4}-\d{2}[a-z]?-accept$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const BUDGET_MS = 50_000
const PER_SEND_WORST_CASE_MS = 20_000 // SMTP: connectionTimeout 15 s + folga
const DAY_MS = 24 * 60 * 60 * 1000

export interface NoticeRequest {
  version: string
  effectiveAt: string
  changes: string[]
  dryRun: boolean
  testRecipient: string | null
}

export type ParseResult =
  | { ok: true; value: NoticeRequest }
  | { ok: false; status: number; error: string }

const bad = (error: string): ParseResult => ({ ok: false, status: 422, error })

export function parseNoticeRequest(body: unknown, nowMs: number): ParseResult {
  if (typeof body !== 'object' || body === null) return { ok: false, status: 400, error: 'Corpo inválido' }
  const b = body as Record<string, unknown>

  if (typeof b.version !== 'string' || !VERSION_RE.test(b.version)) return bad('version fora do formato AAAA-MM[letra]-accept')
  if (typeof b.effective_at !== 'string' || Number.isNaN(Date.parse(b.effective_at))) return bad('effective_at inválido')
  if (Date.parse(b.effective_at) < nowMs + NOTICE_MIN_DAYS * DAY_MS) {
    return bad(`A vigência precisa ser no mínimo ${NOTICE_MIN_DAYS} dias depois de agora (relógio do servidor)`)
  }
  if (!Array.isArray(b.changes) || b.changes.length < 1 || b.changes.length > MAX_CHANGES) return bad(`changes precisa ter de 1 a ${MAX_CHANGES} itens`)
  const changes: string[] = []
  for (const c of b.changes) {
    if (typeof c !== 'string' || c.trim() === '' || c.length > MAX_CHANGE_CHARS) return bad(`cada item de changes precisa ter de 1 a ${MAX_CHANGE_CHARS} caracteres`)
    changes.push(c.trim())
  }
  const dryRun = b.dry_run === true
  const testRecipient = typeof b.test_recipient === 'string' && b.test_recipient !== '' ? b.test_recipient : null
  if (b.test_recipient != null && b.test_recipient !== '' && (testRecipient === null || !EMAIL_RE.test(testRecipient))) return bad('test_recipient inválido')
  if (dryRun && testRecipient) return bad('dry_run e test_recipient não podem ser usados juntos')

  return { ok: true, value: { version: b.version, effectiveAt: b.effective_at, changes, dryRun, testRecipient } }
}

/** Precisa do aviso quem aceitou uma versão ANTERIOR (ordenação bit a bit, igual ao servidor). `null` = nunca aceitou: não é avisado. */
export function needsNotice(userVersion: string | null, version: string): boolean {
  if (!userVersion) return false
  return !(userVersion.endsWith('-accept') && userVersion >= version)
}

export function maskEmail(email: string): string {
  const at = email.indexOf('@')
  if (at < 1) return '***'
  return `${email[0]}***${email.slice(at)}`
}

export interface NoticeUser { id: string; name: string | null; terms_version: string | null }

export type SendResult = { ok: true; messageId: string | null } | { ok: false; error: string }
export type FinishResult = { status: 'sent'; messageId: string | null } | { status: 'failed'; error: string }

export interface NoticeDeps {
  /** Perfis com `terms_version` não nula. `truncated` quando houve mais do que o limite da consulta. */
  listUsers(): Promise<{ users: NoticeUser[]; truncated: boolean }>
  /** Quem já tem aviso 'sending' ou 'sent' para a versão (para pular e para o dry_run). */
  notifiedUserIds(): Promise<Set<string>>
  getEmail(userId: string): Promise<string | null>
  /** Reserva atômica (índice único parcial). 'already' = outra chamada já reservou/enviou. */
  claim(userId: string): Promise<'claimed' | 'already'>
  send(args: { to: string; name: string; isTest: boolean }): Promise<SendResult>
  finish(userId: string, result: FinishResult): Promise<void>
  nowMs(): number
}

export interface NoticeResult {
  eligible: number
  sent: number
  failed: number
  alreadyClaimed: number
  pending: number
  truncated: boolean
  masked?: string[]
}

const firstName = (u: NoticeUser) => (u.name ?? '').trim().split(/\s+/)[0] || 'cliente'

export async function runNotice(req: NoticeRequest, deps: NoticeDeps): Promise<NoticeResult> {
  const { users, truncated } = await deps.listUsers()
  const notified = await deps.notifiedUserIds()
  const todo = users.filter(u => needsNotice(u.terms_version, req.version) && !notified.has(u.id))
  const result: NoticeResult = { eligible: todo.length, sent: 0, failed: 0, alreadyClaimed: 0, pending: todo.length, truncated }

  if (req.dryRun) {
    result.masked = []
    for (const u of todo) {
      const email = await deps.getEmail(u.id)
      result.masked.push(email ? maskEmail(email) : '(sem e-mail)')
    }
    return result
  }

  const start = deps.nowMs()
  let processed = 0
  for (const u of todo) {
    if (deps.nowMs() - start + PER_SEND_WORST_CASE_MS > BUDGET_MS) break
    processed++
    if ((await deps.claim(u.id)) === 'already') { result.alreadyClaimed++; continue }
    const email = await deps.getEmail(u.id)
    if (!email) {
      await deps.finish(u.id, { status: 'failed', error: 'usuário sem e-mail' })
      result.failed++
      continue
    }
    const sent = await deps.send({ to: email, name: firstName(u), isTest: false })
    if (sent.ok) {
      await deps.finish(u.id, { status: 'sent', messageId: sent.messageId })
      result.sent++
    } else {
      await deps.finish(u.id, { status: 'failed', error: sent.error })
      result.failed++
    }
  }
  result.pending = todo.length - processed
  return result
}

/** Teste de envio: UMA mensagem rotulada [TESTE] ao endereço informado. Não reserva, não grava e não toca em usuário real. */
export async function runTestSend(req: NoticeRequest, deps: NoticeDeps): Promise<{ ok: boolean; error?: string }> {
  if (!req.testRecipient) return { ok: false, error: 'test_recipient ausente' }
  const r = await deps.send({ to: req.testRecipient, name: 'Teste', isTest: true })
  return r.ok ? { ok: true } : { ok: false, error: r.error }
}
```

- [ ] **Step 3: ver passar.** `cd supabase/functions && deno test --no-check -A --quiet _shared/terms-notice-run.test.ts` → verde. Ajustar **o código**, não os testes, se algo falhar.

- [ ] **Step 4: commit.** `git add -- supabase/functions/_shared/terms-notice-run.ts supabase/functions/_shared/terms-notice-run.test.ts`; `git commit -m "feat(termos): fluxo do aviso de mudanca (reserva antes de enviar, orcamento, dry_run)" -- <esses 2 arquivos>`

---

## Task 10: Edge Function `send-terms-notice` (ligações reais)

**Files:**
- Create: `supabase/functions/send-terms-notice/index.ts`

**Interfaces:** Consumes `parseNoticeRequest`, `runNotice`, `runTestSend`, `NoticeDeps` (Task 9), tabela `terms_notices` (Task 7), tipo `terms_update_notice` (Task 8). Endpoint `POST /functions/v1/send-terms-notice` com `X-Internal-Token`.

- [ ] **Step 1: escrever** — `supabase/functions/send-terms-notice/index.ts`:

```ts
// send-terms-notice — aviso por e-mail de mudança dos Termos/Política (seção 10 da Política: 30 dias antes da vigência).
//
// Só server-to-server (X-Internal-Token, falha fechada) — NÃO é chamada pelo navegador. O fluxo e as regras estão em
// `_shared/terms-notice-run.ts` (testado sem rede); aqui só ligamos Supabase e o send-transactional-email.
//   dry_run: true            -> só conta e mostra e-mails MASCARADOS (nada é enviado nem gravado)
//   test_recipient: "a@b.c"  -> UMA mensagem rotulada [TESTE] a esse endereço (nada é gravado, nenhum usuário real é tocado)
//   (nenhum dos dois)        -> envio real; exige TERMS_NOTICE_TEXT_APPROVED=yes (o texto do e-mail precisa de advogado humano)
// Uma chamada processa até ~50 s; se sobrar gente, `pending` > 0 e uma nova chamada continua de onde parou.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { logError } from '../_shared/log-error.ts'
import { parseNoticeRequest, runNotice, runTestSend, type NoticeDeps, type NoticeRequest } from '../_shared/terms-notice-run.ts'

const FN = 'send-terms-notice'
const USERS_LIMIT = 1000
const STALE_CLAIM_MS = 10 * 60 * 1000
const EMAIL_FETCH_TIMEOUT_MS = 20_000

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

// deno-lint-ignore no-explicit-any
function buildDeps(supabase: any, req: NoticeRequest): NoticeDeps {
  const url = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const internalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  return {
    async listUsers() {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, name, terms_version')
        .not('terms_version', 'is', null)
        .order('created_at', { ascending: true })
        .limit(USERS_LIMIT + 1)
      if (error) throw new Error(`profiles: ${error.message}`)
      const rows = data ?? []
      return { users: rows.slice(0, USERS_LIMIT), truncated: rows.length > USERS_LIMIT }
    },
    async notifiedUserIds() {
      const { data, error } = await supabase
        .from('terms_notices')
        .select('user_id')
        .eq('version', req.version)
        .in('status', ['sending', 'sent'])
      if (error) throw new Error(`terms_notices: ${error.message}`)
      return new Set<string>((data ?? []).map((r: { user_id: string }) => r.user_id))
    },
    async getEmail(userId) {
      const { data, error } = await supabase.auth.admin.getUserById(userId)
      return error ? null : (data?.user?.email ?? null)
    },
    async claim(userId) {
      // Reserva abandonada (queda depois de reservar) é liberada depois de 10 min, para a pessoa não ficar sem aviso para sempre.
      await supabase
        .from('terms_notices')
        .update({ status: 'failed', error: 'reserva expirada' })
        .eq('user_id', userId).eq('version', req.version).eq('status', 'sending')
        .lt('sent_at', new Date(Date.now() - STALE_CLAIM_MS).toISOString())
      const { error } = await supabase.from('terms_notices').insert({
        user_id: userId, version: req.version, effective_at: req.effectiveAt, status: 'sending',
      })
      if (!error) return 'claimed'
      if (error.code === '23505') return 'already'
      throw new Error(`terms_notices insert: ${error.message}`)
    },
    async send({ to, name, isTest }) {
      try {
        const res = await fetch(`${url}/functions/v1/send-transactional-email`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${serviceKey}`, 'X-Internal-Token': internalToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'terms_update_notice', to_email: to, user_name: name,
            effective_at: req.effectiveAt, changes: req.changes, is_test: isTest,
          }),
          signal: AbortSignal.timeout(EMAIL_FETCH_TIMEOUT_MS),
        })
        const body = await res.json().catch(() => ({}))
        if (!res.ok) return { ok: false as const, error: `HTTP ${res.status}: ${String(body?.error ?? '').slice(0, 200)}` }
        return { ok: true as const, messageId: (body?.message_id as string | undefined) ?? null }
      } catch (e) {
        return { ok: false as const, error: e instanceof Error ? e.message.slice(0, 200) : 'erro de rede' }
      }
    },
    async finish(userId, result) {
      const patch = result.status === 'sent'
        ? { status: 'sent', message_id: result.messageId, sent_at: new Date().toISOString(), error: null }
        : { status: 'failed', error: result.error.slice(0, 500) }
      const { error } = await supabase
        .from('terms_notices').update(patch)
        .eq('user_id', userId).eq('version', req.version).eq('status', 'sending')
      if (error) console.error(`[${FN}] finish falhou (${result.status}): ${error.message}`)
    },
    nowMs: () => Date.now(),
  }
}

Deno.serve(async (httpReq) => {
  if (httpReq.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const expected = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  const got = httpReq.headers.get('X-Internal-Token') ?? ''
  if (!expected || got !== expected) {
    console.warn(`[${FN}] token rejeitado (len=${got.length})`)
    return json({ error: 'Forbidden — server-to-server only' }, 403)
  }

  const url = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !serviceKey) return json({ error: 'Ambiente incompleto' }, 503)
  const supabase = createClient(url, serviceKey)

  // Falha FECHADA: o token é estático e compartilhado; sem confirmação do limite, não envia.
  const { data: rateOk } = await supabase.rpc('check_rate_limit', { p_key: FN, p_max: 20, p_window_seconds: 3600 })
  if (rateOk !== true) return json({ error: 'Rate limit' }, 429)

  let body: unknown
  try { body = await httpReq.json() } catch { return json({ error: 'JSON inválido' }, 400) }

  const parsed = parseNoticeRequest(body, Date.now())
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status)
  const req = parsed.value

  try {
    const deps = buildDeps(supabase, req)
    if (req.testRecipient) {
      const r = await runTestSend(req, deps)
      return json(r, r.ok ? 200 : 502)
    }
    if (!req.dryRun && Deno.env.get('TERMS_NOTICE_TEXT_APPROVED') !== 'yes') {
      return json({ error: 'Texto do e-mail ainda não aprovado (defina TERMS_NOTICE_TEXT_APPROVED=yes depois da aprovação do advogado)' }, 412)
    }
    return json(await runNotice(req, deps))
  } catch (e) {
    await logError(supabase, { functionName: FN, error: e })
    return json({ error: 'Falha interna' }, 500)
  }
})
```

- [ ] **Step 2: verificar.** `cd supabase/functions && deno check send-terms-notice/index.ts` (sem erros) e `deno test --no-check -A --quiet _shared/terms-notice-run.test.ts _shared/transactional-templates.test.ts`.

- [ ] **Step 3: suíte completa do backend** (nada pode regredir): `deno test --no-check -A --quiet` na pasta `supabase/functions` → verde (hoje 1909 + os novos).

- [ ] **Step 4: commit.** `git add -- supabase/functions/send-terms-notice/index.ts`; `git commit -m "feat(termos): Edge Function send-terms-notice (token interno, dry_run, test_recipient, trava de aprovacao)" -- supabase/functions/send-terms-notice/index.ts`

---

## Task 11: runbook, CLAUDE.md e medição do layout do aviso

**Files:**
- Create: `docs/runbooks/aviso-mudanca-termos.md`
- Modify: `CLAUDE.md` (1 bullet novo antes de `## Convenções`)
- (sem alteração no e2e): a versão atual é `informativa`, então o aviso não aparece em produção; o layout do modo opcional é medido no harness abaixo.

- [ ] **Step 1: runbook** — `docs/runbooks/aviso-mudanca-termos.md` com: (1) o checklist de classificação (nova espécie de dado / nova finalidade / novo subprocessador / reduz direito / aumenta retenção → `relevante`; senão `informativa`); (2) preparar a versão (texto, `TERMS_VERSION` com **letra**, `TERMS_CHANGES` com `since`, `TERMS_RELEASE` com `effectiveAt` = data prevista do envio + 30 dias + 1 dia de folga); (3) ordem: deploy do frontend → `send-terms-notice` com `dry_run` → `test_recipient` (endereço do dono) → envio real (só com `TERMS_NOTICE_TEXT_APPROVED=yes`); (4) como chamar pela rede interna do Kong (sem Cloudflare), lendo o token dentro do container e **sem imprimir segredos**; (5) **regra de produto:** funcionalidade que depende do texto novo só é ligada na data de vigência; (6) como conferir a prova (`terms_notices`) e como reenviar a falhas; (7) a trava de aprovação e que `TERMS_NOTICE_TEXT_APPROVED` só é ligado com o OK do advogado humano.

- [ ] **Step 2: CLAUDE.md** — antes de `## Convenções` acrescentar um bullet (em português, no estilo dos vizinhos) com: a seção 10 prometia 30 dias e o produto bloqueava no mesmo dia (03/10, 05/10 e 07/10/2026 sem e-mail); agora `TERMS_RELEASE` + `termsGateState` + `send-terms-notice` + `terms_notices`; a versão atual entra `informativa` (nada muda sem ordem); o envio real é travado por `TERMS_NOTICE_TEXT_APPROVED`; a regra de que a funcionalidade nova só liga na vigência; o relógio do gate é o do navegador (UX, não segurança).

- [ ] **Step 3: medir o layout do aviso opcional em navegador real** (mesma técnica de 07/10: harness temporário **fora do git**, apagado ao fim). Criar `.tmp-termsgate/` com `index.html`, `main.tsx` (`createRoot(...).render(<><TermsNoticeBanner onOpen={()=>{}} /><TermsGate optionalOpen onCloseOptional={()=>{}} /></>)`), stubs de `useOrg` (`termsState: 'notice'`, `profile: { accepted_terms_at: '2026-09-01T00:00:00Z', terms_version: '2026-10c-accept' }`) e de `useAuth`, e um `vite.config.ts` com `resolve.alias` apontando `@/app/providers/OrgContext` e `@/app/providers/AuthContext` para os stubs e `@` para `src`; subir o Vite na porta 5199 e medir com Playwright (Chromium) em 1920×950, 1366×650, 1366×600 e 375×667: o botão "Aceitar e entrar", "Decidir depois" e "Sair da conta" visíveis; e o **banner** com altura razoável. Esperado: o mesmo comportamento do modal bloqueante (577 px no caso comum). **Apagar** `.tmp-termsgate/` e encerrar o Vite ao final (`taskkill //PID … //T //F`), confirmando com `git status` que só restaram arquivos da mudança.

- [ ] **Step 4: commit.** `git add -- docs/runbooks/aviso-mudanca-termos.md CLAUDE.md`; `git commit -m "docs(termos): runbook do aviso de mudanca e licao no CLAUDE.md" -- docs/runbooks/aviso-mudanca-termos.md CLAUDE.md`

---

## Task 12: verificação final, deploy e prova em produção (sem tocar em cliente)

**Files:** nenhum arquivo de código novo.

- [ ] **Step 1: suítes completas.** `pnpm exec tsc -b`; `pnpm exec eslint` nos arquivos tocados; `pnpm exec vitest run` (todos os arquivos; conferir `Test Files N passed (N)` contra o total, não só a palavra "passed"); `pnpm build`; `cd supabase/functions && deno test --no-check -A --quiet`.

- [ ] **Step 2: baseline de saúde** de todas as funções (`POST` sem autenticação, esperar 4xx, nunca 5xx), guardado antes do deploy.

- [ ] **Step 3: backend, nesta ordem.** (a) Migration 604 já aplicada na Task 7. (b) Subir `_shared/brt-time.ts` (se divergir), `_shared/transactional-templates.ts`, `_shared/terms-notice-run.ts`, depois `send-transactional-email/index.ts` e `send-terms-notice/index.ts` (função **nova**: criar a pasta no volume), com **backup** `.bak_<ts>` dos arquivos que já existem, `md5sum` com CRLF normalizado conferido nos dois lados e `restart` do container de functions (**não** há variável de ambiente nova; `TERMS_NOTICE_TEXT_APPROVED` **não** é definida). (c) Comparar o boot-health de todas as funções com o baseline (nenhuma regressão, nenhum 5xx; `send-terms-notice` responde 403 sem token).

- [ ] **Step 4: frontend.** `git push origin main`; disparar o deploy do `dizpara-front`; confirmar por **imagem e container novos** e por **string literal nova no chunk publicado** (`terms-gate-changes` já existia; usar `Decidir depois` e `Dispensar aviso`), container `healthy`.

- [ ] **Step 5: provar que NADA mudou para os usuários** (a versão atual é `informativa`): conferir no bundle publicado `kind:"informativa"`; abrir a plataforma com a conta de teste do **dono** só se ele autorizar (o login de teste é a conta dele); caso contrário, a prova é o teste `termsGate.test.ts` ("SEM passar release/versão: versão anterior bloqueia") e a ausência do banner.

- [ ] **Step 6: provas do backend em produção, sem enviar nada a cliente** (pela rede interna do Kong, com o token lido dentro do container, sem imprimir):
  1. `dry_run` com `version: "2026-11-accept"`, `effective_at` = agora + 31 dias, `changes: ["teste"]` → `eligible` = nº de usuários em versão anterior a `2026-11-accept`, e-mails **mascarados**, `terms_notices` **sem nenhuma linha nova**.
  2. Pedido com vigência de 29 dias → **422** com a mensagem dos 30 dias.
  3. Envio **real** sem `TERMS_NOTICE_TEXT_APPROVED` → **412** (a trava funciona); nenhuma linha em `terms_notices`.
  4. Sem token → 403; com token errado → 403.
  5. `test_recipient` com o endereço **que o dono informar** → 1 e-mail `[TESTE]`; conferir `transactional_send_log` (`send_type = terms_update_notice`) e que `terms_notices` continua sem linhas.
  6. Confirmar nos logs do container que nenhum e-mail completo nem token apareceu.

- [ ] **Step 7: registrar.** Atualizar a memória do projeto e o plano com o que foi provado e o que **não** foi (envio real; aplicação à `10d`). **Não** ligar `TERMS_NOTICE_TEXT_APPROVED` nem marcar nenhuma versão como `relevante` sem ordem expressa do dono e texto aprovado.

---

## Auto-revisão do plano

- **Cobertura do spec:** duas datas e dois tipos (T1), três estados (T2–T3), modo `optional`/banner/páginas (T4–T6), tabela de prova (T7), e-mail (T8), função com guardas, dry_run, test_recipient e orçamento (T9–T10), runbook/regra de produto (T11), provas em produção (T12). Decisões 1–3 do spec: R1–R3. Diferenças: R4–R7.
- **Placeholders:** nenhum "TBD"; o texto do e-mail é um rascunho **marcado** como pendente de aprovação, com trava de processo.
- **Consistência de nomes:** `TERMS_RELEASE`, `termsGateState`/`TermsGateState`, `termsState`, `formatTermsDate`, `termsEffectiveLine`, `terms_notices`, `send-terms-notice`, `terms_update_notice`, `TERMS_NOTICE_TEXT_APPROVED`, `parseNoticeRequest`/`runNotice`/`runTestSend`/`NoticeDeps` — iguais em todas as tarefas.
- **Review Focus:** itens 1–5 têm teste nas Tasks 2, 4, 7 e 9.
