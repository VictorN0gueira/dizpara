import { lazy, Suspense } from 'react'
import { useSearchParams } from 'react-router-dom'
import { BookOpenText, Key, Plugs, WebhooksLogo } from '@phosphor-icons/react'
import { IntegrationDataCard } from './components/IntegrationDataCard'
import { ListSkeleton } from './components/ListStates'
import { McpTab } from './components/mcp/McpTab'
import { RenderBoundary } from './components/RenderBoundary'
import { SegmentedTabs, type SegmentedTabItem } from './components/SegmentedTabs'
import { panelId, tabId } from './lib/tabIds'
import { TokensTab } from './components/tokens/TokensTab'
import { WebhooksTab } from './components/webhooks/WebhooksTab'

// A referência carrega toda a documentação estática; só baixa quando a aba é aberta.
const ReferenceTab = lazy(() =>
  import('./components/reference/ReferenceTab').then((module) => ({ default: module.ReferenceTab })),
)

type ApiTab = 'tokens' | 'webhooks' | 'mcp' | 'referencia'

const TAB_ID_BASE = 'api-integrations'
const TAB_PARAM = 'aba'

const TABS: readonly SegmentedTabItem[] = [
  { id: 'tokens', label: 'Tokens', icon: <Key size={15} aria-hidden="true" /> },
  { id: 'webhooks', label: 'Webhooks', icon: <WebhooksLogo size={15} aria-hidden="true" /> },
  { id: 'mcp', label: 'MCP', icon: <Plugs size={15} aria-hidden="true" /> },
  { id: 'referencia', label: 'Referência', icon: <BookOpenText size={15} aria-hidden="true" /> },
]

function isApiTab(value: string | null): value is ApiTab {
  return TABS.some((tab) => tab.id === value)
}

/**
 * "API e Integrações": tokens, webhooks de saída e a referência da API pública.
 * A aba ativa fica na URL (?aba=webhooks), então dá pra linkar direto numa delas.
 */
export default function ApiIntegrations() {
  const [params, setParams] = useSearchParams()
  const requested = params.get(TAB_PARAM)
  const tab: ApiTab = isApiTab(requested) ? requested : 'tokens'

  function selectTab(next: string) {
    setParams(next === 'tokens' ? {} : { [TAB_PARAM]: next }, { replace: true })
  }

  return (
    <div className="space-y-6">
      <header>
        <h2 className="text-2xl font-bold">API e Integrações</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Conecte o Postman, o N8N, o Make ou o seu sistema aos dados da organização, com tokens seguros e webhooks assinados.
        </p>
      </header>

      <IntegrationDataCard />

      <SegmentedTabs items={TABS} value={tab} onChange={selectTab} idBase={TAB_ID_BASE} ariaLabel="Seções de API e Integrações" />

      <div role="tabpanel" id={panelId(TAB_ID_BASE, tab)} aria-labelledby={tabId(TAB_ID_BASE, tab)} tabIndex={-1} className="focus:outline-none">
        {tab === 'tokens' && <TokensTab />}
        {tab === 'webhooks' && <WebhooksTab />}
        {tab === 'mcp' && <McpTab />}
        {tab === 'referencia' && (
          // Falha ao carregar o chunk (ou ao renderizar a referência) fica contida aqui: Tokens e
          // Webhooks continuam funcionando, em vez do reload geral do ChunkErrorBoundary do App.
          <RenderBoundary message="Não foi possível carregar a referência. Recarregue a página para tentar de novo.">
            <Suspense fallback={<ListSkeleton rows={2} label="Carregando a referência" />}>
              <ReferenceTab />
            </Suspense>
          </RenderBoundary>
        )}
      </div>
    </div>
  )
}
