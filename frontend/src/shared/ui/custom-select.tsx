import * as SelectPrimitive from '@radix-ui/react-select'
import { CaretDown, Check } from '@phosphor-icons/react'
import { cn } from '@/shared/lib/utils'

export interface SelectOption {
  value: string
  label: string
  sublabel?: string
  disabled?: boolean
}

interface CustomSelectProps {
  value: string
  onValueChange: (value: string) => void
  options: SelectOption[]
  placeholder?: string
  className?: string
  disabled?: boolean
  size?: 'sm' | 'default'
}

export function CustomSelect({
  value,
  onValueChange,
  options,
  placeholder = 'Selecione...',
  className,
  disabled,
  size = 'default',
}: CustomSelectProps) {
  const isSm = size === 'sm'
  return (
    <SelectPrimitive.Root value={value || undefined} onValueChange={onValueChange} disabled={disabled}>
      <SelectPrimitive.Trigger
        className={cn(
          'flex w-full items-center justify-between rounded-xl border border-input bg-background font-medium',
          'focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue',
          'data-[placeholder]:text-muted-foreground text-muted-foreground',
          'disabled:opacity-50 disabled:cursor-not-allowed',
          'transition-colors hover:border-muted-foreground/40 hover:text-foreground',
          isSm ? 'px-3 py-1.5 text-xs gap-1.5' : 'px-4 py-3 text-sm gap-2',
          className,
        )}
      >
        {/* Select.Value do Radix descarta className/style silenciosamente
            (desestruturados pra fora de valueProps no código-fonte) -- o
            truncamento precisa ser aplicado num span PRÓPRIO por fora dele,
            nunca passado como prop direto no componente. */}
        <span className="truncate min-w-0 flex-1 text-left">
          <SelectPrimitive.Value placeholder={placeholder} />
        </span>
        <SelectPrimitive.Icon asChild>
          <CaretDown
            size={isSm ? 10 : 13}
            weight="bold"
            className="text-muted-foreground flex-shrink-0 transition-transform duration-200 data-[state=open]:rotate-180"
          />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>

      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={6}
          className={cn(
            'z-[10000] min-w-[var(--radix-select-trigger-width)] overflow-hidden',
            'rounded-xl border border-border bg-card shadow-xl shadow-black/10',
            'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
            'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
          )}
        >
          <SelectPrimitive.Viewport className="p-1.5 max-h-64 overflow-y-auto">
            {options.length === 0 && (
              <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                Nenhuma opção disponível
              </div>
            )}
            {options.map(opt => (
              <SelectPrimitive.Item
                key={opt.value}
                value={opt.value}
                disabled={opt.disabled}
                className={cn(
                  'group relative flex w-full cursor-pointer select-none items-center rounded-lg outline-none',
                  'transition-colors',
                  isSm ? 'px-3 py-2 text-xs' : 'px-3 py-2.5 text-sm',
                  'data-[state=checked]:bg-brand-navy data-[state=checked]:text-white',
                  '[&[data-highlighted]]:bg-muted/60 [&[data-highlighted][data-state=checked]]:bg-brand-navy',
                  'data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
                )}
              >
                <span className="flex flex-col flex-1 min-w-0">
                  <SelectPrimitive.ItemText>{opt.label}</SelectPrimitive.ItemText>
                  {opt.sublabel && (
                    <span className="text-[11px] text-muted-foreground group-data-[state=checked]:text-white/70 font-normal truncate">
                      {opt.sublabel}
                    </span>
                  )}
                </span>
                <SelectPrimitive.ItemIndicator className="ml-2 flex-shrink-0">
                  <Check size={11} weight="bold" className="text-white" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}
