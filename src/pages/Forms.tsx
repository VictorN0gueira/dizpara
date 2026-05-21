import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Link, Plus, Trash, PencilSimple, Copy, QrCode,
  CircleNotch, X, FloppyDisk, ToggleLeft, ToggleRight,
  ArrowSquareOut, Warning, Check,
} from '@phosphor-icons/react'
import { supabase, db } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import { Button } from '@/components/ui/button'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import { toast } from 'sonner'
import type { DbCaptureForm, CaptureFormField } from '@/types/database'

const DEFAULT_FIELDS: CaptureFormField[] = [
  { key: 'name',  label: 'Nome',      type: 'text',  required: true  },
  { key: 'email', label: 'E-mail',    type: 'email', required: false },
  { key: 'phone', label: 'Telefone',  type: 'phone', required: false },
]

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

export default function FormsPage() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const [showEditor, setShowEditor] = useState(false)
  const [editing, setEditing] = useState<DbCaptureForm | null>(null)
  const [qrTarget, setQrTarget] = useState<string | null>(null)

  const { data: forms = [], isLoading } = useQuery<DbCaptureForm[]>({
    queryKey: ['capture-forms', org?.id],
    queryFn: async () => {
      const { data } = await db.from('capture_forms').select('*').order('created_at', { ascending: false })
      return (data ?? []) as DbCaptureForm[]
    },
    enabled: !!org?.id,
  })

  const toggleMutation = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await db.from('capture_forms').update({ active }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['capture-forms'] }),
    onError: () => toast.error('Erro ao atualizar formulário'),
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await db.from('capture_forms').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['capture-forms'] }); toast.success('Formulário excluído') },
    onError: () => toast.error('Erro ao excluir'),
  })

  function openNew() { setEditing(null); setShowEditor(true) }
  function openEdit(f: DbCaptureForm) { setEditing(f); setShowEditor(true) }

  return (
    <div className="space-y-6">
      {dialog}

      {qrTarget && (
        <QrModal url={qrTarget} onClose={() => setQrTarget(null)} />
      )}

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold">Formulários de Captura</h2>
          <p className="text-sm text-muted-foreground mt-1">Links públicos para capturar leads inbound no seu site ou redes sociais</p>
        </div>
        <Button onClick={openNew}><Plus size={16} weight="bold" /> Novo formulário</Button>
      </div>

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
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {forms.map(f => (
            <FormCard
              key={f.id}
              form={f}
              onEdit={() => openEdit(f)}
              onDelete={() => confirm({
                title: `Excluir "${f.title}"?`,
                description: 'O formulário e seu link serão desativados permanentemente.',
                onConfirm: () => deleteMutation.mutate(f.id),
              })}
              onToggle={() => toggleMutation.mutate({ id: f.id, active: !f.active })}
              onQr={() => setQrTarget(publicUrl(f.slug))}
            />
          ))}
        </div>
      )}

      {showEditor && (
        <FormEditor
          initial={editing}
          orgSlug={org?.slug ?? 'form'}
          onClose={() => setShowEditor(false)}
          onSaved={() => { qc.invalidateQueries({ queryKey: ['capture-forms'] }); setShowEditor(false) }}
        />
      )}
    </div>
  )
}

// ── FormCard ─────────────────────────────────────────────────────────────────

function FormCard({ form, onEdit, onDelete, onToggle, onQr }: {
  form: DbCaptureForm
  onEdit: () => void
  onDelete: () => void
  onToggle: () => void
  onQr: () => void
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
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg flex-shrink-0 flex items-center justify-center" style={{ background: `${form.theme_color}22` }}>
            <Link size={15} style={{ color: form.theme_color }} weight="fill" />
          </div>
          <div className="min-w-0">
            <p className="font-semibold text-sm leading-tight truncate">{form.title}</p>
            <p className="text-[11px] text-muted-foreground font-mono">/f/{form.slug}</p>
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
          <button onClick={onDelete} className="p-1.5 rounded-lg hover:bg-destructive/10 transition-colors text-muted-foreground hover:text-destructive">
            <Trash size={13} />
          </button>
        </div>
      </div>

      {/* Stats */}
      <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl bg-muted/50 border">
        <div className="flex-1">
          <p className="text-lg font-bold leading-none">{form.submit_count.toLocaleString('pt-BR')}</p>
          <p className="text-[10px] text-muted-foreground mt-0.5">envios</p>
        </div>
        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${form.active ? 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400' : 'bg-muted text-muted-foreground'}`}>
          {form.active ? 'Ativo' : 'Inativo'}
        </span>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2">
        <button
          onClick={copyLink}
          className="flex-1 flex items-center justify-center gap-1.5 text-xs font-semibold py-1.5 rounded-lg border hover:bg-muted transition-colors"
        >
          {copied ? <Check size={12} className="text-green-500" /> : <Copy size={12} />}
          {copied ? 'Copiado!' : 'Copiar link'}
        </button>
        <button
          onClick={onQr}
          title="Ver QR Code"
          className="p-1.5 rounded-lg border hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
        >
          <QrCode size={14} />
        </button>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          title="Abrir formulário"
          className="p-1.5 rounded-lg border hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
        >
          <ArrowSquareOut size={14} />
        </a>
      </div>
    </div>
  )
}

// ── QrModal ──────────────────────────────────────────────────────────────────

function QrModal({ url, onClose }: { url: string; onClose: () => void }) {
  const qrSrc = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(url)}`
  const [copied, setCopied] = useState(false)

  function copyEmbed() {
    const script = `<script src="${window.location.origin}/embed.js" data-form="${url}"><\/script>`
    navigator.clipboard.writeText(script)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-card rounded-3xl shadow-2xl p-6 w-full max-w-sm text-center space-y-4">
        <button onClick={onClose} className="absolute top-4 right-4 p-1.5 rounded-lg hover:bg-muted transition-colors">
          <X size={16} />
        </button>
        <p className="font-bold text-base">QR Code do formulário</p>
        <img
          src={qrSrc}
          alt="QR Code"
          className="w-48 h-48 mx-auto rounded-xl border"
        />
        <p className="text-xs text-muted-foreground break-all font-mono">{url}</p>
        <div className="flex gap-2">
          <a
            href={qrSrc}
            download="qrcode-formulario.png"
            className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold hover:bg-muted transition-colors"
          >
            Baixar QR Code
          </a>
          <button
            onClick={copyEmbed}
            className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold hover:bg-muted transition-colors"
          >
            {copied ? <Check size={12} className="text-green-500" /> : <Copy size={12} />}
            {copied ? 'Copiado!' : 'Código embed'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── FormEditor ────────────────────────────────────────────────────────────────

const FIELD_TYPES: { value: CaptureFormField['type']; label: string }[] = [
  { value: 'text', label: 'Texto' },
  { value: 'email', label: 'E-mail' },
  { value: 'phone', label: 'Telefone' },
  { value: 'textarea', label: 'Mensagem longa' },
]

function FormEditor({ initial, orgSlug, onClose, onSaved }: {
  initial: DbCaptureForm | null
  orgSlug: string
  onClose: () => void
  onSaved: () => void
}) {
  const { org } = useOrg()
  const [title, setTitle] = useState(initial?.title ?? '')
  const [slug, setSlug] = useState(initial?.slug ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [themeColor, setThemeColor] = useState(initial?.theme_color ?? '#0A0A93')
  const [confirmMsg, setConfirmMsg] = useState(initial?.confirmation_message ?? 'Obrigado! Entraremos em contato em breve.')
  const [redirectUrl, setRedirectUrl] = useState(initial?.redirect_url ?? '')
  const [fields, setFields] = useState<CaptureFormField[]>(initial?.fields ?? DEFAULT_FIELDS)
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
    setFields(f => f.map((field, idx) => idx === i ? { ...field, ...patch } : field))
  }

  async function save() {
    if (!title.trim()) { toast.error('Título obrigatório'); return }
    const cleanSlug = slug.trim().replace(/[^a-z0-9-]/g, '').toLowerCase()
    if (!cleanSlug) { setSlugErr('Slug inválido'); return }
    if (!org) return
    setLoading(true)
    setSlugErr(null)
    try {
      const payload = {
        org_id: org.id,
        title: title.trim(),
        slug: cleanSlug,
        description: description.trim() || null,
        theme_color: themeColor,
        confirmation_message: confirmMsg.trim() || 'Obrigado!',
        redirect_url: redirectUrl.trim() || null,
        fields,
        updated_at: new Date().toISOString(),
      }
      if (initial) {
        const { error } = await db.from('capture_forms').update(payload).eq('id', initial.id)
        if (error) throw error
      } else {
        const { error } = await db.from('capture_forms').insert({ ...payload, active: true, submit_count: 0 })
        if (error) throw error
      }
      toast.success(initial ? 'Formulário atualizado' : 'Formulário criado')
      onSaved()
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.includes('slug')) setSlugErr('Este slug já está em uso. Escolha outro.')
      else toast.error(msg)
    } finally {
      setLoading(false)
    }
  }

  const THEME_COLORS = ['#0A0A93', '#008BFE', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899']

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg bg-card rounded-3xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b flex-shrink-0">
          <h3 className="font-bold text-base">{initial ? 'Editar formulário' : 'Novo formulário'}</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-muted transition-colors"><X size={16} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5 scrollbar-thin">

          {/* Título */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Título</label>
            <input
              value={title}
              onChange={e => handleTitleChange(e.target.value)}
              placeholder="Ex: Receba nossa proposta"
              className="w-full border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
            />
          </div>

          {/* Slug */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Slug (URL)</label>
            <div className="flex items-center gap-0 border border-input rounded-xl overflow-hidden focus-within:ring-2 focus-within:ring-brand-blue/30 bg-background">
              <span className="pl-3 text-xs text-muted-foreground whitespace-nowrap select-none">
                {window.location.origin}/f/
              </span>
              <input
                value={slug}
                onChange={e => { setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '')); setSlugErr(null) }}
                className="flex-1 px-1 py-2 text-sm bg-transparent focus:outline-none font-mono"
              />
            </div>
            {slugErr && <p className="text-xs text-destructive flex items-center gap-1"><Warning size={10} /> {slugErr}</p>}
          </div>

          {/* Descrição */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Descrição (opcional)</label>
            <input
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="Breve subtítulo do formulário"
              className="w-full border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
            />
          </div>

          {/* Cor do tema */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Cor do tema</label>
            <div className="flex gap-2 items-center">
              {THEME_COLORS.map(c => (
                <button key={c} type="button" onClick={() => setThemeColor(c)}
                  className={`w-7 h-7 rounded-lg border-2 transition-all ${themeColor === c ? 'border-foreground scale-110' : 'border-transparent'}`}
                  style={{ background: c }}
                />
              ))}
            </div>
          </div>

          {/* Campos */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Campos do formulário</label>
              <button type="button" onClick={addField} className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80">
                <Plus size={10} /> Adicionar campo
              </button>
            </div>
            <div className="space-y-2">
              {fields.map((f, i) => (
                <div key={i} className="flex items-center gap-2 p-2 bg-muted/40 rounded-xl border">
                  <input
                    value={f.label}
                    onChange={e => updateField(i, { label: e.target.value })}
                    placeholder="Rótulo"
                    className="flex-1 min-w-0 text-xs border border-input rounded-lg px-2 py-1.5 bg-background focus:outline-none"
                  />
                  <select
                    value={f.type}
                    onChange={e => updateField(i, { type: e.target.value as CaptureFormField['type'] })}
                    className="text-xs border border-input rounded-lg px-2 py-1.5 bg-background focus:outline-none"
                  >
                    {FIELD_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                  <label className="flex items-center gap-1 text-[11px] text-muted-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={f.required}
                      onChange={e => updateField(i, { required: e.target.checked })}
                      className="rounded"
                    />
                    Req.
                  </label>
                  <button
                    type="button"
                    onClick={() => removeField(i)}
                    disabled={fields.length <= 1}
                    className="text-muted-foreground hover:text-destructive transition-colors flex-shrink-0 disabled:opacity-30"
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Mensagem de confirmação */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Mensagem após envio</label>
            <input
              value={confirmMsg}
              onChange={e => setConfirmMsg(e.target.value)}
              className="w-full border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
            />
          </div>

          {/* Redirect URL */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Redirecionar após envio (opcional)</label>
            <input
              value={redirectUrl}
              onChange={e => setRedirectUrl(e.target.value)}
              placeholder="https://seusite.com/obrigado"
              className="w-full border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
            />
          </div>
        </div>

        <div className="px-6 py-4 border-t flex-shrink-0 flex items-center justify-end gap-3">
          <Button variant="outline" onClick={onClose} disabled={loading}>Cancelar</Button>
          <Button onClick={save} disabled={loading}>
            {loading ? <CircleNotch size={14} className="animate-spin" /> : <FloppyDisk size={14} />}
            {initial ? 'Salvar alterações' : 'Criar formulário'}
          </Button>
        </div>
      </div>
    </div>
  )
}
