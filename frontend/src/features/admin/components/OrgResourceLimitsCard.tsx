// src/features/admin/components/OrgResourceLimitsCard.tsx
//
// Migration 536 (plano Business "sob medida", 2026-09-30): painel pro
// superadmin definir, org a org, um valor customizado pra cada um dos 8
// recursos hoje fixos em plan_resource_limit(). Só faz sentido pra orgs no
// plano Business -- o backend (updateOrgResourceLimits, admin-actions)
// recusa a chamada pra qualquer outro plano.
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { PencilSimple, CircleNotch, Sliders } from '@phosphor-icons/react'
import { adminCall } from '@/shared/lib/admin'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

interface ResourceLimits {
  email_configs_limit: number | null
  whatsapp_instances_limit: number | null
  flow_automations_limit: number | null
  triggers_limit: number | null
  radar_monitors_limit: number | null
  campaign_schedules_limit: number | null
  whatsapp_templates_limit: number | null
  official_automations_limit: number | null
}

const RESOURCE_FIELDS: { key: keyof ResourceLimits; resource: string; label: string }[] = [
  { key: 'email_configs_limit', resource: 'email_configs', label: 'Contas de e-mail SMTP' },
  { key: 'whatsapp_instances_limit', resource: 'whatsapp_instances', label: 'Conexões WhatsApp' },
  { key: 'flow_automations_limit', resource: 'flow_automations', label: 'Fluxos PLUS' },
  { key: 'triggers_limit', resource: 'triggers', label: 'Automações clássicas (Triggers)' },
  { key: 'radar_monitors_limit', resource: 'radar_monitors', label: 'Monitores do Radar' },
  { key: 'campaign_schedules_limit', resource: 'campaign_schedules', label: 'Agendamentos de campanha' },
  { key: 'whatsapp_templates_limit', resource: 'whatsapp_templates', label: 'Templates de WhatsApp' },
  { key: 'official_automations_limit', resource: 'official_automations', label: 'Automações usando WhatsApp Oficial' },
]

export function OrgResourceLimitsCard({ orgId, org, onSaved }: {
  orgId: string
  org: ResourceLimits
  onSaved: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const qc = useQueryClient()

  function startEditing() {
    const initial: Record<string, string> = {}
    for (const f of RESOURCE_FIELDS) {
      initial[f.resource] = org[f.key] != null ? String(org[f.key]) : ''
    }
    setValues(initial)
    setEditing(true)
  }

  const mutation = useMutation({
    mutationFn: () => {
      const overrides: Record<string, number | null> = {}
      for (const f of RESOURCE_FIELDS) {
        const raw = values[f.resource]?.trim()
        overrides[f.resource] = raw ? Number(raw) : null
      }
      return adminCall('update_org_resource_limits', { org_id: orgId, overrides })
    },
    onSuccess: () => {
      toast.success('Limites personalizados atualizados')
      qc.invalidateQueries({ queryKey: ['admin-org', orgId] })
      setEditing(false)
      onSaved()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Sliders size={16} className="text-muted-foreground" />
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Limites personalizados (Business)</p>
        </div>
        {!editing && (
          <Button size="sm" variant="outline" onClick={startEditing}>
            <PencilSimple size={12} /> Configurar
          </Button>
        )}
      </div>
      <div className="divide-y">
        {RESOURCE_FIELDS.map(f => (
          <div key={f.resource} className="px-6 py-3 flex items-center gap-4">
            <p className="text-sm flex-1">{f.label}</p>
            {editing ? (
              <Input
                type="number"
                min={0}
                placeholder="padrão do plano"
                value={values[f.resource] ?? ''}
                onChange={e => setValues(v => ({ ...v, [f.resource]: e.target.value }))}
                className="h-9 w-36"
              />
            ) : (
              <span className="text-sm font-semibold text-muted-foreground">
                {org[f.key] != null ? org[f.key] : 'padrão do plano'}
              </span>
            )}
          </div>
        ))}
      </div>
      {editing && (
        <div className="px-6 py-4 border-t flex items-center gap-2 justify-end">
          <Button size="sm" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
            {mutation.isPending && <CircleNotch size={12} className="animate-spin" />}
            Salvar
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>
        </div>
      )}
    </div>
  )
}
