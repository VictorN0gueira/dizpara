# Toggle de Tema (Claro/Escuro) — Fase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adicionar um toggle de tema claro/escuro persistido por usuário, e ativar de fato o dark mode (hoje morto/nunca exercitado) no shell do app e nas telas de maior tráfego, incluindo o editor de fluxo das Automações.

**Architecture:** `ThemeContext` novo (lê `profiles.theme_preference` via `useOrg()`, aplica classe `dark` no `<html>`, persiste em `localStorage` + Supabase) + script inline anti-flash no `index.html` + `ThemeToggle` component (`@phosphor-icons/react`) encaixado no `Header.tsx` existente (realinhamento automático via flex já existente) e nos navs públicos de Landing. Cada tela da Fase 1 recebe uma auditoria pontual trocando cor chumbada (`zinc-*`/`gray-*`/`slate-*`/hex) pelos tokens semânticos já definidos em `src/index.css` (`bg-card`, `text-foreground`, `border-border`, `bg-muted`, `text-muted-foreground`).

**Tech Stack:** React + TypeScript + Vite + Tailwind (`darkMode: ['class']`) + Supabase + Vitest.

**Spec:** `docs/superpowers/specs/2026-08-03-dark-mode-toggle-design.md`

**Decisões confirmadas durante o planejamento** (fora do spec original):
- `Auth.tsx` (tela de login) fica **fora deste recurso inteiro** — é um visual fixo "espacial" intencional, sem tokens, e continua assim.
- `FlowNodePalette.tsx` (cores de categoria dos nós) ganha pares claro/escuro de verdade.
- `EdgeInsertPanel.tsx` (painel "inserir nó") ganha tratamento claro/escuro completo, não fica fixo.

---

### Task 1: Migration + tipo `DbProfile`

**Files:**
- Create: `supabase/migrations/436_profile_theme_preference.sql`
- Modify: `src/types/database.ts:122-133` (interface `DbProfile`)

- [ ] **Step 1: Escrever a migration**

```sql
-- ─────────────────────────────────────────────────────────────────────────────
-- 436: Preferência de tema (claro/escuro) por usuário
--
-- Cada usuário tem sua própria escolha, independente dos outros membros da
-- mesma org (não é uma configuração de org). NULL = a pessoa nunca escolheu
-- manualmente ainda — nesse caso o frontend segue prefers-color-scheme do
-- sistema.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.profiles
  ADD COLUMN theme_preference text NULL
  CHECK (theme_preference IN ('light', 'dark'));
```

- [ ] **Step 2: Dry-run contra o banco de produção (self-hosted, via SSH)**

Seguir o padrão já estabelecido no repo: rodar o SQL acima entre `BEGIN;`/`ROLLBACK;` via `docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres` antes de aplicar de verdade.

- [ ] **Step 3: Atualizar o tipo `DbProfile`**

Em `src/types/database.ts`, dentro da interface (linha ~122):

```ts
export interface DbProfile {
  id: string
  org_id: string
  name: string
  role: OrgRole
  avatar_url: string | null
  accepted_terms_at: string | null
  terms_version: string | null
  permissions: Partial<Record<PermissionKey, boolean>>
  theme_preference: 'light' | 'dark' | null
  created_at: string
  updated_at: string
}
```

- [ ] **Step 4: Aplicar a migration de verdade em produção (sem o wrapper BEGIN/ROLLBACK)**

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/436_profile_theme_preference.sql src/types/database.ts
git commit -m "feat(db): coluna profiles.theme_preference para o toggle de tema"
```

---

### Task 2: Lógica pura de resolução de tema (`src/lib/theme.ts`) + testes

**Files:**
- Create: `src/lib/theme.ts`
- Test: `src/lib/__tests__/theme.test.ts`

- [ ] **Step 1: Escrever os testes que falham primeiro**

```ts
// src/lib/__tests__/theme.test.ts
import { describe, it, expect } from 'vitest'
import { computeBootTheme, reconcileProfileTheme } from '../theme'

describe('computeBootTheme', () => {
  it('usa o valor salvo quando existe, ignorando o sistema', () => {
    expect(computeBootTheme('dark', false)).toBe('dark')
    expect(computeBootTheme('light', true)).toBe('light')
  })

  it('cai pro sistema quando não há valor salvo', () => {
    expect(computeBootTheme(null, true)).toBe('dark')
    expect(computeBootTheme(null, false)).toBe('light')
  })

  it('ignora valor salvo inválido e cai pro sistema', () => {
    expect(computeBootTheme('sistema', true)).toBe('dark')
    expect(computeBootTheme('sistema', false)).toBe('light')
  })
})

describe('reconcileProfileTheme', () => {
  it('retorna null quando o perfil não tem preferência salva', () => {
    expect(reconcileProfileTheme('light', null)).toBeNull()
  })

  it('retorna null quando a preferência do perfil já é a atual', () => {
    expect(reconcileProfileTheme('dark', 'dark')).toBeNull()
  })

  it('retorna a preferência do perfil quando difere da atual', () => {
    expect(reconcileProfileTheme('light', 'dark')).toBe('dark')
  })
})
```

- [ ] **Step 2: Rodar e confirmar que falha**

Run: `npx vitest run src/lib/__tests__/theme.test.ts`
Expected: FAIL — `Cannot find module '../theme'`

- [ ] **Step 3: Implementar `src/lib/theme.ts`**

```ts
export type Theme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'dizpara-theme'

// Mesma lógica do script inline em index.html (não pode ser importada ali —
// aquele script roda antes do bundle, precisa ser JS puro). Mantenha os dois
// em sincronia se esta função mudar.
export function computeBootTheme(storedValue: string | null, prefersDark: boolean): Theme {
  if (storedValue === 'light' || storedValue === 'dark') return storedValue
  return prefersDark ? 'dark' : 'light'
}

// A preferência salva no perfil (ex.: escolhida em outro dispositivo) só
// dispara uma mudança quando difere do que já está aplicado agora.
export function reconcileProfileTheme(current: Theme, profileTheme: Theme | null): Theme | null {
  if (!profileTheme || profileTheme === current) return null
  return profileTheme
}
```

- [ ] **Step 4: Rodar e confirmar que passa**

Run: `npx vitest run src/lib/__tests__/theme.test.ts`
Expected: PASS (6/6)

- [ ] **Step 5: Commit**

```bash
git add src/lib/theme.ts src/lib/__tests__/theme.test.ts
git commit -m "feat: logica pura de resolucao de tema (boot + reconciliacao de perfil)"
```

---

### Task 3: Script anti-flash no `index.html`

**Files:**
- Modify: `index.html:5` (logo após a meta viewport)

- [ ] **Step 1: Inserir o script inline síncrono, antes de qualquer outro `<script>`/`<style>`**

Em `index.html`, imediatamente após a linha 5 (`<meta name="viewport" ...>`):

```html
    <!-- Aplica a classe `dark` ANTES do React montar, evita flash de tema
         errado. Espelha computeBootTheme() de src/lib/theme.ts — precisa ser
         JS puro porque roda antes do bundle carregar. -->
    <script>
      (function () {
        try {
          var stored = localStorage.getItem('dizpara-theme')
          var isDark = stored === 'dark' || (stored !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches)
          if (isDark) document.documentElement.classList.add('dark')
        } catch (e) {}
      })()
    </script>
```

- [ ] **Step 2: Verificar manualmente**

Run: `pnpm dev`, abrir `http://localhost:5173` com o DevTools em "Emulate CSS prefers-color-scheme: dark" — a página deve carregar sem nenhum flash branco antes do dark aplicar (`<html>` já deve ter `class="dark"` no primeiro paint, visível no Elements panel).

- [ ] **Step 3: Commit**

```bash
git add index.html
git commit -m "feat: script anti-flash de tema no index.html"
```

---

### Task 4: `ThemeContext` + `ThemeProvider`

**Files:**
- Create: `src/contexts/ThemeContext.tsx`

- [ ] **Step 1: Implementar**

```tsx
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useOrg } from './OrgContext'
import { useAuth } from './AuthContext'
import { supabase } from '@/lib/supabase'
import { toast } from 'sonner'
import { computeBootTheme, reconcileProfileTheme, THEME_STORAGE_KEY, type Theme } from '@/lib/theme'

interface ThemeContextValue {
  theme: Theme
  setTheme: (theme: Theme) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { profile } = useOrg()
  const { user } = useAuth()
  const [theme, setThemeState] = useState<Theme>(() =>
    computeBootTheme(localStorage.getItem(THEME_STORAGE_KEY), window.matchMedia('(prefers-color-scheme: dark)').matches)
  )

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    localStorage.setItem(THEME_STORAGE_KEY, theme)
  }, [theme])

  // Perfil carregado com preferência salva (ex.: escolhida em outro
  // dispositivo) — aplica por cima do palpite inicial de sistema/localStorage.
  useEffect(() => {
    const next = reconcileProfileTheme(theme, profile?.theme_preference ?? null)
    if (next) setThemeState(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.theme_preference])

  function setTheme(next: Theme) {
    setThemeState(next)
    if (!user) return
    supabase.from('profiles').update({ theme_preference: next }).eq('id', user.id)
      .then(({ error }) => {
        if (error) toast.error('Não foi possível salvar sua preferência de tema — pode não persistir em outro dispositivo.')
      })
  }

  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme deve ser usado dentro de ThemeProvider')
  return ctx
}
```

- [ ] **Step 2: Type-check**

Run: `pnpm build`
Expected: sem erros novos (o arquivo ainda não é usado em lugar nenhum, mas deve compilar sozinho)

- [ ] **Step 3: Commit**

```bash
git add src/contexts/ThemeContext.tsx
git commit -m "feat: ThemeContext com persistencia por usuario"
```

---

### Task 5: Componente `ThemeToggle`

**Files:**
- Create: `src/components/ui/theme-toggle.tsx`

- [ ] **Step 1: Implementar**

Adaptado do design enviado pelo usuário — mesmo layout/proporções, ícones trocados pro Phosphor (já é a lib do projeto, evita duplicar com `lucide-react`), sem estado local (lê/escreve via `useTheme()`), `<button>` real com `aria-label` dinâmico.

```tsx
import { Moon, Sun } from '@phosphor-icons/react'
import { useTheme } from '@/contexts/ThemeContext'
import { cn } from '@/lib/utils'

interface ThemeToggleProps {
  className?: string
}

export function ThemeToggle({ className }: ThemeToggleProps) {
  const { theme, setTheme } = useTheme()
  const isDark = theme === 'dark'

  return (
    <button
      type="button"
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
      aria-label={isDark ? 'Mudar para tema claro' : 'Mudar para tema escuro'}
      className={cn(
        'flex w-16 h-8 p-1 rounded-full transition-colors duration-300 flex-shrink-0',
        isDark ? 'bg-zinc-950 border border-zinc-800' : 'bg-white border border-zinc-200',
        className,
      )}
    >
      <div className="flex justify-between items-center w-full">
        <div
          className={cn(
            'flex justify-center items-center w-6 h-6 rounded-full transition-transform duration-300',
            isDark ? 'translate-x-0 bg-zinc-800' : 'translate-x-8 bg-gray-200',
          )}
        >
          {isDark
            ? <Moon className="w-4 h-4 text-white" weight="regular" />
            : <Sun className="w-4 h-4 text-gray-700" weight="regular" />}
        </div>
        <div
          className={cn(
            'flex justify-center items-center w-6 h-6 rounded-full transition-transform duration-300',
            isDark ? 'bg-transparent' : '-translate-x-8',
          )}
        >
          {isDark
            ? <Sun className="w-4 h-4 text-gray-500" weight="regular" />
            : <Moon className="w-4 h-4 text-black" weight="regular" />}
        </div>
      </div>
    </button>
  )
}
```

- [ ] **Step 2: Commit**

```bash
git add src/components/ui/theme-toggle.tsx
git commit -m "feat: componente ThemeToggle"
```

---

### Task 6: Ligar o `ThemeProvider` em `main.tsx`

**Files:**
- Modify: `src/main.tsx`

- [ ] **Step 1: Adicionar o import**

```ts
import { ThemeProvider } from '@/contexts/ThemeContext'
```

- [ ] **Step 2: Envolver `App` (dentro do `OrgProvider`, precisa de `useOrg()`)**

Trocar (linhas 68-85):

```tsx
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Sentry.ErrorBoundary fallback={FallbackComponent} showDialog={false}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <OrgProvider>
            <App />
            <PlanChangeNotification />
            <Toaster
              position="bottom-right"
              toastOptions={{ style: { fontFamily: 'Montserrat, sans-serif' } }}
            />
          </OrgProvider>
        </AuthProvider>
      </QueryClientProvider>
    </Sentry.ErrorBoundary>
  </StrictMode>,
)
```

Por:

```tsx
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Sentry.ErrorBoundary fallback={FallbackComponent} showDialog={false}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <OrgProvider>
            <ThemeProvider>
              <App />
              <PlanChangeNotification />
              <Toaster
                position="bottom-right"
                toastOptions={{ style: { fontFamily: 'Montserrat, sans-serif' } }}
              />
            </ThemeProvider>
          </OrgProvider>
        </AuthProvider>
      </QueryClientProvider>
    </Sentry.ErrorBoundary>
  </StrictMode>,
)
```

- [ ] **Step 3: `pnpm build` e verificar que compila**

- [ ] **Step 4: Commit**

```bash
git add src/main.tsx
git commit -m "feat: monta ThemeProvider em main.tsx"
```

---

### Task 7: Toggle no `Header.tsx` (shell do app)

**Files:**
- Modify: `src/components/layout/Header.tsx`

- [ ] **Step 1: Import**

```ts
import { ThemeToggle } from '@/components/ui/theme-toggle'
```

- [ ] **Step 2: Inserir o toggle no container flex existente, antes do sino**

Em `src/components/layout/Header.tsx:404-406`, trocar:

```tsx
        {/* Sino de notificações */}
        <NotificationBell />
```

Por:

```tsx
        <ThemeToggle />

        {/* Sino de notificações */}
        <NotificationBell />
```

Esse container (`<div className="flex items-center gap-2 ml-auto flex-shrink-0">`, linha 349) já reposiciona sino/avatar sozinho quando o badge de cota de WhatsApp aparece/some por plano — o toggle herda esse comportamento automaticamente.

- [ ] **Step 3: Verificação manual**

Run: `pnpm dev`, logar como uma org Básico (1 badge de cota) e uma org com WhatsApp (2 badges) — o toggle deve ficar sempre entre os badges e o sino, sem sobrepor nada, nos dois casos.

- [ ] **Step 4: Commit**

```bash
git add src/components/layout/Header.tsx
git commit -m "feat: toggle de tema no header do app"
```

---

### Task 8: Corrigir `Sidebar.tsx`

**Files:**
- Modify: `src/components/layout/Sidebar.tsx`

- [ ] **Step 1: Aplicar as trocas abaixo (linha → de/para)**

| Linha | De | Para |
|---|---|---|
| 218 | `bg-white dark:bg-zinc-950` | `bg-card` |
| 218 | `border-r border-zinc-200 dark:border-zinc-800` | `border-r border-border` |
| 225 | `border-b border-zinc-100 dark:border-zinc-800/80` | `border-b border-border` |
| 230 | `text-zinc-900 dark:text-white` | `text-foreground` |
| 253 | `bg-zinc-100 dark:bg-zinc-800` (separador não-admin) | `bg-border` |
| 264 | `hover:bg-zinc-100 dark:hover:bg-zinc-800/60` | `hover:bg-muted` |
| 266-267 | ramo zinc de `text-zinc-400 dark:text-zinc-500` | `text-muted-foreground` |
| 277, 281 | ramo zinc de `text-zinc-400 dark:text-zinc-500` (CaretRight/CaretDown) | `text-muted-foreground` |
| 326 | `text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100` | `text-muted-foreground hover:bg-muted hover:text-foreground` |
| 341 | `text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-700 dark:group-hover:text-zinc-300` | `text-muted-foreground group-hover:text-foreground` |
| 346 | `border border-white dark:border-zinc-950` | `border-card` |
| 381 | `border-t border-zinc-100 dark:border-zinc-800` | `border-t border-border` |
| 383 | `text-zinc-400` (sem dark:, incompleto) | `text-muted-foreground` |
| 384 | `bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300` | `bg-muted text-muted-foreground` |
| 389 | `bg-zinc-100 dark:bg-zinc-800` | `bg-muted` |
| 398 | `text-zinc-400` (sem dark:, incompleto) | `text-muted-foreground` |
| 421 | `text-zinc-400` (sem dark:, incompleto) | `text-muted-foreground` |
| 439 | `bg-white dark:bg-zinc-900` | `bg-card` |
| 439 | `border border-zinc-200 dark:border-zinc-700` | `border border-border` |
| 439 | `text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200` (sem dark: na base) | `text-muted-foreground hover:text-foreground` |

Não mexer: linhas 246, 252, 266-267/277/281 ramo `isAdminGrp`, 322, 324-325, 336, 338, 339-340, 347, 357, 365, 393, 416, 418 — cores de marca/admin/status, intencionais.

- [ ] **Step 2: Corrigir o card CTA com inline rgba (linhas 412-413)**

Hoje: `style={{ background: 'rgba(245,158,11,0.08)', borderColor: 'rgba(245,158,11,0.30)' }}` (ramo `needsPlan`) e o par navy equivalente — inline style nunca reage a `dark:`. Trocar para depender da classe `dark` via CSS var, já que o token `--card`/`--muted` já inverte sozinho:

```tsx
style={{
  background: needsPlan ? 'rgba(245,158,11,0.08)' : 'hsl(var(--muted))',
  borderColor: needsPlan ? 'rgba(245,158,11,0.30)' : 'hsl(var(--border))',
}}
```

(mantém o amber fixo por ser cor de status/urgência intencional; só o ramo navy passa a usar os tokens que já se adaptam)

- [ ] **Step 3: `pnpm build`**

- [ ] **Step 4: Commit**

```bash
git add src/components/layout/Sidebar.tsx
git commit -m "fix(dark-mode): tokens semanticos na Sidebar"
```

---

### Task 9: Corrigir `AppLayout.tsx`

**Files:**
- Modify: `src/components/layout/AppLayout.tsx`

- [ ] **Step 1: Aplicar as trocas**

| Linha | De | Para |
|---|---|---|
| 48 | `bg-white dark:bg-zinc-950` | `bg-background` |
| 88 | `bg-zinc-50 dark:bg-zinc-900` (canvas principal, mantém `print:bg-white`) | `bg-muted print:bg-white` |

Não mexer: linhas 55, 66-68, 75-80 — banners de admin/aviso, cores intencionais já com par `dark:` correto.

- [ ] **Step 2: `pnpm build`**

- [ ] **Step 3: Commit**

```bash
git add src/components/layout/AppLayout.tsx
git commit -m "fix(dark-mode): tokens semanticos no AppLayout"
```

---

### Task 10: Corrigir `MobileDrawer.tsx`

**Files:**
- Modify: `src/components/layout/MobileDrawer.tsx`

- [ ] **Step 1: Aplicar as trocas**

| Linha | De | Para |
|---|---|---|
| 132 | `bg-white dark:bg-zinc-950` | `bg-card` |
| 136 | `bg-zinc-300 dark:bg-zinc-700` (drag handle) | `bg-muted-foreground/30` |
| 157 | `text-muted-foreground hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-foreground` | `text-muted-foreground hover:bg-muted hover:text-foreground` |
| 171 | `border-t border-zinc-100 dark:border-zinc-800` | `border-t border-border` |
| 181 | `text-muted-foreground hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-foreground` | `text-muted-foreground hover:bg-muted hover:text-foreground` |
| 195 | `border-t border-zinc-100 dark:border-zinc-800` | `border-t border-border` |

Não mexer: linhas 122 (scrim), 156/180 (tile ativo, brand cyan), 197 (avatar gradient), 207 (sign-out destrutivo) — intencionais.

- [ ] **Step 2: `pnpm build`**

- [ ] **Step 3: Commit**

```bash
git add src/components/layout/MobileDrawer.tsx
git commit -m "fix(dark-mode): tokens semanticos no MobileDrawer"
```

---

### Task 11: Corrigir `Dashboard.tsx`

**Files:**
- Modify: `src/pages/Dashboard.tsx`

- [ ] **Step 1: Único fix — linha 46, entrada `pausada` de `campaignStatusMap`**

De:
```ts
pausada: { label: 'Pausada', color: 'bg-amber-100 text-amber-700' },
```
Para (mesmo padrão das entradas irmãs `agendada`/`concluida`/`erro` nas linhas 43/45/47):
```ts
pausada: { label: 'Pausada', color: 'bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-400' },
```

- [ ] **Step 2: `pnpm build`**

- [ ] **Step 3: Commit**

```bash
git add src/pages/Dashboard.tsx
git commit -m "fix(dark-mode): dark: faltante no badge 'pausada' do Dashboard"
```

---

### Task 12: Corrigir `Leads.tsx`

**Files:**
- Modify: `src/pages/Leads.tsx`

- [ ] **Step 1: Aplicar as trocas**

| Linha | De | Para |
|---|---|---|
| 1447 | `text-blue-400 hover:text-blue-600` (botão fechar do banner LGPD) | `text-blue-400 hover:text-blue-600 dark:text-blue-400 dark:hover:text-blue-200` |
| 1672, 1690, 1705, 1896 | `bg-brand-navy/10 border-brand-navy/40 text-brand-navy` (chip ativo, sem `dark:text-white`) | acrescentar ` dark:text-white` ao final da string (mesmo padrão já usado no próprio arquivo em `ScoreFilterDropdown`, linha 111, e em `LeadDetailModal.tsx:871`) |
| 2297 | `hover:bg-zinc-50 dark:hover:bg-zinc-800/50` | `hover:bg-muted/50` |

Não mexer: 1488 (logo Google), 1829 (dot sobre chip sempre-navy), 1518/1533/1541/1553/1568 (barras de cota, status).

- [ ] **Step 2: `pnpm build`**

- [ ] **Step 3: Commit**

```bash
git add src/pages/Leads.tsx
git commit -m "fix(dark-mode): tokens semanticos e dark: faltante em Leads.tsx"
```

---

### Task 13: Corrigir `LeadDetailModal.tsx`

**Files:**
- Modify: `src/components/features/leads/LeadDetailModal.tsx`

- [ ] **Step 1: Aplicar as trocas — 3 ícones de timeline com `dark:bg-*` mas sem `dark:text-*`**

| Linha | De | Para |
|---|---|---|
| 581 | `bg-amber-100 text-amber-500 dark:bg-amber-950/40` | `bg-amber-100 text-amber-500 dark:bg-amber-950/40 dark:text-amber-400` |
| 596 | `bg-green-100 text-green-600 dark:bg-green-950/40` (ramo WhatsApp) | `bg-green-100 text-green-600 dark:bg-green-950/40 dark:text-green-400` |
| 619 | `bg-purple-100 text-purple-600 dark:bg-purple-950/40` | `bg-purple-100 text-purple-600 dark:bg-purple-950/40 dark:text-purple-400` |
| 620 | `bg-green-100 text-green-600 dark:bg-green-950/40` (ramo else) | `bg-green-100 text-green-600 dark:bg-green-950/40 dark:text-green-400` |

Não mexer: 38 (dot fixo), 617 (brand cyan), 666/674/82/671/1098 (scrim e gradiente da hero, fixos), 782 (já pareado), 942 (brand WhatsApp), 871/1290 (já corretos — referência).

- [ ] **Step 2: `pnpm build`**

- [ ] **Step 3: Commit**

```bash
git add src/components/features/leads/LeadDetailModal.tsx
git commit -m "fix(dark-mode): dark:text faltante em icones de timeline do LeadDetailModal"
```

---

### Task 14: Corrigir `Pipeline.tsx`

**Files:**
- Modify: `src/pages/Pipeline.tsx`

- [ ] **Step 1: Aplicar as trocas**

| Linha | De | Para |
|---|---|---|
| 164 | `bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700` | `bg-muted text-muted-foreground hover:bg-muted/70` |
| 202 | `border-dashed border-zinc-300 dark:border-zinc-700` | `border-dashed border-border` |
| 590 | `bg-zinc-100 dark:bg-zinc-800` (pill inativo mobile) | `bg-muted` |

Não mexer: 592/594 (`stage.color`, cor customizada por org, não é tema).

`src/components/features/pipeline/LeadCardParts.tsx` já está 100% correto (auditado, zero ocorrências de cor chumbada) — sem tarefa aqui.

- [ ] **Step 2: `pnpm build`**

- [ ] **Step 3: Commit**

```bash
git add src/pages/Pipeline.tsx
git commit -m "fix(dark-mode): tokens semanticos no Pipeline"
```

---

### Task 15: Corrigir `Campaigns.tsx`

**Files:**
- Modify: `src/pages/Campaigns.tsx`

- [ ] **Step 1: Único fix — linha 672**

De: `hover:bg-zinc-50 dark:hover:bg-zinc-800/50`
Para: `hover:bg-muted/50`

(alinha com o padrão já usado no resto do mesmo arquivo, ex. linha 848 `hover:bg-muted/20`)

- [ ] **Step 2: `pnpm build`**

- [ ] **Step 3: Commit**

```bash
git add src/pages/Campaigns.tsx
git commit -m "fix(dark-mode): hover chumbado em Campaigns.tsx"
```

---

### Task 16: Corrigir `CampaignCreateModal.tsx`

**Files:**
- Modify: `src/components/features/campaigns/CampaignCreateModal.tsx`

Arquivo de referência (128+ ocorrências já corretas) — só sobraram 2 padrões.

- [ ] **Step 1: Thumb branco do toggle-switch (10 ocorrências) — linhas 1987, 3309, 3506, 3544, 3574, 3762, 3782, 3828, 3866, 3910**

De: `w-4 h-4 rounded-full bg-white shadow-sm transition-transform`
Para: `w-4 h-4 rounded-full bg-background shadow-sm transition-transform`

- [ ] **Step 2: Botão "Setor" (2 ocorrências) — linhas 2191 e 2533**

De: `text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200`
Para: `text-muted-foreground hover:text-foreground`

Não mexer: 1719 (scrim), 1726/1738-1786 (painel esquerdo sempre-navy, fixo por design), 3675 (chip amber de status).

- [ ] **Step 2: `pnpm build`**

- [ ] **Step 3: Commit**

```bash
git add src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "fix(dark-mode): 2 padroes remanescentes no CampaignCreateModal"
```

---

### Task 17: Corrigir `CampaignDetail.tsx`

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`

- [ ] **Step 1: Banner de conflito de agendamento (linha 970) — prioridade alta, texto quase invisível no claro**

De:
```tsx
className="flex items-start gap-2 rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-4 py-3 text-sm text-yellow-200"
```
Para (mesmo padrão dos outros 5 banners do arquivo, linhas 1082/1097/1111/1125/1139):
```tsx
className="flex items-start gap-2 rounded-lg border border-yellow-200 dark:border-yellow-800/50 bg-yellow-50 dark:bg-yellow-950/30 px-4 py-3 text-sm text-yellow-800 dark:text-yellow-200"
```

- [ ] **Step 2: Badge de tag (linha 1777) — falta o par dark da borda**

De: `text-green-700 bg-green-100 border-green-200 dark:bg-green-900/30 dark:text-green-400`
Para: `text-green-700 bg-green-100 border-green-200 dark:bg-green-900/30 dark:text-green-400 dark:border-green-800`

Não mexer: 1638 (spinner sobre círculo colorido fixo), 2235 (letterbox de vídeo, preto intencional), 808-809 (cores de gráfico Recharts).

- [ ] **Step 3: `pnpm build`**

- [ ] **Step 4: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "fix(dark-mode): banner de conflito ilegivel no claro + badge sem dark:border"
```

---

### Task 18: Corrigir `Automations.tsx` + `FlowEditor.tsx` (canvas)

**Files:**
- Modify: `src/pages/Automations.tsx`
- Modify: `src/components/features/flow-editor/FlowEditor.tsx`

- [ ] **Step 1: `Automations.tsx` linha 1256 — wrapper fullscreen do editor**

De: `className="fixed inset-0 z-40 bg-white flex flex-col"`
Para: `className="fixed inset-0 z-40 bg-background flex flex-col"`

- [ ] **Step 2: `FlowEditor.tsx` — importar `useTheme`**

```ts
import { useTheme } from '@/contexts/ThemeContext'
```

Dentro do componente, adicionar:
```ts
const { theme } = useTheme()
```

- [ ] **Step 3: `FlowEditor.tsx` linha 739 — cor da aresta padrão (hex fixo, sem variante escura)**

De:
```tsx
defaultEdgeOptions={{ type: 'default', style: { strokeWidth: 2, stroke: '#94a3b8' } }}
```
Para:
```tsx
defaultEdgeOptions={{ type: 'default', style: { strokeWidth: 2, stroke: theme === 'dark' ? '#64748b' : '#94a3b8' } }}
```

- [ ] **Step 4: `FlowEditor.tsx` linha 747 — cor dos pontos de fundo do canvas**

De:
```tsx
<Background variant={BackgroundVariant.Dots} gap={20} size={1.5} color="#cbd5e1" />
```
Para:
```tsx
<Background variant={BackgroundVariant.Dots} gap={20} size={1.5} color={theme === 'dark' ? '#475569' : '#cbd5e1'} />
```

- [ ] **Step 5: `pnpm build`**

- [ ] **Step 6: Commit**

```bash
git add src/pages/Automations.tsx src/components/features/flow-editor/FlowEditor.tsx
git commit -m "fix(dark-mode): canvas do editor de fluxo (fundo, aresta, pontos)"
```

---

### Task 19: Corrigir `FlowConfigPanel.tsx`

**Files:**
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx`

Este arquivo tem **zero dark mode** no corpo (só o box de pendências, linhas 456-462, já está correto). A causa raiz são 3 constantes compartilhadas usadas em ~40+ lugares.

- [ ] **Step 1: Corrigir as 3 constantes compartilhadas (linhas 177-179)**

De:
```ts
const inputCls = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300'
const textareaCls = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300'
const labelCls = 'block text-xs font-medium text-slate-600 mb-1'
```
Para:
```ts
const inputCls = 'w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300 dark:focus:ring-slate-600'
const textareaCls = 'w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300 dark:focus:ring-slate-600'
const labelCls = 'block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1'
```

- [ ] **Step 2: Demais ocorrências pontuais**

| Linha | De | Para |
|---|---|---|
| 217 | `bg-slate-100 text-slate-600 hover:bg-indigo-50 hover:text-indigo-700 border-slate-200` | acrescentar `dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-300` |
| 391 | `text-slate-400` | acrescentar `dark:text-slate-500` |
| 417 | `text-slate-600` | acrescentar `dark:text-slate-300` |
| 420 | `text-slate-700` | acrescentar `dark:text-slate-300` |
| 425 | `border-b border-slate-200` | acrescentar `dark:border-slate-700` |
| 426, 432 | `text-slate-400` | acrescentar `dark:text-slate-500` |
| 437 | `border border-slate-200 bg-slate-50` | acrescentar `dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200` |
| 645-675 | `border-slate-200`, `bg-slate-50`, `text-slate-500`, `text-slate-400` (PrevNodeOutputPanel) | acrescentar `dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400`/`dark:text-slate-500` conforme o caso |
| 758 | `text-slate-400` | acrescentar `dark:text-slate-500` |
| 825, 1217, 1867, 1872 | `text-slate-500 bg-slate-50` | acrescentar `dark:text-slate-400 dark:bg-slate-800/60` |
| 832 | `text-slate-400 bg-slate-50` | acrescentar `dark:text-slate-500 dark:bg-slate-800/60` |
| 910, 1850 | `text-slate-400 hover:text-red-500` | acrescentar `dark:text-slate-500 dark:hover:text-red-400` |
| 920, 1862 | `text-slate-500 hover:text-slate-700 border-dashed border-slate-300 hover:bg-slate-50` | acrescentar `dark:text-slate-400 dark:hover:text-slate-200 dark:border-slate-600 dark:hover:bg-slate-800` |
| 970 | `border-slate-400 bg-slate-100 text-slate-800` (selecionado) | acrescentar `dark:border-slate-500 dark:bg-slate-700 dark:text-slate-100` |
| 971 | `border-slate-200 bg-white text-slate-500 hover:bg-slate-50` (não selecionado) | acrescentar `dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400 dark:hover:bg-slate-700` |
| 1346 | `border-slate-900 bg-slate-100` (selecionado) | acrescentar `dark:border-slate-100 dark:bg-slate-700` |
| 1355 | `border-slate-200 text-slate-500` (não selecionado) | acrescentar `dark:border-slate-700 dark:text-slate-400` |
| 1368 | `text-slate-400` | acrescentar `dark:text-slate-500` |
| 1744, 1814 | `text-amber-700 bg-amber-50 border-amber-200` (sem par dark, diferente do L456) | acrescentar `dark:text-amber-300 dark:bg-amber-900/20 dark:border-amber-700/50` |
| 1867 | `text-amber-600 bg-amber-50` | acrescentar `dark:text-amber-400 dark:bg-amber-900/20` |

- [ ] **Step 3: `pnpm build`**

- [ ] **Step 4: Commit**

```bash
git add src/components/features/flow-editor/FlowConfigPanel.tsx
git commit -m "fix(dark-mode): FlowConfigPanel (constantes compartilhadas + ocorrencias pontuais)"
```

---

### Task 20: Corrigir `FlowNodePalette.tsx` + `types.ts` (cores de categoria)

**Files:**
- Modify: `src/components/features/flow-editor/types.ts`
- Modify: `src/components/features/flow-editor/FlowNodePalette.tsx`

- [ ] **Step 1: `types.ts` — dar par escuro pra cada família de cor de categoria**

Em `TRIGGER_NODES` (todas as 10 entradas, mesmo trio repetido):
```ts
color: 'text-amber-700',
bgColor: 'bg-amber-50',
borderColor: 'border-amber-300',
```
Para:
```ts
color: 'text-amber-700 dark:text-amber-300',
bgColor: 'bg-amber-50 dark:bg-amber-950/30',
borderColor: 'border-amber-300 dark:border-amber-800',
```

Em `ACTION_RESOURCES` (linhas 348-354), por família de cor:
- `text-blue-700` / `bg-blue-50` / `border-blue-300` (lead, tag, group, campaign, email) → `text-blue-700 dark:text-blue-300` / `bg-blue-50 dark:bg-blue-950/30` / `border-blue-300 dark:border-blue-800`
- `text-green-700` / `bg-green-50` / `border-green-300` (whatsapp) → `text-green-700 dark:text-green-300` / `bg-green-50 dark:bg-green-950/30` / `border-green-300 dark:border-green-800`
- `text-cyan-700` / `bg-cyan-50` / `border-cyan-300` (http) → `text-cyan-700 dark:text-cyan-300` / `bg-cyan-50 dark:bg-cyan-950/30` / `border-cyan-300 dark:border-cyan-800`

Em `LOGIC_NODES`:
- `text-violet-700` / `bg-violet-50` / `border-violet-300` (condition, split) → `text-violet-700 dark:text-violet-300` / `bg-violet-50 dark:bg-violet-950/30` / `border-violet-300 dark:border-violet-800`
- `text-slate-600` / `bg-slate-50` / `border-slate-300` (delay/else) → `text-slate-600 dark:text-slate-300` / `bg-slate-50 dark:bg-slate-800` / `border-slate-300 dark:border-slate-700`

- [ ] **Step 2: `FlowNodePalette.tsx` linhas 163-165 — entrada `ai_agent`, hardcoded inline no próprio arquivo**

De:
```tsx
color="text-violet-600"
bgColor="bg-violet-50"
borderColor="border-violet-200"
```
Para:
```tsx
color="text-violet-600 dark:text-violet-300"
bgColor="bg-violet-50 dark:bg-violet-950/30"
borderColor="border-violet-200 dark:border-violet-800"
```

- [ ] **Step 3: `FlowNodePalette.tsx` linhas 50-51 — remover o hack de brilho, agora redundante**

De:
```tsx
transition-all hover:shadow-sm hover:brightness-95 dark:hover:brightness-125 select-none
dark:bg-opacity-90
${bgColor} ${borderColor}
```
Para:
```tsx
transition-all hover:shadow-sm hover:brightness-95 select-none
${bgColor} ${borderColor}
```

- [ ] **Step 4: `pnpm build`**

- [ ] **Step 5: Commit**

```bash
git add src/components/features/flow-editor/types.ts src/components/features/flow-editor/FlowNodePalette.tsx
git commit -m "fix(dark-mode): pares claro/escuro reais nas cores de categoria da paleta de nos"
```

---

### Task 21: Corrigir `FlowManualRunModal.tsx`

**Files:**
- Modify: `src/components/features/flow-editor/FlowManualRunModal.tsx`

Arquivo com **zero `dark:`** hoje.

- [ ] **Step 1: Aplicar as trocas**

| Linha | De | Para |
|---|---|---|
| 147 | `bg-white rounded-2xl shadow-2xl` | `bg-card rounded-2xl shadow-2xl` |
| 150 | `text-gray-900` | `text-foreground` |
| 154 | `text-gray-400 hover:text-gray-600 hover:bg-gray-100` | `text-muted-foreground hover:text-foreground hover:bg-muted` |
| 159 | `text-gray-500` | `text-muted-foreground` |
| 169, 191 | `border-gray-200 hover:border-gray-300` | `border-border hover:border-muted-foreground/30` |
| 174, 196 | `border-gray-400` | `border-muted-foreground/40` |
| 181, 203 | `text-gray-500` | `text-muted-foreground` |
| 182, 204 | `text-gray-700` | `text-foreground` |
| 214, 252 | `text-gray-900` | `text-foreground` |
| 215, 253 | `text-gray-500` | `text-muted-foreground` |
| 221 | `text-gray-400 hover:text-gray-600` | `text-muted-foreground hover:text-foreground` |
| 228 | `text-gray-400` | `text-muted-foreground` |
| 236 | `border-gray-300` | `border-input bg-background` |
| 244 | `bg-white border-gray-200` | `bg-popover border-border` |
| 250 | `hover:bg-gray-50` | `hover:bg-muted` |
| 268 | `text-amber-700 bg-amber-50 border-amber-200` | acrescentar `dark:text-amber-300 dark:bg-amber-900/20 dark:border-amber-700/50` |
| 275 | `bg-green-50 border-green-200`, `text-green-600`, `text-green-700` | acrescentar `dark:bg-green-950/30 dark:border-green-800`, `dark:text-green-400` (nos dois textos) |
| 280-284 | `border-red-200 bg-red-50`, `text-red-600`, `text-red-700` | acrescentar `dark:border-red-800 dark:bg-red-950/30`, `dark:text-red-400` |
| 290-291 | `text-red-400`, `text-red-700` | acrescentar `dark:text-red-500`, `dark:text-red-400` |

Não mexer: 308 (botão azul de ação, cor de marca), 311 (spinner sobre botão colorido).

- [ ] **Step 2: `pnpm build`**

- [ ] **Step 3: Commit**

```bash
git add src/components/features/flow-editor/FlowManualRunModal.tsx
git commit -m "fix(dark-mode): tokens semanticos no FlowManualRunModal"
```

---

### Task 22: Corrigir `FlowRunsLog.tsx`

**Files:**
- Modify: `src/components/features/flow-editor/FlowRunsLog.tsx`

Arquivo com **zero `dark:`** hoje.

- [ ] **Step 1: `StatusBadge` (linhas 55-82) — acrescentar par escuro a cada status**

| Status | De | Para |
|---|---|---|
| running | `bg-blue-100 text-blue-700` | acrescentar `dark:bg-blue-900/40 dark:text-blue-400` |
| success | `bg-emerald-100 text-emerald-700` | acrescentar `dark:bg-emerald-900/40 dark:text-emerald-400` |
| error | `bg-red-100 text-red-700` | acrescentar `dark:bg-red-900/40 dark:text-red-400` |
| skipped | `bg-slate-100 text-slate-500` | acrescentar `dark:bg-slate-800 dark:text-slate-400` |
| pending | `bg-amber-100 text-amber-700` | acrescentar `dark:bg-amber-900/40 dark:text-amber-400` |

- [ ] **Step 2: Demais ocorrências**

| Linha | De | Para |
|---|---|---|
| 95 | `text-slate-400` | acrescentar `dark:text-slate-500` |
| 103, 138 | `border-b border-slate-100` | acrescentar `dark:border-slate-800` |
| 108 | `hover:bg-slate-50` | acrescentar `dark:hover:bg-slate-800/60` |
| 113-119 | `text-slate-500`, `text-slate-400` | acrescentar `dark:text-slate-400`, `dark:text-slate-500` |
| 146, 151, 156, 161 | `text-slate-600`, `text-slate-500` | acrescentar `dark:text-slate-300`, `dark:text-slate-400` |
| 169 | `text-slate-400 hover:text-slate-600` | acrescentar `dark:text-slate-500 dark:hover:text-slate-300` |
| 180 | `text-slate-400` | acrescentar `dark:text-slate-500` |
| 191 | `bg-slate-50 border-slate-100` | acrescentar `dark:bg-slate-800/60 dark:border-slate-700` |
| 192 | `text-slate-400` | acrescentar `dark:text-slate-500` |
| 241, 250 | `text-slate-400` | acrescentar `dark:text-slate-500` |
| 263, 267 | `text-slate-500`, `text-slate-400` | acrescentar `dark:text-slate-400`, `dark:text-slate-500` |
| 274, 276 | `border-slate-100`, `text-slate-400 bg-slate-50 border-slate-100` | acrescentar `dark:border-slate-700`, `dark:text-slate-500 dark:bg-slate-800/60` |
| 298, 332 | `text-slate-500 hover:text-slate-700 hover:bg-slate-100` | acrescentar `dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800` |
| 319 | `bg-slate-800 text-white` (página ativa) | acrescentar `dark:bg-slate-100 dark:text-slate-900` |
| 320 | `text-slate-500 hover:bg-slate-100` (página inativa) | acrescentar `dark:text-slate-400 dark:hover:bg-slate-800` |

- [ ] **Step 3: `pnpm build`**

- [ ] **Step 4: Commit**

```bash
git add src/components/features/flow-editor/FlowRunsLog.tsx
git commit -m "fix(dark-mode): tokens semanticos no FlowRunsLog"
```

---

### Task 23: Corrigir `EdgeInsertPanel.tsx` (tratamento claro/escuro completo)

**Files:**
- Modify: `src/components/features/flow-editor/EdgeInsertPanel.tsx`

Decisão confirmada: este painel ganha tratamento claro/escuro completo (não fica fixo escuro). O visual escuro atual vira o par `dark:`, com uma versão clara nova usando os tokens já estabelecidos.

- [ ] **Step 1: Painel (linha 35)**

De: `className="bg-[#1a1a2e] border border-slate-700 rounded-2xl shadow-2xl w-[420px] overflow-hidden"`
Para: `className="bg-card dark:bg-[#1a1a2e] border border-border dark:border-slate-700 rounded-2xl shadow-2xl w-[420px] overflow-hidden"`

- [ ] **Step 2: Cabeçalho (linhas 38-45)**

De:
```tsx
<div className="flex items-center justify-between px-5 py-4 border-b border-slate-700/60">
  <h3 className="text-sm font-semibold text-white">Inserir nó na conexão</h3>
  <button
    className="w-7 h-7 rounded-full bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-slate-400 hover:text-white transition-colors"
    onClick={onClose}
  >
```
Para:
```tsx
<div className="flex items-center justify-between px-5 py-4 border-b border-border dark:border-slate-700/60">
  <h3 className="text-sm font-semibold text-foreground dark:text-white">Inserir nó na conexão</h3>
  <button
    className="w-7 h-7 rounded-full bg-muted hover:bg-muted/70 dark:bg-slate-800 dark:hover:bg-slate-700 flex items-center justify-center text-muted-foreground hover:text-foreground dark:text-slate-400 dark:hover:text-white transition-colors"
    onClick={onClose}
  >
```

- [ ] **Step 3: Busca (linhas 49-59)**

De:
```tsx
<MagnifyingGlass size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
<input
  autoFocus
  type="text"
  value={query}
  onChange={e => setQuery(e.target.value)}
  placeholder="Buscar node…"
  className="w-full pl-7 pr-2 py-1.5 text-[11px] rounded-lg border border-slate-700 bg-slate-800 text-slate-200
    placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/40"
/>
```
Para:
```tsx
<MagnifyingGlass size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground dark:text-slate-500" />
<input
  autoFocus
  type="text"
  value={query}
  onChange={e => setQuery(e.target.value)}
  placeholder="Buscar node…"
  className="w-full pl-7 pr-2 py-1.5 text-[11px] rounded-lg border border-input dark:border-slate-700 bg-background dark:bg-slate-800 text-foreground dark:text-slate-200
    placeholder:text-muted-foreground dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/40"
/>
```

- [ ] **Step 4: "Nenhum node encontrado" (linha 63)**

De: `className="text-[11px] text-slate-500 text-center py-4"`
Para: `className="text-[11px] text-muted-foreground dark:text-slate-500 text-center py-4"`

- [ ] **Step 5: Linhas de ação/lógica (linhas 73-83 e 94-104 — mesmo padrão duas vezes)**

De (botão):
```tsx
className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-slate-800/60 border border-slate-700/50
  hover:border-slate-500 hover:bg-slate-800 transition-all text-left"
```
Para:
```tsx
className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-muted/60 dark:bg-slate-800/60 border border-border dark:border-slate-700/50
  hover:border-muted-foreground/40 dark:hover:border-slate-500 hover:bg-muted dark:hover:bg-slate-800 transition-all text-left"
```

De (chip do ícone, linhas 78 e 99):
```tsx
className="w-8 h-8 rounded-lg shrink-0 flex items-center justify-center bg-slate-900"
```
Para:
```tsx
className="w-8 h-8 rounded-lg shrink-0 flex items-center justify-center bg-background dark:bg-slate-900"
```

De (label, linhas 83 e 104): `className="text-[12px] font-medium text-white truncate"`
Para: `className="text-[12px] font-medium text-foreground dark:text-white truncate"`

- [ ] **Step 6: Linha do Agente de IA (linhas 111-121)**

De (botão):
```tsx
className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-slate-800/60 border border-violet-700/40
  hover:border-violet-500/60 hover:bg-slate-800 transition-all text-left"
```
Para:
```tsx
className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-muted/60 dark:bg-slate-800/60 border border-violet-300 dark:border-violet-700/40
  hover:border-violet-400 dark:hover:border-violet-500/60 hover:bg-muted dark:hover:bg-slate-800 transition-all text-left"
```

De (chip do ícone, linha 116): mesma troca do Step 5 (`bg-background dark:bg-slate-900`)
De (label, linha 121): mesma troca do Step 5 (`text-foreground dark:text-white`)

Não mexer: a cor de fundo do backdrop (linha 31, `rgba(0,0,0,0.5)`) — funciona bem nos dois temas como está. `NODE_ACCENT` (cor do ícone via `style={{ border: ... }}` e `color={accent}`) continua fixo por design — é a mesma paleta usada no canvas.

- [ ] **Step 7: `pnpm build`**

- [ ] **Step 8: Commit**

```bash
git add src/components/features/flow-editor/EdgeInsertPanel.tsx
git commit -m "feat(dark-mode): tratamento claro/escuro completo no EdgeInsertPanel"
```

---

### Task 24: Corrigir `AiAgentConfigPanel.tsx`

**Files:**
- Modify: `src/components/features/flow-editor/AiAgentConfigPanel.tsx`

Duplica o mesmo padrão `inputCls`/`textareaCls`/`labelCls` do `FlowConfigPanel.tsx` (não importado, arquivo à parte).

- [ ] **Step 1: Constantes compartilhadas (linhas 18-22)**

De:
```ts
const inputCls = '... border-slate-200 ... focus:ring-slate-300'
const textareaCls = '... border-slate-200 ... focus:ring-slate-300'
const labelCls = '... text-slate-600 ...'
```
Para (mesmo texto ao redor, só adicionando os `dark:`):
```ts
const inputCls = 'w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300 dark:focus:ring-slate-600'
const textareaCls = 'w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300 dark:focus:ring-slate-600'
const labelCls = 'block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1'
```

(Manter exatamente o texto ao redor das classes já existente no arquivo — a tabela acima mostra só a substância da mudança de cor; confira o arquivo real para preservar padding/tamanho exatos já presentes.)

- [ ] **Step 2: Ocorrências pontuais**

| Linha | De | Para |
|---|---|---|
| 65 | `text-slate-400` | acrescentar `dark:text-slate-500` |
| 113 | `text-slate-500 hover:text-slate-700` | acrescentar `dark:text-slate-400 dark:hover:text-slate-200` |
| 120 | `border-l-2 border-slate-100` | acrescentar `dark:border-slate-700` |
| 124 | `text-slate-600` | acrescentar `dark:text-slate-300` |
| 125 | `text-slate-400` | acrescentar `dark:text-slate-500` |
| 133 | `bg-slate-200` (switch track "off") | acrescentar `dark:bg-slate-700` |
| 151 | `text-slate-500` | acrescentar `dark:text-slate-400` |
| 164 | `text-slate-400` | acrescentar `dark:text-slate-500` |
| 177 | `text-red-400 hover:text-red-600` | acrescentar `dark:text-red-500 dark:hover:text-red-400` |

Não mexer: linha 137 (`bg-white`, thumb do switch — mesmo padrão intencional de thumb-sobre-track-colorido usado em todo o app).

- [ ] **Step 3: `pnpm build`**

- [ ] **Step 4: Commit**

```bash
git add src/components/features/flow-editor/AiAgentConfigPanel.tsx
git commit -m "fix(dark-mode): tokens semanticos no AiAgentConfigPanel"
```

---

### Task 25: Toggle + correções em `Landing.tsx`

**Files:**
- Modify: `src/pages/Landing.tsx`

- [ ] **Step 1: Import**

```ts
import { ThemeToggle } from '@/components/ui/theme-toggle'
```

- [ ] **Step 2: Inserir o toggle no nav (canto superior direito), antes do CTA "Entrar"**

Em `src/pages/Landing.tsx:670`, o container `<div className="flex items-center gap-3">` (CTAs) recebe o toggle como primeiro filho:

De:
```tsx
<div className="flex items-center gap-3">
  <Link ...>Entrar</Link>
```
Para:
```tsx
<div className="flex items-center gap-3">
  <ThemeToggle />
  <Link ...>Entrar</Link>
```

- [ ] **Step 3: Header com fundo sólido ao rolar (linha 643)**

De: `bg-white/92 backdrop-blur-md border-b border-border/40 shadow-sm`
Para: `bg-background/92 backdrop-blur-md border-b border-border/40 shadow-sm`

- [ ] **Step 4: Seções com `bg-white` puro (linhas 800, 922, 1019, 1070, 1429)**

Trocar `bg-white` por `bg-background` em cada uma das 5 tags `<section>`/`<footer>` citadas.

- [ ] **Step 5: Cards com `bg-white` puro (linhas 822, 839, 1146, 1284, 1285, 1286, 1353)**

Trocar `bg-white` por `bg-card` em cada um.

- [ ] **Step 6: Linha alternada da tabela de comparação (linha 1307)**

De: `i % 2 === 0 ? 'bg-white' : 'bg-muted/20'`
Para: `i % 2 === 0 ? 'bg-card' : 'bg-muted/20'`

- [ ] **Step 7: Texto itálico com rgba inline (linhas 972 e 1007)**

De: `style={{ color: 'rgba(0,0,0,0.4)' }}` (com `className="text-xs italic leading-relaxed"`)
Para: remover o `style`, `className="text-xs italic leading-relaxed text-muted-foreground/70"`

- [ ] **Step 8: Gradientes de seção fixos (linhas 853 e 1337) — usar os tokens já existentes, sem precisar de JS**

De: `style={{ background: 'linear-gradient(180deg, #f8f9ff 0%, #ffffff 100%)' }}`
Para: `style={{ background: 'linear-gradient(180deg, hsl(var(--muted)) 0%, hsl(var(--background)) 100%)' }}`

(a linha 693, gradiente do hero, e as seções navy fixas de linhas 784/1385 ficam como estão — identidade visual de marketing intencional, conforme combinado)

- [ ] **Step 9: `pnpm build`**

- [ ] **Step 10: Commit**

```bash
git add src/pages/Landing.tsx
git commit -m "feat(dark-mode): toggle + tokens semanticos na Landing"
```

---

### Task 26: Verificação visual (Playwright, claro e escuro) + deploy

**Files:** nenhum arquivo de produto — só verificação e deploy.

- [ ] **Step 1: `pnpm dev` e, via Playwright, visitar logado (org com 1 badge de cota e org com 2 badges) cada uma destas rotas nos dois temas, tirando screenshot**

`/dashboard`, `/leads` (+ abrir um `LeadDetailModal`), `/pipeline`, `/campaigns` (+ abrir `CampaignCreateModal` e um `CampaignDetail`), `/automations` (+ abrir o editor de fluxo, a paleta de nós, o `FlowConfigPanel` de um nó, `FlowManualRunModal`, `FlowRunsLog`, e arrastar uma conexão pra abrir o `EdgeInsertPanel`), `/` (Landing, deslogado).

Trocar de tema clicando no toggle do header (ou do nav da Landing) entre cada screenshot.

- [ ] **Step 2: Conferir em cada screenshot**

Nenhum texto com a mesma cor do fundo, nenhum ícone invisível, nenhuma borda "sumindo", o header realinha o toggle/sino/avatar corretamente com 1 e com 2 badges de cota nos dois temas.

- [ ] **Step 3: Corrigir qualquer achado ao vivo antes de prosseguir**

- [ ] **Step 4: `pnpm build` final, limpo**

- [ ] **Step 5: Deploy do frontend (mesmo padrão desta sessão — trigger via Easypanel, confirmar novo container)**

- [ ] **Step 6: Atualizar a spec com uma nota de fechamento (Fase 1 concluída, Fase 2 = pendência documentada)**

```bash
git add docs/superpowers/specs/2026-08-03-dark-mode-toggle-design.md
git commit -m "docs: fecha Fase 1 do toggle de tema, Fase 2 fica documentada como pendencia"
```

---

## Fechamento (2026-08-03)

Fase 1 concluída — 26 tarefas implementadas via Subagent-Driven Development, cada uma com implementador + revisão de spec + revisão de qualidade (várias com rodadas extras de correção quando os revisores acharam gaps reais). Além das 26 tarefas do plano original, a execução também corrigiu 3 arquivos que a auditoria original tinha deixado passar (achados pelos próprios revisores de qualidade durante o processo): `FlowNodeIOPanel.tsx` (painel de IO do node, sem nenhum dark:), `PortNodeSelectorPanel.tsx` (seletor de modelo/ferramenta/memória, permanentemente escuro como o EdgeInsertPanel original) e o gap de labels de tipo de nó no `FlowConfigPanel.tsx` (7 de 8 cores sem par escuro).

Verificação ao vivo (Playwright, build + suíte de testes completa + 12 screenshots claro/escuro em Dashboard, Leads, Pipeline, Campanhas e Automações) não achou nenhum defeito visual. Migration 436 (`profiles.theme_preference`) tinha ficado pendente de aplicar em produção (Task 1 deixou isso explicitamente pro controller) — aplicada durante esta verificação, corrigindo um toast de erro real que apareceria pra todo usuário que trocasse de tema antes disso.

O canvas completo do editor de fluxo (React Flow com nós reais) não foi verificado ao vivo nesta rodada — a conta de teste não tem nenhum "Fluxo PLUS" configurado, e criar um só para o teste tinha risco desproporcional de mexer em dado de produção (confirmado na prática: um clique errado pausou uma automação real do usuário, revertido imediatamente). Essa parte se apoia na revisão de código em múltiplas rodadas (Tasks 18-24), que já achou e corrigiu gaps reais de cobertura de forma consistente.

Deploy em produção confirmado: novo container `dizpara-front` no ar às 19:48:49 UTC.

**Fase 2 (pendência, fora desta entrega)**: Conexões, Billing, Configurações, telas de `/admin`, páginas legais, Blog, MeusDados, Descadastro, Forms (construtor), componentes de analytics menores, e verificação ao vivo do canvas completo do editor de fluxo com um Fluxo PLUS real.
