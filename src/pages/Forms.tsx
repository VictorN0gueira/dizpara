import { useState, useRef, useEffect, lazy, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Link, Plus, Trash, PencilSimple, Copy, QrCode,
  CircleNotch, X, FloppyDisk, ToggleLeft, ToggleRight,
  ArrowSquareOut, Warning, Check, Eye, ArrowUp, ArrowDown,
  Desktop, Users, MagnifyingGlass, CaretLeft, CaretRight,
  EnvelopeSimple, Phone, CalendarBlank, DownloadSimple, ArrowRight,
} from '@phosphor-icons/react'
import { QRCodeSVG } from 'qrcode.react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useOrg } from '@/contexts/OrgContext'
import { invalidateCaptureForms } from '@/lib/invalidate'
import { useTeamMembers } from '@/hooks/useTeamMembers'
import { MemberAvatar } from '@/components/ui/MemberAvatar'
import { Button } from '@/components/ui/button'
import { CustomSelect } from '@/components/ui/custom-select'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import { ColorPickerTrigger } from '@/components/ui/color-picker'
import { toast } from 'sonner'
import type { DbCaptureForm, DbOrgMember, CaptureFormField } from '@/types/database'

const FormFunnelChart = lazy(() => import('@/components/charts/LazyCampaignCharts').then(m => ({ default: m.FormFunnelChart })))

const DEFAULT_FIELDS: CaptureFormField[] = [
  { key: 'name',  label: 'Nome',      type: 'text',  required: true  },
  { key: 'email', label: 'E-mail',    type: 'email', required: false },
  { key: 'phone', label: 'Telefone',  type: 'phone', required: false },
]

// Chaves com significado especial no backend (mapeiam direto pra colunas do
// lead e têm validação de formato fixa em submit-capture-form) — o tipo do
// campo não pode ser trocado livremente, senão a validação do backend e o
// rótulo saem de sincronia (ex.: campo "E-mail" configurado como tipo Data —
// bug real já reportado).
const RESERVED_KEY_TYPES: Partial<Record<string, CaptureFormField['type']>> = {
  name: 'text',
  email: 'email',
  phone: 'phone',
}

const THEME_COLORS = [
  '#0A0A93', '#2563EB', '#0EA5E9', '#06B6D4',
  '#10B981', '#16A34A', '#F59E0B', '#EA580C',
  '#EF4444', '#DC2626', '#8B5CF6', '#7C3AED',
  '#EC4899', '#DB2777', '#64748B', '#18181B',
]

const BG_COLORS = [
  '#F8F9FA', '#FFFFFF', '#F0F4FF', '#F0FDF4',
  '#FFF7ED', '#FDF4FF', '#0A0A93', '#18181B',
]

const FORMS_PER_PAGE = 9

function publicUrl(slug: string) {
  return `${window.location.origin}/f/${slug}`
}

function slugify(text: string) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
}

// ── Main page ─────────────────────────────────────────────────────────────────

// Limites de formulários por plano (espelho do trigger no banco)
const FORM_LIMITS: Record<string, number> = {
  basico:   1,
  inicial:  5,
  pro:      25,
  business: -1,   // ilimitado
}

// Limite de campos por formulário — espelho de MAX_FIELDS_COUNT em
// supabase/functions/submit-capture-form/index.ts. Acima disso o backend
// rejeita TODA submissão do formulário ("Número de campos excede o limite
// permitido"), tornando-o inutilizável — por isso é travado aqui, não só avisado.
const MAX_FORM_FIELDS = 30

export default function FormsPage() {
  const { org, plan, isAdmin } = useOrg()
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const [showEditor, setShowEditor] = useState(false)
  const [editing, setEditing] = useState<DbCaptureForm | null>(null)
  const [qrTarget, setQrTarget] = useState<string | null>(null)
  const [responsesTarget, setResponsesTarget] = useState<DbCaptureForm | null>(null)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)

  const { data: forms = [], isLoading } = useQuery<DbCaptureForm[]>({
    queryKey: ['capture-forms', org?.id],
    queryFn: async () => {
      const { data } = await supabase.from('capture_forms').select('*').order('created_at', { ascending: false })
      return (data ?? []) as DbCaptureForm[]
    },
    enabled: !!org?.id,
  })

  // Realtime cross-user — qualquer membro vê alterações de forms instantaneamente
  const rtRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel(`forms-rt-${org.id}`)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'capture_forms',
        filter: `org_id=eq.${org.id}`,
      }, () => {
        if (rtRef.current) clearTimeout(rtRef.current)
        rtRef.current = setTimeout(() => invalidateCaptureForms(qc), 400)
      })
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'form_submissions',
      }, () => {
        if (rtRef.current) clearTimeout(rtRef.current)
        rtRef.current = setTimeout(() => invalidateCaptureForms(qc), 400)
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [org?.id, qc])

  const toggleMutation = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await supabase.from('capture_forms').update({ active }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => invalidateCaptureForms(qc),
    onError: () => toast.error('Erro ao atualizar formulário'),
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('capture_forms').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { invalidateCaptureForms(qc); toast.success('Formulário excluído') },
    onError: () => toast.error('Erro ao excluir'),
  })

  const { data: teamMembers = [] } = useTeamMembers()
  const formLimit = FORM_LIMITS[plan] ?? 5
  const atLimit = formLimit !== -1 && forms.length >= formLimit

  function openNew() {
    if (atLimit) {
      toast.error(`Limite de ${formLimit} formulários atingido. Faça upgrade para criar mais.`)
      return
    }
    setEditing(null)
    setShowEditor(true)
  }
  function openEdit(f: DbCaptureForm) { setEditing(f); setShowEditor(true) }

  const filtered = forms.filter(f =>
    f.title.toLowerCase().includes(search.toLowerCase()) ||
    f.slug.toLowerCase().includes(search.toLowerCase())
  )
  const totalPages = Math.max(1, Math.ceil(filtered.length / FORMS_PER_PAGE))
  const currentPage = Math.min(page, totalPages)
  const paginated = filtered.slice((currentPage - 1) * FORMS_PER_PAGE, currentPage * FORMS_PER_PAGE)

  function handleSearch(v: string) { setSearch(v); setPage(1) }

  return (
    <div className="space-y-6">
      {dialog}

      {qrTarget && (
        <QrModal url={qrTarget} onClose={() => setQrTarget(null)} />
      )}

      {responsesTarget && (
        <FormResponsesModal form={responsesTarget} onClose={() => setResponsesTarget(null)} />
      )}

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold">Formulários de Captura</h2>
          <p className="text-sm text-muted-foreground mt-1">Links públicos para capturar leads inbound no seu site ou redes sociais</p>
        </div>
        <div className="flex items-center gap-3">
          {formLimit !== -1 && (
            <div className="flex items-center gap-2">
              <div className="h-1.5 w-20 bg-muted rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${atLimit ? 'bg-red-400' : forms.length / formLimit > 0.7 ? 'bg-amber-400' : 'bg-brand-cyan'}`}
                  style={{ width: `${Math.min(100, (forms.length / formLimit) * 100)}%` }}
                />
              </div>
              <span className={`text-xs font-medium ${atLimit ? 'text-red-500' : 'text-muted-foreground'}`}>
                {forms.length}/{formLimit}
              </span>
            </div>
          )}
          <Button onClick={openNew} disabled={atLimit} title={atLimit ? `Limite de ${formLimit} formulários atingido. Faça upgrade.` : undefined}>
            <Plus size={16} weight="bold" /> Novo formulário
          </Button>
        </div>
      </div>

      {atLimit && (
        <div className="flex items-center gap-3 p-3 rounded-xl bg-amber-500/8 border border-amber-500/25">
          <Warning size={16} className="text-amber-500 flex-shrink-0" />
          <p className="text-sm text-amber-700 dark:text-amber-400">
            Você atingiu o limite de <strong>{formLimit} formulários</strong> do plano {plan}.{' '}
            <a href="/billing" className="underline font-semibold">Faça upgrade</a> para criar mais.
          </p>
        </div>
      )}

      {/* Busca */}
      {forms.length > 0 && (
        <div className="relative max-w-sm">
          <MagnifyingGlass size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
          <input
            value={search}
            onChange={e => handleSearch(e.target.value)}
            placeholder="Buscar formulário..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-input rounded-xl bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
          />
          {search && (
            <button onClick={() => handleSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
              <X size={13} />
            </button>
          )}
        </div>
      )}

      {isLoading ? (
        <div className="flex justify-center py-12">
          <CircleNotch size={24} className="animate-spin text-muted-foreground/40" />
        </div>
      ) : forms.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center space-y-3 bg-card rounded-2xl border">
          <div className="w-14 h-14 rounded-2xl bg-brand-blue/10 flex items-center justify-center">
            <Link size={26} className="text-brand-blue" />
          </div>
          <p className="text-lg font-semibold">Nenhum formulário ainda</p>
          <p className="text-sm text-muted-foreground max-w-xs">
            Crie um link público e compartilhe nas suas redes sociais, site ou materiais impressos para capturar leads automaticamente.
          </p>
          <Button onClick={openNew} className="mt-2"><Plus size={15} weight="bold" /> Criar primeiro formulário</Button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-center space-y-2 bg-card rounded-2xl border">
          <MagnifyingGlass size={28} className="text-muted-foreground/40" />
          <p className="text-sm font-semibold text-muted-foreground">Nenhum formulário encontrado para "{search}"</p>
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {paginated.map(f => (
              <FormCard
                key={f.id}
                form={f}
                createdByMember={f.created_by ? (teamMembers.find(m => m.id === f.created_by) ?? null) : null}
                onEdit={() => openEdit(f)}
                onDelete={isAdmin ? () => confirm({
                  title: `Excluir "${f.title}"?`,
                  description: 'O formulário e seu link público serão excluídos permanentemente. Os leads já capturados continuam salvos na sua conta.',
                  onConfirm: () => deleteMutation.mutate(f.id),
                }) : undefined}
                onToggle={() => toggleMutation.mutate({ id: f.id, active: !f.active })}
                onQr={() => setQrTarget(publicUrl(f.slug))}
                onResponses={() => setResponsesTarget(f)}
              />
            ))}
          </div>

          {/* Paginação */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between pt-2">
              <p className="text-xs text-muted-foreground">
                {filtered.length} formulário{filtered.length !== 1 ? 's' : ''} · Página {currentPage} de {totalPages}
              </p>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="p-1.5 rounded-lg border hover:bg-muted transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <CaretLeft size={13} />
                </button>
                {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
                  <button
                    key={p}
                    onClick={() => setPage(p)}
                    className={`w-7 h-7 rounded-lg text-xs font-semibold transition-colors ${
                      p === currentPage
                        ? 'bg-brand-navy text-white'
                        : 'border hover:bg-muted text-muted-foreground'
                    }`}
                  >
                    {p}
                  </button>
                ))}
                <button
                  onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="p-1.5 rounded-lg border hover:bg-muted transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <CaretRight size={13} />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {showEditor && (
        <FormEditor
          initial={editing}
          orgSlug={org?.slug ?? 'form'}
          onClose={() => setShowEditor(false)}
          onSaved={() => { invalidateCaptureForms(qc); setShowEditor(false) }}
        />
      )}
    </div>
  )
}

// ── FormCard ─────────────────────────────────────────────────────────────────

function FormCard({ form, createdByMember, onEdit, onDelete, onToggle, onQr, onResponses }: {
  form: DbCaptureForm
  createdByMember?: DbOrgMember | null
  onEdit: () => void
  onDelete?: () => void
  onToggle: () => void
  onQr: () => void
  onResponses: () => void
}) {
  const [copied, setCopied] = useState(false)
  const url = publicUrl(form.slug)

  function copyLink() {
    navigator.clipboard.writeText(url)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="bg-card border rounded-2xl p-4 flex flex-col gap-3 hover:shadow-sm transition-shadow">
      {/* Header strip with theme color */}
      <div className="h-1.5 rounded-full w-full" style={{ background: form.theme_color }} />

      {/* Title + controls */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg flex-shrink-0 flex items-center justify-center" style={{ background: `${form.theme_color}22` }}>
            <Link size={15} style={{ color: form.theme_color }} />
          </div>
          <div className="min-w-0">
            <p className="font-semibold text-sm leading-tight truncate">{form.title}</p>
            {form.subtitle && <p className="text-[11px] text-muted-foreground truncate">{form.subtitle}</p>}
            <div className="flex items-center gap-1.5 mt-0.5">
              <p className="text-[10px] text-muted-foreground font-mono">/f/{form.slug}</p>
              {createdByMember && (
                <MemberAvatar
                  name={createdByMember.name}
                  avatarUrl={createdByMember.avatar_url}
                  size="xs"
                  showName
                  className="opacity-60"
                />
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          <button onClick={onToggle} title={form.active ? 'Desativar' : 'Ativar'} className="p-1.5 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground">
            {form.active
              ? <ToggleRight size={16} weight="fill" className="text-green-500" />
              : <ToggleLeft size={16} />}
          </button>
          <button onClick={onEdit} className="p-1.5 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground">
            <PencilSimple size={13} />
          </button>
          {onDelete && (
            <button onClick={onDelete} className="p-1.5 rounded-lg hover:bg-destructive/10 transition-colors text-muted-foreground hover:text-destructive">
              <Trash size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Stats */}
      <button
        onClick={onResponses}
        className="flex items-center gap-3 px-3 py-2.5 rounded-xl bg-muted/50 border hover:bg-muted/80 transition-colors text-left w-full group"
      >
        <div className="flex-1">
          <p className="text-lg font-bold leading-none">{form.submit_count.toLocaleString('pt-BR')}</p>
          <p className="text-[10px] text-muted-foreground mt-0.5">envios</p>
        </div>
        <div className="text-right">
          <p className="text-xs font-medium text-muted-foreground">{form.fields.length} campo{form.fields.length !== 1 ? 's' : ''}</p>
        </div>
        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${form.active ? 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400' : 'bg-muted text-muted-foreground'}`}>
          {form.active ? 'Ativo' : 'Inativo'}
        </span>
        <Users size={13} className="text-muted-foreground/40 group-hover:text-brand-blue transition-colors" />
      </button>

      {/* Actions */}
      <div className="flex items-center gap-2">
        <button
          onClick={copyLink}
          className="flex-1 flex items-center justify-center gap-1.5 text-xs font-semibold py-1.5 rounded-lg border hover:bg-muted transition-colors"
        >
          {copied ? <Check size={12} className="text-green-500" /> : <Copy size={12} />}
          {copied ? 'Copiado!' : 'Copiar link'}
        </button>
        <button onClick={onQr} title="Ver QR Code" className="p-1.5 rounded-lg border hover:bg-muted transition-colors text-muted-foreground hover:text-foreground">
          <QrCode size={14} />
        </button>
        <a href={url} target="_blank" rel="noopener noreferrer" title="Abrir formulário" className="p-1.5 rounded-lg border hover:bg-muted transition-colors text-muted-foreground hover:text-foreground">
          <ArrowSquareOut size={14} />
        </a>
      </div>
    </div>
  )
}

// ── FormResponsesModal ────────────────────────────────────────────────────────

interface LeadRow {
  id: string
  name: string
  email: string | null
  phone: string | null
  created_at: string
}

function exportCsv(leads: LeadRow[], formTitle: string) {
  const headers = ['Nome', 'Email', 'Telefone', 'Data de envio']
  const rows = leads.map(l => [
    l.name,
    l.email ?? '',
    l.phone ?? '',
    new Date(l.created_at).toLocaleString('pt-BR'),
  ])
  const csv = [headers, ...rows]
    .map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(','))
    .join('\r\n')
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `respostas-${formTitle.toLowerCase().replace(/\s+/g, '-')}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function FormResponsesModal({ form, onClose }: { form: DbCaptureForm; onClose: () => void }) {
  const { org } = useOrg()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')

  const { data: leads = [], isLoading } = useQuery<LeadRow[]>({
    queryKey: ['form-responses', form.id, org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('leads')
        .select('id, name, email, phone, created_at')
        .eq('org_id', org!.id)          // scoped por org — nunca vaza dados entre contas
        .eq('source', 'form')
        .like('source_id', `form_${form.id}_%`)
        .order('created_at', { ascending: false })
      return (data ?? []) as LeadRow[]
    },
    enabled: !!org?.id,
  })

  interface FormEventRow { event_type: 'view' | 'step' | 'submit'; step_index: number | null; session_id: string | null }

  const { data: events = [] } = useQuery<FormEventRow[]>({
    queryKey: ['form-events', form.id, org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('form_events')
        .select('event_type, step_index, session_id')
        .eq('form_id', form.id)
        .eq('org_id', org!.id)
      return (data ?? []) as FormEventRow[]
    },
    enabled: !!org?.id,
  })

  // Conta sessões distintas (não linhas de evento): "step" e "submit" não são
  // deduplicados na gravação (só "view" é), então um usuário que navega
  // pra frente/trás ou resubmete gera múltiplas linhas para a mesma sessão.
  // Contar linha bruta inflaria o funil e a conversão além do real.
  function distinctSessions(rows: FormEventRow[]): number {
    const ids = new Set(rows.map(r => r.session_id).filter((s): s is string => Boolean(s)))
    return ids.size
  }

  const viewCount = distinctSessions(events.filter(e => e.event_type === 'view'))
  const submitCount = distinctSessions(events.filter(e => e.event_type === 'submit'))
  const conversionRate = viewCount > 0 ? Math.min(100, Math.round((submitCount / viewCount) * 1000) / 10) : null

  // Funil por passo (só faz sentido pra forms em modo "step"): conta quantas
  // sessões distintas alcançaram cada passo (step_index). Por ser deduplicado
  // por sessão, o esperado é decrescente (ou igual) a cada passo — mas não é
  // garantido: ad-blockers podem bloquear o "view" e deixar passar um "step"
  // posterior, ou a mesma sessão pode ser reaberta em duas abas.
  const funnelData = form.layout === 'step' && form.fields.length > 0
    ? [
        { stage: 'Início', count: viewCount },
        ...form.fields.map((f, i) => ({
          stage: f.label.length > 12 ? f.label.slice(0, 12) + '…' : f.label,
          count: distinctSessions(events.filter(e => e.event_type === 'step' && e.step_index === i + 1)),
        })),
      ]
    : []

  const filtered = leads.filter(l =>
    l.name.toLowerCase().includes(search.toLowerCase()) ||
    (l.email ?? '').toLowerCase().includes(search.toLowerCase()) ||
    (l.phone ?? '').includes(search)
  )

  function goToLeads() {
    onClose()
    navigate('/leads')
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-card rounded-3xl shadow-2xl w-full max-w-xl max-h-[82vh] flex flex-col overflow-hidden">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: `${form.theme_color}22` }}>
              <Users size={16} style={{ color: form.theme_color }} weight="fill" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm leading-tight truncate">{form.title}</h3>
              <p className="text-[11px] text-muted-foreground">
                {isLoading ? 'Carregando…' : leads.length === 0 ? 'Nenhuma resposta ainda' : `${leads.length} lead${leads.length !== 1 ? 's' : ''} capturado${leads.length !== 1 ? 's' : ''}`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {leads.length > 0 && (
              <button
                onClick={() => exportCsv(leads, form.title)}
                title="Exportar CSV"
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                <DownloadSimple size={13} /> CSV
              </button>
            )}
            <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-muted transition-colors"><X size={16} /></button>
          </div>
        </div>

        {/* Stats bar */}
        {!isLoading && leads.length > 0 && (
          <div className="flex items-center gap-4 px-6 py-3 bg-muted/30 border-b flex-shrink-0 text-xs">
            <div>
              <span className="font-bold text-base leading-none" style={{ color: form.theme_color }}>{leads.length}</span>
              <span className="text-muted-foreground ml-1">leads únicos</span>
            </div>
            <div className="w-px h-4 bg-border" />
            <div className="text-muted-foreground">
              Último: {new Date(leads[0].created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })}
            </div>
            {leads.length > 1 && (
              <>
                <div className="w-px h-4 bg-border" />
                <div className="text-muted-foreground">
                  Primeiro: {new Date(leads[leads.length - 1].created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })}
                </div>
              </>
            )}
          </div>
        )}

        {/* Analytics de conversão */}
        {viewCount > 0 && (
          <div className="px-6 py-3 border-b flex-shrink-0 space-y-3">
            <div className="flex items-center gap-4 text-xs">
              <div>
                <span className="font-bold text-base leading-none">{viewCount.toLocaleString('pt-BR')}</span>
                <span className="text-muted-foreground ml-1">visitas</span>
              </div>
              <div className="w-px h-4 bg-border" />
              <div>
                <span className="font-bold text-base leading-none">{submitCount.toLocaleString('pt-BR')}</span>
                <span className="text-muted-foreground ml-1">envios</span>
              </div>
              <div className="w-px h-4 bg-border" />
              <div>
                <span className="font-bold text-base leading-none" style={{ color: form.theme_color }}>
                  {conversionRate !== null ? `${conversionRate}%` : '—'}
                </span>
                <span className="text-muted-foreground ml-1">conversão</span>
              </div>
            </div>
            <p className="text-[10px] text-muted-foreground/70">
              Visitas, envios e conversão consideram só os últimos 90 dias — o total de "envios" no card do formulário é acumulado desde a criação.
            </p>
            {funnelData.length > 0 && (
              <Suspense fallback={<div className="h-40 flex items-center justify-center"><CircleNotch size={18} className="animate-spin text-muted-foreground/40" /></div>}>
                <FormFunnelChart data={funnelData} />
              </Suspense>
            )}
          </div>
        )}

        {/* Search */}
        {leads.length > 5 && (
          <div className="px-6 pt-4 flex-shrink-0">
            <div className="relative">
              <MagnifyingGlass size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Buscar por nome, e-mail ou telefone…"
                className="w-full pl-8 pr-3 py-2 text-sm border border-input rounded-xl bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
              />
              {search && (
                <button onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                  <X size={12} />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Content */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-2 scrollbar-thin">
          {isLoading ? (
            <div className="flex justify-center py-10">
              <CircleNotch size={22} className="animate-spin text-muted-foreground/40" />
            </div>
          ) : leads.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center space-y-2">
              <div className="w-14 h-14 rounded-2xl flex items-center justify-center" style={{ background: `${form.theme_color}15` }}>
                <Users size={26} style={{ color: form.theme_color }} />
              </div>
              <p className="text-sm font-semibold text-muted-foreground">Nenhuma resposta ainda</p>
              <p className="text-xs text-muted-foreground/60 max-w-[240px]">
                Compartilhe o link público <strong>/f/{form.slug}</strong> para começar a receber leads
              </p>
            </div>
          ) : filtered.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">Nenhum resultado para "{search}"</p>
          ) : (
            filtered.map((lead, i) => (
              <div
                key={lead.id}
                className="flex items-center gap-3 p-3 rounded-xl border bg-muted/20 hover:bg-muted/50 transition-colors group cursor-default"
              >
                {/* Posição */}
                <span className="text-[10px] font-mono text-muted-foreground/50 w-5 text-right flex-shrink-0 select-none">{i + 1}</span>

                {/* Avatar */}
                <div
                  className="w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 text-sm font-bold text-white"
                  style={{ background: form.theme_color }}
                >
                  {lead.name.trim().charAt(0).toUpperCase()}
                </div>

                {/* Info */}
                <div className="flex-1 min-w-0 space-y-0.5">
                  <p className="text-sm font-semibold leading-tight truncate">{lead.name}</p>
                  <div className="flex items-center gap-3 flex-wrap">
                    {lead.email && (
                      <a
                        href={`mailto:${lead.email}`}
                        className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-brand-blue transition-colors"
                        onClick={e => e.stopPropagation()}
                      >
                        <EnvelopeSimple size={10} /> {lead.email}
                      </a>
                    )}
                    {lead.phone && (
                      <a
                        href={`tel:${lead.phone}`}
                        className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-brand-blue transition-colors"
                        onClick={e => e.stopPropagation()}
                      >
                        <Phone size={10} /> {lead.phone}
                      </a>
                    )}
                  </div>
                </div>

                {/* Data */}
                <div className="flex items-center gap-1 text-[10px] text-muted-foreground flex-shrink-0 whitespace-nowrap">
                  <CalendarBlank size={10} />
                  {new Date(lead.created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: '2-digit' })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        {leads.length > 0 && (
          <div className="px-6 py-3 border-t flex-shrink-0 flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              {search && filtered.length !== leads.length ? `${filtered.length} de ${leads.length}` : leads.length} lead{leads.length !== 1 ? 's' : ''}
            </p>
            <button
              onClick={goToLeads}
              className="flex items-center gap-1.5 text-xs font-semibold text-brand-blue hover:text-brand-blue/80 transition-colors"
            >
              Ver todos na página de Leads <ArrowRight size={12} />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

// ── QrModal ──────────────────────────────────────────────────────────────────

function QrModal({ url, onClose }: { url: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  // Achado 6.13 (Ultimate Code Review): existia um botão "Código embed" que gerava
  // um <script src="/embed.js">, mas esse arquivo nunca existiu no servidor (404
  // silencioso) — e mesmo se existisse, X-Frame-Options: DENY global bloquearia
  // qualquer iframe. Trocado pelo link público real, que já funciona.
  function copyLink() {
    navigator.clipboard.writeText(url)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  function downloadQr() {
    const svg = containerRef.current?.querySelector('svg')
    if (!svg) return
    const serializer = new XMLSerializer()
    const svgStr = serializer.serializeToString(svg)
    const canvas = document.createElement('canvas')
    canvas.width = 512; canvas.height = 512
    const ctx = canvas.getContext('2d')!
    const img = new Image()
    img.onload = () => {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, 512, 512)
      ctx.drawImage(img, 0, 0, 512, 512)
      const a = document.createElement('a')
      a.href = canvas.toDataURL('image/png')
      a.download = 'qrcode-formulario.png'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
    }
    // Usar TextEncoder para encoding seguro com caracteres especiais e acentos
    const encoded = new TextEncoder().encode(svgStr)
    const b64 = btoa(String.fromCharCode(...encoded))
    img.src = 'data:image/svg+xml;base64,' + b64
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-card rounded-3xl shadow-2xl p-6 w-full max-w-sm text-center space-y-4">
        <button onClick={onClose} className="absolute top-4 right-4 p-1.5 rounded-lg hover:bg-muted transition-colors"><X size={16} /></button>
        <p className="font-bold text-base">QR Code do formulário</p>
        <div className="flex justify-center" ref={containerRef}>
          <QRCodeSVG value={url} size={192} includeMargin className="rounded-xl border" />
        </div>
        <p className="text-xs text-muted-foreground break-all font-mono">{url}</p>
        <div className="flex gap-2">
          <button onClick={downloadQr} className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold hover:bg-muted transition-colors">
            Baixar QR Code
          </button>
          <button onClick={copyLink} className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold hover:bg-muted transition-colors">
            {copied ? <Check size={12} className="text-green-500" /> : <Copy size={12} />}
            {copied ? 'Copiado!' : 'Copiar link'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── FormPreview ───────────────────────────────────────────────────────────────

function FormPreview({ title, subtitle, description, fields, themeColor, bgColor, buttonText, layout }: {
  title: string
  subtitle: string
  description: string
  fields: CaptureFormField[]
  themeColor: string
  bgColor: string
  buttonText: string
  layout: 'classic' | 'step'
}) {
  const isDark = ['#0A0A93', '#18181B', '#7C3AED', '#DB2777'].includes(bgColor) ||
    (bgColor.startsWith('#') && parseInt(bgColor.slice(1), 16) < 0x555555)

  if (layout === 'step') {
    const firstField = fields[0]
    return (
      <div className="rounded-2xl overflow-hidden shadow-lg border" style={{ background: bgColor }}>
        {/* Progress bar */}
        {fields.length > 0 && (
          <div className="flex items-center gap-2 px-5 pt-4 pb-1">
            <div className="flex-1 h-1 rounded-full overflow-hidden" style={{ background: isDark ? 'rgba(255,255,255,0.15)' : '#E5E7EB' }}>
              <div className="h-full rounded-full" style={{ background: themeColor, width: `${100 / fields.length}%` }} />
            </div>
            <span className={`text-[10px] ${isDark ? 'text-white/40' : 'text-zinc-400'}`}>1 / {fields.length}</span>
          </div>
        )}
        <div className="px-5 py-5 space-y-3">
          {firstField ? (
            <>
              <h2 className={`text-base font-bold ${isDark ? 'text-white' : 'text-zinc-800'}`}>{firstField.label}</h2>
              {firstField.description && <p className={`text-xs ${isDark ? 'text-white/60' : 'text-zinc-500'}`}>{firstField.description}</p>}
              {firstField.type === 'yes_no' ? (
                <div className="flex gap-2">
                  {['Sim', 'Não'].map(opt => (
                    <div key={opt} className="flex-1 py-2 rounded-xl border-2 text-xs font-semibold text-center" style={{ borderColor: `${themeColor}50`, color: themeColor }}>{opt}</div>
                  ))}
                </div>
              ) : firstField.type === 'rating' ? (
                <div className="flex gap-1">
                  {Array.from({ length: firstField.scale ?? 5 }, (_, i) => (
                    <span key={i} style={{ color: i < 3 ? '#F59E0B' : (isDark ? 'rgba(255,255,255,0.2)' : '#E5E7EB') }}>★</span>
                  ))}
                </div>
              ) : firstField.type === 'multiple_choice' ? (
                <div className="space-y-1">
                  {(firstField.options ?? ['Opção 1', 'Opção 2']).slice(0, 2).map(opt => (
                    <div key={opt} className={`py-1.5 px-2 rounded-lg border text-[10px] ${isDark ? 'border-white/20 text-white/70' : 'border-zinc-200 text-zinc-600'}`}>{opt}</div>
                  ))}
                </div>
              ) : (
                <div className={`w-full h-8 rounded-lg border ${isDark ? 'border-white/20 bg-white/10' : 'border-zinc-200 bg-white'}`} />
              )}
              <button className="px-4 py-2 rounded-xl text-xs font-semibold text-white" style={{ background: themeColor }}>
                {fields.length === 1 ? (buttonText || 'Enviar') : 'Próximo →'}
              </button>
            </>
          ) : (
            <>
              <h2 className={`text-lg font-bold ${isDark ? 'text-white' : 'text-zinc-800'}`}>{title || 'Título do formulário'}</h2>
              {subtitle && <p className="text-xs font-semibold" style={{ color: themeColor }}>{subtitle}</p>}
              {description && <p className={`text-xs ${isDark ? 'text-white/60' : 'text-zinc-500'}`}>{description}</p>}
              <button className="px-6 py-2.5 rounded-xl text-xs font-bold text-white" style={{ background: themeColor }}>Começar →</button>
            </>
          )}
          <p className={`text-center text-[10px] ${isDark ? 'text-white/30' : 'text-zinc-300'}`}>Powered by DizPara</p>
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-2xl overflow-hidden shadow-lg border" style={{ background: bgColor }}>
      <div className="h-1.5 w-full" style={{ background: themeColor }} />
      <div className="px-6 py-5 space-y-4">
        <div>
          <h2 className={`text-lg font-bold leading-tight ${isDark ? 'text-white' : 'text-zinc-800'}`}>{title || 'Título do formulário'}</h2>
          {subtitle && <p className={`text-xs font-semibold mt-0.5 ${isDark ? 'text-white/70' : ''}`} style={{ color: isDark ? undefined : themeColor }}>{subtitle}</p>}
          {description && <p className={`text-sm mt-1 ${isDark ? 'text-white/60' : 'text-zinc-500'}`}>{description}</p>}
        </div>
        <div className="space-y-3">
          {fields.map(f => (
            <div key={f.key} className="space-y-1">
              <label className={`text-xs font-medium ${isDark ? 'text-white/80' : 'text-zinc-600'}`}>
                {f.label}{f.required && <span className="text-red-400 ml-0.5">*</span>}
              </label>
              {f.type === 'yes_no' ? (
                <div className="flex gap-2">
                  {['Sim', 'Não'].map(opt => (
                    <div key={opt} className="flex-1 h-7 rounded-lg border-2 flex items-center justify-center text-[10px] font-semibold" style={{ borderColor: `${themeColor}40`, color: themeColor }}>{opt}</div>
                  ))}
                </div>
              ) : f.type === 'rating' ? (
                <div className="flex gap-0.5 text-lg">
                  {Array.from({ length: f.scale ?? 5 }, (_, i) => (
                    <span key={i} style={{ color: i < 3 ? '#F59E0B' : (isDark ? 'rgba(255,255,255,0.2)' : '#E5E7EB') }}>★</span>
                  ))}
                </div>
              ) : f.type === 'multiple_choice' ? (
                <div className="space-y-1">
                  {(f.options ?? ['Opção 1', 'Opção 2']).slice(0, 2).map(opt => (
                    <div key={opt} className={`h-7 rounded-lg border px-2 flex items-center text-[10px] ${isDark ? 'border-white/20 text-white/70' : 'border-zinc-200 text-zinc-600'}`}>{opt}</div>
                  ))}
                </div>
              ) : (
                <div className={`w-full h-8 rounded-lg border ${isDark ? 'border-white/20 bg-white/10' : 'border-zinc-200 bg-white'}`} />
              )}
            </div>
          ))}
        </div>
        <div className="w-full py-2.5 rounded-xl text-center text-sm font-semibold text-white" style={{ background: themeColor }}>
          {buttonText || 'Enviar'}
        </div>
        <p className={`text-center text-[10px] ${isDark ? 'text-white/30' : 'text-zinc-300'}`}>Powered by DizPara</p>
      </div>
    </div>
  )
}

// ── FormEditor ────────────────────────────────────────────────────────────────

const FIELD_TYPES: { value: CaptureFormField['type']; label: string }[] = [
  { value: 'text',            label: 'Texto curto' },
  { value: 'email',           label: 'E-mail' },
  { value: 'phone',           label: 'Telefone' },
  { value: 'number',          label: 'Número' },
  { value: 'textarea',        label: 'Texto longo' },
  { value: 'select',          label: 'Lista suspensa' },
  { value: 'multiple_choice', label: '☑ Múltipla escolha' },
  { value: 'rating',          label: '⭐ Avaliação' },
  { value: 'yes_no',          label: '✅ Sim / Não' },
  { value: 'date',            label: '📅 Data' },
]

// submit-capture-form extrai e-mail/telefone pela CHAVE do campo (email/phone),
// não pelo tipo — um campo customizado com tipo 'email'/'phone' mas chave
// diferente (ex. "field_123") tem seu valor jogado silenciosamente em
// custom_fields, nunca em leads.email/leads.phone. Só a chave reservada pode
// usar esses tipos (RESERVED_KEY_TYPES já trava o valor pra elas).
const CUSTOM_FIELD_TYPES = FIELD_TYPES.filter(t => t.value !== 'email' && t.value !== 'phone')

function FormEditor({ initial, orgSlug, onClose, onSaved }: {
  initial: DbCaptureForm | null
  orgSlug: string
  onClose: () => void
  onSaved: () => void
}) {
  const { user } = useAuth()
  const { org } = useOrg()
  const [tab, setTab] = useState<'config' | 'campos' | 'preview'>('config')
  const [title, setTitle] = useState(initial?.title ?? '')
  const [subtitle, setSubtitle] = useState(initial?.subtitle ?? '')
  const [slug, setSlug] = useState(initial?.slug ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [themeColor, setThemeColor] = useState(initial?.theme_color ?? '#0A0A93')
  const [bgColor, setBgColor] = useState(initial?.background_color ?? '#F8F9FA')
  const [buttonText, setButtonText] = useState(initial?.button_text ?? 'Enviar')
  const [confirmMsg, setConfirmMsg] = useState(initial?.confirmation_message ?? 'Obrigado! Entraremos em contato em breve.')
  const [redirectUrl, setRedirectUrl] = useState(initial?.redirect_url ?? '')
  const [layout, setLayout] = useState<'classic' | 'step'>(initial?.layout ?? 'classic')
  const [fields, setFields] = useState<CaptureFormField[]>(() => {
    const source = initial?.fields ?? DEFAULT_FIELDS
    return source.map(f => {
      const lockedType = RESERVED_KEY_TYPES[f.key]
      return lockedType && f.type !== lockedType ? { ...f, type: lockedType } : f
    })
  })
  const [loading, setLoading] = useState(false)
  const [slugErr, setSlugErr] = useState<string | null>(null)

  function handleTitleChange(v: string) {
    setTitle(v)
    if (!initial) setSlug(slugify(orgSlug) + (v ? `-${slugify(v)}` : ''))
  }

  function addField() {
    setFields(f => [...f, { key: `field_${Date.now()}`, label: 'Novo campo', type: 'text', required: false }])
  }

  function removeField(i: number) {
    setFields(f => f.filter((_, idx) => idx !== i))
  }

  function updateField(i: number, patch: Partial<CaptureFormField>) {
    setFields(f => f.map((field, idx) => {
      if (idx !== i) return field
      const lockedType = RESERVED_KEY_TYPES[field.key]
      const safePatch = lockedType && patch.type ? { ...patch, type: lockedType } : patch
      return { ...field, ...safePatch }
    }))
  }

  function moveField(i: number, dir: -1 | 1) {
    setFields(prev => {
      const next = [...prev]
      const j = i + dir
      if (j < 0 || j >= next.length) return prev
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
  }

  async function save() {
    if (!title.trim()) { toast.error('Título obrigatório'); return }
    const cleanSlug = slug.trim().replace(/[^a-z0-9-]/g, '').toLowerCase()
    if (!cleanSlug) { setSlugErr('Slug inválido'); return }
    const trimmedRedirect = redirectUrl.trim()
    if (trimmedRedirect && !/^https?:\/\//.test(trimmedRedirect)) {
      toast.error('URL de redirecionamento deve começar com http:// ou https://')
      return
    }
    // Rótulo vazio deixa o formulário público com um título em branco pro campo
    for (const f of fields) {
      if (!(f.label ?? '').trim()) {
        toast.error('Todo campo precisa de um rótulo (nome visível)')
        return
      }
    }
    // Validar campos select/multiple_choice com opções vazias
    for (const f of fields) {
      if (['select', 'multiple_choice'].includes(f.type)) {
        const validOpts = (f.options ?? []).filter(o => o.trim())
        if (validOpts.length === 0) {
          toast.error(`Campo "${f.label || f.type}" precisa ter pelo menos 1 opção`)
          return
        }
      }
    }
    // Aviso não-bloqueante (achado 15.7): mudar o slug de um formulário que já
    // recebeu envios quebra QR codes impressos e links de anúncio que apontam
    // pro slug antigo — a tela já avisa sobre mudança de tipo de campo, mas
    // nunca avisava sobre isso.
    if (initial && initial.slug !== cleanSlug && initial.submit_count > 0) {
      toast.warning(`O link muda de /f/${initial.slug} para /f/${cleanSlug} — QR codes e anúncios já publicados com o link antigo vão parar de funcionar.`)
    }
    // Aviso não-bloqueante: mudar o tipo de um campo que já tem respostas pode
    // deixar dados antigos inconsistentes com o novo tipo — não impede salvar.
    if (initial && initial.submit_count > 0) {
      for (const f of fields) {
        if (RESERVED_KEY_TYPES[f.key]) continue // diferença aqui é sempre auto-normalização, não edição do usuário
        const prev = initial.fields.find(pf => pf.key === f.key)
        if (prev && prev.type !== f.type) {
          toast.warning(`O campo "${f.label}" mudou de tipo — as ${initial.submit_count} respostas já recebidas usavam o tipo anterior.`)
        }
      }
    }
    if (!org) return
    setLoading(true)
    setSlugErr(null)
    try {
      const payload = {
        org_id: org.id,
        title: title.trim(),
        subtitle: subtitle.trim() || null,
        slug: cleanSlug,
        description: description.trim() || null,
        theme_color: themeColor,
        background_color: bgColor,
        button_text: buttonText.trim() || 'Enviar',
        confirmation_message: confirmMsg.trim() || 'Obrigado!',
        redirect_url: redirectUrl.trim() || null,
        fields,
        layout,
        updated_at: new Date().toISOString(),
      }
      if (initial) {
        const { error } = await supabase.from('capture_forms').update(payload).eq('id', initial.id)
        if (error) throw error
      } else {
        const { error } = await supabase.from('capture_forms').insert({ ...payload, active: true, submit_count: 0, created_by: user?.id ?? null })
        if (error) throw error
      }
      toast.success(initial ? 'Formulário atualizado' : 'Formulário criado')
      onSaved()
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.includes('slug') || msg.includes('duplicate') || msg.includes('unique')) {
        setSlugErr('Este slug já está em uso. Escolha outro.')
      } else if (msg.includes('FORM_LIMIT_REACHED')) {
        toast.error(`Limite de formulários atingido. Faça upgrade do seu plano para criar mais.`)
      } else {
        toast.error('Erro ao salvar formulário. Tente novamente.')
      }
    } finally {
      setLoading(false)
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-2xl bg-card rounded-3xl shadow-2xl flex flex-col max-h-[92vh] overflow-hidden">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b flex-shrink-0">
          <h3 className="font-bold text-base">{initial ? 'Editar formulário' : 'Novo formulário'}</h3>
          <div className="flex items-center gap-2">
            {/* Tabs */}
            {(['config', 'campos', 'preview'] as const).map(t => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all capitalize ${tab === t ? 'bg-brand-navy text-white' : 'text-muted-foreground hover:bg-muted'}`}
              >
                {t === 'config' ? 'Geral' : t === 'campos' ? 'Campos' : <span className="flex items-center gap-1"><Eye size={11} /> Preview</span>}
              </button>
            ))}
            <button onClick={onClose} className="ml-2 p-1.5 rounded-lg hover:bg-muted transition-colors"><X size={16} /></button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto scrollbar-thin">

          {/* ── TAB: Geral ── */}
          {tab === 'config' && (
            <div className="px-6 py-5 space-y-5">

              <div className="grid grid-cols-2 gap-4">
                {/* Título */}
                <div className="col-span-2 space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Título *</label>
                  <input value={title} onChange={e => handleTitleChange(e.target.value)} placeholder="Ex: Receba nossa proposta" className="w-full border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30" />
                </div>

                {/* Subtítulo */}
                <div className="col-span-2 space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Subtítulo <span className="text-muted-foreground/60 normal-case font-normal">(opcional)</span></label>
                  <input value={subtitle} onChange={e => setSubtitle(e.target.value)} placeholder="Ex: Resposta em até 24 horas" className="w-full border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30" />
                </div>

                {/* Descrição */}
                <div className="col-span-2 space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Descrição <span className="text-muted-foreground/60 normal-case font-normal">(opcional)</span></label>
                  <textarea value={description} onChange={e => setDescription(e.target.value)} rows={2} placeholder="Breve explicação do formulário" className="w-full border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 resize-none" />
                </div>

                {/* Slug */}
                <div className="col-span-2 space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">URL pública *</label>
                  <div className="flex items-center gap-0 border border-input rounded-xl overflow-hidden focus-within:ring-2 focus-within:ring-brand-blue/30 bg-background">
                    <span className="pl-3 text-xs text-muted-foreground whitespace-nowrap select-none">{window.location.origin}/f/</span>
                    <input value={slug} onChange={e => { setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '')); setSlugErr(null) }} className="flex-1 px-1 py-2 text-sm bg-transparent focus:outline-none font-mono" />
                  </div>
                  {slugErr && <p className="text-xs text-destructive flex items-center gap-1"><Warning size={10} /> {slugErr}</p>}
                </div>
              </div>

              {/* Modo do formulário */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Modo do formulário</label>
                <div className="grid grid-cols-2 gap-2">
                  {([
                    { v: 'classic', icon: '📋', title: 'Clássico', desc: 'Todos os campos em uma página' },
                    { v: 'step',    icon: '🪄', title: 'Passo a passo', desc: 'Um campo por tela, estilo Typeform' },
                  ] as const).map(({ v, icon, title, desc }) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setLayout(v)}
                      className={`flex flex-col items-start px-3 py-2.5 rounded-xl border-2 text-left transition-all ${
                        layout === v
                          ? 'border-brand-blue bg-brand-blue/8 text-foreground'
                          : 'border-transparent bg-muted/50 text-muted-foreground hover:border-border'
                      }`}
                    >
                      <span className="text-base leading-none mb-1">{icon}</span>
                      <span className="text-xs font-semibold">{title}</span>
                      <span className="text-[10px] leading-tight mt-0.5">{desc}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Cor do botão */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Cor principal (botão e barra)</label>
                <div className="flex flex-wrap gap-2 items-center">
                  {THEME_COLORS.map(c => (
                    <button key={c} type="button" onClick={() => setThemeColor(c)}
                      className={`w-7 h-7 rounded-lg border-2 transition-all flex-shrink-0 ${themeColor === c ? 'border-foreground scale-110 shadow-md' : 'border-transparent hover:scale-105'}`}
                      style={{ background: c }}
                    />
                  ))}
                  <ColorPickerTrigger
                    value={themeColor}
                    onChange={setThemeColor}
                    presets={THEME_COLORS}
                  />
                </div>
              </div>

              {/* Cor de fundo */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Cor de fundo do cartão</label>
                <div className="flex flex-wrap gap-2 items-center">
                  {BG_COLORS.map(c => (
                    <button key={c} type="button" onClick={() => setBgColor(c)}
                      className={`w-7 h-7 rounded-lg border-2 transition-all flex-shrink-0 ${bgColor === c ? 'border-foreground scale-110 shadow-md' : 'border-zinc-200 dark:border-zinc-700 hover:scale-105'}`}
                      style={{ background: c }}
                    />
                  ))}
                  <ColorPickerTrigger
                    value={bgColor}
                    onChange={setBgColor}
                    presets={BG_COLORS}
                  />
                </div>
              </div>

              {/* Texto do botão */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Texto do botão</label>
                <input value={buttonText} onChange={e => setButtonText(e.target.value)} placeholder="Enviar" className="w-full border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30" />
              </div>

              {/* Mensagem de confirmação */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Mensagem após envio</label>
                <input value={confirmMsg} onChange={e => setConfirmMsg(e.target.value)} className="w-full border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30" />
              </div>

              {/* Redirect URL */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Redirecionar após envio <span className="text-muted-foreground/60 normal-case font-normal">(opcional)</span></label>
                <input value={redirectUrl} onChange={e => setRedirectUrl(e.target.value)} placeholder="https://seusite.com/obrigado" className="w-full border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30" />
              </div>
            </div>
          )}

          {/* ── TAB: Campos ── */}
          {tab === 'campos' && (
            <div className="px-6 py-5 space-y-3">
              <div className="flex items-center justify-between mb-1">
                <p className="text-xs text-muted-foreground">Arranje os campos arrastando ou usando as setas. O campo <strong>Nome</strong> é mapeado automaticamente para o lead.</p>
                <button
                  type="button"
                  onClick={addField}
                  disabled={fields.length >= MAX_FORM_FIELDS}
                  title={fields.length >= MAX_FORM_FIELDS ? `Limite de ${MAX_FORM_FIELDS} campos por formulário atingido` : undefined}
                  className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80 whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Plus size={10} /> Adicionar campo
                </button>
              </div>

              {fields.map((f, i) => (
                <div key={f.key} className="p-3 bg-muted/40 rounded-xl border space-y-2">
                  <div className="flex items-center gap-2">
                    {/* Ordenação */}
                    <div className="flex flex-col gap-0.5 flex-shrink-0">
                      <button type="button" onClick={() => moveField(i, -1)} disabled={i === 0} className="text-muted-foreground hover:text-foreground disabled:opacity-20 transition-colors"><ArrowUp size={10} /></button>
                      <button type="button" onClick={() => moveField(i, 1)} disabled={i === fields.length - 1} className="text-muted-foreground hover:text-foreground disabled:opacity-20 transition-colors"><ArrowDown size={10} /></button>
                    </div>

                    {/* Rótulo */}
                    <input value={f.label} onChange={e => updateField(i, { label: e.target.value })} placeholder="Rótulo do campo" className="flex-1 min-w-0 text-xs border border-input rounded-lg px-2 py-1.5 bg-background focus:outline-none" />

                    {/* Tipo — travado para campos com chave reservada (name/email/phone) */}
                    {RESERVED_KEY_TYPES[f.key] ? (
                      <span
                        title="Tipo fixo — este é um campo padrão do lead"
                        className="w-28 flex-shrink-0 text-[11px] text-muted-foreground border border-input rounded-lg px-2 py-1.5 text-center bg-muted/60"
                      >
                        {FIELD_TYPES.find(t => t.value === f.type)?.label ?? f.type}
                      </span>
                    ) : (
                      <CustomSelect
                        size="sm"
                        value={f.type}
                        onValueChange={v => updateField(i, { type: v as CaptureFormField['type'] })}
                        options={CUSTOM_FIELD_TYPES}
                        className="w-28 flex-shrink-0"
                      />
                    )}

                    {/* Obrigatório */}
                    <label className="flex items-center gap-1 text-[11px] text-muted-foreground cursor-pointer whitespace-nowrap">
                      <input type="checkbox" checked={f.required} onChange={e => updateField(i, { required: e.target.checked })} className="rounded" />
                      Req.
                    </label>

                    <button type="button" onClick={() => removeField(i)} disabled={fields.length <= 1} className="text-muted-foreground hover:text-destructive transition-colors flex-shrink-0 disabled:opacity-30">
                      <X size={13} />
                    </button>
                  </div>

                  {/* Placeholder — só para tipos com input de texto */}
                  {!['yes_no', 'rating', 'multiple_choice', 'date'].includes(f.type) && (
                    <input
                      value={f.placeholder ?? ''}
                      onChange={e => updateField(i, { placeholder: e.target.value })}
                      placeholder="Placeholder (opcional)"
                      className="w-full text-xs border border-input rounded-lg px-2 py-1.5 bg-background focus:outline-none text-muted-foreground"
                    />
                  )}

                  {/* Texto de ajuda — todos os tipos */}
                  <input
                    value={f.description ?? ''}
                    onChange={e => updateField(i, { description: e.target.value || undefined })}
                    placeholder="Texto de ajuda abaixo do campo (opcional)"
                    className="w-full text-xs border border-input rounded-lg px-2 py-1.5 bg-background focus:outline-none text-muted-foreground"
                  />

                  {/* Opções para select */}
                  {f.type === 'select' && (
                    <div className="space-y-1">
                      <p className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider">Opções (uma por linha)</p>
                      <textarea
                        rows={3}
                        value={(f.options ?? []).join('\n')}
                        onChange={e => updateField(i, { options: e.target.value.split('\n') })}
                        onBlur={e => updateField(i, { options: e.target.value.split('\n').filter(s => s.trim()) })}
                        placeholder="Opção 1&#10;Opção 2&#10;Opção 3"
                        className="w-full text-xs border border-input rounded-lg px-2 py-1.5 bg-background focus:outline-none resize-none"
                      />
                    </div>
                  )}

                  {/* Opções + multi_select para multiple_choice */}
                  {f.type === 'multiple_choice' && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <p className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider">Opções (uma por linha)</p>
                        <label className="flex items-center gap-1 text-[11px] text-muted-foreground cursor-pointer">
                          <input
                            type="checkbox"
                            checked={f.multi_select ?? false}
                            onChange={e => updateField(i, { multi_select: e.target.checked })}
                            className="rounded"
                          />
                          Múltipla seleção
                        </label>
                      </div>
                      <textarea
                        rows={3}
                        value={(f.options ?? []).join('\n')}
                        onChange={e => updateField(i, { options: e.target.value.split('\n') })}
                        onBlur={e => updateField(i, { options: e.target.value.split('\n').filter(s => s.trim()) })}
                        placeholder="Opção 1&#10;Opção 2&#10;Opção 3"
                        className="w-full text-xs border border-input rounded-lg px-2 py-1.5 bg-background focus:outline-none resize-none"
                      />
                    </div>
                  )}

                  {/* Escala para rating */}
                  {f.type === 'rating' && (
                    <div className="flex items-center gap-4">
                      <p className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider whitespace-nowrap">Escala:</p>
                      {([5, 10] as const).map(s => (
                        <label key={s} className="flex items-center gap-1 text-xs cursor-pointer">
                          <input
                            type="radio"
                            name={`scale-${f.key}`}
                            checked={(f.scale ?? 5) === s}
                            onChange={() => updateField(i, { scale: s })}
                          />
                          {s === 5 ? '⭐ 5 estrelas' : '0–10 NPS'}
                        </label>
                      ))}
                    </div>
                  )}

                  {/* Limite de caracteres para text / textarea */}
                  {(f.type === 'text' || f.type === 'textarea') && (
                    <div className="flex items-center gap-2">
                      <p className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider whitespace-nowrap">Máx. caracteres:</p>
                      <input
                        type="number"
                        value={f.max_length ?? (f.type === 'text' ? 255 : 2000)}
                        min={1}
                        max={f.type === 'text' ? 5000 : 20000}
                        onChange={e => updateField(i, { max_length: parseInt(e.target.value) || undefined })}
                        className="w-20 text-xs border border-input rounded-lg px-2 py-1 bg-background focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* ── TAB: Preview ── */}
          {tab === 'preview' && (
            <div className="px-6 py-5">
              <div className="flex items-center gap-2 mb-4 text-xs text-muted-foreground">
                <Desktop size={13} />
                <span>Visualização de como o formulário aparecerá para o visitante</span>
              </div>
              <FormPreview
                title={title}
                subtitle={subtitle}
                description={description}
                fields={fields}
                themeColor={themeColor}
                bgColor={bgColor}
                buttonText={buttonText}
                layout={layout}
              />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t flex-shrink-0 flex items-center justify-between gap-3">
          <button type="button" onClick={() => setTab('preview')} className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
            <Eye size={13} /> Ver preview
          </button>
          <div className="flex items-center gap-3">
            <Button variant="outline" onClick={onClose} disabled={loading}>Cancelar</Button>
            <Button onClick={save} disabled={loading}>
              {loading ? <CircleNotch size={14} className="animate-spin" /> : <FloppyDisk size={14} />}
              {initial ? 'Salvar alterações' : 'Criar formulário'}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
