# Sentry Error Monitoring — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Capturar automaticamente exceções do React (frontend) e relatórios manuais nas Edge Functions, com contexto de org_id e user_id, entregando alertas em tempo real.

**Architecture:** @sentry/react no frontend com Sentry.ErrorBoundary global e contexto de usuário. Edge functions enviam erros via fetch ao Sentry REST API (sem SDK Deno — mais simples e zero dependência). Source maps carregados via @sentry/vite-plugin para stack traces legíveis em produção.

**Tech Stack:** @sentry/react 8.x, @sentry/vite-plugin 2.x, Sentry REST API (envelope endpoint).

---

## Arquivos

- **Criar:** `src/lib/sentry.ts` — init + helpers de contexto
- **Modificar:** `src/main.tsx` — wrap com Sentry providers
- **Modificar:** `vite.config.ts` — adicionar plugin de source maps
- **Criar:** `supabase/functions/_shared/sentry-report.ts` — helper para edge functions
- **Modificar:** `.env.example` — documentar VITE_SENTRY_DSN
- **Criar:** `supabase/.env.example` — documentar SENTRY_DSN para funções

---

## Task 1: Instalar dependências

**Files:** `package.json`, `pnpm-lock.yaml`

- [ ] **Step 1: Instalar @sentry/react e plugin do Vite**

```bash
pnpm add @sentry/react
pnpm add -D @sentry/vite-plugin
```

- [ ] **Step 2: Verificar instalação**

```bash
pnpm list @sentry/react @sentry/vite-plugin
```

Esperado: ambos listados com versão.

- [ ] **Step 3: Commit**

```bash
git add package.json pnpm-lock.yaml
git commit -m "deps: adicionar @sentry/react e @sentry/vite-plugin"
```

---

## Task 2: Criar lib/sentry.ts

**Files:** `src/lib/sentry.ts`

- [ ] **Step 1: Criar o módulo de init**

Conteúdo de `src/lib/sentry.ts`:

```typescript
import * as Sentry from '@sentry/react'

export function initSentry() {
  const dsn = import.meta.env.VITE_SENTRY_DSN
  if (!dsn) return // dev local sem DSN — silencioso

  Sentry.init({
    dsn,
    environment: import.meta.env.MODE, // 'production' | 'development'
    release: import.meta.env.VITE_APP_VERSION ?? 'unknown',
    tracesSampleRate: 0.1, // 10% das transações — evita cota
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.replayIntegration({ maskAllText: true, blockAllMedia: true }),
    ],
    replaysSessionSampleRate: 0,    // só grava replay em erros
    replaysOnErrorSampleRate: 1.0,  // 100% dos erros têm replay
    beforeSend(event) {
      // Não enviar erros de extensões de browser
      const frames = event.exception?.values?.[0]?.stacktrace?.frames ?? []
      if (frames.some(f => f.filename?.includes('chrome-extension://'))) return null
      return event
    },
  })
}

export function setSentryUser(userId: string, orgId: string) {
  Sentry.setUser({ id: userId })
  Sentry.setTag('org_id', orgId)
}

export function clearSentryUser() {
  Sentry.setUser(null)
  Sentry.setTag('org_id', undefined)
}

export { Sentry }
```

- [ ] **Step 2: Commit**

```bash
git add src/lib/sentry.ts
git commit -m "feat(sentry): criar lib de init e helpers de contexto"
```

---

## Task 3: Integrar Sentry no main.tsx

**Files:** `src/main.tsx`

- [ ] **Step 1: Modificar main.tsx para inicializar Sentry e usar ErrorBoundary**

Substituir o conteúdo atual de `src/main.tsx`:

```typescript
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'sonner'
import { AuthProvider } from '@/contexts/AuthContext'
import { OrgProvider } from '@/contexts/OrgContext'
import { PlanChangeNotification } from '@/components/PlanChangeNotification'
import { maybeLoadGA } from '@/lib/analytics'
import { initSentry, Sentry } from '@/lib/sentry'
import App from './App'
import './index.css'

maybeLoadGA()
initSentry()

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: true,
    },
  },
})

function FallbackComponent({ error }: { error: Error }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="text-center max-w-md px-4">
        <p className="text-2xl font-bold text-foreground mb-2">Algo deu errado</p>
        <p className="text-sm text-muted-foreground mb-6">
          O erro foi registrado automaticamente. Recarregue a página para continuar.
        </p>
        <button
          onClick={() => window.location.reload()}
          className="px-4 py-2 bg-brand-blue text-white rounded-lg text-sm font-semibold"
        >
          Recarregar
        </button>
        {import.meta.env.DEV && (
          <pre className="mt-4 text-xs text-left bg-muted p-3 rounded overflow-auto max-h-40">
            {error.message}
          </pre>
        )}
      </div>
    </div>
  )
}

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
              toastOptions={{
                style: { fontFamily: 'Montserrat, sans-serif' },
              }}
            />
          </OrgProvider>
        </AuthProvider>
      </QueryClientProvider>
    </Sentry.ErrorBoundary>
  </StrictMode>,
)
```

- [ ] **Step 2: Build para verificar sem erros de tipo**

```bash
pnpm build 2>&1 | tail -20
```

Esperado: sem erros de TypeScript.

- [ ] **Step 3: Commit**

```bash
git add src/main.tsx
git commit -m "feat(sentry): adicionar ErrorBoundary global e init no entry point"
```

---

## Task 4: Setar contexto de usuário nos contexts

**Files:** `src/contexts/AuthContext.tsx`

- [ ] **Step 1: Importar e chamar setSentryUser/clearSentryUser no AuthContext**

Adicionar ao início do arquivo após os imports existentes:

```typescript
import { setSentryUser, clearSentryUser } from '@/lib/sentry'
```

No `useEffect` onde `session` é monitorado, após setar o user:

```typescript
// Dentro do useEffect de auth.onAuthStateChange:
if (session?.user) {
  // ... código existente ...
  setSentryUser(session.user.id, orgId ?? 'unknown')
} else {
  clearSentryUser()
}
```

> Nota: O orgId é carregado no OrgContext. Para não criar dependência circular, setar `org_id` via `Sentry.setTag` no OrgContext ao carregar a org.

- [ ] **Step 2: Adicionar setTag no OrgContext ao carregar org**

No `src/contexts/OrgContext.tsx`, após `setOrg(orgData)`:

```typescript
import { Sentry } from '@/lib/sentry'
// ...
Sentry.setTag('org_id', orgData.id)
Sentry.setTag('org_plan', orgData.plan)
```

- [ ] **Step 3: Commit**

```bash
git add src/contexts/AuthContext.tsx src/contexts/OrgContext.tsx
git commit -m "feat(sentry): setar user e org no contexto de erro"
```

---

## Task 5: Configurar vite.config.ts para source maps

**Files:** `vite.config.ts`

- [ ] **Step 1: Adicionar @sentry/vite-plugin**

Substituir o conteúdo de `vite.config.ts`:

```typescript
import path from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react-swc'
import { sentryVitePlugin } from '@sentry/vite-plugin'

export default defineConfig({
  plugins: [
    react(),
    // Source maps só no build de produção (quando SENTRY_AUTH_TOKEN estiver disponível)
    ...(process.env.SENTRY_AUTH_TOKEN
      ? [
          sentryVitePlugin({
            org: process.env.SENTRY_ORG ?? 'dizpara',
            project: process.env.SENTRY_PROJECT ?? 'dizpara-frontend',
            authToken: process.env.SENTRY_AUTH_TOKEN,
            telemetry: false,
          }),
        ]
      : []),
  ],
  build: {
    sourcemap: !!process.env.SENTRY_AUTH_TOKEN, // source maps só se vai enviar pro Sentry
  },
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
})
```

- [ ] **Step 2: Commit**

```bash
git add vite.config.ts
git commit -m "feat(sentry): configurar vite-plugin para source maps em produção"
```

---

## Task 6: Helper Sentry para Edge Functions

**Files:** `supabase/functions/_shared/sentry-report.ts`

- [ ] **Step 1: Criar helper de relatório de erros via fetch**

Conteúdo de `supabase/functions/_shared/sentry-report.ts`:

```typescript
// Envia exceção ao Sentry via REST sem SDK — compatível com Deno.
// SENTRY_DSN deve estar nos secrets do Supabase.
// Uso: await reportToSentry(error, { orgId, functionName: 'send-email' })

interface SentryContext {
  orgId?: string
  functionName: string
  extra?: Record<string, unknown>
}

export async function reportToSentry(
  error: unknown,
  ctx: SentryContext,
): Promise<void> {
  const dsn = Deno.env.get('SENTRY_DSN')
  if (!dsn) return

  try {
    // Parsear DSN: https://KEY@sentry.io/PROJECT_ID
    const url = new URL(dsn)
    const projectId = url.pathname.replace('/', '')
    const storeUrl = `${url.protocol}//${url.host}/api/${projectId}/store/`
    const publicKey = url.username

    const message = error instanceof Error ? error.message : String(error)
    const stack = error instanceof Error ? error.stack : undefined

    const payload = {
      event_id: crypto.randomUUID().replace(/-/g, ''),
      timestamp: new Date().toISOString(),
      platform: 'javascript',
      level: 'error',
      server_name: 'supabase-edge',
      tags: {
        org_id: ctx.orgId ?? 'unknown',
        function: ctx.functionName,
        runtime: 'deno',
      },
      extra: ctx.extra,
      exception: {
        values: [
          {
            type: error instanceof Error ? error.name : 'Error',
            value: message,
            stacktrace: stack
              ? {
                  frames: stack.split('\n').slice(1).map(line => ({
                    filename: line.trim(),
                    function: line.trim(),
                    in_app: true,
                  })),
                }
              : undefined,
          },
        ],
      },
    }

    await fetch(storeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${publicKey}`,
      },
      body: JSON.stringify(payload),
    })
  } catch {
    // Nunca deixar Sentry quebrar a função
  }
}
```

- [ ] **Step 2: Commit**

```bash
git add supabase/functions/_shared/sentry-report.ts
git commit -m "feat(sentry): helper de report de erros para edge functions Deno"
```

---

## Task 7: Adicionar SENTRY_DSN ao .env.example

**Files:** `.env.example` (ou `.env.local` se existir)

- [ ] **Step 1: Verificar se .env.example existe**

```bash
ls -la .env* 2>/dev/null || echo "no .env files"
```

- [ ] **Step 2: Adicionar variáveis documentadas**

Adicionar ao `.env.example`:

```bash
# Sentry — Monitoramento de erros
# Obter em: https://sentry.io/settings/<org>/projects/<project>/keys/
VITE_SENTRY_DSN=https://xxx@o123.ingest.sentry.io/456
VITE_APP_VERSION=0.1.0
# Para upload de source maps no build (CI/CD apenas):
SENTRY_AUTH_TOKEN=
SENTRY_ORG=dizpara
SENTRY_PROJECT=dizpara-frontend
```

- [ ] **Step 3: Commit**

```bash
git add .env.example
git commit -m "docs: documentar variáveis de ambiente do Sentry"
```

---

## Task 8: Teste de smoke

- [ ] **Step 1: Iniciar dev server**

```bash
pnpm dev
```

- [ ] **Step 2: Verificar que app carrega sem erros no console**

Abrir `http://localhost:5173` e verificar console do browser — não deve haver erros relacionados ao Sentry.

- [ ] **Step 3: Verificar que ErrorBoundary funciona**

Em `src/App.tsx`, temporariamente adicionar em qualquer componente:

```typescript
// TEMPORÁRIO — remover após teste
throw new Error('Sentry test error')
```

Verificar que o FallbackComponent aparece na tela em vez de tela branca.

- [ ] **Step 4: Remover o throw temporário**

- [ ] **Step 5: Commit final**

```bash
git add -p
git commit -m "feat(sentry): integração completa de monitoramento de erros"
```
