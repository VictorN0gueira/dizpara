import { Plus, Trash, IdentificationCard } from '@phosphor-icons/react'
import { INTERACTIVE_LIMITS, type InteractiveMessage, type ContactEntry } from '@/shared/lib/interactive/types'

function emptyContact(): ContactEntry {
  return { fullName: '', phone: '' }
}

/**
 * Editor de cartão de contato (kind: 'contact') — Fase 13 da feature de
 * interativas. Até 5 contatos por mensagem. `phone`/`email` nunca são
 * interpolados (dado estruturado do cartão, não texto livre — ver
 * interactive-interpolate.ts); `fullName`/`organization` podem usar
 * variáveis (ex. "Vendedor de {empresa}").
 */
export function ContactEditor({
  value,
  onChange,
}: {
  value: InteractiveMessage
  onChange: (next: InteractiveMessage) => void
}) {
  const contacts = value.contact?.contacts ?? [emptyContact()]
  const limits = INTERACTIVE_LIMITS.contact

  function updateContact(idx: number, patch: Partial<ContactEntry>) {
    onChange({ ...value, contact: { contacts: contacts.map((c, i) => (i === idx ? { ...c, ...patch } : c)) } })
  }

  function addContact() {
    if (contacts.length >= limits.maxContacts) return
    onChange({ ...value, contact: { contacts: [...contacts, emptyContact()] } })
  }

  function removeContact(idx: number) {
    if (contacts.length <= limits.minContacts) return
    onChange({ ...value, contact: { contacts: contacts.filter((_, i) => i !== idx) } })
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5">
          <IdentificationCard size={12} /> Contatos ({contacts.length}/{limits.maxContacts})
        </p>
        {contacts.length < limits.maxContacts && (
          <button
            type="button"
            onClick={addContact}
            className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors"
          >
            <Plus size={11} /> Adicionar contato
          </button>
        )}
      </div>

      <div className="space-y-2">
        {contacts.map((c, idx) => (
          <div key={idx} className="flex items-start gap-2 p-2.5 rounded-xl border bg-muted/20">
            <div className="flex-1 space-y-1.5 min-w-0">
              <input
                type="text"
                value={c.fullName}
                onChange={e => updateContact(idx, { fullName: e.target.value })}
                placeholder="Nome completo"
                className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
              />
              <input
                type="text"
                value={c.phone}
                onChange={e => updateContact(idx, { phone: e.target.value })}
                placeholder="Telefone — DDI+DDD+número"
                className="w-full border border-input rounded-lg px-2.5 py-1.5 text-[11px] bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
              />
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  value={c.organization ?? ''}
                  onChange={e => updateContact(idx, { organization: e.target.value || undefined })}
                  placeholder="Empresa (opcional)"
                  className="w-full border border-input rounded-lg px-2.5 py-1.5 text-[11px] bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
                />
                <input
                  type="text"
                  value={c.email ?? ''}
                  onChange={e => updateContact(idx, { email: e.target.value || undefined })}
                  placeholder="E-mail (opcional)"
                  className="w-full border border-input rounded-lg px-2.5 py-1.5 text-[11px] bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
                />
              </div>
            </div>
            {contacts.length > limits.minContacts && (
              <button
                type="button"
                onClick={() => removeContact(idx)}
                className="p-1.5 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors flex-shrink-0"
                title="Remover contato"
              >
                <Trash size={13} />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
