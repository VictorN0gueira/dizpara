import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider, QueryCache } from '@tanstack/react-query'
import { Toaster } from 'sonner'
import { AuthProvider } from '@/app/providers/AuthContext'
import { OrgProvider } from '@/app/providers/OrgContext'
import { ThemeProvider } from '@/app/providers/ThemeContext'
import { PlanChangeNotification } from '@/shared/components/PlanChangeNotification'
import { maybeLoadGA } from '@/shared/lib/analytics'
import { initSentry, Sentry } from '@/shared/lib/sentry'
import App from './App'
import './index.css'

// Google Analytics — carrega só se o usuário já consentiu (LGPD/opt-in).
maybeLoadGA()
initSentry()

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      retry: 1,
      // false evita refetch ao trocar de aba — dados ficam válidos pelo staleTime
      refetchOnWindowFocus: false,
    },
  },
  // Achado 17.1/17.2 (Ultimate Code Review): nenhuma das ~170 useQuery do
  // app reportava falha em lugar nenhum — várias descartavam `error` no
  // queryFn e devolviam array/objeto vazio, virando "Nenhum X encontrado"
  // indistinguível de "realmente não há nada". Handler global cobre TODA
  // query que lança erro (as já corrigidas nesta fase + qualquer futura),
  // sem precisar de isError manual em cada componente.
  queryCache: new QueryCache({
    onError: (error, query) => {
      console.error(`[react-query] falha em ${JSON.stringify(query.queryKey)}:`, error)
      Sentry.captureException(error, {
        tags: { context: 'react-query' },
        extra: { queryKey: query.queryKey },
      })
    },
  }),
})

function FallbackComponent({ error }: { error: unknown }) {
  const message = error instanceof Error ? error.message : String(error)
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
            {message}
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
