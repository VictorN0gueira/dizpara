import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

// Normaliza telefone brasileiro para o formato da Evolution API (só dígitos + DDI 55).
// Entrada: qualquer formato humano — "(81) 9 8445-1243", "+55 81 98445-1243", "81984451243"
// Saída:   "5581984451243" (DDI + DDD + número, sem separadores)
function normalizePhoneBR(raw: string): string | null {
  const digits = raw.replace(/\D/g, '')
  if (!digits) return null

  // Já começa com 55 e tem 12-13 dígitos → formato correto
  if (/^55\d{10,11}$/.test(digits)) return digits

  // Começa com 0055 → remover prefixo internacional
  if (digits.startsWith('0055') && digits.length >= 14) return digits.slice(2)

  // Começa com 0 (discagem nacional antiga) → remover 0, adicionar 55
  if (digits.startsWith('0') && digits.length >= 11) return '55' + digits.slice(1)

  // DDD + número (10-11 dígitos sem DDI) → adicionar 55
  if (/^\d{10,11}$/.test(digits)) return '55' + digits

  // Número inválido ou muito curto — retornar como veio (só dígitos)
  return digits.length >= 8 ? digits : null
}

// Limites de segurança para campos submetidos via formulário público
//
// Fase 29.2: MAX_FIELD_VALUE_LENGTH era aplicado a TODO campo antes mesmo do
// formulário ser carregado do banco — truncava em silêncio texto legítimo de
// campos 'text'/'textarea' configurados com max_length maior (Forms.tsx
// permite até 5000/20000). O teto "cego" abaixo agora é só uma defesa contra
// payload gigante antes de sabermos o form; o teto REAL por campo é aplicado
// depois, por tipo, respeitando fieldDef.max_length (ver loop de validação).
const MAX_FIELD_VALUE_LENGTH_UNTRUSTED = 20_000 // teto cego, antes de saber o form
const MAX_TEXT_LENGTH_DEFAULT   = 255   // default do editor pra type 'text'
const MAX_TEXTAREA_LENGTH_DEFAULT = 2000 // default do editor pra type 'textarea'
const MAX_FIELDS_COUNT       = 30     // máximo de campos por submissão
const MAX_SLUG_LENGTH        = 80
// Teto grosso do payload inteiro — 30 campos × 20.000 chars + overhead de
// JSON nunca deveria passar disso; rejeita antes até de tentar sanitizar.
const MAX_BODY_BYTES = 700_000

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

// Regras de dedup e de corrida do envio. INLINE de propósito, como constantTimeEquals abaixo: esta função é
// pública e o boot dela não deve depender de módulo _shared (um _shared faltando/atrasado no servidor
// derruba TODO formulário público). A especificação testada é `_shared/form-dedup.ts`; o teste
// `form-dedup.test.ts` confere que estes corpos não divergem dela.
function formDedupKey(args: { email: string | null; phone: string | null; fieldsHash: string }): string {
  const email = args.email?.trim().toLowerCase()
  if (email) return email
  if (args.phone) return args.phone
  return args.fieldsHash
}

function isLeadInsertRace(code: string | null | undefined): boolean {
  return code === '23505' || code === 'PGRST116'
}

// Comparação em tempo constante do X-Internal-Token (modo interno da API
// pública). Inline de propósito: esta função é pública e o boot dela não deve
// depender de mais um módulo _shared (CLAUDE.md: _shared não acompanha o index.ts).
function constantTimeEquals(a: string, b: string): boolean {
  const enc = new TextEncoder()
  const x = enc.encode(a)
  const y = enc.encode(b)
  let diff = x.length ^ y.length
  const len = Math.max(x.length, y.length)
  for (let i = 0; i < len; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

// Sanitiza valor: trunca (teto cego, não-confiável) e remove caracteres de controle
function sanitize(value: string): string {
  return value
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '') // remove control chars
    .slice(0, MAX_FIELD_VALUE_LENGTH_UNTRUSTED)
}

// Fase 8 da mega-auditoria (MÉDIO): o guard antigo confiava só no header
// Content-Length, que é declarado pelo PRÓPRIO cliente — uma requisição sem
// esse header (Transfer-Encoding: chunked) fazia contentLength cair pra 0 e
// o guard passar direto, deixando req.json() bufferizar/parsear um body
// arbitrariamente grande antes de qualquer outro limite entrar em ação. Lê
// o corpo em stream contando bytes reais, abortando assim que ultrapassa o
// teto — não há como declarar um tamanho falso pra esse caminho.
async function readBodyLimited(req: Request, maxBytes: number): Promise<string> {
  const reader = req.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error('PAYLOAD_TOO_LARGE')
      }
      chunks.push(value)
    }
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  // Fase 29.2 (endurecido na Fase 8 da mega-auditoria): rejeita payload
  // grosseiramente grande ANTES do parse — defesa contra DoS agora que campos
  // individuais podem ter até 20.000 chars. Lê em stream contando bytes reais
  // (readBodyLimited) em vez de confiar no header Content-Length declarado
  // pelo cliente, que pode ser omitido via Transfer-Encoding: chunked.
  let bodyText: string
  try {
    bodyText = await readBodyLimited(req, MAX_BODY_BYTES)
  } catch {
    return json({ error: 'Payload muito grande' }, 413)
  }

  // ── Parse e validação do body ──────────────────────────────────────────────
  let body: unknown
  try {
    body = JSON.parse(bodyText)
  } catch {
    return json({ error: 'JSON inválido' }, 400)
  }

  if (!body || typeof body !== 'object') return json({ error: 'Payload inválido' }, 400)

  const { slug, fields, consent_given, consent_notice_version, session_id } = body as Record<string, unknown>
  const sessionId = typeof session_id === 'string' ? session_id.slice(0, 100) : null
  // Fase 3 da auditoria de veracidade/LGPD (2026-07-30): consent_given continua
  // vindo do body (é o único jeito de saber se o visitante marcou o checkbox —
  // não há como o servidor verificar isso de outra forma), mas consent_at/IP/
  // user-agent abaixo são derivados no servidor, nunca do cliente.
  const consentGiven = consent_given === true
  const now = new Date().toISOString()
  const userAgent = req.headers.get('user-agent')?.slice(0, 500) ?? null
  const noticeVersion = typeof consent_notice_version === 'string' ? consent_notice_version.slice(0, 40) : null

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

  // Honeypot anti-bot: campo oculto no frontend (_hp) que humanos ignoram.
  // Bots preenchem todos os campos — se _hp vier preenchido, é bot.
  // Retornamos 200 silencioso para não alertar o bot que foi detectado.
  // Formato igual ao de sucesso normal ({ok:true}) — resposta unificada.
  const rawBody = body as Record<string, unknown>
  if (rawBody._hp !== undefined && rawBody._hp !== '') {
    return json({ ok: true })
  }

  // ── Inicializar Supabase com service_role (necessário para bypass RLS) ──────
  const sb = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── Rate limiting — duas camadas: por IP (defesa contra botnet) e por formulário
  // (defesa contra flood concentrado num formulário específico de alta conversão).
  // Um botnet distribui requisições entre IPs, então o limite por IP sozinho não basta;
  // o limite por formulário cobre o caso em que cada bot manda apenas uma submissão.
  // Modo interno: o gateway da API pública (api-v1, rota POST /forms/:slug/
  // submissions) chama esta função do servidor, então TODA submissão via API
  // chegaria com o mesmo IP -- dividindo o balde de 20/min entre todos os
  // clientes da API. Quem prova ser interno (X-Internal-Token) pode informar uma
  // chave de cliente estável (por token de API); ela vira a "identidade" do rate
  // limit e do consent_ip. Sem o token válido o header é IGNORADO -- um visitante
  // público não consegue forjar identidade nem escapar do limite por IP.
  const expectedInternalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  const isInternalApi = !!expectedInternalToken &&
    constantTimeEquals(req.headers.get('x-internal-token') ?? '', expectedInternalToken)
  const apiClientKey = isInternalApi
    ? (req.headers.get('x-api-client-key') ?? '').replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 80)
    : ''
  const clientIp = apiClientKey
    || req.headers.get('cf-connecting-ip')
    || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    || 'unknown'

  // Camada 1: 20 submissões/min por IP (barra bots automáticos de um único IP)
  const { data: rateIpOk } = await sb.rpc('check_rate_limit', {
    p_key: `form:ip:${clientIp}`, p_max: 20, p_window_seconds: 60,
  })
  if (rateIpOk === false) {
    return json({ error: 'Muitas solicitações. Aguarde um minuto e tente novamente.' }, 429)
  }

  // Camada 2: 200 submissões/min por slug de formulário (barra botnet distribuída).
  // O slug ainda não foi validado neste ponto (só formatação), portanto truncamos
  // para não permitir chaves de rate-limit arbitrariamente longas.
  const safeSlugForKey = slug.slice(0, 80)
  const { data: rateFormOk } = await sb.rpc('check_rate_limit', {
    p_key: `form:slug:${safeSlugForKey}`, p_max: 200, p_window_seconds: 60,
  })
  if (rateFormOk === false) {
    return json({ error: 'Formulário temporariamente sobrecarregado. Tente novamente em breve.' }, 429)
  }

  // ── Buscar formulário pelo slug ────────────────────────────────────────────
  const { data: form, error: formErr } = await sb
    .from('capture_forms')
    .select('id, org_id, active, confirmation_message, redirect_url, fields, title')
    .eq('slug', slug)
    .single()

  if (formErr || !form) return json({ error: 'Formulário não encontrado' }, 404)
  if (!form.active) return json({ error: 'Formulário inativo' }, 403)

  // Ultimate Code Review 4.8/29.1 (ALTO): `sanitizedFields` validava formato/
  // tamanho de QUALQUER chave enviada, mas nunca checava se essa chave era
  // uma das que o formulário de fato declara em `form.fields`. Um POST direto
  // no slug de uma pesquisa (só campos `rating`/`multiple_choice`, sem
  // `email`/`phone` configurados) ainda conseguia injetar `email`/`phone` de
  // um terceiro — extraídos incondicionalmente de `sanitizedFields` antes
  // desta correção — criando um lead forjado com dado de quem nunca deu
  // consentimento algum, capaz de disparar automação de contato pra esse
  // terceiro. Fix: descarta qualquer chave que não esteja em `form.fields`
  // ANTES de extrair email/phone/name ou montar `custom_fields` — o formulário
  // só pode receber exatamente o que ele mesmo declara.
  const declaredKeys = new Set(
    Array.isArray(form.fields) ? form.fields.map((f: { key: string }) => f.key) : []
  )
  for (const key of Object.keys(sanitizedFields)) {
    if (!declaredKeys.has(key)) delete sanitizedFields[key]
  }

  // E-mail é extraído aqui (usado no dedup e na criação do lead), mas o FORMATO
  // só é validado no switch por tipo abaixo (case 'email') — não mais fixo pela
  // chave 'email', pra respeitar o type real configurado no editor do formulário.
  const email = sanitizedFields.email?.trim() || null

  // Bloquear domínios de email descartáveis mais comuns
  const DISPOSABLE_DOMAINS = [
    'tempmail.io', 'throwaway.email', 'mailinator.com', 'guerrillamail.com',
    'trashmail.com', 'yopmail.com', 'sharklasers.com', 'guerrillamailblock.com',
    'grr.la', 'guerrillamail.info', 'spam4.me', 'maildrop.cc',
  ]
  const emailDomain = email?.split('@')[1]?.toLowerCase()
  if (emailDomain && DISPOSABLE_DOMAINS.includes(emailDomain)) {
    return json({ error: 'Use um endereço de email permanente' }, 400)
  }

  // Org suspensa/sem assinatura: ANTES continuava aceitando a submissão (o lead em si não tem custo)
  // e só não disparava automações. Mudou em 2026-10-04 (regra do dono: sem pagamento em dia nada
  // funciona, sem exceção): o formulário recusa a submissão. Mensagem neutra e sem detalhe de
  // cobrança, porque quem lê é um visitante público, não o cliente. Fail-closed: erro na consulta
  // (subStatus indefinido) também recusa. send-whatsapp/send-email/flow-processor já bloqueavam.
  const { data: subStatus } = await sb.rpc('check_subscription_active', { p_org_id: form.org_id })
  if (subStatus !== 'ok') {
    return json({ error: 'Este formulário não está disponível no momento. Tente novamente mais tarde.' }, 503)
  }
  const subscriptionActive = true

  // ── Validar campos conforme configuração do formulário ────────────────────
  if (Array.isArray(form.fields)) {
    for (const fieldDef of form.fields) {
      const label = fieldDef.label ?? fieldDef.key
      const val = sanitizedFields[fieldDef.key]?.trim() ?? ''

      if (fieldDef.required && !val) {
        return json({ error: `${label} é obrigatório` }, 400)
      }

      if (!val) continue // opcional + vazio = válido

      switch (fieldDef.type) {
        case 'rating': {
          const n = parseInt(val, 10)
          const max = fieldDef.scale ?? 5
          const min = fieldDef.scale === 10 ? 0 : 1
          if (isNaN(n) || n < min || n > max) {
            return json({ error: `${label}: avaliação deve ser entre ${min} e ${max}` }, 400)
          }
          sanitizedFields[fieldDef.key] = String(n)
          break
        }
        case 'multiple_choice': {
          const opts: string[] = fieldDef.options ?? []
          if (opts.length > 0) {
            const selected = val.split('|').map((s: string) => s.trim()).filter(Boolean)
            if (selected.length > 20) {
              return json({ error: `${label}: máximo de 20 opções selecionadas` }, 400)
            }
            for (const s of selected) {
              if (!opts.includes(s)) {
                return json({ error: `${label}: opção inválida` }, 400)
              }
            }
            sanitizedFields[fieldDef.key] = selected.join('|')
          }
          break
        }
        // Fase 8 da mega-auditoria (ALTO): select/number/phone não tinham
        // NENHUMA validação server-side — a UI restringe (dropdown de opções
        // fixas, teclado numérico), mas essa rota é pública e sem sessão,
        // então um POST direto bypassa qualquer restrição client-side por
        // completo. O servidor é o único ponto de confiança real aqui.
        case 'select': {
          const opts: string[] = fieldDef.options ?? []
          if (opts.length > 0 && !opts.includes(val)) {
            return json({ error: `${label}: opção inválida` }, 400)
          }
          break
        }
        case 'number': {
          const n = Number(val.replace(',', '.'))
          if (isNaN(n) || !isFinite(n)) {
            return json({ error: `${label}: valor numérico inválido` }, 400)
          }
          sanitizedFields[fieldDef.key] = String(n)
          break
        }
        case 'phone': {
          const normalized = normalizePhoneBR(val)
          if (!normalized || normalized.length < 12 || normalized.length > 13) {
            return json({ error: `${label}: telefone inválido` }, 400)
          }
          sanitizedFields[fieldDef.key] = normalized
          break
        }
        case 'yes_no': {
          const norm = val.toLowerCase()
          if (!['sim', 'não', 'nao'].includes(norm)) {
            return json({ error: `${label}: resposta inválida` }, 400)
          }
          sanitizedFields[fieldDef.key] = norm === 'nao' ? 'não' : norm
          break
        }
        case 'date': {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) {
            return json({ error: `${label}: data inválida (use AAAA-MM-DD)` }, 400)
          }
          const d = new Date(val)
          if (isNaN(d.getTime())) {
            return json({ error: `${label}: data inválida` }, 400)
          }
          break
        }
        case 'email': {
          if (!/^[^\s@]{2,200}@[^\s@]{2,200}\.[^\s@]{2,50}$/.test(val)) {
            return json({ error: `${label}: e-mail inválido` }, 400)
          }
          break
        }
        case 'text':
        case 'textarea': {
          // Fase 29.2: aplica o teto REAL configurado no editor (fieldDef.max_length),
          // não o teto cego de MAX_FIELD_VALUE_LENGTH_UNTRUSTED aplicado antes de
          // sabermos o form. Sem max_length explícito, usa o mesmo default do editor.
          const configuredMax = typeof fieldDef.max_length === 'number' && fieldDef.max_length > 0
            ? fieldDef.max_length
            : (fieldDef.type === 'text' ? MAX_TEXT_LENGTH_DEFAULT : MAX_TEXTAREA_LENGTH_DEFAULT)
          if (val.length > configuredMax) {
            return json({ error: `${label}: máximo de ${configuredMax} caracteres` }, 400)
          }
          break
        }
      }
    }
  }

  // name é obrigatório na tabela leads; validar apenas se o form tem campo name
  const nameRaw = sanitizedFields.name?.trim()
  const nameFieldDef = Array.isArray(form.fields) ? form.fields.find((f: { key: string; required?: boolean }) => f.key === 'name') : null
  if (nameFieldDef?.required && !nameRaw) return json({ error: 'Nome é obrigatório' }, 400)
  if (nameRaw && nameRaw.length < 2) return json({ error: 'Nome muito curto' }, 400)
  // Fallback: se não há campo name, usar email ou placeholder
  const name = nameRaw || email || 'Anônimo'

  // Normaliza telefone para o formato da Evolution API: apenas dígitos com DDI 55
  // Exemplos de entrada: "(81) 9 8445-1243", "+55 81 98445-1243", "81984451243"
  // Saída esperada: "5581984451243"
  const rawPhone = sanitizedFields.phone?.trim() || null
  const phone = rawPhone ? normalizePhoneBR(rawPhone) : null
  const message = sanitizedFields.message?.trim() || null

  // ── Dedup: mesma origem + identificador estável na mesma org ─────────────
  // email e phone são identificadores únicos confiáveis.
  // Fallback: hash SHA-256 dos campos sanitizados pra evitar duplicatas com
  // mesmo conteúdo quando email/phone estão ausentes (dois "João" diferentes
  // ainda colidem, mas é menos pior que UUID sempre único).
  // O hash só é calculado quando não há e-mail nem telefone (custo zero no caminho comum).
  let fieldsHash = ''
  if (!email && !phone) {
    const raw = JSON.stringify(sanitizedFields)
    const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
    fieldsHash = [...new Uint8Array(hashBuf)].map(b => b.toString(16).padStart(2, '0')).join('')
  }
  // E-mail sem diferenciar caixa: "Fulano@X.com" e "fulano@x.com" são a MESMA pessoa (QA 2026-10-03).
  const dedupKey = formDedupKey({ email, phone, fieldsHash })
  const sourceId = `form_${form.id}_${dedupKey}`

  const { data: existing } = await sb
    .from('leads')
    .select('id')
    .eq('org_id', form.org_id)
    .eq('source_id', sourceId)
    .maybeSingle()

  let createdLeadId: string | null = null
  let submitCounted = false
  // true só quando ESTA requisição inseriu o lead (não em resubmissão nem na
  // corrida 23505 em que a outra requisição criou) -- devolvido ao gateway.
  let leadCreated = false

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
      consent_given: consentGiven,
      // Fase 3 da auditoria de veracidade/LGPD (2026-07-30): consent_at NÃO vem
      // mais do body — o visitante podia forjar `{consent_given:true,
      // consent_at:"<qualquer data>"}` sem nenhuma verificação. Agora é o
      // timestamp do servidor no momento real da submissão. IP/user-agent/versão
      // do aviso (abaixo) são novos — o ônus da prova do consentimento é do
      // controlador (Art. 8º §1º da LGPD), e antes nada disso era gravado.
      consent_at: consentGiven ? now : null,
      consent_ip: consentGiven ? clientIp : null,
      consent_user_agent: consentGiven ? userAgent : null,
      consent_notice_version: consentGiven ? noticeVersion : null,
    }).select('id').single()

    // Double-submit concorrente: duas requisições passaram pelo SELECT de dedup antes de qualquer
    // uma inserir. A segunda perde de DUAS formas, conforme o momento: 23505 (índice único
    // leads_org_source_dedup, a outra ainda não tinha commitado) ou PGRST116 (o trigger BEFORE
    // INSERT devolveu NULL porque a outra já commitou -- 0 linhas no .single(); QA 2026-10-03).
    // A OUTRA requisição já criou o lead: reaproveita-o em vez de devolver erro pro visitante por
    // uma condição que na prática deu certo. Se a releitura NÃO achar nada, não é corrida (ex.: o
    // trigger devolve NULL com a base no limite do plano) e cai no tratamento de erro abaixo.
    let raceLeadId: string | null = null
    if (leadErr && isLeadInsertRace(leadErr.code)) {
      const { data: raceLead } = await sb
        .from('leads')
        .select('id')
        .eq('org_id', form.org_id)
        .eq('source', 'form')
        .eq('source_id', sourceId)
        .maybeSingle()
      raceLeadId = raceLead?.id ?? null
    }

    if (raceLeadId) {
      createdLeadId = raceLeadId
      submitCounted = true // envio bem-sucedido conta, como a resubmissão de lead existente
    } else if (leadErr) {
      console.error('[submit-capture-form] Erro ao criar lead:', leadErr.message)

      // Fase 5.4 — maior risco de dano silencioso do plano: o visitante já
      // preencheu o formulário. Se foi bloqueio de capacidade (enforcement
      // da migration 296), notifica a org com clareza — sem isso o contato
      // se perde e ninguém no sistema fica sabendo que aquilo aconteceu.
      const { data: capCheck } = await sb
        .from('organizations')
        .select('leads_storage_cap, leads_stored')
        .eq('id', form.org_id)
        .maybeSingle()
      const isCapacityBlocked = capCheck?.leads_storage_cap != null && (capCheck.leads_stored ?? 0) >= capCheck.leads_storage_cap

      if (isCapacityBlocked) {
        await sb.from('notifications').insert({
          org_id: form.org_id,
          title: 'Lead de formulário perdido — base no limite',
          body: `"${form.title ?? 'Formulário'}" recebeu uma resposta de ${name} (${email ?? phone ?? 'sem contato informado'}), mas não foi salva porque a base de leads está no limite do plano. Libere espaço ou faça upgrade — anote o contato manualmente enquanto isso.`,
          type: 'error',
          link: '/leads',
        }).then(({ error }) => {
          if (error) console.error('[submit-capture-form] falha ao notificar org sobre lead perdido:', error.message)
        })
      }

      // Nunca finge sucesso quando nada foi salvo — resposta honesta ao
      // visitante em vez do confirmation_message de sucesso normal.
      return json({ error: 'Não foi possível processar sua solicitação agora. Tente novamente em alguns minutos.' }, 503)
    } else {
      createdLeadId = insertedLead?.id ?? null
      submitCounted = true
      leadCreated = true
      const { error: logErr } = await sb.rpc('log_org_event', {
        p_org_id:      form.org_id,
        p_actor_id:    null,
        p_event_type:  'form_submitted',
        p_entity_name: form.title ?? 'Formulário',
        p_metadata:    { lead_name: name ?? '', form_id: form.id },
      })
      if (logErr) console.warn('[submit-capture-form] log_org_event falhou:', logErr.message)
    }
  } else {
    createdLeadId = existing.id
    submitCounted = true // resubmissão de lead existente também conta como envio bem-sucedido
  }

  // Dispara eventos de automação (fire-and-forget) para lead_created e form_submitted
  if (createdLeadId && subscriptionActive) {
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
    const INTERNAL_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
    const triggerBase = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-internal-token': INTERNAL_TOKEN },
    }
    const triggerUrl = `${SUPABASE_URL}/functions/v1/trigger-processor`

    const triggerPromises: Promise<Response>[] = []

    if (leadCreated) {
      // lead_created só dispara em lead criado POR ESTA requisição. Antes era `!existing`, que na
      // corrida (a outra requisição criou) também era verdadeiro: a automação de "lead criado"
      // (ex.: boas-vindas) disparava duas vezes para o mesmo lead.
      triggerPromises.push(
        fetch(triggerUrl, {
          ...triggerBase,
          body: JSON.stringify({ event: 'lead_created', lead_id: createdLeadId, org_id: form.org_id }),
        })
      )
    }

    // form_submitted dispara sempre (novo ou revisita), útil para remarketing
    triggerPromises.push(
      fetch(triggerUrl, {
        ...triggerBase,
        body: JSON.stringify({ event: 'form_submitted', lead_id: createdLeadId, org_id: form.org_id, form_id: form.id }),
      })
    )

    // Await antes de retornar — edge runtime pode encerrar o isolate imediatamente
    // após a resposta, descartando fetches não-awaited.
    const triggerResults = await Promise.allSettled(triggerPromises)
    triggerResults.forEach((r, i) => {
      if (r.status === 'rejected') console.error(`trigger[${i}] falhou:`, r.reason)
    })
  }

  // ── Incrementar contador de envios e logar o evento apenas em envio bem-sucedido ──
  // Antes, este RPC rodava incondicionalmente — mesmo quando o insert do lead
  // falhava (leadErr acima), supercontando submit_count sem lead correspondente.
  if (submitCounted) {
    await sb.rpc('increment_form_submit', { p_form_id: form.id })
    await sb.from('form_events').insert({
      form_id: form.id,
      org_id: form.org_id,
      event_type: 'submit',
      session_id: sessionId,
    })

    // Fase 9 da auditoria: só existia notificação em capacidade esgotada
    // (envio perdido) — dono do formulário nunca era avisado de submissão
    // bem-sucedida, precisava checar /leads manualmente. Decisão do usuário
    // (2026-07-30): notificar toda submissão, mesmo padrão do Radar.
    await sb.from('notifications').insert({
      org_id: form.org_id,
      title: `Nova resposta em "${form.title ?? 'Formulário'}"`,
      body: `${name} preencheu o formulário${email || phone ? ` (${email ?? phone})` : ''}.`,
      type: 'success',
      link: '/leads',
    }).then(({ error }) => {
      if (error) console.error('[submit-capture-form] falha ao notificar org sobre submissão:', error.message)
    })

    // Webhook de saída da API pública (form.submitted). Nasce aqui -- e não num
    // trigger de banco -- porque só esta função conhece o formulário e as
    // respostas. `answers` contém só as chaves que o formulário declara (já
    // filtradas acima); nunca IP/user-agent. enqueue_webhook_event nunca lança
    // (um webhook não pode derrubar a submissão); erro de RPC só vira aviso.
    const { error: webhookErr } = await sb.rpc('enqueue_webhook_event', {
      p_org_id: form.org_id,
      p_event_type: 'form.submitted',
      p_data: {
        form: { id: form.id, title: form.title ?? null, slug },
        lead: { id: createdLeadId, name, email, phone },
        lead_created: leadCreated,
        answers: sanitizedFields,
        consent_given: consentGiven,
      },
    })
    if (webhookErr) console.warn('[submit-capture-form] enqueue_webhook_event falhou:', webhookErr.message)
  }

  return json({
    ok: true,
    confirmation_message: form.confirmation_message,
    redirect_url: form.redirect_url ?? null,
    // Só para o gateway da API (X-Internal-Token válido): o visitante público
    // nunca recebe o id do lead nem se ele foi criado ou já existia.
    ...(isInternalApi ? { lead_id: createdLeadId, created: leadCreated } : {}),
  })
})
