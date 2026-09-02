# Editor Estruturado de Template de Campanha Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trocar o editor de template de campanha (hoje HTML puro numa textarea) por um formulário estruturado (título, corpo com mini-formatação, selo opcional, botão opcional) com prévia ao vivo, garantindo que a marca do DizPara (gradiente, cores, logo) nunca possa ser quebrada por um superadmin leigo.

**Architecture:** Migration troca `html_body` por 5 colunas estruturadas em `platform_campaign_templates`, com backfill dos 5 templates reais já em produção. Uma função pura `renderCampaignEmailHtml` (com parser de `body_text`: parágrafos/lista/negrito) existe duplicada em dois lugares — `src/lib/campaignTemplateRender.ts` (frontend, prévia ao vivo) e `supabase/functions/send-platform-campaign/index.ts` (envio real) — mesmo padrão de duplicação deliberada já usado por `appendUnsubscribeFooter` neste projeto. `AdminCampaigns.tsx` ganha um modal mais largo com formulário + prévia em `<iframe>` lado a lado.

**Tech Stack:** Supabase Postgres (migration), Deno Edge Function, React + TypeScript, Vitest (testes unitários da função de renderização).

---

### Task 1: Migration 445 — campos estruturados + backfill dos 5 templates

**Files:**
- Create: `supabase/migrations/445_campaign_template_structured_fields.sql`

- [ ] **Step 1: Escrever a migration**

```sql
-- Refinamento pós-Frente-3 (editor estruturado de template) — troca html_body
-- livre por campos estruturados, pra um superadmin leigo poder editar sem
-- saber HTML e sem risco de quebrar a marca (gradiente/logo/cores fixos,
-- montados por renderCampaignEmailHtml em vez de HTML digitado à mão).
-- subject (assunto do e-mail) continua intacto e independente do novo title
-- (h2 dentro do corpo) — os dois podem ter textos diferentes.
ALTER TABLE public.platform_campaign_templates
  ADD COLUMN title       text,
  ADD COLUMN badge_text  text,
  ADD COLUMN body_text   text,
  ADD COLUMN cta_label   text,
  ADD COLUMN cta_url     text;

-- Backfill dos 5 templates reais já em produção (criados na verificação da
-- Frente 3, ver docs/superpowers/plans/2026-08-05-platform-campaign-templates-plan.md).
UPDATE public.platform_campaign_templates SET
  title = 'Modo escuro chegou! 🌙',
  body_text = $body$Agora você pode alternar entre tema claro e escuro direto no DizPara — fica no botão do topo da tela, ao lado do seu perfil. A escolha fica salva na sua conta, então não precisa configurar de novo a cada login.

Experimente e veja qual combina mais com o seu jeito de trabalhar.$body$,
  cta_label = 'Experimentar agora →',
  cta_url = 'https://dizpara.com/dashboard'
WHERE subject = 'Modo escuro chegou ao DizPara 🌙';

UPDATE public.platform_campaign_templates SET
  title = 'Suas campanhas agora ganham um resumo completo',
  body_text = $body$Toda campanha finalizada no DizPara agora conta com um **Resumo Pós-Campanha**: nota de saúde do envio, curva de respostas ao longo do tempo, as tags mais usadas, exportação em CSV e uma versão pronta pra imprimir.

Dá uma olhada na sua última campanha e veja o resumo na prática.$body$,
  cta_label = 'Ver minhas campanhas →',
  cta_url = 'https://dizpara.com/campaigns'
WHERE subject = 'Novo: Resumo Pós-Campanha com nota de saúde e exportação';

UPDATE public.platform_campaign_templates SET
  title = '20% de desconto pra fazer upgrade de plano',
  badge_text = 'OFERTA POR TEMPO LIMITADO',
  body_text = $body$Até **[DATA]**, use o cupom **[CODIGO]** pra ganhar 20% de desconto ao fazer upgrade do seu plano no DizPara — mais leads, mais campanhas, mais automações.

Oferta válida só pra quem já é cliente. Aproveite antes que acabe.$body$,
  cta_label = 'Ver planos →',
  cta_url = 'https://dizpara.com/billing'
WHERE subject = 'Oferta especial: 20% de desconto no upgrade do seu plano';

UPDATE public.platform_campaign_templates SET
  title = 'Suas campanhas de WhatsApp ficaram mais interativas',
  body_text = $body$Agora dá pra montar campanhas de WhatsApp com botões de resposta rápida, listas de opções e carrossel de imagens — direto do construtor de campanhas do DizPara, sem precisar de nenhuma ferramenta externa.

Ideal pra pesquisas rápidas, menus de atendimento e ofertas com várias opções.$body$,
  cta_label = 'Criar campanha →',
  cta_url = 'https://dizpara.com/campaigns'
WHERE subject = 'Novo no WhatsApp: botões, listas e carrossel nas suas campanhas';

UPDATE public.platform_campaign_templates SET
  title = '5 dicas pra aproveitar melhor o DizPara',
  body_text = $body$- **Radar:** deixe monitores rodando pra capturar leads novos automaticamente todo dia.
- **Smart Lists:** monte segmentos dinâmicos pra disparar campanhas certeiras.
- **Tags:** organize seus leads por interesse, cidade ou etapa de negociação.
- **Formulários:** capture leads direto do seu site sem digitar nada manualmente.
- **Automações:** configure fluxos que respondem e qualificam leads sozinhos.$body$,
  cta_label = 'Explorar o DizPara →',
  cta_url = 'https://dizpara.com/dashboard'
WHERE subject = '5 dicas para tirar mais proveito do DizPara';

-- Rede de segurança: qualquer linha que não bateu com nenhum dos 5 subjects
-- acima (ex.: template criado manualmente entre a Frente 3 e este deploy)
-- ganha um valor mínimo válido em vez de travar o NOT NULL abaixo.
UPDATE public.platform_campaign_templates
SET title = subject, body_text = 'Conteúdo pendente de revisão — editar antes de enviar.'
WHERE title IS NULL;

ALTER TABLE public.platform_campaign_templates
  ALTER COLUMN title SET NOT NULL,
  ALTER COLUMN body_text SET NOT NULL,
  ADD CONSTRAINT platform_campaign_templates_cta_pair
    CHECK ((cta_label IS NULL) = (cta_url IS NULL)),
  DROP COLUMN html_body;
```

- [ ] **Step 2: Commit (deploy fica pro Task 6, junto com Edge Function e frontend)**

```bash
git add supabase/migrations/445_campaign_template_structured_fields.sql
git commit -m "feat(db): campos estruturados em platform_campaign_templates (title/badge_text/body_text/cta_label/cta_url)"
```

---

### Task 2: Função de renderização compartilhada + testes unitários

**Files:**
- Create: `src/lib/campaignTemplateRender.ts`
- Create: `src/lib/__tests__/campaignTemplateRender.test.ts`

**Contexto:** esta função monta o e-mail de campanha inteiro (moldura de marca fixa + conteúdo). É usada pela prévia ao vivo do editor (Task 5) e duplicada (não importada) na Edge Function `send-platform-campaign` (Task 4) — mesmo padrão de `appendUnsubscribeFooter`, já duplicada entre `send-email.ts` e `send-platform-campaign/index.ts` neste projeto, porque o frontend (Vite) e as Edge Functions (Deno) não compartilham um mecanismo de import comum.

- [ ] **Step 1: Escrever os testes primeiro**

```typescript
import { describe, it, expect } from 'vitest'
import { renderBodyText, renderCampaignEmailHtml } from '../campaignTemplateRender'

describe('renderBodyText', () => {
  it('transforma um parágrafo simples em <p>', () => {
    expect(renderBodyText('Olá mundo.')).toBe(
      '<p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">Olá mundo.</p>'
    )
  })

  it('separa dois blocos por linha em branco em dois <p>', () => {
    const html = renderBodyText('Primeiro parágrafo.\n\nSegundo parágrafo.')
    expect(html).toContain('Primeiro parágrafo.</p>')
    expect(html).toContain('Segundo parágrafo.</p>')
    expect(html.match(/<p /g)?.length).toBe(2)
  })

  it('transforma **texto** em <strong>texto</strong>', () => {
    expect(renderBodyText('Isso é **importante** aqui.')).toContain('<strong>importante</strong>')
  })

  it('transforma um bloco onde toda linha começa com "- " em lista', () => {
    const html = renderBodyText('- Primeiro item\n- Segundo item')
    expect(html).toContain('<ul')
    expect(html).toContain('<li>Primeiro item</li>')
    expect(html).toContain('<li>Segundo item</li>')
  })

  it('aplica negrito dentro de item de lista', () => {
    const html = renderBodyText('- **Radar:** captura leads automaticamente.')
    expect(html).toContain('<li><strong>Radar:</strong> captura leads automaticamente.</li>')
  })

  it('escapa HTML perigoso no texto', () => {
    const html = renderBodyText('Preço: 1 < 2 & "aspas"')
    expect(html).toContain('1 &lt; 2 &amp; &quot;aspas&quot;')
    expect(html).not.toContain('<script>')
  })

  it('não trata bloco como lista se só ALGUMAS linhas começam com "- "', () => {
    const html = renderBodyText('- Isso começa com traço\nMas isso não')
    expect(html).not.toContain('<ul')
    expect(html).toContain('<p ')
  })

  it('ignora blocos vazios (múltiplas linhas em branco seguidas)', () => {
    const html = renderBodyText('Um.\n\n\n\nDois.')
    expect(html.match(/<p /g)?.length).toBe(2)
  })
})

describe('renderCampaignEmailHtml', () => {
  it('inclui o título escapado e o corpo processado', () => {
    const html = renderCampaignEmailHtml({
      title: 'Título <teste>',
      badgeText: null,
      bodyText: 'Corpo do e-mail.',
      ctaLabel: null,
      ctaUrl: null,
    })
    expect(html).toContain('Título &lt;teste&gt;')
    expect(html).toContain('Corpo do e-mail.')
  })

  it('omite o selo quando badgeText é null', () => {
    const html = renderCampaignEmailHtml({
      title: 'T', badgeText: null, bodyText: 'B', ctaLabel: null, ctaUrl: null,
    })
    expect(html).not.toContain('OFERTA')
    expect(html.includes('<span')).toBe(false)
  })

  it('inclui o selo quando badgeText é preenchido', () => {
    const html = renderCampaignEmailHtml({
      title: 'T', badgeText: 'OFERTA POR TEMPO LIMITADO', bodyText: 'B', ctaLabel: null, ctaUrl: null,
    })
    expect(html).toContain('OFERTA POR TEMPO LIMITADO')
  })

  it('omite o botão quando ctaLabel/ctaUrl são null', () => {
    const html = renderCampaignEmailHtml({
      title: 'T', badgeText: null, bodyText: 'B', ctaLabel: null, ctaUrl: null,
    })
    expect(html.includes('<a href')).toBe(false)
  })

  it('inclui o botão com o link correto quando ctaLabel/ctaUrl são preenchidos', () => {
    const html = renderCampaignEmailHtml({
      title: 'T', badgeText: null, bodyText: 'B', ctaLabel: 'Clique aqui', ctaUrl: 'https://dizpara.com/x',
    })
    expect(html).toContain('href="https://dizpara.com/x"')
    expect(html).toContain('>Clique aqui<')
  })

  it('mantém a barra de gradiente da marca DizPara', () => {
    const html = renderCampaignEmailHtml({
      title: 'T', badgeText: null, bodyText: 'B', ctaLabel: null, ctaUrl: null,
    })
    expect(html).toContain('linear-gradient(90deg,#0A0A93,#09C0E0,#BCE34F)')
    expect(html).toContain('DizPara')
  })
})
```

- [ ] **Step 2: Rodar os testes e confirmar que falham (função ainda não existe)**

Run: `pnpm test campaignTemplateRender`
Expected: FAIL com "Failed to resolve import" ou "renderBodyText is not a function" (o módulo `../campaignTemplateRender` ainda não existe).

- [ ] **Step 3: Escrever a implementação**

```typescript
// Monta o e-mail de campanha completo a partir de conteúdo estruturado
// (título/corpo/selo/botão) — a moldura visual (gradiente, cabeçalho
// "DizPara", cores, botão) é sempre a mesma, garantindo que o superadmin
// nunca quebre a marca por não saber HTML.
//
// DUPLICADA de propósito em supabase/functions/send-platform-campaign/index.ts
// (mesmo padrão já usado por appendUnsubscribeFooter neste projeto) — o
// frontend (Vite) e as Edge Functions (Deno) não compartilham um mecanismo
// de import comum sem criar um monorepo package, desproporcional pro
// tamanho desta função. Qualquer mudança aqui precisa ser espelhada lá.

export interface CampaignTemplateContent {
  title: string
  badgeText: string | null
  bodyText: string
  ctaLabel: string | null
  ctaUrl: string | null
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function applyBold(escaped: string): string {
  return escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
}

function renderBodyBlock(block: string): string {
  const lines = block.split('\n').map(l => l.trim()).filter(l => l.length > 0)
  const isList = lines.length > 0 && lines.every(l => l.startsWith('- '))
  if (isList) {
    const items = lines.map(l => `<li>${applyBold(escapeHtml(l.slice(2)))}</li>`).join('')
    return `<ul style="margin:0 0 16px;padding-left:20px;font-size:15px;color:#444;line-height:1.9;">${items}</ul>`
  }
  const html = lines.map(l => applyBold(escapeHtml(l))).join('<br>')
  return `<p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">${html}</p>`
}

// Mini-formatação do corpo: blocos separados por linha em branco viram
// parágrafos; um bloco onde TODA linha começa com "- " vira lista; "**x**"
// vira <strong>x</strong>. Todo texto é HTML-escapado antes de aplicar as
// regras (defesa em camadas contra HTML injetado no campo).
export function renderBodyText(bodyText: string): string {
  const blocks = bodyText.split(/\n\s*\n/).map(b => b.trim()).filter(b => b.length > 0)
  return blocks.map(renderBodyBlock).join('')
}

export function renderCampaignEmailHtml(content: CampaignTemplateContent): string {
  const badgeHtml = content.badgeText
    ? `<span style="display:inline-block;background:#BCE34F;color:#0A0A93;font-weight:800;font-size:12px;padding:4px 12px;border-radius:999px;margin-bottom:16px;">${escapeHtml(content.badgeText)}</span>`
    : ''
  const ctaHtml = (content.ctaLabel && content.ctaUrl)
    ? `<a href="${escapeHtml(content.ctaUrl)}" style="display:inline-block;background:linear-gradient(135deg,#0A0A93,#008BFE);color:#fff;text-decoration:none;padding:12px 28px;border-radius:10px;font-weight:700;font-size:14px;">${escapeHtml(content.ctaLabel)}</a>`
    : ''

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f8f9ff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <div style="max-width:480px;margin:40px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.07);">
    <div style="height:4px;background:linear-gradient(90deg,#0A0A93,#09C0E0,#BCE34F);"></div>
    <div style="padding:40px 32px;">
      <h1 style="margin:0 0 6px;font-size:22px;font-weight:800;color:#0A0A93;">DizPara</h1>
      <p style="margin:0 0 28px;font-size:13px;color:#888;">dizpara.com</p>
      ${badgeHtml}
      <h2 style="margin:8px 0 12px;font-size:18px;font-weight:700;color:#111;">${escapeHtml(content.title)}</h2>
      ${renderBodyText(content.bodyText)}
      ${ctaHtml}
    </div>
  </div>
</body>
</html>`
}
```

- [ ] **Step 4: Rodar os testes e confirmar que passam**

Run: `pnpm test campaignTemplateRender`
Expected: PASS (todos os testes do Step 1).

- [ ] **Step 5: Commit**

```bash
git add src/lib/campaignTemplateRender.ts src/lib/__tests__/campaignTemplateRender.test.ts
git commit -m "feat(email): renderCampaignEmailHtml com mini-formatacao (paragrafos/lista/negrito)"
```

---

### Task 3: Atualizar tipo `DbPlatformCampaignTemplate` em `database.ts`

**Files:**
- Modify: `src/types/database.ts`

**Contexto:** `Database.public.Tables.platform_campaign_templates` (adicionada na Frente 3) é derivada de `DbPlatformCampaignTemplate` via `TableDef<..., Omit<...>, Partial<Omit<...>>>` — mudar só a interface já propaga automaticamente pros tipos de Insert/Update, sem precisar tocar no registro da tabela.

- [ ] **Step 1: Substituir a interface**

Localizar:

```typescript
export interface DbPlatformCampaignTemplate {
  id: string
  category: 'promocao' | 'novidade' | 'atualizacao' | 'outro'
  subject: string
  html_body: string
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
  created_by: string | null
  created_at: string
  updated_at: string
}
```

- [ ] **Step 2: Build local**

Run: `pnpm build`
Expected: erros de TypeScript vão aparecer em `src/pages/admin/AdminCampaigns.tsx` (ainda referencia `html_body`) — isso é esperado, corrigido no Task 5. Confirme que o ÚNICO arquivo com erro é `AdminCampaigns.tsx` (se aparecer erro em outro arquivo, investigue antes de prosseguir).

- [ ] **Step 3: Commit**

```bash
git add src/types/database.ts
git commit -m "feat(types): DbPlatformCampaignTemplate ganha campos estruturados, remove html_body"
```

---

### Task 4: Atualizar `send-platform-campaign` pra usar `renderCampaignEmailHtml`

**Files:**
- Modify: `supabase/functions/send-platform-campaign/index.ts`

**Contexto:** hoje a function seleciona `id, subject, html_body` do template e usa `template.html_body` direto (só passando por `appendUnsubscribeFooter` antes de enviar). Vai passar a selecionar os campos estruturados e montar o HTML com uma cópia local de `renderCampaignEmailHtml` (duplicada do `src/lib/campaignTemplateRender.ts` da Task 2 — Edge Functions em Deno não importam arquivos do frontend Vite).

- [ ] **Step 1: Adicionar a função de renderização duplicada**

Logo abaixo da declaração de `CIRCUIT_BREAKER_THRESHOLD` e antes da interface `AudienceRow` (ou em qualquer ponto antes do primeiro uso), adicionar:

```typescript
// Duplicada de propósito de src/lib/campaignTemplateRender.ts (mesmo padrão
// já usado por appendUnsubscribeFooter neste arquivo) — Deno (Edge Functions)
// não importa arquivos do frontend Vite. Qualquer mudança aqui precisa ser
// espelhada lá.
interface CampaignTemplateContent {
  title: string
  badgeText: string | null
  bodyText: string
  ctaLabel: string | null
  ctaUrl: string | null
}

function escapeHtmlContent(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function applyBoldContent(escaped: string): string {
  return escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
}

function renderBodyBlockContent(block: string): string {
  const lines = block.split('\n').map(l => l.trim()).filter(l => l.length > 0)
  const isList = lines.length > 0 && lines.every(l => l.startsWith('- '))
  if (isList) {
    const items = lines.map(l => `<li>${applyBoldContent(escapeHtmlContent(l.slice(2)))}</li>`).join('')
    return `<ul style="margin:0 0 16px;padding-left:20px;font-size:15px;color:#444;line-height:1.9;">${items}</ul>`
  }
  const html = lines.map(l => applyBoldContent(escapeHtmlContent(l))).join('<br>')
  return `<p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">${html}</p>`
}

function renderBodyTextContent(bodyText: string): string {
  const blocks = bodyText.split(/\n\s*\n/).map(b => b.trim()).filter(b => b.length > 0)
  return blocks.map(renderBodyBlockContent).join('')
}

function renderCampaignEmailHtml(content: CampaignTemplateContent): string {
  const badgeHtml = content.badgeText
    ? `<span style="display:inline-block;background:#BCE34F;color:#0A0A93;font-weight:800;font-size:12px;padding:4px 12px;border-radius:999px;margin-bottom:16px;">${escapeHtmlContent(content.badgeText)}</span>`
    : ''
  const ctaHtml = (content.ctaLabel && content.ctaUrl)
    ? `<a href="${escapeHtmlContent(content.ctaUrl)}" style="display:inline-block;background:linear-gradient(135deg,#0A0A93,#008BFE);color:#fff;text-decoration:none;padding:12px 28px;border-radius:10px;font-weight:700;font-size:14px;">${escapeHtmlContent(content.ctaLabel)}</a>`
    : ''

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f8f9ff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <div style="max-width:480px;margin:40px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.07);">
    <div style="height:4px;background:linear-gradient(90deg,#0A0A93,#09C0E0,#BCE34F);"></div>
    <div style="padding:40px 32px;">
      <h1 style="margin:0 0 6px;font-size:22px;font-weight:800;color:#0A0A93;">DizPara</h1>
      <p style="margin:0 0 28px;font-size:13px;color:#888;">dizpara.com</p>
      ${badgeHtml}
      <h2 style="margin:8px 0 12px;font-size:18px;font-weight:700;color:#111;">${escapeHtmlContent(content.title)}</h2>
      ${renderBodyTextContent(content.bodyText)}
      ${ctaHtml}
    </div>
  </div>
</body>
</html>`
}
```

- [ ] **Step 2: Trocar a query do template**

Localizar:

```typescript
  const { data: template, error: templErr } = await ctx.adminClient
    .from('platform_campaign_templates')
    .select('id, subject, html_body')
    .eq('id', templateId)
    .single()
  if (templErr || !template) return jsonResponse({ error: 'Template não encontrado' }, 404, req)
```

Substituir por:

```typescript
  const { data: template, error: templErr } = await ctx.adminClient
    .from('platform_campaign_templates')
    .select('id, subject, title, badge_text, body_text, cta_label, cta_url')
    .eq('id', templateId)
    .single()
  if (templErr || !template) return jsonResponse({ error: 'Template não encontrado' }, 404, req)
```

- [ ] **Step 3: Trocar o uso de `template.html_body` pela renderização**

Localizar dentro do loop `for (const recipient of audience)`:

```typescript
    const html = appendUnsubscribeFooter(template.html_body, unsubscribeUrl)
```

Substituir por:

```typescript
    const renderedHtml = renderCampaignEmailHtml({
      title: template.title,
      badgeText: template.badge_text,
      bodyText: template.body_text,
      ctaLabel: template.cta_label,
      ctaUrl: template.cta_url,
    })
    const html = appendUnsubscribeFooter(renderedHtml, unsubscribeUrl)
```

- [ ] **Step 4: Commit (deploy da function fica pro Task 6)**

```bash
git add supabase/functions/send-platform-campaign/index.ts
git commit -m "feat(email): send-platform-campaign usa renderCampaignEmailHtml em vez de html_body"
```

---

### Task 5: Redesenhar `TemplateModal` em `AdminCampaigns.tsx`

**Files:**
- Modify: `src/pages/admin/AdminCampaigns.tsx`

**Contexto:** `TemplateModal` (função local no mesmo arquivo) tem hoje 3 campos (categoria, assunto, `html_body` numa textarea) num `Dialog` `max-w-lg`. Vai ganhar 6 campos (categoria, assunto, título, selo, corpo, botão-texto, botão-link) organizados em duas colunas — formulário à esquerda, prévia em `<iframe>` à direita — num `Dialog` `max-w-3xl`.

- [ ] **Step 1: Adicionar o import da função de renderização**

Localizar o bloco de imports no topo do arquivo:

```tsx
import { getPlatformCampaignAudienceCount, sendPlatformCampaign } from '@/lib/admin'
```

Adicionar logo abaixo:

```tsx
import { renderCampaignEmailHtml } from '@/lib/campaignTemplateRender'
```

- [ ] **Step 2: Substituir a função `TemplateModal` inteira**

Localizar a função `TemplateModal` completa (do `function TemplateModal({` até o `}` que a fecha, antes do fim do arquivo) e substituir por:

```tsx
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
  const [submitting, setSubmitting] = useState(false)

  // Sincroniza o form sempre que um template diferente é aberto pra edição —
  // mesmo padrão de UserEditModal (AdminUsers.tsx), useEffect keyed no id do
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
    }
  }, [template?.id])

  function reset() {
    setCategory('novidade'); setSubject(''); setTitle('')
    setBadgeText(''); setBodyText(''); setCtaLabel(''); setCtaUrl('')
  }

  const previewHtml = renderCampaignEmailHtml({
    title: title || '(título do e-mail)',
    badgeText: badgeText.trim() || null,
    bodyText: bodyText || '(corpo do e-mail)',
    ctaLabel: ctaLabel.trim() || null,
    ctaUrl: ctaUrl.trim() || null,
  })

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
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Prévia</label>
            <div className="rounded-lg border overflow-hidden bg-muted/30" style={{ height: 420 }}>
              <iframe
                title="Prévia do e-mail"
                srcDoc={previewHtml}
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
```

- [ ] **Step 3: Build local**

Run: `pnpm build`
Expected: sem erros de TypeScript (o erro apontado no Task 3, Step 2 já não existe mais).

- [ ] **Step 4: Rodar toda a suíte de testes**

Run: `pnpm test`
Expected: todos os testes passam, incluindo os novos de `campaignTemplateRender` (Task 2).

- [ ] **Step 5: Commit**

```bash
git add src/pages/admin/AdminCampaigns.tsx
git commit -m "feat(admin): editor estruturado de template com previa ao vivo em iframe"
```

---

### Task 6: Deploy e verificação ao vivo

- [ ] **Step 1: Confirmar tudo commitado e pushar**

```bash
git status -sb
git push origin main
```

Expected: `git status -sb` mostra zero commits ahead depois do push.

- [ ] **Step 2: Deploy da migration 445 (dry-run + aplicação real)**

Enviar `supabase/migrations/445_campaign_template_structured_fields.sql` por SFTP pra `/root/445_campaign_template_structured_fields.sql` no servidor (<IP-DO-VPS: ver Acessos/Servidor VPS.md>, path relativo por causa do jail do SFTP), depois:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'BEGIN;' -f /dev/stdin -c 'ROLLBACK;' < /root/445_campaign_template_structured_fields.sql
```

Expected: sequência de `ALTER TABLE`/`UPDATE`/`ALTER TABLE` seguida de `ROLLBACK`, sem erro. Depois aplicar de verdade:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f /dev/stdin < /root/445_campaign_template_structured_fields.sql
```

Confirmar os 5 templates migrados corretamente:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT subject, title, badge_text IS NOT NULL AS tem_selo, cta_label, cta_url FROM public.platform_campaign_templates ORDER BY created_at;"
```

Expected: 5 linhas, cada uma com `title` preenchido e `cta_label`/`cta_url` corretos (só a linha da "Oferta especial" tem `tem_selo = t`).

- [ ] **Step 3: Deploy da Edge Function `send-platform-campaign`**

Fazer backup do arquivo atual no servidor, depois SFTP do novo `index.ts` (path relativo, depois mover via `ssh exec`) pra `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/send-platform-campaign/index.ts`, depois:

```bash
cd /etc/easypanel/projects/dizpara/supabase/code/supabase/code
docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions
docker inspect dizpara_supabase-functions-1 --format "{{.State.Status}}"
```

Expected: `running`.

- [ ] **Step 4: Deploy do frontend**

Disparar o deploy do serviço `dizpara-front` no Easypanel (deployment hook por token, já usado nas frentes anteriores) → aguardar o container novo ficar saudável → comparar o hash do bundle servido (`curl https://dizpara.com/ | grep index-`) com o hash do `pnpm build` local mais recente.

- [ ] **Step 5: Verificação ao vivo — os 5 templates existentes abrem corretos no editor novo**

Logar como superadmin (conta de teste em `Acessos/DizPara.md`), abrir `/admin/campanhas`, abrir cada um dos 5 templates pra edição e confirmar visualmente:
- Título, selo (só na "Oferta especial"), corpo e botão aparecem preenchidos e corretos.
- A prévia à direita mostra o e-mail com a marca do DizPara.
- O template "5 dicas" mostra a lista com marcadores na prévia (não texto corrido).

- [ ] **Step 6: Verificação ao vivo — prévia atualiza em tempo real**

Editar o campo "Título" de um template e confirmar que a prévia no `<iframe>` muda imediatamente, sem precisar salvar. Repetir rapidamente pro corpo e pro botão.

- [ ] **Step 7: Verificação ao vivo — envio real bate com a prévia**

Criar um template de teste novo (título, corpo com uma lista e negrito, botão), conferir a prévia, clicar "Enviar agora", confirmar que o e-mail recebido (mesma conta de teste usada na Frente 3) é visualmente idêntico à prévia mostrada no editor. Depois, excluir esse template de teste.
