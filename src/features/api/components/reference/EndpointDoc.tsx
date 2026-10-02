import { useMemo } from 'react'
import { Gauge, Lock, ShieldCheck } from '@phosphor-icons/react'
import { PLAN_DISPLAY_NAMES } from '@/shared/lib/planFeatures'
import { cn } from '@/shared/lib/utils'
import { API_RATE_LIMITS, PLAN_ORDER, RATE_CLASS_LABELS } from '../../lib/apiLimits'
import { buildResponseEnvelope } from '../../lib/apiReference'
import type { ApiEndpointDoc, ApiParamDoc, ApiParamLocation } from '../../lib/apiReference.types'
import { sampleFromEndpoint } from '../../lib/codeSamples'
import { prettyJson } from '../../lib/format'
import { METHOD_BADGE } from '../../lib/statusMeta'
import { Callout } from '../Callout'
import { CodeBlock } from '../CodeBlock'
import { InlineText } from './DocBlocks'
import { SampleTabs } from './SampleTabs'

const STATUS_TEXT: Record<number, string> = { 200: 'OK', 201: 'Created', 202: 'Accepted' }

const PARAM_GROUP_LABEL: Record<ApiParamLocation, string> = {
  path: 'Parâmetros de caminho',
  query: 'Parâmetros de consulta (query string)',
  body: 'Campos do corpo (JSON)',
  header: 'Headers',
}
const PARAM_GROUP_ORDER: ApiParamLocation[] = ['path', 'query', 'header', 'body']

const IDEMPOTENCY_LABEL: Record<ApiEndpointDoc['idempotency'], string | null> = {
  none: null,
  optional: 'Idempotency-Key opcional',
  required: 'Idempotency-Key obrigatório',
}

/** Parágrafos de um texto longo (linha em branco separa). Vazio -> nenhum. */
function paragraphsOf(text: string): string[] {
  return text.split(/\n{2,}/).filter((paragraph) => paragraph.trim() !== '')
}

export function MethodBadge({ method, className }: { method: ApiEndpointDoc['method']; className?: string }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 font-mono text-[11px] font-extrabold tracking-wide', METHOD_BADGE[method], className)}>
      {method}
    </span>
  )
}

/** Caminho com os `:parametros` em destaque. */
export function EndpointPath({ path }: { path: string }) {
  return (
    <span className="break-all font-mono text-sm font-semibold">
      {path.split('/').map((segment, index) =>
        segment === '' ? null : (
          <span key={index}>
            <span className="text-muted-foreground">/</span>
            <span className={segment.startsWith(':') ? 'text-brand-blue' : undefined}>{segment}</span>
          </span>
        ),
      )}
    </span>
  )
}

function Chip({ children, title, className }: { children: React.ReactNode; title?: string; className?: string }) {
  return (
    <span title={title} className={cn('inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2.5 py-1 text-[11px] font-semibold', className)}>
      {children}
    </span>
  )
}

function RateLimitLine({ rateClass }: { rateClass: ApiEndpointDoc['rateClass'] }) {
  const perPlan = PLAN_ORDER.map((plan) => `${PLAN_DISPLAY_NAMES[plan]} ${API_RATE_LIMITS[rateClass][plan].toLocaleString('pt-BR')}`).join(' · ')
  const org = PLAN_ORDER.map((plan) => API_RATE_LIMITS.org[plan].toLocaleString('pt-BR')).join('/')
  return (
    <p className="text-xs leading-relaxed text-muted-foreground">
      Limite por token ({RATE_CLASS_LABELS[rateClass].toLowerCase()}): <span className="font-semibold text-foreground">{perPlan}</span> requisições por minuto.
      Teto da organização: {org} por minuto.
    </p>
  )
}

function ParamsTable({ location, params }: { location: ApiParamLocation; params: ApiParamDoc[] }) {
  return (
    <div className="space-y-1.5">
      <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{PARAM_GROUP_LABEL[location]}</h4>
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[26rem] border-collapse text-left text-sm">
          <tbody>
            {params.map((param) => (
              <tr key={`${param.in}-${param.name}`} className="border-t align-top first:border-t-0">
                <td className="w-px whitespace-nowrap px-3 py-2">
                  <code className="font-mono text-xs font-semibold">{param.name}</code>
                  {param.required && <span className="ml-1.5 text-[10px] font-bold uppercase text-red-600 dark:text-red-400">obrigatório</span>}
                </td>
                <td className="w-px whitespace-nowrap px-3 py-2 font-mono text-xs text-muted-foreground">{param.type}</td>
                <td className="px-3 py-2 text-sm leading-relaxed"><InlineText text={param.description} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function ErrorsTable({ errors }: { errors: ApiEndpointDoc['errors'] }) {
  return (
    <div className="space-y-1.5">
      <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Erros possíveis</h4>
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[26rem] border-collapse text-left text-sm">
          <tbody>
            {errors.map((error) => (
              <tr key={`${error.status}-${error.code}`} className="border-t align-top first:border-t-0">
                <td className="w-px whitespace-nowrap px-3 py-2 font-mono text-xs font-bold">{error.status}</td>
                <td className="w-px whitespace-nowrap px-3 py-2"><code className="font-mono text-xs">{error.code}</code></td>
                <td className="px-3 py-2 text-sm leading-relaxed"><InlineText text={error.when} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** Documentação completa de UM endpoint (cabeçalho, parâmetros, exemplos, resposta, erros, cota). */
export function EndpointDoc({ endpoint }: { endpoint: ApiEndpointDoc }) {
  const request = useMemo(() => sampleFromEndpoint(endpoint), [endpoint])
  const response = useMemo(() => prettyJson(buildResponseEnvelope(endpoint.responseExample)), [endpoint.responseExample])
  const idempotency = IDEMPOTENCY_LABEL[endpoint.idempotency]
  const groups = PARAM_GROUP_ORDER.map((location) => ({
    location,
    params: endpoint.params.filter((param) => param.in === location),
  })).filter((group) => group.params.length > 0)

  return (
    <article id={endpoint.id} tabIndex={-1} aria-labelledby={`${endpoint.id}-title`} className="scroll-mt-4 space-y-4 rounded-3xl border bg-card p-5 shadow-sm focus:outline-none sm:p-6">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <MethodBadge method={endpoint.method} />
          <EndpointPath path={endpoint.path} />
        </div>
        <h3 id={`${endpoint.id}-title`} className="text-lg font-bold leading-snug">{endpoint.summary}</h3>
        <div className="flex flex-wrap gap-1.5">
          <Chip title="Escopo que o token precisa ter">
            {endpoint.scope ? <Lock size={12} aria-hidden="true" /> : <ShieldCheck size={12} aria-hidden="true" />}
            {endpoint.scope ? <code className="font-mono">{endpoint.scope}</code> : 'Qualquer token válido'}
          </Chip>
          <Chip title={`Classe de rate limit: ${RATE_CLASS_LABELS[endpoint.rateClass]}`}>
            <Gauge size={12} aria-hidden="true" /> {RATE_CLASS_LABELS[endpoint.rateClass]}
          </Chip>
          {idempotency && <Chip>{idempotency}</Chip>}
          <Chip>Sucesso: {endpoint.successStatus} {STATUS_TEXT[endpoint.successStatus] ?? ''}</Chip>
        </div>
        <RateLimitLine rateClass={endpoint.rateClass} />
      </header>

      {paragraphsOf(endpoint.description).map((paragraph, index) => (
        <p key={index} className="text-sm leading-relaxed text-foreground/90"><InlineText text={paragraph} /></p>
      ))}
      {endpoint.quotaNote && (
        <Callout tone="tip"><strong className="font-semibold">Consome cota do plano. </strong><InlineText text={endpoint.quotaNote} /></Callout>
      )}

      {groups.map((group) => <ParamsTable key={group.location} location={group.location} params={group.params} />)}

      {endpoint.requestExample !== undefined && (
        <CodeBlock title="Corpo da requisição" language="json" code={prettyJson(endpoint.requestExample)} maxHeightClass="max-h-72" />
      )}

      <div className="space-y-2">
        <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Experimente</h4>
        <SampleTabs request={request} />
      </div>

      <CodeBlock title={`Resposta ${endpoint.successStatus}`} language="json" code={response} maxHeightClass="max-h-80" />

      {endpoint.errors.length > 0 && <ErrorsTable errors={endpoint.errors} />}
    </article>
  )
}
