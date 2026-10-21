import { cn } from '@/shared/lib/utils'

interface ToggleSwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  id?: string
  /** Bloqueia novos cliques enquanto uma mutação de rede já disparada pelo toggle está em andamento (evita disparos concorrentes de duplo clique). */
  disabled?: boolean
}

/** Interruptor acessível (role="switch"). Sem dependência nova: o projeto não usa @radix-ui/react-switch. */
export function ToggleSwitch({ checked, onChange, label, id, disabled = false }: ToggleSwitchProps) {
  return (
    <label className={cn('inline-flex select-none items-center gap-2.5 text-sm font-medium text-muted-foreground has-[:focus-visible]:text-foreground', disabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer')}>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative h-5 w-9 shrink-0 rounded-full border transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
          'disabled:cursor-not-allowed',
          checked ? 'border-brand-blue bg-brand-blue' : 'border-muted-foreground/30 bg-muted-foreground/25',
        )}
      >
        <span
          aria-hidden="true"
          className={cn('absolute left-0.5 top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-transform', checked && 'translate-x-4')}
        />
      </button>
      <span>{label}</span>
    </label>
  )
}
