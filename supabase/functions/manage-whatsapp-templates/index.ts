// supabase/functions/manage-whatsapp-templates/index.ts
//
// CRUD de templates da API oficial do WhatsApp (Bloco C) -- mirror do
// padrão de auth de manage-whatsapp-instance/index.ts (JWT de usuário
// comum, owner/admin da org, permissão can_access_connections).
//
// 5 ações, todas via POST com {action, ...}:
//   create  -- INSERT local, status='draft', sem chamar a Meta
//   submit  -- POST /{waba_id}/message_templates, marca 'pending'
//   edit    -- POST /{meta_template_id} num template JÁ aprovado/pausado/
//              rejeitado -- substitui components, Meta reavalia sozinha
//   sync    -- GET /{waba_id}/message_templates (paginado), atualiza status
//   delete  -- DELETE por nome na Meta (se já submetido) + DELETE local
//
// Sem UI ainda (Bloco F) -- chamado diretamente hoje, mesma filosofia do
// webhook do Bloco A (infraestrutura pronta, consumidor depois).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { hasPermission } from '../_shared/permissions.ts'
import { logError } from '../_shared/log-error.ts'
import { metaGraphPost, metaGraphGet, metaGraphDelete } from '../_shared/whatsapp/meta.ts'
import { parseTemplateComponents } from '../_shared/whatsapp/template-parse.ts'
import { buildTemplateComponents } from '../_shared/whatsapp/template-build.ts'
import { validateTemplateForSubmit, validateCategoryLockedOnApproved } from '../_shared/whatsapp/template-validate.ts'
import { resolveTemplateMedia, type TemplateMediaAssets } from '../_shared/whatsapp/template-media-resolve.ts'

const META_APP_ID = Deno.env.get('META_APP_ID') ?? ''

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

type Action = 'create' | 'submit' | 'sync' | 'delete' | 'edit' | 'request_appeal'
type TemplateCategory = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION'
type ParameterFormat = 'POSITIONAL' | 'NAMED'

interface RequestBody {
  action: Action
  instance_id?: string
  template_id?: string
  name?: string
  language?: string
  category?: TemplateCategory
  parameter_format?: ParameterFormat
  components?: unknown[]
  variable_map?: string[]
  media_assets?: TemplateMediaAssets // Fase 3 (Bloco 4a): paths no bucket whatsapp-template-media
}

// Meta exige nome em minúsculo, sem espaço, só letras/números/underscore.
const TEMPLATE_NAME_PATTERN = /^[a-z][a-z0-9_]{0,511}$/
const VALID_CATEGORIES: TemplateCategory[] = ['MARKETING', 'UTILITY', 'AUTHENTICATION']

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return jsonResponse({ error: 'Não autenticado' }, 401)

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const anonClient = createClient(SUPABASE_URL, ANON_KEY)
  const { data: { user }, error: authErr } = await anonClient.auth.getUser(jwt)
  if (authErr || !user) return jsonResponse({ error: 'Token inválido' }, 401)

  const { data: profile } = await supabase.from('profiles').select('org_id, role, permissions').eq('id', user.id).single()
  if (!profile) return jsonResponse({ error: 'Perfil não encontrado' }, 404)
  if (!['owner', 'admin'].includes(profile.role)) {
    return jsonResponse({ error: 'Apenas administradores podem gerenciar templates' }, 403)
  }
  if (!hasPermission(profile, 'can_access_connections')) {
    return jsonResponse({ error: 'Você não tem permissão para gerenciar conexões' }, 403)
  }

  const subGuard = await requireActiveSubscription(supabase, profile.org_id)
  if (subGuard) return subGuard

  let body: RequestBody
  try {
    body = await req.json() as RequestBody
  } catch {
    return jsonResponse({ error: 'JSON inválido' }, 400)
  }

  try {
    switch (body.action) {
      case 'create':
        return await handleCreate(supabase, profile.org_id, body)
      case 'submit':
        return await handleSubmit(supabase, profile.org_id, body)
      case 'sync':
        return await handleSync(supabase, profile.org_id, body)
      case 'delete':
        return await handleDelete(supabase, profile.org_id, body)
      case 'edit':
        return await handleEdit(supabase, profile.org_id, body)
      case 'request_appeal':
        return await handleRequestAppeal(supabase, profile.org_id, body)
      default:
        return jsonResponse({ error: '"action" inválida' }, 400)
    }
  } catch (err) {
    await logError(supabase, { functionName: 'manage-whatsapp-templates', error: err, orgId: profile.org_id })
    console.error('[manage-whatsapp-templates] erro inesperado:', err instanceof Error ? err.message : String(err))
    return jsonResponse({ error: 'Erro interno' }, 500)
  }
})

// deno-lint-ignore no-explicit-any
async function getInstanceForOrg(supabase: any, orgId: string, instanceId: string) {
  const { data } = await supabase
    .from('whatsapp_instances')
    .select('id, org_id, waba_id')
    .eq('id', instanceId).eq('org_id', orgId).eq('provider', 'meta_official')
    .maybeSingle()
  return data
}

// Achado LOW (revisão da Task 7, Bloco C, 2026-09-20): nenhuma das 4 ações
// originais tinha rate limit -- ficou dormente enquanto não existia UI (Bloco
// F). Reusa a mesma RPC/tabela já usada pelos webhooks (check_webhook_rate_limit,
// migration 081/347), com bucket próprio ('template_action') pra não competir
// com o orçamento de mensagens reais. Fail-open em erro da própria RPC, mesma
// decisão já usada em account-update.ts/template-status-update.ts -- uma
// falha transitória no rate limiter não deve bloquear uma ação legítima do
// usuário no estúdio de templates.
// deno-lint-ignore no-explicit-any
async function checkTemplateActionRateLimit(supabase: any, instanceId: string): Promise<Response | null> {
  const { data: rateOk, error } = await supabase.rpc('check_webhook_rate_limit', {
    p_instance_id: instanceId, p_kind: 'template_action', p_limit: 20, p_window_seconds: 60,
  })
  if (error) {
    console.error('[manage-whatsapp-templates] check_webhook_rate_limit falhou:', error.message)
    return null
  }
  if (rateOk === false) {
    return jsonResponse({ error: 'Muitas ações em pouco tempo nesta conexão -- aguarde um momento e tente de novo' }, 429)
  }
  return null
}

// deno-lint-ignore no-explicit-any
async function handleCreate(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { instance_id, name, language, category, parameter_format, components, variable_map, media_assets } = body
  if (!instance_id || !name || !language || !category || !components || !variable_map) {
    return jsonResponse({ error: 'Campos obrigatórios: instance_id, name, language, category, components, variable_map' }, 400)
  }
  if (!Array.isArray(components)) {
    return jsonResponse({ error: '"components" precisa ser um array' }, 400)
  }
  if (!TEMPLATE_NAME_PATTERN.test(name)) {
    return jsonResponse({ error: 'Nome do template deve ser minúsculo, começar com letra, e só ter letras/números/underscore' }, 400)
  }
  if (!VALID_CATEGORIES.includes(category)) {
    return jsonResponse({ error: `Categoria inválida -- use uma de: ${VALID_CATEGORIES.join(', ')}` }, 400)
  }
  const instance = await getInstanceForOrg(supabase, orgId, instance_id)
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)

  const rateLimited = await checkTemplateActionRateLimit(supabase, instance.id)
  if (rateLimited) return rateLimited

  const { data, error } = await supabase.from('whatsapp_templates').insert({
    org_id: orgId, instance_id, name, language, category,
    parameter_format: parameter_format ?? 'POSITIONAL',
    components, variable_map, status: 'draft',
    media_assets: media_assets ?? {},
  }).select('id').single()

  if (error) {
    // Índice único (instance_id, name, language) -- nome+idioma já existe pra essa instância.
    if (error.code === '23505') return jsonResponse({ error: 'Já existe um template com esse nome e idioma nessa instância' }, 409)
    console.error('[manage-whatsapp-templates] falha ao criar draft:', error.message)
    return jsonResponse({ error: 'Falha ao criar template' }, 500)
  }
  return jsonResponse({ id: data.id, status: 'draft' })
}

// deno-lint-ignore no-explicit-any
async function handleSubmit(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { template_id } = body
  if (!template_id) return jsonResponse({ error: 'template_id é obrigatório' }, 400)

  const { data: tpl } = await supabase.from('whatsapp_templates')
    .select('id, instance_id, name, language, category, components, status, parameter_format, media_assets')
    .eq('id', template_id).eq('org_id', orgId).maybeSingle()
  if (!tpl) return jsonResponse({ error: 'Template não encontrado' }, 404)
  if (!['draft', 'rejected'].includes(tpl.status)) {
    return jsonResponse({ error: `Template com status "${tpl.status}" não pode ser submetido de novo` }, 409)
  }

  const { data: instance } = await supabase.from('whatsapp_instances')
    .select('id, waba_id').eq('id', tpl.instance_id).eq('org_id', orgId).maybeSingle()
  if (!instance?.waba_id) return jsonResponse({ error: 'Instância sem WABA configurada' }, 409)

  const rateLimited = await checkTemplateActionRateLimit(supabase, instance.id)
  if (rateLimited) return rateLimited

  const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: instance.id })
  if (tokenErr || !accessToken) return jsonResponse({ error: 'Token da Meta indisponível para essa instância' }, 502)

  // Fase 3 (Bloco 4a): revalida a forma de `components` via o módulo puro
  // do Bloco 2a ANTES de submeter -- hoje `components` era tratado como blob
  // opaco, sem nenhum limite checado (a Meta é quem rejeitava, com 502 cru).
  // resolveTemplateMedia gera um header_handle FRESCO se o template tiver
  // header de mídia sem exampleHandle ainda (nunca reaproveita handle antigo).
  let parsed = parseTemplateComponents(tpl.components as unknown[])
  try {
    parsed = await resolveTemplateMedia(supabase, parsed, (tpl.media_assets ?? {}) as TemplateMediaAssets, accessToken as string, META_APP_ID)
  } catch (err) {
    return jsonResponse({ error: 'Falha ao processar mídia do template', detail: err instanceof Error ? err.message : String(err) }, 502)
  }
  const issues = validateTemplateForSubmit(parsed, { category: tpl.category })
  if (issues.length > 0) {
    return jsonResponse({ error: 'Template inválido para submissão', issues }, 400)
  }
  const resolvedComponents = buildTemplateComponents(parsed)

  // Grava o header_handle recém-gerado de volta no banco ANTES de submeter --
  // se a chamada pra Meta falhar por outro motivo, o handle já resolvido não
  // se perde (evita gerar um handle novo desnecessariamente numa retentativa).
  await supabase.from('whatsapp_templates').update({ components: resolvedComponents }).eq('id', tpl.id)

  // Achado real de teste ao vivo (2026-09-20): a Meta INTERPRETA
  // '{{nome}}' como POSICIONAL por padrão se `parameter_format` não vier
  // explícito no corpo da submissão -- template com placeholder nomeado
  // sem essa flag é rejeitado com INVALID_FORMAT. Só inclui o campo
  // quando NAMED, pra não mudar o comportamento de templates POSITIONAL
  // já testados/aceitos sem ele.
  const submitBody: Record<string, unknown> = {
    name: tpl.name, language: tpl.language, category: tpl.category, components: resolvedComponents,
  }
  if (tpl.parameter_format === 'NAMED') submitBody.parameter_format = 'NAMED'

  const result = await metaGraphPost(`/${encodeURIComponent(instance.waba_id)}/message_templates`, accessToken as string, submitBody)

  if (!result.ok) {
    console.error('[manage-whatsapp-templates] Meta rejeitou submissão:', result.status, result.rawBody)
    return jsonResponse({ error: 'A Meta rejeitou a submissão do template', detail: result.rawBody }, 502)
  }

  let metaTemplateId: string | null = null
  try {
    metaTemplateId = (JSON.parse(result.rawBody) as { id?: string }).id ?? null
  } catch { /* rawBody não era JSON válido -- segue sem meta_template_id, sync corrige depois */ }

  const { error: updateErr } = await supabase.from('whatsapp_templates')
    .update({ status: 'pending', meta_template_id: metaTemplateId, synced_at: new Date().toISOString() })
    .eq('id', template_id)
  if (updateErr) console.error('[manage-whatsapp-templates] falha ao gravar status pending:', updateErr.message)

  return jsonResponse({ id: template_id, status: 'pending', meta_template_id: metaTemplateId })
}

// Edicao de template JA submetido a Meta. Diferente de `submit` (que CRIA um
// template novo na WABA), aqui o POST vai no proprio template-id e a Meta
// REAVALIA automaticamente -- doc oficial: "After you edit an approved or
// paused template, the API automatically re-approves the template unless it
// fails template review". Limite da Meta: 1 edicao/24h e 10/30 dias para
// APPROVED (REJECTED/PAUSED nao tem esse teto). Nome e idioma NAO podem
// mudar num template ja submetido -- por isso nao entram no payload.
// deno-lint-ignore no-explicit-any
async function handleEdit(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { template_id, components, variable_map, category, media_assets } = body
  if (!template_id) return jsonResponse({ error: 'template_id é obrigatório' }, 400)
  if (!Array.isArray(components) || components.length === 0) {
    return jsonResponse({ error: 'components é obrigatório' }, 400)
  }

  const { data: tpl } = await supabase.from('whatsapp_templates')
    .select('id, instance_id, meta_template_id, status, category, media_assets')
    .eq('id', template_id).eq('org_id', orgId).maybeSingle()
  if (!tpl) return jsonResponse({ error: 'Template não encontrado' }, 404)
  if (!tpl.meta_template_id) {
    return jsonResponse({ error: 'Template ainda não foi submetido à Meta — use "submit"' }, 409)
  }
  if (!['approved', 'paused', 'rejected'].includes(tpl.status)) {
    return jsonResponse({ error: `Template com status "${tpl.status}" não pode ser editado na Meta` }, 409)
  }

  const { data: instance } = await supabase.from('whatsapp_instances')
    .select('id').eq('id', tpl.instance_id).eq('org_id', orgId).maybeSingle()
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)

  const rateLimited = await checkTemplateActionRateLimit(supabase, instance.id)
  if (rateLimited) return rateLimited

  const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: instance.id })
  if (tokenErr || !accessToken) return jsonResponse({ error: 'Token da Meta indisponível para essa instância' }, 502)

  if (category && !VALID_CATEGORIES.includes(category)) {
    return jsonResponse({ error: `Categoria inválida -- use uma de: ${VALID_CATEGORIES.join(', ')}` }, 400)
  }

  // Bug real confirmado (mapeamento pré-plano): nada travava categoria em
  // template já aprovado -- deixava trocar livremente. A Meta não permite
  // reclassificar um template aprovado por edição.
  if (category && category !== tpl.category) {
    const lockIssues = validateCategoryLockedOnApproved(tpl.category, category, tpl.status)
    if (lockIssues.length > 0) {
      return jsonResponse({ error: 'Categoria não pode ser alterada em um template aprovado', issues: lockIssues }, 409)
    }
  }

  // Fase 3 (Bloco 4a): mesma revalidação + resolução de mídia do handleSubmit
  // (Task 3) -- fecha o gap de `components` ser tratado como blob opaco
  // também na edição.
  let parsed = parseTemplateComponents(components as unknown[])
  try {
    parsed = await resolveTemplateMedia(supabase, parsed, (media_assets ?? tpl.media_assets ?? {}) as TemplateMediaAssets, accessToken as string, META_APP_ID)
  } catch (err) {
    return jsonResponse({ error: 'Falha ao processar mídia do template', detail: err instanceof Error ? err.message : String(err) }, 502)
  }
  const issues = validateTemplateForSubmit(parsed, { category: category ?? tpl.category })
  if (issues.length > 0) {
    return jsonResponse({ error: 'Template inválido para edição', issues }, 400)
  }
  const resolvedComponents = buildTemplateComponents(parsed)

  const editBody: Record<string, unknown> = { components: resolvedComponents }
  if (category && category !== tpl.category) editBody.category = category

  const result = await metaGraphPost(`/${encodeURIComponent(tpl.meta_template_id)}`, accessToken as string, editBody)
  if (!result.ok) {
    console.error('[manage-whatsapp-templates] Meta rejeitou edição:', result.status, result.rawBody)
    return jsonResponse({ error: 'A Meta rejeitou a edição do template', detail: result.rawBody }, 502)
  }

  // Volta pra 'pending' localmente: a reavaliacao da Meta e assincrona e o
  // resultado real chega pelo webhook message_template_status_update (ou pelo
  // botao de sincronizar). Nao assumir 'approved' aqui -- a edicao PODE ser
  // reprovada. Mesma cautela vale pra `category`: achado real de revisao
  // (MEDIUM) -- a Meta pode nao aplicar a categoria pedida exatamente como
  // enviada (reclassificacao automatica), entao gravar o valor otimisticamente
  // deixaria o banco mentindo ate o proximo sync/webhook. `category` fica de
  // fora do UPDATE aqui -- o sync/webhook e que estabelece o valor real.
  const updatePayload: Record<string, unknown> = {
    status: 'pending', components: resolvedComponents, synced_at: new Date().toISOString(), rejection_reason: null,
    last_edited_at: new Date().toISOString(),
  }
  if (Array.isArray(variable_map)) updatePayload.variable_map = variable_map
  // Achado real (2026-09-29): media_assets era usado só pra resolver o
  // header_handle da submissão à Meta (linha ~321) mas nunca era persistido
  // aqui -- toda edição de template aprovado com upload de mídia nova
  // deixava media_assets desatualizado no banco pra sempre, quebrando
  // resolveSendTimeMedia (template-send-media.ts) no próximo envio real,
  // mesmo com o template aprovado e a Meta já tendo aceitado a mídia.
  if (media_assets && typeof media_assets === 'object') updatePayload.media_assets = media_assets

  const { error: updateErr } = await supabase.from('whatsapp_templates')
    .update(updatePayload).eq('id', template_id).eq('org_id', orgId)
  if (updateErr) {
    // Sucesso na Meta com falha ao gravar localmente NAO pode virar um
    // `console.error` engolido -- o estado local ficaria mentindo sobre o
    // status real (mesma classe do achado HIGH ja corrigido antes em
    // reconcile_meta_webhook, que reportava ok:true com o UPDATE falhando).
    console.error('[manage-whatsapp-templates] falha ao gravar edição local:', updateErr.message)
    return jsonResponse({ error: 'Edição aceita pela Meta, mas falhou ao gravar no banco', detail: updateErr.message }, 500)
  }

  return jsonResponse({ id: template_id, status: 'pending' })
}

const META_STATUS_MAP: Record<string, string> = {
  APPROVED: 'approved', REJECTED: 'rejected', PENDING: 'pending', PAUSED: 'paused', DISABLED: 'disabled',
}

interface RemoteTemplate {
  id: string
  name: string
  language: string
  status: string
  category: string
  rejected_reason?: string
  components?: unknown[]
  parameter_format?: string
}

// Fase 3 (Bloco 4a): fonte do limite de templates por plano. Achado ao vivo
// em 2026-09-30 (Task 4 do plano de Business sob medida): o comentário
// original aqui dizia "não existe trigger de banco pra isso" -- incorreto,
// existe sim (enforce_whatsapp_templates_limit, migration 524, confirmado
// vivo via pg_get_functiondef) -- esta função é só uma checagem AUXILIAR,
// em memória, dentro de handleSync(), pra não gastar chamadas à Graph API
// da Meta importando além do limite (o trigger de banco é quem bloqueia
// de verdade a criação/import de fato). Migration 536: passa a resolver
// via get_org_resource_limit() (RPC), que já cobre limite customizado por
// org (plano Business), em vez da constante fixa TEMPLATE_LIMITS[plano].
// deno-lint-ignore no-explicit-any
async function getOrgTemplateLimit(supabase: any, orgId: string): Promise<number> {
  const { data, error } = await supabase.rpc('get_org_resource_limit', { p_org_id: orgId, p_resource: 'whatsapp_templates' })
  if (error || data == null) return 0
  return data as number
}

// deno-lint-ignore no-explicit-any
async function handleSync(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { instance_id } = body
  if (!instance_id) return jsonResponse({ error: 'instance_id é obrigatório' }, 400)

  const instance = await getInstanceForOrg(supabase, orgId, instance_id)
  if (!instance?.waba_id) return jsonResponse({ error: 'Instância sem WABA configurada' }, 409)

  const rateLimited = await checkTemplateActionRateLimit(supabase, instance.id)
  if (rateLimited) return rateLimited

  const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: instance.id })
  if (tokenErr || !accessToken) return jsonResponse({ error: 'Token da Meta indisponível para essa instância' }, 502)

  // Fase 3 (Bloco 4a): limite do PLANO -- templates importados contam
  // junto com os criados no DizPara (decisão do plano macro, confirmada
  // com o usuário: "por plano, não por conta"). Busca a contagem e o
  // limite uma vez, decrementa em memória a cada import bem-sucedido.
  const templateLimit = await getOrgTemplateLimit(supabase, orgId)
  const { count: currentCount } = await supabase.from('whatsapp_templates').select('id', { count: 'exact', head: true }).eq('org_id', orgId)
  let remainingSlots = Math.max(0, templateLimit - (currentCount ?? 0))

  let updatedCount = 0
  let importedCount = 0
  let skippedByPlan = 0
  let after: string | null = null
  // Teto de páginas -- defesa contra loop infinito se a Graph API devolver
  // um cursor `after` que nunca termina (não deveria acontecer, mas nunca
  // confiar em paginação de terceiro sem um limite duro).
  // Achado real de teste ao vivo (2026-09-20): sem `fields=` explícito, a
  // Graph API devolve um conjunto default que NÃO inclui `rejected_reason`
  // -- um template rejeitado sincronizava com status='rejected' mas
  // rejection_reason sempre nulo, escondendo o motivo real da rejeição.
  const FIELDS = 'id,name,language,status,category,rejected_reason,components,parameter_format'
  for (let page = 0; page < 20; page++) {
    const query = after ? `?fields=${FIELDS}&limit=100&after=${encodeURIComponent(after)}` : `?fields=${FIELDS}&limit=100`
    const result = await metaGraphGet(`/${encodeURIComponent(instance.waba_id)}/message_templates${query}`, accessToken as string)
    if (!result.ok) {
      console.error('[manage-whatsapp-templates] falha ao sincronizar (Meta):', result.status, result.rawBody)
      return jsonResponse({ error: 'Falha ao sincronizar com a Meta', detail: result.rawBody, updated_count: updatedCount, imported_count: importedCount }, 502)
    }

    let parsedPage: { data?: RemoteTemplate[]; paging?: { cursors?: { after?: string } } }
    try {
      parsedPage = JSON.parse(result.rawBody)
    } catch {
      return jsonResponse({ error: 'Resposta inesperada da Meta (JSON inválido)', updated_count: updatedCount, imported_count: importedCount }, 502)
    }

    for (const remote of parsedPage.data ?? []) {
      const mappedStatus = META_STATUS_MAP[remote.status] ?? null
      if (!mappedStatus) continue

      // .eq('org_id', orgId) redundante por defesa em profundidade (mesma
      // nota já documentada na versão anterior desta função): client é
      // service_role, bypassa RLS.
      const { data: existing } = await supabase.from('whatsapp_templates')
        .select('id, status')
        .eq('org_id', orgId).eq('instance_id', instance_id)
        .or(`meta_template_id.eq.${remote.id},and(name.eq.${remote.name},language.eq.${remote.language})`)
        .maybeSingle()

      if (existing) {
        // Nunca sobrescreve um draft local com o que veio da Meta -- só
        // templates que já foram submetidos (têm contraparte remota real
        // por nome+idioma, mesmo que ainda não tenham meta_template_id
        // salvo localmente) são atualizados.
        if (existing.status === 'draft') continue
        const { error: upsertErr } = await supabase.from('whatsapp_templates')
          .update({
            status: mappedStatus, category: remote.category, rejection_reason: remote.rejected_reason ?? null,
            meta_template_id: remote.id, synced_at: new Date().toISOString(),
          })
          .eq('id', existing.id)
        if (upsertErr) console.error(`[manage-whatsapp-templates] falha ao atualizar template ${remote.name}/${remote.language}:`, upsertErr.message)
        else updatedCount++
        continue
      }

      if (remainingSlots <= 0) { skippedByPlan++; continue }

      const { error: insertErr } = await supabase.from('whatsapp_templates').insert({
        org_id: orgId, instance_id, meta_template_id: remote.id, name: remote.name, language: remote.language,
        category: remote.category, status: mappedStatus, rejection_reason: remote.rejected_reason ?? null,
        components: remote.components ?? [], variable_map: [],
        parameter_format: remote.parameter_format ?? 'POSITIONAL', source: 'imported', synced_at: new Date().toISOString(),
      })
      if (insertErr) console.error(`[manage-whatsapp-templates] falha ao importar template ${remote.name}/${remote.language}:`, insertErr.message)
      else { importedCount++; remainingSlots-- }
    }

    after = parsedPage.paging?.cursors?.after ?? null
    if (!after) break
  }

  return jsonResponse({ updated_count: updatedCount, imported_count: importedCount, skipped_by_plan: skippedByPlan })
}

// deno-lint-ignore no-explicit-any
async function handleDelete(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { template_id } = body
  if (!template_id) return jsonResponse({ error: 'template_id é obrigatório' }, 400)

  const { data: tpl } = await supabase.from('whatsapp_templates')
    .select('id, instance_id, name, meta_template_id').eq('id', template_id).eq('org_id', orgId).maybeSingle()
  if (!tpl) return jsonResponse({ error: 'Template não encontrado' }, 404)

  // Fase 3 (Bloco 4a): checagem real de referência ANTES de excluir.
  // Divergência confirmada por leitura do schema real (Task 6, Passo 2):
  // `triggers` e `flow_automations` NÃO têm nenhuma coluna de FK pra
  // whatsapp_templates -- grep em supabase/migrations por "template_id"/
  // "whatsapp_template" nas migrations 012_triggers.sql/217_flow_automations.sql
  // não achou nada, e trigger-processor/flow-processor não têm nenhum action
  // type que envie um template oficial. As ÚNICAS FKs reais pra
  // whatsapp_templates.id são `campaigns.whatsapp_template_id` e
  // `campaign_steps.whatsapp_template_id` (migration 525_campaign_template_
  // link.sql), e as duas já são ON DELETE SET NULL por design ("apagar um
  // template não deveria travar nem apagar em cascata uma campanha que já
  // foi enviada usando ele -- só desvincula o histórico"). Por isso o bloqueio
  // aqui é escopado só a uso ATIVO (campanha agendada/enviando, passo de
  // sequência pending/running) -- exclusão de um template referenciado só
  // por campanhas já concluídas/com erro continua permitida, igual ao aviso
  // cosmético que a UI já mostra (WhatsAppTemplates.tsx: sempre deixa
  // excluir, só avisa quantas campanhas usam).
  const { data: activeCampaignRefs } = await supabase.from('campaigns')
    .select('id, name').eq('org_id', orgId).eq('whatsapp_template_id', tpl.id).in('status', ['agendada', 'enviando'])
  const { data: activeStepRefs } = await supabase.from('campaign_steps')
    .select('id, campaign_id').eq('org_id', orgId).eq('whatsapp_template_id', tpl.id).in('status', ['pending', 'running'])
  const refs = [
    ...(activeCampaignRefs ?? []).map((c: { name: string }) => ({ type: 'campaign', name: c.name })),
    ...(activeStepRefs ?? []).map((s: { campaign_id: string }) => ({ type: 'campaign_step', name: s.campaign_id })),
  ]
  if (refs.length > 0) {
    return jsonResponse({ error: 'Template em uso ativo por campanha agendada/em andamento, não pode ser excluído', references: refs }, 409)
  }

  // Nunca submetido à Meta (draft puro) -- só apaga local, sem chamada de rede.
  if (!tpl.meta_template_id) {
    const { error: delErr } = await supabase.from('whatsapp_templates').delete().eq('id', template_id)
    if (delErr) return jsonResponse({ error: 'Falha ao excluir template' }, 500)
    return jsonResponse({ deleted: true })
  }

  const { data: instance } = await supabase.from('whatsapp_instances')
    .select('id, waba_id').eq('id', tpl.instance_id).eq('org_id', orgId).maybeSingle()
  if (!instance?.waba_id) return jsonResponse({ error: 'Instância sem WABA configurada' }, 409)

  const rateLimited = await checkTemplateActionRateLimit(supabase, instance.id)
  if (rateLimited) return rateLimited

  const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: instance.id })
  if (tokenErr || !accessToken) return jsonResponse({ error: 'Token da Meta indisponível para essa instância' }, 502)

  // A Graph API deleta por NOME, não por ID (metaGraphDelete, Task 2).
  const result = await metaGraphDelete(`/${encodeURIComponent(instance.waba_id)}/message_templates?name=${encodeURIComponent(tpl.name)}`, accessToken as string)
  if (!result.ok) {
    // Nunca apaga o registro local se a Meta falhar -- órfão na Meta com
    // nenhum registro local causaria conflito de nome numa recriação futura.
    console.error('[manage-whatsapp-templates] falha ao excluir na Meta:', result.status, result.rawBody)
    return jsonResponse({ error: 'A Meta não confirmou a exclusão -- tente de novo', detail: result.rawBody }, 502)
  }

  const { error: delErr } = await supabase.from('whatsapp_templates').delete().eq('id', template_id)
  if (delErr) {
    console.error('[manage-whatsapp-templates] excluído na Meta mas falhou localmente:', delErr.message)
    return jsonResponse({ error: 'Excluído na Meta, mas falhou ao remover localmente -- rode "sync" pra corrigir' }, 500)
  }
  return jsonResponse({ deleted: true })
}

// Fase 3 (Bloco 4a): ação nova -- registra que a org pediu contestação
// (appeal) de um template rejeitado direto no WhatsApp Manager da Meta. A
// Graph API não tem endpoint de appeal automatizável (confirmado no
// mapeamento pré-plano) -- isto só marca `appeal_requested_at` pra UI
// (Bloco 4b) mostrar "contestação em andamento" e não deixar o usuário
// achar que pediu duas vezes sem saber.
// deno-lint-ignore no-explicit-any
async function handleRequestAppeal(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { template_id } = body
  if (!template_id) return jsonResponse({ error: 'template_id é obrigatório' }, 400)
  const { data: tpl, error: fetchErr } = await supabase.from('whatsapp_templates')
    .select('id, status').eq('org_id', orgId).eq('id', template_id).single()
  if (fetchErr || !tpl) return jsonResponse({ error: 'Template não encontrado' }, 404)
  if (tpl.status !== 'rejected') {
    return jsonResponse({ error: 'Só é possível registrar contestação de um template rejeitado' }, 409)
  }
  const { error: updateErr } = await supabase.from('whatsapp_templates')
    .update({ appeal_requested_at: new Date().toISOString() }).eq('id', template_id)
  if (updateErr) return jsonResponse({ error: 'Falha ao registrar contestação', detail: updateErr.message }, 500)
  return jsonResponse({ ok: true })
}
