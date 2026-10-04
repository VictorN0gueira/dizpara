import { Plus, Trash } from '@phosphor-icons/react'
import { Label } from '@/shared/ui/label'
import { CustomSelect } from '@/shared/ui/custom-select'
import { getWaInstanceDisplayName } from '@/shared/lib/wa-instance-display'

export interface InstanceSplitEntry {
  id: string
  instance_id: string
  split_pct: number
}

export interface WhatsAppInstance {
  id: string
  instance_name: string
  phone_number: string | null
  display_name?: string | null
  provider?: 'evolution' | 'meta_official'
  display_phone_number?: string | null
  // Bloco 6b-2 (Task 4): os objetos reais (DbWhatsAppInstance, database.ts)
  // já trazem esse campo em runtime -- só a interface local reduzida deste
  // componente não declarava. Necessário pra impedir split misturando WABAs
  // diferentes quando o modo exige template (ver requireSameWaba abaixo).
  waba_id?: string | null
}

interface InstanceSplitConfigProps {
  instances: WhatsAppInstance[]
  value: InstanceSplitEntry[]
  onChange: (entries: InstanceSplitEntry[]) => void
  onLimitAction: 'wait' | 'redistribute'
  onLimitActionChange: (action: 'wait' | 'redistribute') => void
  disabled?: boolean
  // Fase 2, Bloco 4 (Task 5): kill-switch administrativo (Bloco E,
  // org.official_whatsapp_blocked) -- componente é "burro"/reusável (não
  // importa useOrg direto), então recebe já resolvido via prop, igual ao
  // padrão dos outros campos de estado deste componente.
  officialWhatsAppBlocked?: boolean
  // Bloco 6b-2 (Task 4): true quando a campanha está em modo 'template' ou
  // 'combined' (Meta) -- um envio de template só pode ir por instâncias da
  // MESMA WABA (Meta rejeita/gera inconsistência de template aprovado entre
  // WABAs diferentes). Evolution nunca tem esse requisito (nunca passa true).
  requireSameWaba?: boolean
}

// Bloco 6b-2 (Task 4): WABA de referência do split -- olha pra QUALQUER outra
// entrada (não só a primeira) que já tenha uma instância escolhida, seguindo
// o mesmo padrão de availableInstances (exclui currentIdx). Uma referência
// fixa na entrada 0 (como o plano original sugeria) travaria a PRÓPRIA
// entrada 0 contra si mesma assim que ela escolhesse algo -- ela nunca mais
// conseguiria trocar de WABA sozinha, mesmo sendo a única entrada
// preenchida. Usando "qualquer outra entrada" em vez de "a primeira", a
// entrada 0 só fica travada quando outra entrada JÁ depende dela (mesmo
// raciocínio de "primeira escolha trava o resto", sem o autotravamento).
// Função pura e exportada de propósito -- testável direto, sem precisar
// montar o Radix Select (@radix-ui/react-select) num Portal em jsdom, o que
// exigiria polyfills que este projeto não tem hoje (nenhum precedente de
// teste de componente que renderize CustomSelect).
export function referenceWabaId(
  instances: WhatsAppInstance[],
  entries: InstanceSplitEntry[],
  currentIdx: number,
  requireSameWaba: boolean,
): string | null | undefined {
  if (!requireSameWaba) return undefined
  const other = entries.find((e, i) => i !== currentIdx && e.instance_id)
  if (!other) return undefined
  return instances.find(i => i.id === other.instance_id)?.waba_id
}

export function InstanceSplitConfig({
  instances,
  value,
  onChange,
  onLimitAction,
  onLimitActionChange,
  disabled = false,
  officialWhatsAppBlocked = false,
  requireSameWaba = false,
}: InstanceSplitConfigProps) {
  const totalPct = value.reduce((acc, e) => acc + e.split_pct, 0)
  const isValid = totalPct === 100

  function addInstance() {
    // Distribui igualmente entre todos ao adicionar — evita deadlock quando totalPct=100.
    const newCount = value.length + 1
    const base = Math.floor(100 / newCount)
    const extra = 100 - base * newCount
    const redistributed = value.map((e, i) => ({
      ...e,
      split_pct: base + (i < extra ? 1 : 0),
    }))
    const newEntry = { id: crypto.randomUUID(), instance_id: '', split_pct: base }
    onChange([...redistributed, newEntry])
  }

  function removeInstance(idx: number) {
    onChange(value.filter((_, i) => i !== idx))
  }

  function updateInstanceId(idx: number, instance_id: string) {
    onChange(value.map((e, i) => (i === idx ? { ...e, instance_id } : e)))
  }

  function updatePct(idx: number, raw: string) {
    // Permitir campo vazio durante digitação — parseInt('') = NaN revertia o input.
    // Guardar string vazia temporariamente como 0; validação ocorre no submit.
    if (raw === '' || raw === '0') {
      onChange(value.map((e, i) => (i === idx ? { ...e, split_pct: 0 } : e)))
      return
    }
    const num = parseInt(raw, 10)
    if (isNaN(num)) return
    const clamped = Math.max(1, Math.min(100, num))
    onChange(value.map((e, i) => (i === idx ? { ...e, split_pct: clamped } : e)))
  }

  function availableInstances(currentIdx: number) {
    const usedIds = new Set(
      value.map((e, i) => (i !== currentIdx ? e.instance_id : null)).filter(Boolean)
    )
    return instances.filter(inst => !usedIds.has(inst.id))
  }

  return (
    <div className="space-y-3">
      {value.map((entry, idx) => {
        const refWaba = referenceWabaId(instances, value, idx, requireSameWaba)
        return (
        <div key={entry.id} className="flex items-center gap-2">
          <div className="flex-1">
            <CustomSelect
              value={entry.instance_id}
              onValueChange={v => updateInstanceId(idx, v)}
              placeholder="Selecione uma instância..."
              disabled={disabled}
              options={availableInstances(idx).map(inst => ({
                value: inst.id,
                label: getWaInstanceDisplayName(inst),
                sublabel: (inst.provider === 'meta_official' ? inst.display_phone_number : inst.phone_number) ?? undefined,
                disabled:
                  (inst.provider === 'meta_official' && officialWhatsAppBlocked) ||
                  (refWaba !== undefined && inst.waba_id !== refWaba),
              }))}
            />
          </div>

          <div className="relative w-20 shrink-0">
            <input
              type="number"
              min={1}
              max={100}
              value={entry.split_pct}
              onChange={e => updatePct(idx, e.target.value)}
              disabled={disabled}
              className="w-full h-9 rounded-lg border border-border bg-background px-2 pr-6 text-sm text-right outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
            />
            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">%</span>
          </div>

          {value.length > 1 && (
            <button
              type="button"
              onClick={() => removeInstance(idx)}
              disabled={disabled}
              className="shrink-0 p-1.5 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors disabled:pointer-events-none"
            >
              <Trash size={15} />
            </button>
          )}
        </div>
        )
      })}

      {value.length < instances.length && instances.length > 1 && (
        <button
          type="button"
          onClick={addInstance}
          disabled={disabled}
          className="flex items-center gap-1.5 text-xs text-primary hover:underline disabled:pointer-events-none disabled:opacity-50"
        >
          <Plus size={13} weight="bold" />
          Adicionar conexão
        </button>
      )}

      {value.length > 1 && (
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">Total distribuído:</span>
          <span className={isValid ? 'text-green-500 font-semibold' : 'text-destructive font-semibold'}>
            {totalPct}% {isValid
              ? '✓'
              : totalPct > 100
                ? `(excedendo em ${totalPct - 100}%)`
                : `(faltam ${100 - totalPct}%)`}
          </span>
        </div>
      )}

      {value.length > 1 && (
        <div className="space-y-1.5 pt-1 border-t border-border/50">
          <Label className="text-xs text-muted-foreground">Ao atingir o limite diário de uma conexão:</Label>
          <div className="flex gap-2">
            {(['wait', 'redistribute'] as const).map(action => (
              <button
                key={action}
                type="button"
                onClick={() => onLimitActionChange(action)}
                disabled={disabled}
                className={[
                  'flex-1 h-8 rounded-lg text-xs font-medium border transition-all disabled:pointer-events-none',
                  onLimitAction === action
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'border-border text-muted-foreground hover:border-primary/50',
                ].join(' ')}
              >
                {action === 'wait' ? 'Aguardar' : 'Redistribuir'}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground/70">
            {onLimitAction === 'wait'
              ? 'A conexão pausa. As outras continuam enviando.'
              : 'Os leads pendentes migram para as conexões ativas.'}
          </p>
        </div>
      )}
    </div>
  )
}
