// src/features/whatsapp/WhatsAppTemplates.tsx
//
// Estúdio de templates da API oficial do WhatsApp (Bloco F, Task 1). Consome
// o backend do Bloco C (manage-whatsapp-templates, já em produção, órfão até
// aqui) -- lista os templates da org, permite criar/editar/excluir/submeter/
// sincronizar. Layout espelha AdminBlog.tsx (busca + CustomSelect + PaginationControls);
// pills de status/categoria seguem o padrão de cores de Campaigns.tsx:47-54.
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  FileText, Plus, PencilSimple, Trash, Eye, ArrowsClockwise, CircleNotch,
  CaretLeft, WarningCircle, CopySimple,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CustomSelect } from '@/shared/ui/custom-select'
import { PaginationControls } from '@/shared/ui/pagination-controls'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { cn } from '@/shared/lib/utils'
import { TemplateEditorModal } from './components/TemplateEditorModal'
import { callTemplatesEdge, asNumber } from './lib/templatesEdgeClient'
import { parseTemplateComponents } from '@/shared/lib/whatsappTemplate/parse'
import type {
  DbWhatsAppTemplate, DbWhatsAppInstance, DbWhatsAppConversationPrice,
  WhatsAppTemplateStatus, WhatsAppTemplateCategory,
} from '@/shared/types/database'

const PAGE_SIZE = 10

const STATUS_CONFIG: Record<WhatsAppTemplateStatus, { label: string; bg: string; text: string }> = {
  draft: { label: 'Rascunho', bg: 'bg-muted/50', text: 'text-muted-foreground' },
  pending: { label: 'Em análise', bg: 'bg-amber-50 dark:bg-amber-950/30', text: 'text-amber-700 dark:text-amber-400' },
  approved: { label: 'Aprovado', bg: 'bg-green-50 dark:bg-green-950/30', text: 'text-green-700 dark:text-green-400' },
  rejected: { label: 'Rejeitado', bg: 'bg-red-50 dark:bg-red-950/30', text: 'text-red-700 dark:text-red-400' },
  paused: { label: 'Pausado', bg: 'bg-amber-50 dark:bg-amber-950/30', text: 'text-amber-700 dark:text-amber-400' },
  disabled: { label: 'Desativado', bg: 'bg-red-50 dark:bg-red-950/30', text: 'text-red-700 dark:text-red-400' },
}

// Categoria não tem cor "oficial" da Meta -- escolha própria, só pra dar
// hierarquia visual distinta entre as 3 (MARKETING costuma ser a mais cara
// em UTILITY/AUTHENTICATION, ver whatsapp_conversation_prices).
const CATEGORY_CONFIG: Record<WhatsAppTemplateCategory, { label: string; bg: string; text: string }> = {
  MARKETING: { label: 'Marketing', bg: 'bg-purple-500/10', text: 'text-purple-700 dark:text-purple-400' },
  UTILITY: { label: 'Utilidade', bg: 'bg-blue-500/10', text: 'text-blue-700 dark:text-blue-400' },
  AUTHENTICATION: { label: 'Autenticação', bg: 'bg-amber-500/10', text: 'text-amber-700 dark:text-amber-400' },
}

export default function WhatsAppTemplatesPage() {
  const { org, isAdmin, templateLimit } = useOrg()
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | WhatsAppTemplateStatus>('all')
  const [instanceFilter, setInstanceFilter] = useState<string>('all')
  // Filtro de tipo (Padrão/Carrossel) -- client-side sobre a página atual
  // (a lista já é paginada server-side por busca/status/instância; carrossel
  // vs padrão só existe dentro de `components`, que o backend não indexa).
  const [typeFilter, setTypeFilter] = useState<'all' | 'standard' | 'carousel'>('all')
  const [page, setPage] = useState(1)
  const [syncing, setSyncing] = useState(false)
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set())
  const [editorState, setEditorState] = useState<{ open: boolean; template: DbWhatsAppTemplate | null; readOnly: boolean }>({
    open: false, template: null, readOnly: false,
  })

  useEffect(() => { setPage(1) }, [search, statusFilter, instanceFilter, typeFilter])

  // Mesma queryKey de Connections.tsx:918 -- compartilha o cache do TanStack
  // Query quando o usuário chega aqui pelo atalho do card de conexão (Task 2).
  const { data: instances = [] } = useQuery<DbWhatsAppInstance[]>({
    queryKey: ['whatsapp-instances', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('whatsapp_instances').select('*').eq('org_id', org!.id).order('created_at')
      if (error) throw error
      return data ?? []
    },
    enabled: !!org?.id,
  })
  const metaInstances = instances.filter(i => i.provider === 'meta_official')

  // Todo template pertence a exatamente 1 conexao (whatsapp_templates.instance_id
  // NOT NULL, migration 516) e SO funciona com o numero dela -- foi o achado HIGH
  // do Bloco 2 (template aplicado ao chip errado numa campanha multi-instancia).
  // Com 2-3 conexoes Meta (Pro/Business), a lista sem essa coluna nao deixava
  // distinguir qual template era de qual numero.
  const instanceLabelById = new Map(
    instances.map(i => [i.id, i.display_name ?? i.display_phone_number ?? i.instance_name]),
  )

  const { data: prices = [] } = useQuery<DbWhatsAppConversationPrice[]>({
    queryKey: ['whatsapp-conversation-prices'],
    queryFn: async () => {
      const { data, error } = await supabase.from('whatsapp_conversation_prices').select('*').eq('country', 'BR')
      if (error) throw error
      return data ?? []
    },
    staleTime: 10 * 60 * 1000,
  })

  // Contagem TOTAL de templates da org, sem filtro de busca/status -- é o
  // mesmo `count(*) from whatsapp_templates where org_id = ...` que o
  // trigger de enforcement (migration 524, enforce_whatsapp_templates_limit)
  // usa pra comparar com o limite do plano. Precisa ser uma query própria
  // porque `queryResult.total` abaixo é filtrado (busca/status) e mostraria
  // um número errado sempre que um filtro estivesse ativo.
  const { data: templateCount = 0, isPending: isTemplateCountLoading } = useQuery<number>({
    queryKey: ['whatsapp-templates-count', org?.id],
    queryFn: async () => {
      const { count, error } = await supabase
        .from('whatsapp_templates')
        .select('id', { count: 'exact', head: true })
        .eq('org_id', org!.id)
      if (error) throw error
      return count ?? 0
    },
    enabled: !!org?.id,
  })
  // Fail-safe FECHADO: enquanto a contagem real ainda não chegou, `disabled`
  // também precisa considerar `isTemplateCountLoading` (ver uso abaixo) --
  // `metaInstances` vem de uma query independente e pode resolver primeiro,
  // e `templateCount` some do default `0` até a query real responder. Sem
  // isso, existiria uma janela real em que o botão fica clicável mesmo com
  // a org já no limite (achado de revisão de qualidade, 2026-09-21).
  const atTemplateLimit = templateCount >= templateLimit

  // Uso de template por campanha (campaigns.whatsapp_template_id, migration 525).
  // Query separada e leve (so id/nome/template) em vez de join na query paginada
  // -- a lista de templates e paginada e o uso precisa ser contado sobre a org
  // inteira, nao sobre a pagina atual.
  const { data: templateUsage } = useQuery<Map<string, { id: string; name: string }[]>>({
    queryKey: ['whatsapp-template-usage', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaigns')
        .select('id, name, whatsapp_template_id')
        .eq('org_id', org!.id)
        .not('whatsapp_template_id', 'is', null)
      if (error) throw error
      const map = new Map<string, { id: string; name: string }[]>()
      for (const c of data ?? []) {
        const key = c.whatsapp_template_id as string
        const list = map.get(key) ?? []
        list.push({ id: c.id, name: c.name })
        map.set(key, list)
      }
      return map
    },
    enabled: !!org?.id,
  })

  const searchTerm = search.trim()
  const { data: queryResult, isLoading, isFetching } = useQuery<{ templates: DbWhatsAppTemplate[]; total: number }>({
    queryKey: ['whatsapp-templates', org?.id, searchTerm, statusFilter, instanceFilter, page],
    queryFn: async () => {
      const offset = (page - 1) * PAGE_SIZE
      let q = supabase.from('whatsapp_templates')
        .select('*', { count: 'exact' })
        .eq('org_id', org!.id)
        .order('created_at', { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1)
      if (searchTerm) q = q.ilike('name', `%${searchTerm}%`)
      if (statusFilter !== 'all') q = q.eq('status', statusFilter)
      if (instanceFilter !== 'all') q = q.eq('instance_id', instanceFilter)
      const { data, error, count } = await q
      if (error) throw error
      return { templates: data ?? [], total: count ?? (data ?? []).length }
    },
    enabled: !!org?.id,
    placeholderData: prev => prev,
  })
  const templates = queryResult?.templates ?? []
  // Filtro de tipo aplicado só sobre a página já carregada -- totalCount/
  // totalPages continuam refletindo a contagem real do servidor (sem esse
  // filtro), então a paginação pode mostrar menos itens que o esperado numa
  // página com filtro de tipo ativo (limitação conhecida de um filtro
  // client-side sobre lista paginada server-side).
  const filteredTemplates = typeFilter === 'all' ? templates : templates.filter(tpl => {
    const parsed = parseTemplateComponents(tpl.components as unknown[])
    return typeFilter === 'carousel' ? parsed.isCarousel : !parsed.isCarousel
  })
  const totalCount = queryResult?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  useEffect(() => { if (page > totalPages) setPage(totalPages) }, [page, totalPages])

  function invalidate() {
    qc.invalidateQueries({ queryKey: ['whatsapp-templates', org?.id] })
    qc.invalidateQueries({ queryKey: ['whatsapp-templates-count', org?.id] })
    qc.invalidateQueries({ queryKey: ['whatsapp-template-usage', org?.id] })
  }

  // Tempo real -- reflete sync/aprovação/rejeição feita em segundo plano
  // (webhook da Meta ou outra aba) sem exigir refresh manual.
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel('whatsapp-templates-list')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_templates', filter: `org_id=eq.${org.id}` }, () => {
        invalidate()
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
    // `invalidate` só fecha sobre `qc` (identidade estável do QueryClient) e
    // `org?.id`, que já está na lista de deps -- incluir `invalidate` recriaria
    // o efeito (resubscribe do canal Realtime) a cada render sem ganho nenhum
    // (mesma justificativa de AdminBlog.tsx:75).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org?.id])

  // Monta a mensagem combinada updated/imported/skipped_by_plan (Bloco 4a) --
  // achado ao vivo do deploy do Bloco 4a (2026-09-25): a UI só lia o campo
  // antigo `synced_count` (sempre ausente na resposta nova), então o toast
  // sempre mostrava "0 templates atualizados" mesmo quando o sync IMPORTAVA
  // um template novo da Meta.
  function formatSyncMessage(updated: number, imported: number, skipped: number): string {
    const parts: string[] = []
    if (updated > 0) parts.push(`${updated} atualizado${updated !== 1 ? 's' : ''}`)
    if (imported > 0) parts.push(`${imported} importado${imported !== 1 ? 's' : ''}`)
    if (skipped > 0) parts.push(`${skipped} pulado${skipped !== 1 ? 's' : ''} por limite do plano`)
    return parts.length > 0 ? parts.join(', ') : 'nada novo'
  }

  async function syncAll() {
    if (syncing || metaInstances.length === 0) return
    setSyncing(true)
    let totalUpdated = 0
    let totalImported = 0
    let totalSkipped = 0
    let anyError = false
    try {
      for (const inst of metaInstances) {
        try {
          const r = await callTemplatesEdge({ action: 'sync', instance_id: inst.id })
          totalUpdated += asNumber(r.updated_count)
          totalImported += asNumber(r.imported_count)
          totalSkipped += asNumber(r.skipped_by_plan)
        } catch (e) {
          anyError = true
          toast.error(`Falha ao sincronizar "${inst.display_name ?? inst.display_phone_number ?? inst.instance_name}": ${e instanceof Error ? e.message : 'erro desconhecido'}`)
        }
      }
      if (!anyError) toast.success(`Sincronização concluída — ${formatSyncMessage(totalUpdated, totalImported, totalSkipped)}`)
      invalidate()
    } finally {
      setSyncing(false)
    }
  }

  async function syncInstance(instanceId: string) {
    if (pendingIds.has(instanceId)) return
    setPendingIds(prev => new Set(prev).add(instanceId))
    try {
      const r = await callTemplatesEdge({ action: 'sync', instance_id: instanceId })
      const updated = asNumber(r.updated_count)
      const imported = asNumber(r.imported_count)
      const skipped = asNumber(r.skipped_by_plan)
      toast.success(`Sincronização concluída — ${formatSyncMessage(updated, imported, skipped)}`)
      invalidate()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao sincronizar')
    } finally {
      setPendingIds(prev => { const next = new Set(prev); next.delete(instanceId); return next })
    }
  }

  async function deleteTemplate(tpl: DbWhatsAppTemplate) {
    if (pendingIds.has(tpl.id)) return
    setPendingIds(prev => new Set(prev).add(tpl.id))
    try {
      await callTemplatesEdge({ action: 'delete', template_id: tpl.id })
      toast.success('Template excluído')
      invalidate()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao excluir template')
    } finally {
      setPendingIds(prev => { const next = new Set(prev); next.delete(tpl.id); return next })
    }
  }

  function openCreate() {
    setEditorState({ open: true, template: null, readOnly: false })
  }
  function openEdit(tpl: DbWhatsAppTemplate) {
    setEditorState({ open: true, template: tpl, readOnly: false })
  }
  function openPreview(tpl: DbWhatsAppTemplate) {
    setEditorState({ open: true, template: tpl, readOnly: true })
  }
  function closeEditor() {
    setEditorState({ open: false, template: null, readOnly: false })
  }

  return (
    <div className="max-w-4xl space-y-5">
      {dialog}

      <Link to="/connections" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
        <CaretLeft size={12} /> Voltar para Conexões
      </Link>

      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-green-500/10 border border-green-500/30 flex items-center justify-center">
            <FileText size={20} weight="fill" className="text-green-500" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Templates de Mensagem</h1>
            <p className="text-sm text-muted-foreground">
              {isTemplateCountLoading ? '…' : templateCount}/{templateLimit} template{templateLimit !== 1 ? 's' : ''} · API oficial do WhatsApp (Meta)
            </p>
          </div>
        </div>
        {isAdmin && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={syncAll} disabled={syncing || metaInstances.length === 0}>
              {syncing ? <CircleNotch size={14} className="animate-spin" /> : <ArrowsClockwise size={14} />}
              Sincronizar com a Meta
            </Button>
            <Button
              onClick={openCreate}
              disabled={metaInstances.length === 0 || atTemplateLimit || isTemplateCountLoading}
              title={atTemplateLimit ? `Limite de ${templateLimit} template${templateLimit !== 1 ? 's' : ''} atingido` : undefined}
            >
              <Plus size={14} /> Novo template
            </Button>
          </div>
        )}
      </div>

      {metaInstances.length === 0 && (
        <div className="flex items-start gap-2 px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-400 text-sm">
          <WarningCircle size={16} className="flex-shrink-0 mt-0.5" />
          <span>
            Nenhuma conexão da API oficial do WhatsApp encontrada. Templates só podem ser criados pra uma
            instância <code className="text-xs">meta_official</code> -- conecte uma em{' '}
            <Link to="/connections" className="underline font-medium">Conexões</Link> primeiro.
          </span>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Buscar por nome..."
          aria-label="Buscar template por nome"
          className="max-w-xs"
        />
        <CustomSelect
          value={statusFilter}
          onValueChange={v => setStatusFilter(v as 'all' | WhatsAppTemplateStatus)}
          options={[
            { value: 'all', label: 'Todos os status' },
            { value: 'draft', label: STATUS_CONFIG.draft.label },
            { value: 'pending', label: STATUS_CONFIG.pending.label },
            { value: 'approved', label: STATUS_CONFIG.approved.label },
            { value: 'rejected', label: STATUS_CONFIG.rejected.label },
            { value: 'paused', label: STATUS_CONFIG.paused.label },
            { value: 'disabled', label: STATUS_CONFIG.disabled.label },
          ]}
          size="sm"
          className="w-44"
        />
        {metaInstances.length > 1 && (
          <CustomSelect
            value={instanceFilter}
            onValueChange={setInstanceFilter}
            options={[
              { value: 'all', label: 'Todas as conexões' },
              ...metaInstances.map(i => ({
                value: i.id,
                label: i.display_name ?? i.display_phone_number ?? i.instance_name,
              })),
            ]}
            size="sm"
            className="w-52"
          />
        )}
        <CustomSelect
          value={typeFilter}
          onValueChange={v => setTypeFilter(v as 'all' | 'standard' | 'carousel')}
          options={[
            { value: 'all', label: 'Todos os tipos' },
            { value: 'standard', label: 'Padrão' },
            { value: 'carousel', label: 'Carrossel' },
          ]}
          size="sm"
          className="w-36"
        />
        {isFetching && !isLoading && (
          <CircleNotch size={14} className="animate-spin text-muted-foreground/50 self-center" />
        )}
      </div>

      <div className="bg-card border rounded-2xl overflow-hidden">
        {isLoading ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : filteredTemplates.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">Nenhum template encontrado</div>
        ) : (
          <div className="divide-y">
            {filteredTemplates.map(tpl => {
              const sc = STATUS_CONFIG[tpl.status]
              const cc = CATEGORY_CONFIG[tpl.category]
              // Dois namespaces de id diferentes no MESMO Set `pendingIds` --
              // exclusão é rastreada por tpl.id, sincronização por
              // tpl.instance_id (syncInstance opera na instância, não no
              // template individual, já que a Graph API não sincroniza um
              // template isolado). Achado de revisão (react-reviewer): usar
              // tpl.id aqui pro botão de sync nunca refletia o estado real.
              const isDeletePending = pendingIds.has(tpl.id)
              const isSyncPending = pendingIds.has(tpl.instance_id)
              // Pra status pending/disabled, openEdit(tpl) abre o editor em
              // modo "duplicar" -- TemplateEditorModal.persist() detecta
              // isDuplicate e chama action:'create', o MESMO INSERT que o
              // botão "+ Novo template" dispara. Precisa do mesmo guard de
              // limite (atTemplateLimit/isTemplateCountLoading) aplicado lá,
              // senão dá pra abrir o editor, preencher tudo, e só descobrir
              // o limite quando o backend rejeitar (achado de revisão de
              // qualidade, 2026-09-21 -- segundo caminho pro mesmo bug do
              // commit a620954). Editar um draft/rejected in-place é um
              // UPDATE e não conta pro limite, então não entra nesse guard.
              // Task 8 (2026-09-23): aprovado/pausado ganharam edição REAL na
              // Meta (action:'edit', POST no template-id já existente) --
              // também não cria linha nova, então também não entra no guard
              // de limite. Só pending (ainda em análise, não dá pra editar na
              // Meta) e disabled continuam caindo em "duplicar".
              const isEditActionDuplicate = tpl.status !== 'draft' && tpl.status !== 'rejected'
                && tpl.status !== 'approved' && tpl.status !== 'paused'
              const isDuplicateBlocked = isEditActionDuplicate && (atTemplateLimit || isTemplateCountLoading)
              return (
                <div key={tpl.id} className="px-5 py-3 flex items-center gap-3 text-sm">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-semibold truncate">{tpl.name}</p>
                      <span className="text-[11px] text-muted-foreground uppercase">{tpl.language}</span>
                      <span className={cn('text-xs px-2 py-0.5 rounded-full font-medium', cc.bg, cc.text)}>{cc.label}</span>
                      <span className={cn('text-xs px-2 py-0.5 rounded-full font-medium', sc.bg, sc.text)}>{sc.label}</span>
                      {(templateUsage?.get(tpl.id)?.length ?? 0) > 0 && (
                        <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-blue-500/10 text-blue-600 dark:text-blue-400">
                          {templateUsage!.get(tpl.id)!.length} campanha{templateUsage!.get(tpl.id)!.length !== 1 ? 's' : ''}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Criado em {new Date(tpl.created_at).toLocaleDateString('pt-BR')}
                      {tpl.synced_at && ` · sincronizado em ${new Date(tpl.synced_at).toLocaleDateString('pt-BR')}`}
                      {instanceLabelById.get(tpl.instance_id) && (
                        <> · {instanceLabelById.get(tpl.instance_id)}</>
                      )}
                    </p>
                    {/* Bloco destacado (Task 6, 2026-09-23): a Meta nao expoe
                        endpoint de apelacao -- contestar so existe pela UI do
                        WhatsApp Manager (Request Review -> justificar ->
                        24-48h). Por isso aqui e so orientacao honesta + link,
                        nunca um botao que finge contestar automaticamente.
                        Condicao e so `status === 'rejected'` (sem exigir
                        rejection_reason) porque o texto interno ja trata a
                        ausencia dele com o operador ternario abaixo. */}
                    {tpl.status === 'rejected' && (
                      <div className="mt-1.5 rounded-lg border border-red-300/70 bg-red-50 dark:bg-red-950/30 dark:border-red-900/50 px-3 py-2">
                        <p className="text-[11px] text-red-700 dark:text-red-400">
                          <strong>Rejeitado pela Meta{tpl.rejection_reason ? `: ${tpl.rejection_reason}` : ''}.</strong>{' '}
                          Você pode corrigir o texto e reenviar aqui mesmo (botão de editar), ou contestar a decisão —
                          a contestação só existe no WhatsApp Manager da Meta, não temos como abrir no seu lugar.
                        </p>
                        <a
                          href="https://business.facebook.com/wa/manage/message-templates/"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] font-medium text-red-700 dark:text-red-400 underline mt-1 inline-block"
                        >
                          Abrir o WhatsApp Manager para contestar →
                        </a>
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <Button size="sm" variant="ghost" onClick={() => openPreview(tpl)} title="Visualizar" aria-label={`Visualizar template ${tpl.name}`}>
                      <Eye size={12} />
                    </Button>
                    {isAdmin && (
                      <>
                        {tpl.meta_template_id && (
                          <Button
                            size="sm" variant="ghost" disabled={isSyncPending}
                            onClick={() => syncInstance(tpl.instance_id)}
                            title="Ressincronizar status com a Meta (atualiza todos os templates dessa conexão)"
                            aria-label={`Ressincronizar templates da conexão de ${tpl.name}`}
                          >
                            {isSyncPending ? <CircleNotch size={12} className="animate-spin" /> : <ArrowsClockwise size={12} />}
                          </Button>
                        )}
                        <Button
                          size="sm" variant="ghost" onClick={() => openEdit(tpl)}
                          disabled={isDuplicateBlocked}
                          title={
                            isDuplicateBlocked
                              ? `Limite de ${templateLimit} template${templateLimit !== 1 ? 's' : ''} atingido`
                              : isEditActionDuplicate ? 'Duplicar como novo rascunho' : 'Editar e reenviar'
                          }
                          aria-label={isEditActionDuplicate ? `Duplicar template ${tpl.name}` : `Editar template ${tpl.name}`}
                        >
                          {isEditActionDuplicate ? <CopySimple size={12} /> : <PencilSimple size={12} />}
                        </Button>
                        <Button
                          size="sm" variant="outline" disabled={isDeletePending}
                          onClick={() => confirm({
                            title: 'Excluir template?',
                            description: (() => {
                              const usedBy = templateUsage?.get(tpl.id) ?? []
                              const base = tpl.meta_template_id
                                ? `"${tpl.name}" será removido da Meta e do DizPara.`
                                : `"${tpl.name}" (rascunho, nunca submetido) será removido.`
                              if (usedBy.length === 0) return `${base} Nenhuma campanha usa este template.`
                              const nomes = usedBy.slice(0, 3).map(c => `"${c.name}"`).join(', ')
                              const resto = usedBy.length > 3 ? ` e mais ${usedBy.length - 3}` : ''
                              return `${base} Usado hoje em ${usedBy.length} campanha${usedBy.length !== 1 ? 's' : ''} (${nomes}${resto}) — elas voltam a enviar texto livre, que só é entregue dentro de 24h da última resposta do lead.`
                            })(),
                            confirmLabel: 'Excluir',
                            variant: 'destructive',
                            onConfirm: () => deleteTemplate(tpl),
                          })}
                          title="Excluir template"
                          aria-label={`Excluir template ${tpl.name}`}
                        >
                          <Trash size={12} />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
        <PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />
      </div>

      <TemplateEditorModal
        open={editorState.open}
        onClose={closeEditor}
        onSaved={() => { invalidate(); closeEditor() }}
        instances={metaInstances}
        prices={prices}
        template={editorState.template}
        readOnly={editorState.readOnly}
      />
    </div>
  )
}
