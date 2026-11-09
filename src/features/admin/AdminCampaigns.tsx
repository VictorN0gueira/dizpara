import { useState, useEffect, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  Megaphone, Plus, PencilSimple, Trash, Check, CircleNotch, Users, PaperPlaneTilt, X,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { getPlatformCampaignAudienceCount, sendPlatformCampaign } from '@/shared/lib/admin'
import { renderCampaignEmailHtml, appendUnsubscribeFooter } from '@/shared/lib/campaignTemplateRender'
import { safeHttpUrl } from '@/shared/lib/safeUrl'
import { describePlatformCampaignSend } from '@/shared/lib/platformCampaignSend'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CustomSelect } from '@/shared/ui/custom-select'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import type { DbPlatformCampaignTemplate, DbPlatformCampaignSend } from '@/shared/types/database'

const CATEGORY_LABELS: Record<DbPlatformCampaignTemplate['category'], string> = {
  promocao: 'Promoção',
  novidade: 'Novidade',
  atualizacao: 'Atualização',
  outro: 'Outro',
}

// Mesmo limite já usado em CampaignCreateModal.tsx pro bucket campaign-media.
const MAX_MEDIA_SIZE = 50 * 1024 * 1024 // 50 MB
// TTL de 10 anos, mesma constante já usada em CampaignCreateModal.tsx —
// sem isso, um anexo enviado há meses pararia de carregar sem renovação.
const PLATFORM_MEDIA_SIGNED_URL_TTL_SECONDS = 315_360_000

async function signPlatformMediaUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from('platform-campaign-media')
    .createSignedUrl(path, PLATFORM_MEDIA_SIGNED_URL_TTL_SECONDS)
  if (error || !data?.signedUrl) {
    throw new Error(`Erro ao gerar link do anexo: ${error?.message ?? 'signedUrl ausente'}`)
  }
  return data.signedUrl
}

export default function AdminCampaigns() {
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const [showCreate, setShowCreate] = useState(false)
  const [editingTemplate, setEditingTemplate] = useState<DbPlatformCampaignTemplate | null>(null)

  const { data: templates = [], isLoading: loadingTemplates } = useQuery<DbPlatformCampaignTemplate[]>({
    queryKey: ['admin-campaign-templates'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('platform_campaign_templates')
        .select('*')
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as DbPlatformCampaignTemplate[]
    },
  })

  const { data: sends = [] } = useQuery<DbPlatformCampaignSend[]>({
    queryKey: ['admin-campaign-sends'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('platform_campaign_sends')
        .select('*')
        .order('sent_at', { ascending: false })
        .limit(20)
      if (error) throw error
      return (data ?? []) as DbPlatformCampaignSend[]
    },
  })

  const templateById = new Map(templates.map(t => [t.id, t]))

  function invalidateAll() {
    qc.invalidateQueries({ queryKey: ['admin-campaign-templates'] })
    qc.invalidateQueries({ queryKey: ['admin-campaign-sends'] })
  }

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('platform_campaign_templates').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Template excluído'); invalidateAll() },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="max-w-4xl space-y-5">
      {dialog}

      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center">
            <Megaphone size={20} weight="fill" className="text-purple-500" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Campanhas</h1>
            <p className="text-sm text-muted-foreground">{templates.length} template{templates.length !== 1 ? 's' : ''}</p>
          </div>
        </div>
        <Button onClick={() => setShowCreate(true)}>
          <Plus size={14} /> Novo template
        </Button>
      </div>

      <div className="bg-card border rounded-2xl overflow-hidden">
        {loadingTemplates ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : templates.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">Nenhum template ainda</div>
        ) : (
          <div className="divide-y">
            {templates.map(t => (
              <TemplateRow
                key={t.id}
                template={t}
                onEdit={() => setEditingTemplate(t)}
                onDelete={() => confirm({
                  title: 'Excluir template?',
                  description: `"${t.subject}" será excluído permanentemente. Envios já feitos com ele continuam no histórico.`,
                  confirmLabel: 'Excluir',
                  variant: 'destructive',
                  onConfirm: () => deleteMutation.mutate(t.id),
                })}
                onSent={invalidateAll}
              />
            ))}
          </div>
        )}
      </div>

      {sends.length > 0 && (
        <div className="bg-card border rounded-2xl overflow-hidden">
          <div className="px-5 py-3 border-b">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Histórico de envios</p>
          </div>
          <div className="divide-y">
            {sends.map(s => {
              const t = templateById.get(s.template_id)
              return (
                <div key={s.id} className="px-5 py-3 flex items-center justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold truncate">{t?.subject ?? '(template excluído)'}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {new Date(s.sent_at).toLocaleString('pt-BR')}
                    </p>
                  </div>
                  <div className="text-xs text-muted-foreground flex-shrink-0">
                    {s.success_count}/{s.recipient_count} enviados
                    {s.failure_count > 0 && <span className="text-amber-600"> · {s.failure_count} falha{s.failure_count !== 1 ? 's' : ''}</span>}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      <TemplateModal
        open={showCreate}
        template={null}
        onClose={() => setShowCreate(false)}
        onSaved={() => { invalidateAll(); setShowCreate(false) }}
      />
      <TemplateModal
        open={!!editingTemplate}
        template={editingTemplate}
        onClose={() => setEditingTemplate(null)}
        onSaved={() => { invalidateAll(); setEditingTemplate(null) }}
      />
    </div>
  )
}

function TemplateRow({
  template, onEdit, onDelete, onSent,
}: {
  template: DbPlatformCampaignTemplate
  onEdit: () => void
  onDelete: () => void
  onSent: () => void
}) {
  const { dialog } = useAlertDialog()
  const [counting, setCounting] = useState(false)
  const [audienceCount, setAudienceCount] = useState<number | null>(null)
  const [showSendModal, setShowSendModal] = useState(false)

  async function checkCount(): Promise<number> {
    setCounting(true)
    try {
      const count = await getPlatformCampaignAudienceCount()
      setAudienceCount(count)
      return count
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao contar audiência')
      throw e
    } finally {
      setCounting(false)
    }
  }

  return (
    <div className="px-5 py-3 flex items-center gap-3 text-sm">
      {dialog}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="font-semibold truncate">{template.subject}</p>
          <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
            {CATEGORY_LABELS[template.category]}
          </span>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Criado em {new Date(template.created_at).toLocaleDateString('pt-BR')}
          {audienceCount !== null && ` · ${audienceCount} destinatário${audienceCount !== 1 ? 's' : ''} agora`}
        </p>
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        <Button size="sm" variant="ghost" onClick={checkCount} disabled={counting} title="Ver quantos vão receber">
          {counting ? <CircleNotch size={12} className="animate-spin" /> : <Users size={12} />}
        </Button>
        <Button size="sm" variant="ghost" onClick={onEdit} title="Editar template">
          <PencilSimple size={12} />
        </Button>
        <Button size="sm" variant="outline" onClick={onDelete} title="Excluir template">
          <Trash size={12} />
        </Button>
        <Button size="sm" onClick={() => setShowSendModal(true)}>
          <PaperPlaneTilt size={12} />
          Enviar agora
        </Button>
      </div>
      <SendCampaignModal
        open={showSendModal}
        template={template}
        onClose={() => setShowSendModal(false)}
        onSent={onSent}
      />
    </div>
  )
}

interface OrgLite { id: string; name: string }

function SendCampaignModal({
  open, template, onClose, onSent,
}: {
  open: boolean
  template: DbPlatformCampaignTemplate
  onClose: () => void
  onSent: () => void
}) {
  const [mode, setMode] = useState<'todos' | 'orgs'>('todos')
  const [selectedOrgIds, setSelectedOrgIds] = useState<Set<string>>(new Set())
  const [includeLandingLeads, setIncludeLandingLeads] = useState(true)
  const [count, setCount] = useState<number | null>(null)
  const [counting, setCounting] = useState(false)
  const [sending, setSending] = useState(false)

  const { data: orgs = [] } = useQuery<OrgLite[]>({
    queryKey: ['admin-campaign-send-orgs'],
    queryFn: async () => {
      const { data, error } = await supabase.from('organizations').select('id, name').order('name')
      if (error) throw error
      return (data ?? []) as OrgLite[]
    },
    enabled: open,
  })

  // undefined em modo 'todos' (parâmetro omitido, RPC trata como null/sem
  // restrição); array (mesmo vazio) em modo 'orgs' — o array vazio filtra
  // de propósito pra zero perfis, nunca deve virar undefined/null aqui.
  const orgIdsParam = mode === 'orgs' ? Array.from(selectedOrgIds) : undefined
  const includeLandingParam = mode === 'orgs' ? includeLandingLeads : undefined

  async function refreshCount() {
    setCounting(true)
    try {
      const c = await getPlatformCampaignAudienceCount(orgIdsParam, includeLandingParam)
      setCount(c)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao contar audiência')
    } finally {
      setCounting(false)
    }
  }

  useEffect(() => {
    if (open) refreshCount()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, includeLandingLeads, selectedOrgIds])

  useEffect(() => {
    if (!open) {
      setMode('todos')
      setSelectedOrgIds(new Set())
      setIncludeLandingLeads(true)
      setCount(null)
    }
  }, [open])

  function toggleOrg(id: string) {
    setSelectedOrgIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  async function handleConfirm() {
    setSending(true)
    try {
      const result = await sendPlatformCampaign(template.id, orgIdsParam, includeLandingParam)
      // A função devolve ok com success_count 0 quando o SMTP recusa tudo: falha total é erro, não toast verde (platformCampaignSend.ts).
      const outcome = describePlatformCampaignSend(result)
      if (outcome.kind === 'failure') toast.error(outcome.message)
      else if (outcome.kind === 'partial') toast.warning(outcome.message)
      else toast.success(outcome.message)
      onSent()
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao enviar')
    } finally {
      setSending(false)
    }
  }

  const nothingToSend = mode === 'orgs' && selectedOrgIds.size === 0 && !includeLandingLeads

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Enviar campanha agora?</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            &quot;{template.subject}&quot; será enviado agora mesmo. Esta ação não pode ser desfeita.
          </p>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="radio" checked={mode === 'todos'} onChange={() => setMode('todos')} />
              Enviar pra todos os destinatários
            </label>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="radio" checked={mode === 'orgs'} onChange={() => setMode('orgs')} />
              Enviar só pra orgs específicas (teste)
            </label>
          </div>
          {mode === 'orgs' && (
            <div className="space-y-2 pl-6 border-l-2">
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {orgs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Nenhuma organização encontrada.</p>
                ) : (
                  orgs.map(o => (
                    <label key={o.id} className="flex items-center gap-2 text-sm cursor-pointer">
                      <input type="checkbox" checked={selectedOrgIds.has(o.id)} onChange={() => toggleOrg(o.id)} />
                      {o.name}
                    </label>
                  ))
                )}
              </div>
              <label className="flex items-center gap-2 text-sm cursor-pointer pt-2 border-t">
                <input
                  type="checkbox"
                  checked={includeLandingLeads}
                  onChange={e => setIncludeLandingLeads(e.target.checked)}
                />
                Incluir também leads da Landing
              </label>
            </div>
          )}
          <p className="text-sm font-semibold">
            {counting
              ? <CircleNotch size={14} className="animate-spin inline" />
              : `${count ?? 0} destinatário${count !== 1 ? 's' : ''}`}
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={sending}>Cancelar</Button>
          <Button onClick={handleConfirm} disabled={sending || counting || nothingToSend}>
            {sending ? <CircleNotch size={14} className="animate-spin" /> : <PaperPlaneTilt size={14} />}
            Enviar agora
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function TemplateModal({
  open, template, onClose, onSaved,
}: {
  open: boolean
  template: DbPlatformCampaignTemplate | null
  onClose: () => void
  onSaved: () => void
}) {
  const isEdit = !!template
  const [category, setCategory] = useState<DbPlatformCampaignTemplate['category']>('novidade')
  const [subject, setSubject] = useState('')
  const [title, setTitle] = useState('')
  const [badgeText, setBadgeText] = useState('')
  const [bodyText, setBodyText] = useState('')
  const [ctaLabel, setCtaLabel] = useState('')
  const [ctaUrl, setCtaUrl] = useState('')
  const [mediaUrl, setMediaUrl] = useState('')
  const [mediaFile, setMediaFile] = useState<File | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Sincroniza o form sempre que um template diferente é aberto pra edição —
  // mesmo padrão de UserEditModal (AdminCampaigns.tsx), useEffect keyed no id do
  // registro.
  useEffect(() => {
    if (template) {
      setCategory(template.category)
      setSubject(template.subject)
      setTitle(template.title)
      setBadgeText(template.badge_text ?? '')
      setBodyText(template.body_text)
      setCtaLabel(template.cta_label ?? '')
      setCtaUrl(template.cta_url ?? '')
      setMediaUrl(template.media_url ?? '')
      setMediaFile(null)
    }
  }, [template?.id])

  function reset() {
    setCategory('novidade'); setSubject(''); setTitle('')
    setBadgeText(''); setBodyText(''); setCtaLabel(''); setCtaUrl('')
    setMediaUrl(''); setMediaFile(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  // appendUnsubscribeFooter com URL placeholder ('#') — a prévia não tem um
  // destinatário real ainda pra gerar o link de descadastro de verdade, mas
  // precisa mostrar que o rodapé EXISTE (achado da Fase 10: antes disto a
  // prévia terminava sem ele, diferente de todo e-mail realmente enviado).
  const previewHtml = appendUnsubscribeFooter(
    renderCampaignEmailHtml({
      title: title || '(título do e-mail)',
      badgeText: badgeText.trim() || null,
      bodyText: bodyText || '(corpo do e-mail)',
      ctaLabel: ctaLabel.trim() || null,
      ctaUrl: ctaUrl.trim() || null,
    }),
    '#',
  )

  async function submit() {
    if (!subject.trim() || !title.trim() || !bodyText.trim()) {
      toast.error('Assunto, título e corpo do e-mail são obrigatórios')
      return
    }
    if (!!ctaLabel.trim() !== !!ctaUrl.trim()) {
      toast.error('Preencha o texto e o link do botão juntos, ou deixe os dois em branco')
      return
    }
    // O link vai num e-mail para os leads e na prévia: só http(s) (o banco também recusa o resto, migration 633). O texto é gravado
    // como digitado, então a forma tem de bater com o CHECK `^https?://` (o `new URL` aceita `https:exemplo.com`, que o CHECK recusa).
    if (ctaUrl.trim() && (!/^https?:\/\//i.test(ctaUrl.trim()) || !safeHttpUrl(ctaUrl))) {
      toast.error('O link do botão precisa começar com http:// ou https://')
      return
    }
    if (mediaFile && mediaFile.size > MAX_MEDIA_SIZE) {
      toast.error(`Arquivo muito grande (${(mediaFile.size / 1024 / 1024).toFixed(1)} MB). Máximo: 50 MB.`)
      return
    }
    setSubmitting(true)
    try {
      let finalMediaUrl: string | null = mediaUrl.trim() || null
      let finalMediaType: string | null = null
      if (mediaFile) {
        const ext = mediaFile.name.split('.').pop() ?? 'bin'
        const path = `${Date.now()}.${ext}`
        const { error: uploadErr } = await supabase.storage
          .from('platform-campaign-media')
          .upload(path, mediaFile, { contentType: mediaFile.type, upsert: false })
        if (uploadErr) throw new Error(`Erro ao enviar anexo: ${uploadErr.message}`)
        finalMediaUrl = await signPlatformMediaUrl(path)
        finalMediaType = mediaFile.type
      }
      const payload = {
        category,
        subject: subject.trim(),
        title: title.trim(),
        badge_text: badgeText.trim() || null,
        body_text: bodyText,
        cta_label: ctaLabel.trim() || null,
        cta_url: ctaUrl.trim() || null,
        media_url: finalMediaUrl,
        media_type: finalMediaType,
      }
      if (isEdit && template) {
        const { error } = await supabase
          .from('platform_campaign_templates')
          .update(payload)
          .eq('id', template.id)
        if (error) throw error
        toast.success('Template atualizado')
      } else {
        const { data: { user } } = await supabase.auth.getUser()
        const { error } = await supabase
          .from('platform_campaign_templates')
          .insert({ ...payload, created_by: user?.id ?? null })
        if (error) throw error
        toast.success('Template criado')
        reset()
      }
      onSaved()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao salvar')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) { reset(); onClose() } }}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{isEdit ? 'Editar template' : 'Novo template'}</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold">Categoria</label>
              <CustomSelect
                value={category}
                onValueChange={v => setCategory(v as DbPlatformCampaignTemplate['category'])}
                options={[
                  { value: 'promocao', label: 'Promoção' },
                  { value: 'novidade', label: 'Novidade' },
                  { value: 'atualizacao', label: 'Atualização' },
                  { value: 'outro', label: 'Outro' },
                ]}
                className="h-9"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold">Assunto do e-mail</label>
              <Input value={subject} onChange={e => setSubject(e.target.value)} placeholder="Ex: Novidades no DizPara 🎉" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold">Título (dentro do e-mail)</label>
              <Input value={title} onChange={e => setTitle(e.target.value)} placeholder="Ex: Modo escuro chegou! 🌙" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold">Selo de destaque (opcional)</label>
              <Input value={badgeText} onChange={e => setBadgeText(e.target.value)} placeholder="Ex: OFERTA POR TEMPO LIMITADO" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold">Corpo do e-mail</label>
              <textarea
                value={bodyText}
                onChange={e => setBodyText(e.target.value)}
                rows={8}
                placeholder="Escreva o texto aqui..."
                className="w-full rounded-lg border bg-background px-3 py-2 text-xs resize-y"
              />
              <p className="text-[11px] text-muted-foreground">
                <strong>**negrito**</strong> funciona. Separe parágrafos com uma linha em branco.
                Pra lista, comece cada linha com <code>- </code>.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold">Texto do botão (opcional)</label>
                <Input value={ctaLabel} onChange={e => setCtaLabel(e.target.value)} placeholder="Ex: Ver planos →" />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold">Link do botão</label>
                <Input value={ctaUrl} onChange={e => setCtaUrl(e.target.value)} placeholder="https://dizpara.com/..." />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold">Anexo (opcional)</label>
              <div className="flex gap-2">
                <Input
                  value={mediaFile ? mediaFile.name : mediaUrl}
                  onChange={e => { setMediaUrl(e.target.value); setMediaFile(null) }}
                  placeholder="Cole um link ou envie um arquivo"
                  readOnly={!!mediaFile}
                  className="flex-1"
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={e => {
                    const file = e.target.files?.[0]
                    if (file) { setMediaFile(file); setMediaUrl('') }
                  }}
                />
                <Button type="button" variant="outline" onClick={() => fileInputRef.current?.click()}>
                  Enviar arquivo
                </Button>
                {(mediaFile || mediaUrl) && (
                  <Button
                    type="button" variant="ghost"
                    onClick={() => { setMediaFile(null); setMediaUrl(''); if (fileInputRef.current) fileInputRef.current.value = '' }}
                    title="Remover anexo"
                  >
                    <X size={12} />
                  </Button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Anexado a toda campanha enviada com este template. Não aparece na prévia (anexos não são exibidos no corpo do e-mail).
              </p>
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Prévia</label>
            <div className="rounded-lg border overflow-hidden bg-muted/30" style={{ height: 420 }}>
              <iframe
                title="Prévia do e-mail"
                srcDoc={previewHtml}
                // Sem scripts nem mesma origem: o `srcdoc` herda a origem do app, e um link `javascript:` no botão da prévia rodaria com a sessão do admin.
                sandbox=""
                style={{ width: '100%', height: '100%', border: 'none' }}
              />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => { reset(); onClose() }} disabled={submitting}>Cancelar</Button>
          <Button onClick={submit} disabled={submitting}>
            {submitting ? <CircleNotch size={14} className="animate-spin" /> : <Check size={14} />} Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
