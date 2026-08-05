# Anexos em Templates de Campanha Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar a templates de campanha do superadmin um anexo opcional (upload de arquivo OU link externo), enviado em toda campanha disparada com aquele template.

**Architecture:** Migration cria bucket `platform-campaign-media` (privado, gated por `is_platform_admin()`) + colunas `media_url`/`media_type` em `platform_campaign_templates`. O editor ganha um campo único (texto + botão "Enviar arquivo") que detecta upload vs. link pelo estado local. `send-platform-campaign` busca o anexo uma vez antes do loop de envio, com a mesma validação anti-SSRF (`isPublicHttpUrl`) e tolerância a falha já usadas em `send-email.ts`.

**Tech Stack:** Supabase Postgres + Storage (migration), Deno Edge Function, React + TypeScript.

---

### Task 1: Migration 446 — bucket + colunas de anexo

**Files:**
- Create: `supabase/migrations/446_campaign_template_attachments.sql`

- [ ] **Step 1: Escrever a migration**

```sql
-- Suporte a anexos em templates de campanha (upload ou link externo) — ver
-- docs/superpowers/specs/2026-08-05-campaign-template-attachments-design.md.
ALTER TABLE public.platform_campaign_templates
  ADD COLUMN media_url  text,
  ADD COLUMN media_type text;

-- Bucket dedicado — não reaproveita campaign-media (migration 003), cujas
-- policies são escopadas por pasta de org_id: conteúdo de plataforma não
-- tem org. Mesmo limite/tipos aceitos já usados em campaign-media.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'platform-campaign-media',
  'platform-campaign-media',
  false,
  52428800, -- 50 MB
  ARRAY['image/jpeg','image/png','image/gif','image/webp','application/pdf','video/mp4','video/quicktime','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document']
)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "platform_campaign_media_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'platform-campaign-media' AND is_platform_admin());

CREATE POLICY "platform_campaign_media_select" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'platform-campaign-media' AND is_platform_admin());

CREATE POLICY "platform_campaign_media_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'platform-campaign-media' AND is_platform_admin());
```

- [ ] **Step 2: Commit (deploy fica pro Task 5)**

```bash
git add supabase/migrations/446_campaign_template_attachments.sql
git commit -m "feat(db): bucket platform-campaign-media + media_url/media_type em platform_campaign_templates"
```

---

### Task 2: Atualizar tipo `DbPlatformCampaignTemplate`

**Files:**
- Modify: `src/types/database.ts`

- [ ] **Step 1: Adicionar os dois campos na interface**

Localizar:

```typescript
export interface DbPlatformCampaignTemplate {
  id: string
  category: 'promocao' | 'novidade' | 'atualizacao' | 'outro'
  subject: string
  title: string
  badge_text: string | null
  body_text: string
  cta_label: string | null
  cta_url: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}
```

Substituir por:

```typescript
export interface DbPlatformCampaignTemplate {
  id: string
  category: 'promocao' | 'novidade' | 'atualizacao' | 'outro'
  subject: string
  title: string
  badge_text: string | null
  body_text: string
  cta_label: string | null
  cta_url: string | null
  media_url: string | null
  media_type: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}
```

- [ ] **Step 2: Build local**

Run: `pnpm build`
Expected: sem erros de TypeScript (o campo é opcional de usar em qualquer lugar que já lê/escreve `DbPlatformCampaignTemplate` via spread — `AdminCampaigns.tsx` continua compilando porque não referencia os campos novos ainda).

- [ ] **Step 3: Commit**

```bash
git add src/types/database.ts
git commit -m "feat(types): DbPlatformCampaignTemplate ganha media_url/media_type"
```

---

### Task 3: `send-platform-campaign` busca e anexa o anexo

**Files:**
- Modify: `supabase/functions/send-platform-campaign/index.ts`

**Contexto:** `_shared/evolution.ts` já exporta `isPublicHttpUrl(url: string): boolean` (bloqueia localhost/IPs privados/protocolo inválido) — mesma função já usada por `send-email.ts` pra validar `media_url` antes de buscar. Este task espelha exatamente a lógica de anexo de `send-email.ts` (já lida neste projeto), adaptada pra buscar uma vez só (não há variantes A/B nem sequência aqui, só um envio simples por template).

- [ ] **Step 1: Adicionar o import de `isPublicHttpUrl`**

Localizar:

```typescript
import { requireAdmin, AdminAuthError, jsonResponse, corsHeaders, isValidUuid } from '../_shared/admin-auth.ts'
import { logError } from '../_shared/log-error.ts'
```

Substituir por:

```typescript
import { requireAdmin, AdminAuthError, jsonResponse, corsHeaders, isValidUuid } from '../_shared/admin-auth.ts'
import { logError } from '../_shared/log-error.ts'
import { isPublicHttpUrl } from '../_shared/evolution.ts'
```

- [ ] **Step 2: Incluir `media_url`/`media_type` na query do template**

Localizar:

```typescript
  const { data: template, error: templErr } = await ctx.adminClient
    .from('platform_campaign_templates')
    .select('id, subject, title, badge_text, body_text, cta_label, cta_url')
    .eq('id', templateId)
    .single()
  if (templErr || !template) return jsonResponse({ error: 'Template não encontrado' }, 404, req)
```

Substituir por:

```typescript
  const { data: template, error: templErr } = await ctx.adminClient
    .from('platform_campaign_templates')
    .select('id, subject, title, badge_text, body_text, cta_label, cta_url, media_url, media_type')
    .eq('id', templateId)
    .single()
  if (templErr || !template) return jsonResponse({ error: 'Template não encontrado' }, 404, req)
```

- [ ] **Step 3: Buscar o anexo uma vez, antes do loop de destinatários**

Localizar:

```typescript
  const { data: audienceRaw, error: audErr } = await ctx.adminClient.rpc('platform_campaign_audience')
  if (audErr) return jsonResponse({ error: 'Erro ao calcular audiência: ' + audErr.message }, 500, req)
  const audience = (audienceRaw ?? []) as AudienceRow[]

  let success = 0
  let failure = 0
  let consecFailures = 0
```

Substituir por:

```typescript
  const { data: audienceRaw, error: audErr } = await ctx.adminClient.rpc('platform_campaign_audience')
  if (audErr) return jsonResponse({ error: 'Erro ao calcular audiência: ' + audErr.message }, 500, req)
  const audience = (audienceRaw ?? []) as AudienceRow[]

  // Anexo (opcional) — buscado UMA VEZ antes do loop de destinatários, não
  // por destinatário (seria refazer o mesmo fetch de rede N vezes à toa).
  // Mesma tolerância de send-email.ts: se a busca falhar por qualquer
  // motivo, o envio segue sem anexo em vez de travar a campanha inteira.
  let attachmentBuffer: Uint8Array | null = null
  let attachmentFilename = 'anexo'
  let attachmentMime = 'application/octet-stream'

  if (template.media_url) {
    try {
      if (!isPublicHttpUrl(template.media_url)) {
        console.warn('[send-platform-campaign] media_url bloqueado (SSRF ou protocolo inválido):', template.media_url)
      } else {
        const res = await fetch(template.media_url, {
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
        })
        if (res.status >= 300 && res.status < 400) {
          console.error('[send-platform-campaign] media_url retornou redirect — ignorando anexo:', template.media_url)
        } else if (res.ok) {
          const arr = await res.arrayBuffer()
          attachmentBuffer = new Uint8Array(arr)
          attachmentMime = template.media_type ?? res.headers.get('content-type') ?? 'application/octet-stream'
          const urlParts = template.media_url.split('/')
          attachmentFilename = urlParts[urlParts.length - 1].split('?')[0] || 'anexo'
        }
      }
    } catch {
      // Non-fatal: envia sem anexo
    }
  }

  let success = 0
  let failure = 0
  let consecFailures = 0
```

- [ ] **Step 4: `sendSmtp` aceita o anexo**

Localizar:

```typescript
async function sendSmtp(to: string, subject: string, html: string, unsubscribeUrl: string): Promise<void> {
  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    requireTLS: SMTP_PORT !== 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
  })
  await transporter.sendMail({
    from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
    to,
    subject,
    html,
    headers: {
      'List-Unsubscribe': `<${unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  })
}
```

Substituir por:

```typescript
async function sendSmtp(
  to: string, subject: string, html: string, unsubscribeUrl: string,
  attachment: { buffer: Uint8Array; filename: string; contentType: string } | null,
): Promise<void> {
  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    requireTLS: SMTP_PORT !== 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
  })
  const mailOptions: Record<string, unknown> = {
    from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
    to,
    subject,
    html,
    headers: {
      'List-Unsubscribe': `<${unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  }
  if (attachment) {
    mailOptions.attachments = [{
      filename: attachment.filename,
      content: attachment.buffer,
      contentType: attachment.contentType,
    }]
  }
  await transporter.sendMail(mailOptions)
}
```

- [ ] **Step 5: Passar o anexo na chamada de `sendSmtp`**

Localizar:

```typescript
      await sendSmtp(recipient.email, template.subject, html, unsubscribeUrl)
```

Substituir por:

```typescript
      await sendSmtp(recipient.email, template.subject, html, unsubscribeUrl, attachmentBuffer
        ? { buffer: attachmentBuffer, filename: attachmentFilename, contentType: attachmentMime }
        : null)
```

- [ ] **Step 6: Commit (deploy fica pro Task 5)**

```bash
git add supabase/functions/send-platform-campaign/index.ts
git commit -m "feat(email): send-platform-campaign busca e anexa media_url do template"
```

---

### Task 4: Campo de anexo em `AdminCampaigns.tsx`

**Files:**
- Modify: `src/pages/admin/AdminCampaigns.tsx`

**Contexto:** `CampaignCreateModal.tsx` já tem o precedente exato de upload (função local `signCampaignMediaUrl`, limite `MAX_MEDIA_SIZE = 50 * 1024 * 1024`, `supabase.storage.from(bucket).upload(path, file, { contentType, upsert: false })`). Este task espelha o mesmo padrão pro bucket novo `platform-campaign-media`.

- [ ] **Step 1: Adicionar imports (`useRef`, ícone `X`)**

Localizar:

```tsx
import { useState, useEffect } from 'react'
```

Substituir por:

```tsx
import { useState, useEffect, useRef } from 'react'
```

Localizar:

```tsx
import {
  Megaphone, Plus, PencilSimple, Trash, Check, CircleNotch, Users, PaperPlaneTilt,
} from '@phosphor-icons/react'
```

Substituir por:

```tsx
import {
  Megaphone, Plus, PencilSimple, Trash, Check, CircleNotch, Users, PaperPlaneTilt, X,
} from '@phosphor-icons/react'
```

- [ ] **Step 2: Adicionar a constante de tamanho máximo e a função de signed URL**

Localizar (logo antes de `export default function AdminCampaigns() {`):

```tsx
const CATEGORY_LABELS: Record<DbPlatformCampaignTemplate['category'], string> = {
  promocao: 'Promoção',
  novidade: 'Novidade',
  atualizacao: 'Atualização',
  outro: 'Outro',
}
```

Adicionar logo abaixo:

```tsx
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
```

- [ ] **Step 3: Adicionar os states de anexo em `TemplateModal`**

Localizar:

```tsx
  const [ctaLabel, setCtaLabel] = useState('')
  const [ctaUrl, setCtaUrl] = useState('')
  const [submitting, setSubmitting] = useState(false)
```

Substituir por:

```tsx
  const [ctaLabel, setCtaLabel] = useState('')
  const [ctaUrl, setCtaUrl] = useState('')
  const [mediaUrl, setMediaUrl] = useState('')
  const [mediaFile, setMediaFile] = useState<File | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
```

- [ ] **Step 4: Sincronizar `mediaUrl` no `useEffect` e no `reset()`**

Localizar:

```tsx
  useEffect(() => {
    if (template) {
      setCategory(template.category)
      setSubject(template.subject)
      setTitle(template.title)
      setBadgeText(template.badge_text ?? '')
      setBodyText(template.body_text)
      setCtaLabel(template.cta_label ?? '')
      setCtaUrl(template.cta_url ?? '')
    }
  }, [template?.id])

  function reset() {
    setCategory('novidade'); setSubject(''); setTitle('')
    setBadgeText(''); setBodyText(''); setCtaLabel(''); setCtaUrl('')
  }
```

Substituir por:

```tsx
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
```

- [ ] **Step 5: Upload (se houver arquivo) e incluir `media_url`/`media_type` no `submit()`**

Localizar:

```tsx
  async function submit() {
    if (!subject.trim() || !title.trim() || !bodyText.trim()) {
      toast.error('Assunto, título e corpo do e-mail são obrigatórios')
      return
    }
    if (!!ctaLabel.trim() !== !!ctaUrl.trim()) {
      toast.error('Preencha o texto e o link do botão juntos, ou deixe os dois em branco')
      return
    }
    setSubmitting(true)
    try {
      const payload = {
        category,
        subject: subject.trim(),
        title: title.trim(),
        badge_text: badgeText.trim() || null,
        body_text: bodyText,
        cta_label: ctaLabel.trim() || null,
        cta_url: ctaUrl.trim() || null,
      }
```

Substituir por:

```tsx
  async function submit() {
    if (!subject.trim() || !title.trim() || !bodyText.trim()) {
      toast.error('Assunto, título e corpo do e-mail são obrigatórios')
      return
    }
    if (!!ctaLabel.trim() !== !!ctaUrl.trim()) {
      toast.error('Preencha o texto e o link do botão juntos, ou deixe os dois em branco')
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
```

- [ ] **Step 6: Adicionar o campo de anexo no formulário**

Localizar:

```tsx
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
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Prévia</label>
```

Substituir por:

```tsx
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
```

- [ ] **Step 7: Build local**

Run: `pnpm build`
Expected: sem erros de TypeScript.

- [ ] **Step 8: Rodar toda a suíte de testes**

Run: `pnpm test`
Expected: todos os testes passam (este task não mexe em arquivo de teste).

- [ ] **Step 9: Commit**

```bash
git add src/pages/admin/AdminCampaigns.tsx
git commit -m "feat(admin): campo de anexo (upload ou link) no editor de template"
```

---

### Task 5: Deploy e verificação ao vivo

- [ ] **Step 1: Push**

```bash
git status -sb
git push origin main
```

- [ ] **Step 2: Deploy da migration 446**

SFTP do arquivo pra `/root/446_campaign_template_attachments.sql` (path relativo, jail do SFTP), dry-run:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'BEGIN;' -f /dev/stdin -c 'ROLLBACK;' < /root/446_campaign_template_attachments.sql
```

Depois aplicar de verdade:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f /dev/stdin < /root/446_campaign_template_attachments.sql
```

Confirmar o bucket:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT id, public, file_size_limit FROM storage.buckets WHERE id = 'platform-campaign-media';"
```

Expected: uma linha, `public = f`.

- [ ] **Step 3: Deploy da Edge Function**

Backup do arquivo atual no servidor, SFTP do novo `index.ts` (path relativo, mover via `ssh exec`) pra `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/send-platform-campaign/index.ts`, depois:

```bash
cd /etc/easypanel/projects/dizpara/supabase/code/supabase/code
docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions
docker inspect dizpara_supabase-functions-1 --format "{{.State.Status}}"
```

Expected: `running`.

- [ ] **Step 4: Deploy do frontend**

Disparar deploy do `dizpara-front` → aguardar container saudável → comparar hash do bundle servido com o `pnpm build` local mais recente.

- [ ] **Step 5: Verificação ao vivo — upload de arquivo**

Logar como superadmin, editar um template, clicar "Enviar arquivo", escolher uma imagem pequena real, salvar. Reabrir o template e confirmar que o campo mostra um link (a signed URL), não mais o nome do arquivo local. Disparar "Enviar agora" pra esse template e confirmar que o e-mail chega com o anexo.

- [ ] **Step 6: Verificação ao vivo — link externo**

Editar outro template, colar um link de imagem pública qualquer (sem usar o botão de upload) no campo de anexo, salvar, disparar envio, confirmar que o e-mail chega com esse anexo também.

- [ ] **Step 7: Verificação ao vivo — bloqueio de SSRF**

Editar um template e colar `http://localhost:3000/teste` no campo de anexo, salvar, disparar envio. Confirmar que o envio conclui normalmente (destinatários recebem o e-mail sem anexo) e que não há travamento — o bloqueio acontece silenciosamente no lado do servidor (`isPublicHttpUrl` retorna `false`, cai no `console.warn`, resto do fluxo segue).

- [ ] **Step 8: Limpeza**

Remover os anexos/templates de teste criados nos Steps 5-7 (ou deixar como registro real, se o usuário preferir manter algum).
