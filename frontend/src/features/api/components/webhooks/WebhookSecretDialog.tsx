import { useId, useState } from 'react'
import { WEBHOOK_SIGNATURE_TOLERANCE_SECONDS } from '../../lib/apiConstants'
import { VERIFY_LANGUAGES, VERIFY_SAMPLES, type VerifyLanguage } from '../../lib/webhookVerifySamples'
import { CodeBlock } from '../CodeBlock'
import { SecretRevealDialog } from '../SecretRevealDialog'
import { panelId, tabId } from '../../lib/tabIds'
import { SegmentedTabs } from '../SegmentedTabs'

export interface WebhookSecretReveal {
  /** created = endpoint recém-registrado; rotated = segredo girado. */
  kind: 'created' | 'rotated'
  endpointName: string
  secret: string
}

function VerifySnippets() {
  const idBase = useId()
  const [language, setLanguage] = useState<VerifyLanguage>('node')
  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-semibold">Verifique a assinatura em cada chamada</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          O header <code className="font-mono">X-DizPara-Signature: t=&lt;timestamp&gt;,v1=&lt;hex&gt;</code> traz o HMAC-SHA256 de{' '}
          <code className="font-mono">t + &quot;.&quot; + corpo bruto</code> com este segredo. Recuse chamadas com{' '}
          <code className="font-mono">t</code> mais de {WEBHOOK_SIGNATURE_TOLERANCE_SECONDS / 60} minutos de diferença do relógio atual. Guarde o segredo em uma variável de ambiente, nunca no código.
        </p>
      </div>
      <SegmentedTabs
        items={VERIFY_LANGUAGES}
        value={language}
        onChange={(id) => setLanguage(id as VerifyLanguage)}
        idBase={idBase}
        ariaLabel="Linguagem do exemplo"
        size="sm"
      />
      <div role="tabpanel" id={panelId(idBase, language)} aria-labelledby={tabId(idBase, language)}>
        <CodeBlock title={`Verificação: ${VERIFY_LANGUAGES.find((l) => l.id === language)?.label}`} language={language} code={VERIFY_SAMPLES[language]} maxHeightClass="max-h-72" />
      </div>
    </div>
  )
}

interface WebhookSecretDialogProps {
  reveal: WebhookSecretReveal | null
  onClose: () => void
  onCloseAutoFocus?: (event: Event) => void
}

/** "Guarde o segredo de assinatura": mostrado uma única vez, com o trecho de verificação em Node/Python/PHP. */
export function WebhookSecretDialog({ reveal, onClose, onCloseAutoFocus }: WebhookSecretDialogProps) {
  if (!reveal) return null
  const rotated = reveal.kind === 'rotated'
  return (
    <SecretRevealDialog
      key={reveal.secret}
      open
      title={rotated ? 'Novo segredo de assinatura' : 'Guarde o segredo de assinatura'}
      description={
        rotated
          ? `O segredo anterior de "${reveal.endpointName}" deixou de valer. Atualize o seu receptor agora, senão a verificação das próximas chamadas vai falhar.`
          : `Endpoint "${reveal.endpointName}" registrado. O segredo abaixo é mostrado uma única vez.`
      }
      secretLabel="Segredo de assinatura"
      secret={reveal.secret}
      confirmLabel="Já copiei o segredo e guardei em um local seguro"
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <VerifySnippets />
    </SecretRevealDialog>
  )
}
