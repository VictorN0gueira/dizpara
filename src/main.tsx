import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'sonner'
import { AuthProvider } from '@/contexts/AuthContext'
import { OrgProvider } from '@/contexts/OrgContext'
import { PlanChangeNotification } from '@/components/PlanChangeNotification'
import { maybeLoadGA } from '@/lib/analytics'
import App from './App'
import './index.css'

// Google Analytics — carrega só se o usuário já consentiu (LGPD/opt-in).
maybeLoadGA()

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,          // 30 s — dados ficam frescos o suficiente sem re-fetch excessivo
      retry: 1,
      refetchOnWindowFocus: true, // re-fetch automático ao voltar para a aba
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <OrgProvider>
          <App />
          <PlanChangeNotification />
          <Toaster
            position="bottom-right"
            toastOptions={{
              style: {
                fontFamily: 'Montserrat, sans-serif',
              },
            }}
          />
        </OrgProvider>
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
)
