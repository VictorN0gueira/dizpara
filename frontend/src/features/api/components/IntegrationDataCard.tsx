import { Info, ShieldCheck } from '@phosphor-icons/react'
import { useOrg } from '@/app/providers/OrgContext'
import { API_BASE_URL } from '../lib/apiConstants'
import { CopyButton } from './CopyButton'

function DataRow({ label, value, copyLabel, hint }: { label: string; value: string | undefined; copyLabel: string; hint?: string }) {
  return (
    <div className="min-w-0 rounded-2xl border border-white/10 bg-white/[0.06] p-3.5 backdrop-blur-sm">
      <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-brand-cyan">{label}</p>
      <div className="mt-1.5 flex items-center gap-1.5">
        {value ? (
          <>
            <code className="min-w-0 flex-1 select-all truncate font-mono text-[13px] text-white" title={value}>{value}</code>
            <CopyButton value={value} label={copyLabel} tone="dark" />
          </>
        ) : (
          <span className="h-5 w-48 max-w-full animate-pulse rounded bg-white/15" role="status" aria-label="Carregando" />
        )}
      </div>
      {hint && <p className="mt-1.5 text-[11px] leading-snug text-white/55">{hint}</p>}
    </div>
  )
}

/**
 * Bloco "Dados para integrar": o que o integrador precisa na mão pra começar. O ID da
 * organização é só REFERÊNCIA (identifica a conta em integrações e no suporte) --
 * a autenticação é só o token, que já carrega a organização.
 */
export function IntegrationDataCard() {
  const { org } = useOrg()
  return (
    <section
      aria-labelledby="api-integration-data-title"
      className="relative overflow-hidden rounded-3xl bg-gradient-navy p-5 text-white shadow-lg sm:p-6"
    >
      {/* Textura de grade e brilho (mesma linguagem do hero da Central de Ajuda). */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.12]"
        style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.5) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.5) 1px, transparent 1px)',
          backgroundSize: '36px 36px',
        }}
      />
      <div aria-hidden="true" className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-brand-cyan/25 blur-3xl" />

      <div className="relative space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="api-integration-data-title" className="text-lg font-extrabold tracking-tight">Dados para integrar</h3>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.08] px-2.5 py-1 text-[11px] font-semibold text-white/80">
            <ShieldCheck size={13} weight="fill" className="text-brand-lime" aria-hidden="true" />
            Todas as chamadas por HTTPS
          </span>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <DataRow
            label="ID da sua organização"
            value={org?.id}
            copyLabel="ID da organização"
            hint="Referência para identificar a conta. Não é usado para autenticar."
          />
          <DataRow label="URL base da API" value={API_BASE_URL} copyLabel="URL base da API" />
        </div>

        <div className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-2xl border border-white/10 bg-black/20 p-3.5">
          <Info size={16} weight="fill" className="mt-0.5 shrink-0 text-brand-cyan" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-xs leading-relaxed text-white/80">
            Autentique cada requisição com o header{' '}
            <code className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-brand-lime">Authorization: Bearer &lt;token&gt;</code>.
            O token já identifica a sua organização: <strong className="font-semibold text-white">o ID acima não faz parte da autenticação</strong>.
          </p>
        </div>
      </div>
    </section>
  )
}
