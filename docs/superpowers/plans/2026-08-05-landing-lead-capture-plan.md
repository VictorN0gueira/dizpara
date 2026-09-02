# Captura de Lead na Landing — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adicionar uma seção na Landing (entre o CTA final e o rodapé) onde um visitante deixa o e-mail e recebe automaticamente um e-mail de boas-vindas sobre o DizPara, com validação de domínio, rate limit e proteção anti-bot.

**Architecture:** Nova tabela `landing_leads` + nova Edge Function pública `capture-landing-lead` (espelha o padrão já existente e comprovado em `subscribe-blog`: validação de formato, checagem de MX real via `Deno.resolveDns`, rate limit por IP via RPC `check_rate_limit`, upsert, envio de e-mail HTML via SMTP Hostinger, descadastro one-click sem token) + novo formulário em `Landing.tsx` (mesmo padrão de estado/fetch já usado no formulário de newsletter de `Blog.tsx`) + atualização de `Privacidade.tsx`.

**Tech Stack:** Deno Edge Functions, Supabase Postgres (RLS), nodemailer via SMTP Hostinger, React (useState, fetch direto — sem client Supabase), Vite.

---

### Task 1: Migration da tabela `landing_leads`

**Files:**
- Create: `supabase/migrations/440_landing_leads.sql`

- [ ] **Step 1: Escrever a migration**

```sql
-- Frente 1 de 3 (captura de lead/newsletter): tabela nova, separada de
-- blog_subscribers porque é público diferente (interesse comercial vindo da
-- Landing, não leitor de blog). subscribed_newsletter já nasce pensando na
-- Frente 2 (mesmo conceito lá vira uma coluna em profiles pra quem já é
-- cliente).
CREATE TABLE public.landing_leads (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                 text NOT NULL UNIQUE,
  captured_at           timestamptz NOT NULL DEFAULT now(),
  subscribed_newsletter boolean NOT NULL DEFAULT true,
  unsubscribed          boolean NOT NULL DEFAULT false,
  source                text NOT NULL DEFAULT 'landing_footer'
);

-- Sem policy de leitura pública — só a Edge Function (service_role) escreve
-- e lê. Nenhuma UI hoje precisa ler essa tabela (fica pra Frente 3).
ALTER TABLE public.landing_leads ENABLE ROW LEVEL SECURITY;
```

- [ ] **Step 2: Dry-run em produção via SSH (BEGIN/ROLLBACK)**

Enviar o arquivo por SFTP pra `/root/440_landing_leads.sql` no servidor (<IP-DO-VPS: ver Acessos/Servidor VPS.md>), depois:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'BEGIN;' -f /dev/stdin -c 'ROLLBACK;' < /root/440_landing_leads.sql
```

Expected: `BEGIN` / `CREATE TABLE` / `ALTER TABLE` / `ROLLBACK` — sem erro.

- [ ] **Step 3: Aplicar de verdade**

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f /dev/stdin < /root/440_landing_leads.sql
```

Expected: `CREATE TABLE` / `ALTER TABLE`, sem erro. Depois confirmar:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "\d public.landing_leads"
```

Expected: mostra as 6 colunas exatamente como definidas acima.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/440_landing_leads.sql
git commit -m "feat(db): tabela landing_leads pra captura de contato da Landing"
```

---

### Task 2: Registrar o tipo `DbLandingLead` (não é necessário — tabela só é acessada via Edge Function/service_role, nunca pelo client tipado do frontend)

Esta task foi avaliada e descartada: `landing_leads` nunca é lida/escrita via `supabase.from(...)` no frontend (só a Edge Function, com `service_role`, acessa). Não precisa de entrada em `src/types/database.ts`. Pular direto pra Task 3.

---

### Task 3: Edge Function `capture-landing-lead`

**Files:**
- Create: `supabase/functions/capture-landing-lead/index.ts`
- Test: `supabase/functions/capture-landing-lead/index.test.ts`

**Contexto que o implementador precisa:**
- Referência principal: `supabase/functions/subscribe-blog/index.ts` (padrão de validação, rate limit, SMTP, descadastro one-click).
- Validação de MX real: `Deno.resolveDns(domain, 'MX')` — se resolver (array não vazio), domínio existe. Se lançar exceção, domínio não existe/não recebe e-mail. Ver uso similar (outro record type, mesmo padrão try/catch) em `supabase/functions/test-smtp/index.ts:69-86` (`resolvesToPrivateIp`).
- Credenciais SMTP (mesmas de `subscribe-blog`, já configuradas nos secrets do ambiente): fallback `LANDING_SMTP_*` → `SMTP_*`, mesma cadeia de fallback que `subscribe-blog` usa com `BLOG_SMTP_*` → `SMTP_*`.
- Rate limit: RPC `check_rate_limit(p_key, p_max, p_window_seconds)` já existe no banco (mesma usada por `subscribe-blog`, `manage-whatsapp-instance`, etc.) — não precisa criar.
- IP do cliente: `req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'` (mesmo padrão de `subscribe-blog`).
- CORS: mesmo objeto de headers de `subscribe-blog` (`Access-Control-Allow-Origin: '*'`, etc.) — é endpoint público.
- Deploy: **não** faz parte desta task (task própria mais adiante) — implementador só escreve o código e os testes locais.

- [ ] **Step 1: Escrever o arquivo completo**

```typescript
// Edge Function: capture-landing-lead
// Pública (deploy com --no-verify-jwt) — chamada pelo formulário de contato
// no rodapé da Landing (src/pages/Landing.tsx).
//
// Recebe: POST { email: string, hp?: string }  (hp = campo honeypot)
// Ações:
//   1. Se hp vier preenchido, trata como bot: responde ok sem tocar em nada.
//   2. Valida formato do email.
//   3. Valida que o domínio do email tem registro MX real (não aceita
//      domínios inventados/digitados errado).
//   4. Rate limit por IP (10/min).
//   5. Upsert em landing_leads (sem resetar subscribed_newsletter/unsubscribed
//      se a pessoa já existia).
//   6. Envia e-mail de boas-vindas via SMTP Hostinger.
//
// Secrets necessários (mesmos já configurados pra subscribe-blog):
//   SMTP_USER, SMTP_PASSWORD, SMTP_HOST (opcional), SMTP_PORT (opcional)
//   LANDING_FROM_EMAIL (opcional, default noreply@vnone.com.br)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer'
import { logError } from '../_shared/log-error.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

const SMTP_HOST  = Deno.env.get('LANDING_SMTP_HOST')     ?? Deno.env.get('SMTP_HOST')     ?? 'smtp.hostinger.com'
const SMTP_PORT  = parseInt(Deno.env.get('LANDING_SMTP_PORT') ?? Deno.env.get('SMTP_PORT') ?? '465', 10)
const SMTP_USER  = Deno.env.get('LANDING_SMTP_USER')     ?? Deno.env.get('SMTP_USER')     ?? ''
const SMTP_PASS  = Deno.env.get('LANDING_SMTP_PASSWORD') ?? Deno.env.get('SMTP_PASSWORD') ?? ''
const FROM_EMAIL = Deno.env.get('LANDING_FROM_EMAIL')    ?? 'noreply@vnone.com.br'
const FROM_NAME  = 'DizPara'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Pura — testável sem mock de rede/DB.
export function isValidEmailFormat(email: string): boolean {
  return EMAIL_RE.test(email)
}

// Confere se o domínio do email tem registro MX real. Impura (I/O de DNS),
// não testada por unit test — coberta pela verificação ao vivo (Task 6).
async function domainHasMx(email: string): Promise<boolean> {
  const domain = email.split('@')[1]
  if (!domain) return false
  try {
    const records = await Deno.resolveDns(domain, 'MX')
    return records.length > 0
  } catch {
    return false
  }
}

async function handleUnsubscribe(email: string): Promise<Response> {
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )
  await supabase.from('landing_leads').update({ unsubscribed: true }).eq('email', email)

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Descadastro confirmado — DizPara</title>
<style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f1f5f9}.card{background:#fff;border-radius:16px;box-shadow:0 2px 16px rgba(0,0,0,.08);padding:48px 40px;max-width:420px;text-align:center}h1{font-size:1.25rem;color:#0f172a;margin:0 0 12px}p{font-size:.875rem;color:#64748b;line-height:1.6;margin:0}</style>
</head>
<body><div class="card">
<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin:0 auto 20px"><polyline points="20 6 9 17 4 12"/></svg>
<h1>Descadastro confirmado</h1>
<p>Você não receberá mais e-mails do DizPara neste endereço.</p>
</div></body></html>`
  return new Response(html, { status: 200, headers: { ...CORS, 'Content-Type': 'text/html; charset=utf-8' } })
}

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]!))
}

function welcomeHtml(email: string): string {
  const safeEmail = escHtml(email)
  const urlEmail  = encodeURIComponent(email)
  return `
<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f8f9ff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <div style="max-width:480px;margin:40px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.07);">
    <div style="height:4px;background:linear-gradient(90deg,#0A0A93,#09C0E0,#BCE34F);"></div>
    <div style="padding:40px 32px;">
      <h1 style="margin:0 0 6px;font-size:22px;font-weight:800;color:#0A0A93;">DizPara</h1>
      <p style="margin:0 0 28px;font-size:13px;color:#888;">dizpara.com</p>

      <h2 style="margin:0 0 12px;font-size:18px;font-weight:700;color:#111;">Obrigado pelo interesse! 🎉</h2>
      <p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">
        Recebemos seu contato em <strong style="color:#0A0A93;">${safeEmail}</strong>.
        O DizPara captura empresas direto do Google Maps e dispara campanhas
        personalizadas por e-mail e WhatsApp — sem planilhas, sem complicação.
      </p>
      <p style="margin:0 0 28px;font-size:15px;color:#444;line-height:1.6;">
        Quer falar com a gente antes de criar sua conta? É só responder este
        e-mail em <strong>contato@vnone.com.br</strong> ou ligar em
        <strong>(81) 98445-1243</strong>.
      </p>

      <a href="https://dizpara.com/auth?tab=signup"
         style="display:inline-block;background:linear-gradient(135deg,#0A0A93,#008BFE);color:#fff;
                text-decoration:none;padding:12px 28px;border-radius:10px;font-weight:700;font-size:14px;">
        Criar conta grátis →
      </a>
    </div>

    <div style="padding:20px 32px;border-top:1px solid #f0f0f0;background:#fafafa;">
      <p style="margin:0;font-size:12px;color:#aaa;line-height:1.6;">
        Não quer mais receber nossos e-mails?
        <a href="${Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com'}/functions/v1/capture-landing-lead?unsubscribe=${urlEmail}"
           style="color:#0A0A93;text-decoration:underline;">Clique aqui para se descadastrar</a>.
        <br>DizPara — VN One · CNPJ 62.924.262/0001-08
      </p>
    </div>
  </div>
</body>
</html>`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  if (req.method === 'GET') {
    const url = new URL(req.url)
    const unsubEmail = (url.searchParams.get('unsubscribe') ?? '').trim().toLowerCase()
    if (!unsubEmail || !isValidEmailFormat(unsubEmail)) {
      return json({ error: 'Email inválido' }, 400)
    }
    return handleUnsubscribe(unsubEmail)
  }

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  let email: string
  let honeypot: string
  try {
    const body = await req.json()
    email = (body.email ?? '').trim().toLowerCase()
    honeypot = (body.hp ?? '').trim()
  } catch {
    return json({ error: 'JSON inválido' }, 400)
  }

  // Honeypot preenchido = bot. Responde sucesso sem salvar nada nem
  // revelar que foi bloqueado (não dá sinal útil pro bot se adaptar).
  if (honeypot) {
    return json({ ok: true })
  }

  if (!email || !isValidEmailFormat(email)) {
    return json({ error: 'Email inválido' }, 400)
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  const clientIp = req.headers.get('cf-connecting-ip')
    ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown'
  const { data: rateOk } = await supabase.rpc('check_rate_limit', {
    p_key: `landing_lead:${clientIp}`, p_max: 10, p_window_seconds: 60,
  })
  if (rateOk === false) {
    return json({ error: 'Muitas solicitações. Aguarde um minuto e tente novamente.' }, 429)
  }

  const hasMx = await domainHasMx(email)
  if (!hasMx) {
    return json({ error: 'O domínio deste e-mail não existe ou não recebe mensagens.' }, 400)
  }

  const { error: dbErr } = await supabase
    .from('landing_leads')
    .upsert(
      { email },
      { onConflict: 'email', ignoreDuplicates: false },
    )

  if (dbErr) {
    console.error('[capture-landing-lead] db error:', dbErr.message)
    return json({ error: 'Erro interno ao registrar contato' }, 500)
  }

  if (SMTP_USER && SMTP_PASS) {
    try {
      const transporter = nodemailer.createTransport({
        host: SMTP_HOST,
        port: SMTP_PORT,
        secure: SMTP_PORT === 465,
        auth: { user: SMTP_USER, pass: SMTP_PASS },
        tls: { rejectUnauthorized: true },
        connectionTimeout: 15000,
        greetingTimeout: 15000,
      })

      await transporter.sendMail({
        from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
        to: email,
        subject: 'Obrigado pelo interesse no DizPara! 🎉',
        html: welcomeHtml(email),
      })

      console.log('[capture-landing-lead] boas-vindas enviado')
    } catch (smtpErr) {
      await logError(supabase, { functionName: 'capture-landing-lead', error: smtpErr })
      console.error('[capture-landing-lead] smtp error:', smtpErr instanceof Error ? smtpErr.message : smtpErr)
    }
  } else {
    console.warn('[capture-landing-lead] SMTP não configurado — email pulado')
  }

  return json({ ok: true })
})
```

- [ ] **Step 2: Testes da função pura**

```typescript
// supabase/functions/capture-landing-lead/index.test.ts
import { assertEquals } from 'https://deno.land/std@0.203.0/assert/mod.ts'
import { isValidEmailFormat } from './index.ts'

Deno.test('isValidEmailFormat: aceita email válido', () => {
  assertEquals(isValidEmailFormat('teste@dizpara.com'), true)
})

Deno.test('isValidEmailFormat: rejeita sem @', () => {
  assertEquals(isValidEmailFormat('testedizpara.com'), false)
})

Deno.test('isValidEmailFormat: rejeita sem domínio', () => {
  assertEquals(isValidEmailFormat('teste@'), false)
})

Deno.test('isValidEmailFormat: rejeita sem TLD', () => {
  assertEquals(isValidEmailFormat('teste@dizpara'), false)
})

Deno.test('isValidEmailFormat: rejeita string vazia', () => {
  assertEquals(isValidEmailFormat(''), false)
})
```

- [ ] **Step 3: Rodar os testes**

Run: `deno test supabase/functions/capture-landing-lead/index.test.ts`
Expected: `ok | 5 passed | 0 failed`

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/capture-landing-lead/
git commit -m "feat(functions): capture-landing-lead — captura de contato da Landing"
```

---

### Task 4: Formulário na Landing (`Landing.tsx`)

**Files:**
- Modify: `src/pages/Landing.tsx` (inserir seção nova entre a linha `</section>` que fecha o CTA final e o comentário `{/* ─── FOOTER ─── */}` — hoje nas linhas 1430-1432; os números podem ter mudado levemente por edições anteriores, localizar pelo texto exato abaixo)

**Contexto que o implementador precisa:**
- Padrão de referência do formulário (estado + fetch): `src/pages/legal/Blog.tsx`, função `handleSubscribe` (~linha 358) e o JSX do formulário (~linha 458-495). É o MESMO padrão — só troca o endpoint e os textos.
- Este componente é uma função grande (`Landing.tsx`) — os hooks (`useState`) de um novo bloco de formulário vão dentro do componente principal, junto dos outros `useState` já existentes no topo da função (procurar por outros `const [... , set...] = useState(` já existentes no componente para manter o agrupamento).
- Import necessário: nenhum novo pacote — só `useState` (já importado no topo do arquivo).

- [ ] **Step 1: Localizar o ponto de inserção**

Procurar por este trecho exato em `src/pages/Landing.tsx` (fim da seção "CTA FINAL", antes do comentário do rodapé):

```tsx
          <p className="text-white/30 text-sm mt-6">Cancele quando quiser · Sem taxa de setup · Sem fidelidade</p>
        </ScrollReveal>
      </section>

      {/* ─── FOOTER ─── */}
```

- [ ] **Step 2: Adicionar os hooks de estado do formulário**

Dentro do componente `Landing` (função principal do arquivo), junto dos outros `useState` já declarados perto do topo do componente (procurar o primeiro `const [... ] = useState(` dentro da função `export default function Landing()` ou equivalente — NÃO dentro de nenhum subcomponente), adicionar:

```tsx
  const [leadEmail, setLeadEmail] = useState('')
  const [leadHp, setLeadHp] = useState('') // honeypot — nunca preenchido por humano
  const [leadState, setLeadState] = useState<'idle' | 'loading' | 'success' | 'error'>('idle')
  const [leadError, setLeadError] = useState('')

  async function handleLeadCapture(e: React.FormEvent) {
    e.preventDefault()
    if (!leadEmail.trim()) return
    setLeadState('loading')
    setLeadError('')
    try {
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/capture-landing-lead`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({ email: leadEmail.trim(), hp: leadHp }),
        }
      )
      const json = await res.json()
      if (!res.ok || json.error) throw new Error(json.error ?? 'Erro ao enviar')
      setLeadState('success')
      setLeadEmail('')
    } catch (err) {
      setLeadError(err instanceof Error ? err.message : 'Tente novamente.')
      setLeadState('error')
    }
  }
```

- [ ] **Step 3: Adicionar a seção JSX**

Substituir o trecho localizado no Step 1 por:

```tsx
          <p className="text-white/30 text-sm mt-6">Cancele quando quiser · Sem taxa de setup · Sem fidelidade</p>
        </ScrollReveal>
      </section>

      {/* ─── CONTATO / NEWSLETTER ─── */}
      <section className="py-16 bg-background border-t border-border/40">
        <div className="max-w-lg mx-auto px-4 sm:px-6 text-center">
          {leadState === 'success' ? (
            <div className="flex flex-col items-center gap-2">
              <div className="w-12 h-12 rounded-full flex items-center justify-center mb-2" style={{ background: 'rgba(9,192,224,0.12)' }}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7" stroke="#09C0E0" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
              </div>
              <p className="font-bold text-foreground">Enviamos um e-mail pra você!</p>
              <p className="text-sm text-muted-foreground">Confira sua caixa de entrada — pode levar alguns minutos.</p>
            </div>
          ) : (
            <>
              <h3 className="font-extrabold text-lg text-foreground mb-2">Quer saber mais antes de começar?</h3>
              <p className="text-muted-foreground text-sm mb-5">Deixe seu e-mail e a gente te conta como o DizPara funciona.</p>
              <form onSubmit={handleLeadCapture} className="flex flex-col sm:flex-row gap-2">
                {/* Honeypot anti-bot: escondido visualmente, nunca display:none (bots ignoram display:none às vezes, mas preenchem tudo visível ao DOM). */}
                <input
                  type="text"
                  name="empresa_website"
                  value={leadHp}
                  onChange={e => setLeadHp(e.target.value)}
                  tabIndex={-1}
                  autoComplete="off"
                  style={{ position: 'absolute', left: '-9999px', width: '1px', height: '1px', opacity: 0 }}
                  aria-hidden="true"
                />
                <input
                  type="email"
                  value={leadEmail}
                  onChange={e => setLeadEmail(e.target.value)}
                  placeholder="seu@email.com"
                  required
                  disabled={leadState === 'loading'}
                  className="flex-1 h-11 px-4 rounded-xl border border-border text-sm outline-none focus:border-cyan-400 transition-colors disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={leadState === 'loading'}
                  className="h-11 px-5 rounded-xl font-bold text-sm text-white flex-shrink-0 disabled:opacity-60"
                  style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
                >
                  {leadState === 'loading' ? '...' : 'Quero saber mais'}
                </button>
              </form>
              {leadState === 'error' && (
                <p className="text-xs text-red-500 mt-2">{leadError}</p>
              )}
            </>
          )}
        </div>
      </section>

      {/* ─── FOOTER ─── */}
```

- [ ] **Step 4: Build local**

Run: `pnpm build`
Expected: build sem erros de TypeScript, sem warnings novos além dos já existentes (chunk size).

- [ ] **Step 5: Commit**

```bash
git add src/pages/Landing.tsx
git commit -m "feat(landing): formulario de captura de contato entre CTA final e rodape"
```

---

### Task 5: Atualizar `Privacidade.tsx`

**Files:**
- Modify: `src/pages/legal/Privacidade.tsx`

**Contexto que o implementador precisa:**
- Seção "2. Quais dados coletamos" tem um bloco `Dados que você nos fornece diretamente:` com bullets `•` (por volta da linha 18-23).
- Seção "5. Com quem compartilhamos seus dados" tem um bullet sobre a Hostinger que já cita "newsletter do blog" (por volta da linha 68) — precisa mencionar também a captura da Landing.

- [ ] **Step 1: Adicionar bullet em "Quais dados coletamos"**

Localizar este trecho exato:

```
Dados que você nos fornece diretamente:
• Nome, e-mail e senha ao criar conta
• Nome da organização (usado para identificar sua conta e nos comunicados)
• Dados de faturamento (processados diretamente pelo Stripe — não armazenamos número do cartão)
• Configurações de SMTP (host, porta, usuário; senha criptografada no Supabase Vault)
• Conteúdo de campanhas criadas
```

Substituir por (adiciona uma linha):

```
Dados que você nos fornece diretamente:
• Nome, e-mail e senha ao criar conta
• Nome da organização (usado para identificar sua conta e nos comunicados)
• Dados de faturamento (processados diretamente pelo Stripe — não armazenamos número do cartão)
• Configurações de SMTP (host, porta, usuário; senha criptografada no Supabase Vault)
• Conteúdo de campanhas criadas
• E-mail informado voluntariamente no formulário de contato da página inicial (dizpara.com), para envio de material informativo sobre o produto e newsletter — com opção de descadastro a qualquer momento, disponível em todo e-mail recebido
```

- [ ] **Step 2: Atualizar o bullet da Hostinger em "Com quem compartilhamos seus dados"**

Localizar:

```
• Hostinger (Lituânia/UE): servidor SMTP usado para o envio de e-mails transacionais da própria plataforma (confirmação de conta, convites de equipe, notificações, newsletter do blog) — diferente do SMTP que você mesmo configura para suas campanhas.
```

Substituir por:

```
• Hostinger (Lituânia/UE): servidor SMTP usado para o envio de e-mails transacionais da própria plataforma (confirmação de conta, convites de equipe, notificações, newsletter do blog, contato/newsletter da página inicial) — diferente do SMTP que você mesmo configura para suas campanhas.
```

- [ ] **Step 3: Build local**

Run: `pnpm build`
Expected: build sem erros.

- [ ] **Step 4: Commit**

```bash
git add src/pages/legal/Privacidade.tsx
git commit -m "docs(legal): atualiza politica de privacidade sobre captura de contato da Landing"
```

---

### Task 6: Deploy e verificação ao vivo

**Contexto que o implementador (ou o controller, se subagentes não tiverem acesso SSH/produção) precisa:**
- Migration já foi aplicada na Task 1 — não repetir.
- Edge Function nova precisa ser enviada por SFTP pro servidor e o container `functions` reiniciado — mesmo padrão usado nesta sessão pra `check-wa-connections`/`_shared/wa-connection-check.ts` (ver histórico de deploy desta sessão): arquivo vai pra `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/capture-landing-lead/index.ts`, depois `docker compose ... restart functions`.
- **JWT já é confirmado como não-obrigatório sem nenhuma config extra**: o container `functions` roda com a env var `VERIFY_JWT=false` **global** (todas as functions, não por-função — `docker-compose.yml` tem inclusive um comentário `# TODO: Allow configuring VERIFY_JWT per function.` confirmando que esse stack self-hosted nunca implementou o per-function). `capture-landing-lead` herda isso automaticamente, igual `subscribe-blog` — nenhum passo extra de configuração de gateway/Kong é necessário.
- Frontend: `git status -sb` tem que mostrar zero commits ahead antes de disparar o deploy do Easypanel (ver `feedback_deploy_requires_push` — lição já aprendida nesta sessão: o Easypanel builda do GitHub, não do working tree local).
- Verificação final: comparar o hash do bundle `index-XXXXXXXX.js` servido em produção com o hash do último `pnpm build` local — só bate = deploy real confirmado.

- [ ] **Step 1: Deploy da Edge Function**

Enviar `supabase/functions/capture-landing-lead/index.ts` por SFTP pro caminho acima, reiniciar o container `functions`, confirmar `docker inspect dizpara_supabase-functions-1 --format "{{.State.Status}}"` retorna `running`.

- [ ] **Step 2: Teste ao vivo — submissão real**

Usando um e-mail de teste real (ex.: uma caixa própria), fazer uma requisição real (via curl ou pelo formulário no navegador) pro endpoint em produção e confirmar:
- Resposta `{"ok":true}`
- Linha nova em `landing_leads` (`SELECT * FROM landing_leads WHERE email = '<email de teste>'`)
- E-mail de boas-vindas chegou na caixa de entrada

- [ ] **Step 3: Teste ao vivo — domínio inexistente**

Enviar `{"email":"teste@dominio-que-nao-existe-123456.com"}` — esperado: erro 400 "O domínio deste e-mail não existe ou não recebe mensagens.", nenhuma linha nova em `landing_leads`.

- [ ] **Step 4: Teste ao vivo — honeypot**

Enviar `{"email":"teste@dizpara.com","hp":"qualquercoisa"}` — esperado: resposta `{"ok":true}`, mas NENHUMA linha nova em `landing_leads` e nenhum e-mail enviado (bot detectado).

- [ ] **Step 5: Teste ao vivo — rate limit**

Enviar 11 requisições rápidas do mesmo IP — esperado: a partir da 11ª, erro 429 "Muitas solicitações...".

- [ ] **Step 6: Deploy do frontend**

`git status -sb` (zero ahead) → disparar deploy Easypanel → aguardar container novo (`docker ps --filter name=dizpara-front`) ficar `healthy` → comparar hash do bundle (`curl https://dizpara.com/ | grep index-`) com o hash do `pnpm build` local do Step 4 da Task 4.

- [ ] **Step 7: Verificação visual final**

Abrir `https://dizpara.com/` no navegador, rolar até a nova seção entre o CTA final e o rodapé, confirmar que renderiza corretamente em modo claro e escuro (a seção usa `bg-background`/`text-foreground`/`text-muted-foreground`, já theme-aware por padrão).

- [ ] **Step 8: Limpar dado de teste**

Remover a linha de teste da Task 6/Step 2 de `landing_leads` (`DELETE FROM landing_leads WHERE email = '<email de teste>'`) pra não poluir a lista real.
