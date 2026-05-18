import * as SelectPrimitive from '@radix-ui/react-select'
import { CaretDown, Check } from '@phosphor-icons/react'
import { cn } from '@/lib/utils'

export interface SelectOption {
  value: string
  label: string
  sublabel?: string
}

interface CustomSelectProps {
  value: string
  onValueChange: (value: string) => void
  options: SelectOption[]
  placeholder?: string
  className?: string
  disabled?: boolean
}

export function CustomSelect({
  value,
  onValueChange,
  options,
  placeholder = 'Selecione...',
  className,
  disabled,
}: CustomSelectProps) {
  return (
    <SelectPrimitive.Root value={value || undefined} onValueChange={onValueChange} disabled={disabled}>
      <SelectPrimitive.Trigger
        className={cn(
          'flex w-full items-center justify-between rounded-xl border border-input bg-background px-4 py-3 text-sm font-medium',
          'focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue',
          'data-[placeholder]:text-muted-foreground',
          'disabled:opacity-50 disabled:cursor-not-allowed',
          'transition-colors hover:border-muted-foreground/40',
          className,
        )}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon asChild>
          <CaretDown
            size={13}
            weight="bold"
            className="text-muted-foreground flex-shrink-0 ml-2 transition-transform duration-200 group-data-[state=open]:rotate-180"
          />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>

      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={6}
          className={cn(
            'z-[200] min-w-[var(--radix-select-trigger-width)] overflow-hidden',
            'rounded-xl border border-border bg-card shadow-xl shadow-black/10',
            'data-[state=open]:animate-scale-in',
          )}
        >
          <SelectPrimitive.Viewport className="p-1.5">
            {options.length === 0 && (
              <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                Nenhuma opção disponível
              </div>
            )}
            {options.map(opt => (
              <SelectPrimitive.Item
                key={opt.value}
                value={opt.value}
                className={cn(
                  'relative flex w-full cursor-pointer select-none items-center rounded-lg px-3 py-2.5 text-sm outline-none',
                  'focus:bg-brand-blue/8 focus:text-foreground',
                  'data-[state=checked]:text-brand-blue',
                  'data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
                  'transition-colors',
                  '[&[data-highlighted]]:bg-brand-blue/8',
                )}
              >
                <SelectPrimitive.ItemIndicator className="absolute left-3 flex items-center">
                  <Check size={12} weight="bold" className="text-brand-blue" />
                </SelectPrimitive.ItemIndicator>
                <span className="pl-5 flex flex-col">
                  <SelectPrimitive.ItemText>{opt.label}</SelectPrimitive.ItemText>
                  {opt.sublabel && (
                    <span className="text-[11px] text-muted-foreground font-normal">{opt.sublabel}</span>
                  )}
                </span>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}
