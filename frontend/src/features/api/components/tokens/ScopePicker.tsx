import { useId, useMemo } from 'react'
import { Lightning, Lock, Trash } from '@phosphor-icons/react'
import { cn } from '@/shared/lib/utils'
import {
  SCOPE_PRESETS,
  groupScopes,
  quotaScopesIn,
  scopesForPreset,
  toggleScope,
  type ApiScopeDef,
  type ScopePreset,
} from '../../lib/apiScopes'
import { Callout } from '../Callout'

interface ScopePickerProps {
  value: readonly string[]
  onChange: (next: string[]) => void
  /** Escopos que o usuário pode conceder hoje (list_grantable_api_scopes). */
  grantable: ReadonlySet<string>
  disabled?: boolean
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item) => b.includes(item))
}

function QuotaBadge({ text }: { text: string }) {
  return (
    <span
      title={text}
      className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-400"
    >
      <Lightning size={10} weight="fill" aria-hidden="true" />
      consome cota do plano
    </span>
  )
}

function ScopeRow({ def, checked, grantable, disabled, onToggle }: {
  def: ApiScopeDef
  checked: boolean
  grantable: boolean
  disabled: boolean
  onToggle: () => void
}) {
  const inputId = useId()
  const locked = !grantable
  return (
    <div className={cn('flex items-start gap-3 rounded-xl border p-3 transition-colors', checked ? 'border-brand-blue/50 bg-brand-blue/[0.06]' : 'bg-background hover:border-muted-foreground/30', locked && 'opacity-60')}>
      <input
        id={inputId}
        type="checkbox"
        checked={checked}
        disabled={locked || disabled}
        onChange={onToggle}
        aria-describedby={`${inputId}-desc`}
        className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded accent-[hsl(var(--primary))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed"
      />
      <div className="min-w-0 flex-1 space-y-1">
        <label htmlFor={inputId} className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold', !locked && 'cursor-pointer')}>
          {def.label}
          <code className="rounded bg-muted px-1.5 py-px font-mono text-[11px] font-medium text-muted-foreground">{def.id}</code>
          {def.consumesQuota && <QuotaBadge text={def.consumesQuota} />}
          {def.kind === 'danger' && (
            <span className="inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[10px] font-bold text-red-700 dark:text-red-400">
              <Trash size={10} weight="fill" aria-hidden="true" />
              destrutivo
            </span>
          )}
        </label>
        <p id={`${inputId}-desc`} className="text-xs leading-relaxed text-muted-foreground">
          {locked ? (
            <span className="inline-flex items-center gap-1">
              <Lock size={11} aria-hidden="true" /> Seu perfil não pode conceder este escopo (exige uma permissão que você não tem).
            </span>
          ) : (
            <>
              {def.description}
              {def.consumesQuota && <span className="mt-0.5 block text-amber-700 dark:text-amber-400">{def.consumesQuota}</span>}
            </>
          )}
        </p>
      </div>
    </div>
  )
}

/**
 * Seletor de escopos agrupado por recurso, com atalhos. O que o usuário não pode
 * conceder aparece desabilitado e explicado (a regra vem do banco, não daqui).
 */
export function ScopePicker({ value, onChange, grantable, disabled = false }: ScopePickerProps) {
  const groups = useMemo(() => groupScopes(grantable), [grantable])
  const quotaScopes = quotaScopesIn(value)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Atalhos de escopos">
        {SCOPE_PRESETS.map((preset) => {
          const presetScopes = scopesForPreset(preset.id as ScopePreset, grantable)
          const active = presetScopes.length > 0 && sameSet(value, presetScopes)
          return (
            <button
              key={preset.id}
              type="button"
              title={preset.hint}
              aria-pressed={active}
              disabled={disabled || presetScopes.length === 0}
              onClick={() => onChange(presetScopes)}
              className={cn(
                'rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
                active ? 'border-brand-navy bg-brand-navy text-white dark:border-brand-blue dark:bg-brand-blue' : 'bg-background text-muted-foreground hover:border-brand-blue/50 hover:text-foreground',
              )}
            >
              {preset.label}
            </button>
          )
        })}
        <button
          type="button"
          onClick={() => onChange([])}
          disabled={disabled || value.length === 0}
          className="rounded-full px-3 py-1.5 text-xs font-semibold text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
        >
          Limpar
        </button>
      </div>

      <div className="space-y-5">
        {groups.map(({ group, scopes }) => (
          <fieldset key={group.id} className="space-y-2">
            <legend className="mb-2 flex items-baseline gap-2">
              <span className="text-[11px] font-black uppercase tracking-[0.13em]">{group.label}</span>
              <span className="text-xs font-normal text-muted-foreground">{group.description}</span>
            </legend>
            {scopes.map(({ def, grantable: canGrant }) => (
              <ScopeRow
                key={def.id}
                def={def}
                checked={value.includes(def.id)}
                grantable={canGrant}
                disabled={disabled}
                onToggle={() => { if (canGrant) onChange(toggleScope(value, def.id, grantable)) }}
              />
            ))}
          </fieldset>
        ))}
      </div>

      <p className="text-xs text-muted-foreground" aria-live="polite">
        {value.length === 0 ? 'Nenhum escopo selecionado.' : `${value.length} ${value.length === 1 ? 'escopo selecionado' : 'escopos selecionados'}.`}
      </p>
      {quotaScopes.length > 0 && (
        <Callout tone="warning">
          Este token poderá <strong className="font-semibold">consumir cota do plano</strong> ({quotaScopes.map((s) => s.label).join('; ')}). Use só se a integração realmente precisar.
        </Callout>
      )}
    </div>
  )
}
