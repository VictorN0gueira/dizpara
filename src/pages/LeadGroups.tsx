import { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import {
  UsersThree, Star, Crown, Lightning, Heart, Tag, Briefcase,
  Buildings, ShoppingBag, Trophy, Globe, Rocket,
  Plus, PencilSimple, Trash, ArrowRight, X, Check,
  MagnifyingGlass, FolderOpen, ChartBar, TrendUp,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { invalidateGroups } from '@/lib/invalidate'
import { ColorPickerTrigger } from '@/components/ui/color-picker'

// Retorna '#ffffff' para cores escuras e '#1a1a2e' para cores claras
function getContrastText(hex: string): '#ffffff' | '#1a1a2e' {
  const r = parseInt(hex.slice(1, 3), 16) || 0
  const g = parseInt(hex.slice(3, 5), 16) || 0
  const b = parseInt(hex.slice(5, 7), 16) || 0
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.55 ? '#1a1a2e' : '#ffffff'
}
import { useOrg } from '@/contexts/OrgContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { AlertDialog } from '@/components/ui/alert-dialog'
import { toast } from 'sonner'
import type { DbLeadGroup } from '@/types/database'

// ── Constantes de design ──────────────────────────────────────────────────────
export const GROUP_COLORS = [
  '#09C0E0', '#008BFE', '#0A0A93', '#BCE34F',
  '#10b981', '#8b5cf6', '#f43f5e', '#f97316',
  '#f59e0b', '#ec4899', '#14b8a6', '#64748b',
]

export const GROUP_ICONS: { name: string; label: string; Icon: React.ElementType }[] = [
  { name: 'UsersThree', label: 'Pessoas',       Icon: UsersThree },
  { name: 'Star',       label: 'Destaque',      Icon: Star },
  { name: 'Crown',      label: 'VIP',           Icon: Crown },
  { name: 'Lightning',  label: 'Urgente',       Icon: Lightning },
  { name: 'Heart',      label: 'Favoritos',     Icon: Heart },
  { name: 'Tag',        label: 'Categoria',     Icon: Tag },
  { name: 'Briefcase',  label: 'Empresas',      Icon: Briefcase },
  { name: 'Buildings',  label: 'Corporativo',   Icon: Buildings },
  { name: 'ShoppingBag',label: 'Comércio',      Icon: ShoppingBag },
  { name: 'Trophy',     label: 'Campeões',      Icon: Trophy },
  { name: 'Globe',      label: 'Internacional', Icon: Globe },
  { name: 'Rocket',     label: 'Prospectos',    Icon: Rocket },
]

export const ICON_MAP: Record<string, React.ElementType> = Object.fromEntries(
  GROUP_ICONS.map(g => [g.name, g.Icon])
)

export function GroupIcon({
  name, size = 18, className = '', style = {},
}: {
  name: string; size?: number; className?: string; style?: React.CSSProperties
}) {
  const Icon = ICON_MAP[name] ?? UsersThree
  return <Icon size={size} className={className} style={style} />
}

// ── Schema ────────────────────────────────────────────────────────────────────
const groupSchema = z.object({
  name:        z.string().trim().min(2, 'Mínimo 2 caracteres').max(50, 'Máximo 50 caracteres'),
  description: z.string().max(200).optional(),
  color:       z.string(),
  icon:        z.string(),
})
type GroupForm = z.infer<typeof groupSchema>

// ── Tipo local ────────────────────────────────────────────────────────────────
interface GroupWithMembers extends DbLeadGroup {
  lead_group_members: { id: string; leads: { id: string; name: string } | null }[]
}

// ── Modal criar / editar grupo (exportado para uso em LeadGroupDetail) ────────
export function GroupFormDialog({
  open,
  initial,
  onClose,
}: {
  open: boolean
  initial?: DbLeadGroup
  onClose: () => void
}) {
  const { org } = useOrg()
  const qc = useQueryClient()

  const form = useForm<GroupForm>({
    resolver: zodResolver(groupSchema),
    defaultValues: {
      name:        initial?.name        ?? '',
      description: initial?.description ?? '',
      color:       initial?.color       ?? GROUP_COLORS[0],
      icon:        initial?.icon        ?? 'UsersThree',
    },
  })
  const { watch, setValue, reset } = form
  const color = watch('color')
  const icon  = watch('icon')
  const nameValue = watch('name')
  const descValue = watch('description')
  const contrastText = getContrastText(color)
  const isLight = contrastText === '#1a1a2e'

  useEffect(() => {
    if (open) {
      reset({
        name:        initial?.name        ?? '',
        description: initial?.description ?? '',
        color:       initial?.color       ?? GROUP_COLORS[0],
        icon:        initial?.icon        ?? 'UsersThree',
      })
    }
  }, [open, initial, reset])

  const mutation = useMutation({
    mutationFn: async (data: GroupForm) => {
      if (initial) {
        const { error } = await supabase.from('lead_groups').update(data).eq('id', initial.id)
        // Fase 9 da auditoria: 23505 = unique_violation (migration 333,
        // org_id+lower(name)) — sem isso, o erro cru do Postgres vazava.
        if (error) throw new Error(error.code === '23505' ? 'Já existe um grupo com esse nome' : error.message)
      } else {
        const { error } = await supabase.from('lead_groups').insert({ ...data, description: data.description ?? null, org_id: org!.id })
        if (error) throw new Error(error.code === '23505' ? 'Já existe um grupo com esse nome' : error.message)
      }
    },
    onSuccess: () => {
      toast.success(initial ? 'Grupo atualizado!' : 'Grupo criado!')
      invalidateGroups(qc)
      reset()
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  function handleClose() { reset(); onClose() }

  if (!open) return null

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={initial ? 'Editar grupo' : 'Criar grupo'}>
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={handleClose} />

      <div className="relative flex w-full max-w-[720px] max-h-[90vh] rounded-3xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200">

        {/* ── Painel esquerdo (preview dinâmico) ── */}
        <div
          className="hidden sm:flex w-52 flex-shrink-0 flex-col p-6 transition-colors duration-300"
          style={{ background: color }}
        >
          {/* Preview animado */}
          <div className="flex flex-col items-center gap-2 mb-8 pt-2">
            <div
              className="w-16 h-16 rounded-2xl flex items-center justify-center transition-all duration-300"
              style={{
                background: isLight ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.18)',
                border: `2px solid ${isLight ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.35)'}`,
              }}
            >
              <GroupIcon name={icon} size={30} style={{ color: contrastText }} />
            </div>
            <p className="font-bold text-sm text-center mt-1 leading-snug transition-colors duration-300" style={{ color: contrastText }}>
              {nameValue?.trim() || (initial ? 'Editar grupo' : 'Novo grupo')}
            </p>
            <p className="text-[11px] text-center transition-colors duration-300" style={{ color: isLight ? 'rgba(0,0,0,0.55)' : 'rgba(255,255,255,0.7)' }}>
              {descValue?.trim() || 'Grupo de leads'}
            </p>
          </div>

          {/* Cor selecionada */}
          <div className="mt-auto flex flex-col gap-2">
            <p className="text-[9px] font-black uppercase tracking-widest transition-colors duration-300" style={{ color: isLight ? 'rgba(0,0,0,0.45)' : 'rgba(255,255,255,0.55)' }}>Cor selecionada</p>
            <div className="flex items-center gap-2">
              <div className="w-5 h-5 rounded-md border transition-all duration-300" style={{ background: isLight ? 'rgba(0,0,0,0.15)' : 'rgba(255,255,255,0.25)', borderColor: isLight ? 'rgba(0,0,0,0.2)' : 'rgba(255,255,255,0.3)' }} />
              <span className="text-[11px] font-mono transition-colors duration-300" style={{ color: isLight ? 'rgba(0,0,0,0.65)' : 'rgba(255,255,255,0.8)' }}>{color}</span>
            </div>
          </div>
        </div>

        {/* ── Painel direito (formulário) ── */}
        <div className="flex-1 flex flex-col bg-card min-w-0">
          {/* Cabeçalho */}
          <div className="flex items-center justify-between px-7 pt-6 pb-5 border-b flex-shrink-0">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <div
                  className="w-5 h-5 rounded-md flex items-center justify-center transition-all duration-300"
                  style={{ background: `${color}20` }}
                >
                  <GroupIcon name={icon} size={12} style={{ color }} />
                </div>
                <span className="text-[10px] font-black text-muted-foreground uppercase tracking-widest">
                  {initial ? 'Editar grupo' : 'Novo grupo de leads'}
                </span>
              </div>
              <h3 className="text-lg font-bold">
                {initial ? 'Editar grupo' : 'Criar grupo'}
              </h3>
            </div>
            <button
              onClick={handleClose}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            >
              <X size={17} />
            </button>
          </div>

          {/* Conteúdo do formulário */}
          <div className="flex-1 overflow-y-auto px-7 py-5 scrollbar-thin">
            <form id="group-form" onSubmit={form.handleSubmit(d => mutation.mutate(d))} className="space-y-5">
              <div className="space-y-1.5">
                <Label>Nome do grupo *</Label>
                <Input placeholder="Ex: Clientes VIP, Restaurantes SP..." {...form.register('name')} />
                {form.formState.errors.name && (
                  <p className="text-xs text-destructive">{form.formState.errors.name.message}</p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label>Descrição <span className="text-muted-foreground">(opcional)</span></Label>
                <Input placeholder="Descreva o propósito deste grupo..." {...form.register('description')} />
              </div>

              <div className="space-y-2">
                <Label>Cor do grupo</Label>
                <div className="flex flex-wrap gap-2 items-center">
                  {GROUP_COLORS.map(c => (
                    <button
                      key={c} type="button" onClick={() => setValue('color', c)}
                      className="w-7 h-7 rounded-lg flex items-center justify-center transition-transform hover:scale-110"
                      style={{ background: c }}
                    >
                      {color === c && <Check size={13} className="text-white" weight="bold" />}
                    </button>
                  ))}
                  <ColorPickerTrigger
                    value={color}
                    onChange={c => setValue('color', c)}
                    presets={GROUP_COLORS}
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label>Ícone</Label>
                <div className="grid grid-cols-6 gap-2">
                  {GROUP_ICONS.map(({ name: iconName, label, Icon }) => (
                    <button
                      key={iconName} type="button" title={label}
                      onClick={() => setValue('icon', iconName)}
                      className="h-10 rounded-xl flex items-center justify-center transition-all hover:scale-105"
                      style={
                        icon === iconName
                          ? { background: color, boxShadow: `0 0 0 2px ${color}` }
                          : { background: `${color}15`, border: `1px solid ${color}30` }
                      }
                    >
                      <Icon size={16} style={{ color: icon === iconName ? '#fff' : color }} />
                    </button>
                  ))}
                </div>
              </div>
            </form>
          </div>

          {/* Rodapé */}
          <div className="flex items-center justify-between px-7 py-4 border-t flex-shrink-0">
            <button
              type="button"
              onClick={handleClose}
              className="text-sm text-muted-foreground hover:text-foreground transition-colors"
            >
              Cancelar
            </button>
            <Button type="submit" form="group-form" disabled={mutation.isPending}>
              {mutation.isPending ? 'Salvando...' : (initial ? 'Salvar alterações' : 'Criar grupo')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  , document.body)
}

// ── Card de grupo ─────────────────────────────────────────────────────────────
function GroupCard({
  group, onEdit, onDelete,
}: {
  group: GroupWithMembers
  onEdit: (g: DbLeadGroup) => void
  onDelete?: (g: DbLeadGroup) => void
}) {
  const count    = group.lead_group_members.length
  const previews = group.lead_group_members.slice(0, 4)
  const extra    = Math.max(0, count - 4)

  return (
    <div className="relative bg-card border border-border rounded-2xl p-5 overflow-hidden group hover:shadow-md transition-shadow duration-200 flex flex-col">
      {/* Linha colorida no topo */}
      <div className="absolute top-0 left-0 right-0 h-0.5" style={{ background: group.color }} />

      {/* Cabeçalho: ícone + ações */}
      <div className="flex items-start justify-between mb-3">
        <div
          className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0"
          style={{ background: `${group.color}18`, border: `1px solid ${group.color}35` }}
        >
          <GroupIcon name={group.icon} size={20} style={{ color: group.color }} />
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => onEdit(group)}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            title="Editar"
          >
            <PencilSimple size={13} />
          </button>
          {onDelete && (
            <button
              onClick={() => onDelete(group)}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
              title="Excluir"
            >
              <Trash size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Nome + descrição */}
      <h3 className="font-bold text-foreground leading-tight truncate">{group.name}</h3>
      <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2 leading-relaxed min-h-[2rem]">
        {group.description || <span className="italic opacity-50">Sem descrição</span>}
      </p>

      {/* Leads */}
      <div className="flex items-center gap-2 mt-4 flex-1">
        {count === 0 ? (
          <span className="text-xs text-muted-foreground/60 flex items-center gap-1.5">
            <UsersThree size={14} /> Nenhum lead ainda
          </span>
        ) : (
          <>
            <div className="flex -space-x-2">
              {previews.map((m, i) => (
                <div
                  key={m.id}
                  className="w-7 h-7 rounded-full border-2 border-background flex items-center justify-center text-[10px] font-bold text-white flex-shrink-0"
                  style={{ background: group.color, opacity: 1 - i * 0.08, zIndex: 10 - i }}
                  title={m.leads?.name ?? ''}
                >
                  {(m.leads?.name ?? '?').slice(0, 1).toUpperCase()}
                </div>
              ))}
              {extra > 0 && (
                <div className="w-7 h-7 rounded-full border-2 border-background flex items-center justify-center text-[9px] font-bold text-muted-foreground bg-muted flex-shrink-0" style={{ zIndex: 5 }}>
                  +{extra}
                </div>
              )}
            </div>
            <span className="text-xs text-muted-foreground">
              {count} lead{count !== 1 ? 's' : ''}
            </span>
          </>
        )}
        <span className="ml-auto text-[10px] text-muted-foreground/50">
          {new Date(group.created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })}
        </span>
      </div>

      {/* Rodapé */}
      <div className="mt-4 pt-4 border-t border-border/60">
        <Link to={`/groups/${group.id}`} className="block">
          <button
            className="w-full flex items-center justify-center gap-1.5 text-xs font-semibold py-2 rounded-xl transition-all hover:opacity-80"
            style={{ background: `${group.color}15`, color: group.color }}
          >
            Ver grupo <ArrowRight size={11} weight="bold" />
          </button>
        </Link>
      </div>
    </div>
  )
}

// ── Página principal ──────────────────────────────────────────────────────────
export default function LeadGroupsPage() {
  const { org, isAdmin } = useOrg()
  const qc = useQueryClient()
  const [search, setSearch]             = useState('')
  const [createOpen, setCreateOpen]     = useState(false)
  const [editTarget, setEditTarget]     = useState<DbLeadGroup | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<DbLeadGroup | null>(null)
  const [deleting, setDeleting]         = useState(false)

  const { data: groups = [], isLoading } = useQuery<GroupWithMembers[]>({
    queryKey: ['lead-groups', org?.id],
    queryFn: async () => {
      // Fase 13 da auditoria (13.10): o embed lead_group_members(...) é um
      // LEFT JOIN — o teto padrão de 1000 linhas do PostgREST se aplica ao
      // resultado JUNTO (produto cartesiano grupos×membros), não por grupo.
      // Sem .limit() explícito, org com muitos grupos/membros tem contagem
      // (group.lead_group_members.length) truncada de forma imprevisível,
      // distribuída entre os grupos conforme a ordem física das linhas.
      const { data, error } = await supabase
        .from('lead_groups')
        .select('*, lead_group_members(id, leads(id, name))')
        .eq('org_id', org!.id)
        .order('created_at', { ascending: false })
        .limit(50000)
      if (error) throw error
      return (data ?? []) as unknown as GroupWithMembers[]
    },
    enabled: !!org?.id,
  })

  // Fase 9 da auditoria: sem Realtime, criar/editar/excluir grupo (ou
  // adicionar/remover membro em outra aba/sessão) só aparecia após reload
  // manual — contagem de membros e lista ficavam desatualizadas.
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel(`lead-groups-rt-${org.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lead_groups', filter: `org_id=eq.${org.id}` },
        () => invalidateGroups(qc))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lead_group_members', filter: `org_id=eq.${org.id}` },
        () => invalidateGroups(qc))
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [org?.id, qc])

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('lead_groups').delete().eq('id', id)
      if (error) throw new Error(error.message)
    },
    onSuccess: () => {
      toast.success('Grupo excluído.')
      invalidateGroups(qc)
      setDeleteTarget(null)
      setDeleting(false)
    },
    onError: (e: Error) => { toast.error(e.message); setDeleting(false) },
  })

  const filtered = groups.filter(g =>
    g.name.toLowerCase().includes(search.toLowerCase()) ||
    (g.description ?? '').toLowerCase().includes(search.toLowerCase())
  )

  const totalLeads = groups.reduce((acc, g) => acc + g.lead_group_members.length, 0)

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-2xl font-bold text-foreground">Grupos de Leads</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Organize seus leads em grupos para disparos segmentados
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)} className="gap-2">
          <Plus size={15} weight="bold" /> Novo grupo
        </Button>
      </div>

      {groups.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[
            { label: 'Grupos criados',    value: groups.length,                                                     icon: UsersThree, color: 'text-brand-blue',  bg: 'bg-brand-blue/10' },
            { label: 'Leads organizados', value: totalLeads,                                                        icon: ChartBar,   color: 'text-brand-cyan',  bg: 'bg-brand-cyan/10' },
            { label: 'Média por grupo',   value: groups.length ? Math.round(totalLeads / groups.length) : 0,        icon: TrendUp,    color: 'text-green-500',    bg: 'bg-green-100 dark:bg-green-950/40' },
          ].map(s => (
            <div key={s.label} className="bg-card border rounded-xl p-4 flex items-center gap-3">
              <div className={`w-9 h-9 rounded-lg ${s.bg} flex items-center justify-center flex-shrink-0`}>
                <s.icon size={17} className={s.color} weight="fill" />
              </div>
              <div>
                <p className="text-lg font-bold leading-tight">{s.value.toLocaleString('pt-BR')}</p>
                <p className="text-[11px] text-muted-foreground">{s.label}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {groups.length > 0 && (
        <div className="relative max-w-xs">
          <MagnifyingGlass size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
          <Input placeholder="Buscar grupos..." value={search} onChange={e => setSearch(e.target.value)} className="pl-8" />
          {search && (
            <button className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" onClick={() => setSearch('')}>
              <X size={13} />
            </button>
          )}
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {[...Array(3)].map((_, i) => <div key={i} className="rounded-2xl border bg-card animate-pulse h-52" />)}
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <div className="w-20 h-20 rounded-2xl bg-muted flex items-center justify-center mb-4">
            <FolderOpen size={36} className="text-muted-foreground/40" />
          </div>
          <h3 className="text-lg font-semibold text-foreground">
            {search ? 'Nenhum grupo encontrado' : 'Crie seu primeiro grupo'}
          </h3>
          <p className="text-sm text-muted-foreground mt-2 max-w-sm">
            {search
              ? `Nenhum grupo com "${search}". Tente outro termo.`
              : 'Agrupe seus leads por segmento, região ou prioridade para disparos mais eficientes.'}
          </p>
          {!search && (
            <Button className="mt-5 gap-2" onClick={() => setCreateOpen(true)}>
              <Plus size={15} weight="bold" /> Criar primeiro grupo
            </Button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {filtered.map(g => (
            <GroupCard key={g.id} group={g} onEdit={setEditTarget} onDelete={isAdmin ? setDeleteTarget : undefined} />
          ))}
        </div>
      )}

      <GroupFormDialog open={createOpen} onClose={() => setCreateOpen(false)} />
      <GroupFormDialog open={!!editTarget} initial={editTarget ?? undefined} onClose={() => setEditTarget(null)} />

      <AlertDialog
        open={!!deleteTarget}
        title={`Excluir grupo "${deleteTarget?.name}"?`}
        description="Os leads não serão apagados, apenas removidos do grupo."
        confirmLabel={deleting ? 'Excluindo...' : 'Excluir grupo'}
        variant="destructive"
        onConfirm={() => {
          if (!deleteTarget) return
          setDeleting(true)
          deleteMutation.mutate(deleteTarget.id)
        }}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  )
}
