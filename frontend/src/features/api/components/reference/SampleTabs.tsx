import { useId, useMemo, useState } from 'react'
import { buildCurl, buildN8n, buildPostman, type SampleRequest } from '../../lib/codeSamples'
import { CodeBlock } from '../CodeBlock'
import { panelId, tabId } from '../../lib/tabIds'
import { SegmentedTabs } from '../SegmentedTabs'

const SAMPLE_TABS = [
  { id: 'curl', label: 'cURL' },
  { id: 'postman', label: 'Postman' },
  { id: 'n8n', label: 'N8N' },
] as const

type SampleTabId = (typeof SAMPLE_TABS)[number]['id']

/** Exemplos copiáveis do endpoint em 3 abas, sempre com o token de mentira (TOKEN_PLACEHOLDER). */
export function SampleTabs({ request }: { request: SampleRequest }) {
  const idBase = useId()
  const [active, setActive] = useState<SampleTabId>('curl')
  const samples = useMemo(
    () => ({ curl: buildCurl(request), postman: buildPostman(request), n8n: buildN8n(request) }),
    [request],
  )

  return (
    <div className="space-y-3">
      <SegmentedTabs
        items={SAMPLE_TABS}
        value={active}
        onChange={(id) => setActive(id as SampleTabId)}
        idBase={idBase}
        ariaLabel="Exemplo por ferramenta"
        size="sm"
      />
      <div role="tabpanel" id={panelId(idBase, active)} aria-labelledby={tabId(idBase, active)} className="space-y-3">
        {active === 'curl' && <CodeBlock title="cURL" language="bash" code={samples.curl} maxHeightClass="max-h-72" />}
        {active === 'postman' && (
          <>
            <p className="text-xs text-muted-foreground">Configuração da requisição no Postman:</p>
            <CodeBlock title="Postman" language="text" code={samples.postman} maxHeightClass="max-h-72" />
          </>
        )}
        {active === 'n8n' && (
          <>
            <p className="text-xs text-muted-foreground">Configuração do nó HTTP Request:</p>
            <CodeBlock title="N8N: nó HTTP Request" language="text" code={samples.n8n.steps} maxHeightClass="max-h-72" />
            <p className="text-xs text-muted-foreground">
              Ou copie o JSON abaixo e cole direto no canvas do N8N (Ctrl+V). Depois selecione a credencial Header Auth.
            </p>
            <CodeBlock title="N8N: JSON do nó" language="json" code={samples.n8n.nodeJson} maxHeightClass="max-h-72" />
          </>
        )}
      </div>
    </div>
  )
}
