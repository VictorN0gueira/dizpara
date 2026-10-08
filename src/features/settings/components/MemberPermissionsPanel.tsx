import { useState } from 'react'
import { CircleNotch, Link, CreditCard, Lightning, Megaphone, ClipboardText, Crosshair, Kanban, Calendar, Funnel, Export, Trash, Code, Globe } from '@phosphor-icons/react'
import { cn } from '@/shared/lib/utils'
import { isSiteEnrichOpen, siteEnrichOpensLabel } from '@/shared/lib/siteEnrichment'
import type { DbOrgMember, PermissionKey } from '@/shared/types/database'

const PERMISSION_GROUPS: Array<{
  label: string
  items: Array<{
    key: PermissionKey
    label: string
    description: string
    icon: React.ElementType
    memberDefault: boolean
  }>
}> = [
  {
    label: 'Acesso a módulos',
    items: [
      {
        key: 'can_access_connections',
        label: 'Conexões',
        description: 'Gerenciar WhatsApp e integrações',
        icon: Link,
        memberDefault: false,
      },
      {
        key: 'can_access_billing',
        label: 'Cobrança',
        description: 'Ver e gerenciar plano e faturas',
        icon: CreditCard,
        memberDefault: false,
      },
      {
        key: 'can_access_automations',
        label: 'Automações',
        description: 'Criar e editar fluxos de automação',
        icon: Lightning,
        memberDefault: false,
      },
      {
        key: 'can_manage_api_tokens',
        label: 'API e Integrações',
        description: 'Criar tokens de API e webhooks (acesso aos dados da organização por integrações)',
        icon: Code,
        memberDefault: false,
      },
      {
        key: 'can_access_radar',
        label: 'Radar',
        description: 'Monitorar oportunidades de negócio',
        icon: Crosshair,
        memberDefault: true,
      },
      {
        key: 'can_access_pipeline',
        label: 'Pipeline',
        description: 'Visualizar e mover leads no kanban',
        icon: Kanban,
        memberDefault: true,
      },
      {
        key: 'can_access_calendar',
        label: 'Calendário',
        description: 'Ver e gerenciar agendamentos',
        icon: Calendar,
        memberDefault: true,
      },
      {
        key: 'can_access_smart_lists',
        label: 'Listas Inteligentes',
        description: 'Criar e usar segmentações de leads',
        icon: Funnel,
        memberDefault: true,
      },
    ],
  },
  {
    label: 'Criação de conteúdo',
    items: [
      {
        key: 'can_manage_campaigns',
        label: 'Campanhas',
        description: 'Criar e disparar campanhas de mensagens',
        icon: Megaphone,
        memberDefault: true,
      },
      {
        key: 'can_manage_forms',
        label: 'Formulários',
        description: 'Criar e gerenciar formulários de captura',
        icon: ClipboardText,
        memberDefault: true,
      },
    ],
  },
  {
    label: 'Ações em leads',
    items: [
      {
        key: 'can_export_leads',
        label: 'Exportar leads',
        description: 'Baixar leads em CSV',
        icon: Export,
        memberDefault: false,
      },
      {
        key: 'can_delete_leads',
        label: 'Excluir leads',
        description: 'Deletar leads individualmente ou em massa',
        icon: Trash,
        memberDefault: false,
      },
      {
        key: 'can_enrich_leads',
        label: 'Enriquecer pelo site',
        // Só decide quem usa o BOTÃO: a leitura automática dos leads captados pela busca não confere esta permissão (collect-leads roda como service_role).
        // O recurso abre para todos os clientes em 12/11/2026; até lá o item aparece com a data, em vez de prometer algo que ainda não está liberado.
        description: `Usar o botão que lê o site público do lead para achar e-mail e redes sociais (usa a cota mensal da organização${isSiteEnrichOpen() ? '' : `; ${siteEnrichOpensLabel()}`})`,
        icon: Globe,
        memberDefault: true,
      },
    ],
  },
]

function effectiveDefault(role: string, memberDefault: boolean): boolean {
  if (role === 'admin') return true
  return memberDefault
}

function buildInitialState(member: DbOrgMember): Record<PermissionKey, boolean> {
  const result = {} as Record<PermissionKey, boolean>
  for (const group of PERMISSION_GROUPS) {
    for (const item of group.items) {
      const explicit = member.permissions?.[item.key]
      result[item.key] = explicit !== undefined
        ? explicit
        : effectiveDefault(member.role, item.memberDefault)
    }
  }
  return result
}

interface Props {
  member: DbOrgMember
  onSave: (memberId: string, permissions: Partial<Record<PermissionKey, boolean>>) => Promise<void>
  onClose: () => void
}

export function MemberPermissionsPanel({ member, onSave, onClose }: Props) {
  const [perms, setPerms] = useState<Record<PermissionKey, boolean>>(() => buildInitialState(member))
  const [saving, setSaving] = useState(false)

  function toggle(key: PermissionKey) {
    setPerms(prev => ({ ...prev, [key]: !prev[key] }))
  }

  async function handleSave() {
    setSaving(true)
    try {
      await onSave(member.id, perms)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mt-1 mx-1 rounded-xl border border-border bg-muted/30 p-4 space-y-4">
      <div>
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
          Permissões de {member.name || member.email}
        </p>
        <p className="text-xs text-muted-foreground mt-0.5">
          Personalize o que este membro pode acessar
        </p>
      </div>

      <div className="space-y-4">
        {PERMISSION_GROUPS.map(group => (
          <div key={group.label} className="space-y-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground px-0.5">
              {group.label}
            </p>
            <div className="space-y-1">
              {group.items.map(item => {
                const Icon = item.icon
                const checked = perms[item.key]
                return (
                  <div
                    key={item.key}
                    className="flex items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5"
                  >
                    <div className={cn(
                      'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg',
                      checked ? 'bg-brand-blue/10 text-brand-blue' : 'bg-muted text-muted-foreground'
                    )}>
                      <Icon size={14} weight="duotone" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium leading-none">{item.label}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">{item.description}</p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={checked}
                      onClick={() => toggle(item.key)}
                      className={cn(
                        'relative inline-flex h-5 w-9 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2',
                        checked ? 'bg-brand-blue' : 'bg-input'
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          'pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition-transform duration-200',
                          checked ? 'translate-x-4' : 'translate-x-0'
                        )}
                      />
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          className="px-3 py-1.5 text-xs font-medium rounded-lg text-muted-foreground hover:bg-muted transition-colors disabled:opacity-50"
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-brand-navy text-white hover:bg-brand-navy/90 transition-colors disabled:opacity-50"
        >
          {saving && <CircleNotch size={12} className="animate-spin" />}
          Salvar permissões
        </button>
      </div>
    </div>
  )
}
