import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { crypto } from 'https://deno.land/std@0.168.0/crypto/mod.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

// Limites de segurança para campos submetidos via formulário público
const MAX_FIELD_VALUE_LENGTH = 1000   // chars por campo
const MAX_FIELDS_COUNT       = 30     // máximo de campos por submissão
const MAX_SLUG_LENGTH        = 80

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

// Slug válido: apenas letras, números e hífens (sem traversal/injection)
function isValidSlug(slug: string): boolean {
  return /^[a-z0-9-]{1,80}$/.test(slug)
}

// Sanitiza valor: trunca e remove caracteres de controle
function sanitize(value: string): string {
  return value
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '') // remove control chars
    .slice(0, MAX_FIELD_VALUE_LENGTH)
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  // ── Parse e validação do body ──────────────────────────────────────────────
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ error: 'JSON inválido' }, 400)
  }

  if (!body || typeof body !== 'object') return json({ error: 'Payload inválido' }, 400)

  const { slug, fields } = body as Record<string, unknown>

  if (typeof slug !== 'string' || !slug) return json({ error: 'slug inválido' }, 400)
  if (!isValidSlug(slug)) return json({ error: 'Slug contém caracteres inválidos' }, 400)
  if (slug.length > MAX_SLUG_LENGTH) return json({ error: 'Slug muito longo' }, 400)

  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return json({ error: 'fields deve ser um objeto' }, 400)
  }

  const fieldsObj = fields as Record<string, unknown>

  // Limite de campos para evitar DoS com payloads gigantes
  if (Object.keys(fieldsObj).length > MAX_FIELDS_COUNT) {
    return json({ error: 'Número de campos excede o limite permitido' }, 400)
  }

  // Validar e sanitizar cada campo — valores devem ser strings
  const sanitizedFields: Record<string, string> = {}
  for (const [key, value] of Object.entries(fieldsObj)) {
    if (typeof value !== 'string') return json({ error: `Campo "${key}" deve ser uma string` }, 400)
    // Chave do campo: somente letras, números, underscores e hífens
    if (!/^[a-zA-Z0-9_-]{1,50}$/.test(key)) {
      return json({ error: `Chave de campo inválida: "${key}"` }, 400)
    }
    sanitizedFields[key] = sanitize(value)
  }

  const name = sanitizedFields.name?.trim()
  if (!name) return json({ error: 'Nome é obrigatório' }, 400)
  if (name.length < 2) return json({ error: 'Nome muito curto' }, 400)

  // Validação básica de email se fornecido
  const email = sanitizedFields.email?.trim() || null
  if (email && !/^[^\s@]{1,200}@[^\s@]{1,200}\.[^\s@]{1,50}$/.test(email)) {
    return json({ error: 'E-mail inválido' }, 400)
  }

  // ── Inicializar Supabase com service_role (necessário para bypass RLS) ──────
  const sb = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── Buscar formulário pelo slug ────────────────────────────────────────────
  const { data: form, error: formErr } = await sb
    .from('capture_forms')
    .select('id, org_id, active, confirmation_message, redirect_url, fields')
    .eq('slug', slug)
    .single()

  if (formErr || !form) return json({ error: 'Formulário não encontrado' }, 404)
  if (!form.active) return json({ error: 'Formulário inativo' }, 403)

  // ── Validar campos obrigatórios conforme configuração do formulário ────────
  if (Array.isArray(form.fields)) {
    for (const fieldDef of form.fields) {
      if (fieldDef.required && !sanitizedFields[fieldDef.key]?.trim()) {
        return json({ error: `${fieldDef.label ?? fieldDef.key} é obrigatório` }, 400)
      }
    }
  }

  const phone = sanitizedFields.phone?.trim() || null
  const message = sanitizedFields.message?.trim() || null

  // ── Dedup: mesma origem + identificador estável na mesma org ─────────────
  // email e phone são identificadores únicos confiáveis.
  // Quando nenhum dos dois está presente, usar um UUID aleatório evita que
  // dois envios com o mesmo nome (ex: "João") colidam e um seja descartado.
  const dedupKey = email ?? phone ?? crypto.randomUUID()
  const sourceId = `form_${form.id}_${dedupKey}`

  const { data: existing } = await sb
    .from('leads')
    .select('id')
    .eq('org_id', form.org_id)
    .eq('source_id', sourceId)
    .maybeSingle()

  let createdLeadId: string | null = null

  if (!existing) {
    const custom_fields: Record<string, string> = {}

    // Gravar todos os campos extras (não mapeados como nome/email/telefone)
    const standardKeys = new Set(['name', 'email', 'phone'])
    for (const [key, value] of Object.entries(sanitizedFields)) {
      if (!standardKeys.has(key) && value.trim()) {
        custom_fields[key] = value.trim()
      }
    }
    if (message) custom_fields['mensagem_formulario'] = message

    const { data: insertedLead, error: leadErr } = await sb.from('leads').insert({
      org_id: form.org_id,
      name,
      email,
      phone,
      source: 'form',
      source_id: sourceId,
      tags: [],
      status: 'novo',
      custom_fields,
    }).select('id').single()

    if (leadErr) {
      console.error('[submit-capture-form] Erro ao criar lead:', leadErr.message)
    } else {
      createdLeadId = insertedLead?.id ?? null
    }
  } else {
    createdLeadId = existing.id
  }

  // Dispara eventos de automação (fire-and-forget) para lead_created e form_submitted
  if (createdLeadId) {
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
    const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const triggerBase = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SERVICE_KEY}` },
    }
    const triggerUrl = `${SUPABASE_URL}/functions/v1/trigger-processor`

    if (!existing) {
      // lead_created só dispara em novos leads
      fetch(triggerUrl, {
        ...triggerBase,
        body: JSON.stringify({ event: 'lead_created', lead_id: createdLeadId, org_id: form.org_id }),
      }).catch(e => console.error('trigger lead_created failed:', e))
    }

    // form_submitted dispara sempre (novo ou revisita), útil para remarketing
    fetch(triggerUrl, {
      ...triggerBase,
      body: JSON.stringify({ event: 'form_submitted', lead_id: createdLeadId, org_id: form.org_id, form_id: form.id }),
    }).catch(e => console.error('trigger form_submitted failed:', e))
  }

  // ── Incrementar contador de envios atomicamente ────────────────────────────
  await sb.rpc('increment_form_submit', { p_form_id: form.id })

  return json({
    ok: true,
    confirmation_message: form.confirmation_message,
    redirect_url: form.redirect_url ?? null,
  })
})
