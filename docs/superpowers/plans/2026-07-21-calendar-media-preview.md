# Calendário — Preview de Mídia no Painel Lateral Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mostrar miniatura de mídia e um preview de texto (assunto/corpo) em cada card de campanha dentro do painel lateral do calendário (`/calendar`), sem alterar o grid mensal compacto.

**Architecture:** Mudança contida a um único arquivo (`src/pages/CalendarPage.tsx`): estende a query Supabase e a interface local com 4 colunas que já existem em `campaigns`, adiciona uma função pura de derivação de texto, e substitui o quadrado de ícone-de-canal (32px) do card do painel lateral por um quadrado maior (64px) que renderiza imagem real, ícone de tipo de mídia, ou o ícone de canal como fallback — nessa ordem de prioridade.

**Tech Stack:** React 19 + TypeScript, TanStack Query (já usado), Tailwind, `@phosphor-icons/react` (ícones já importados no arquivo).

## Global Constraints

- **Arquivo único**: `src/pages/CalendarPage.tsx`. Nenhum outro arquivo é criado ou modificado.
- **Grid mensal intocado**: nenhuma mudança em `buildGrid()`, nos "chips" pequenos das células do dia (linhas ~379-399), nem no `MAX_CHIPS`/lógica de contagem. Esta é a exigência mais importante do spec — a densidade do grid mensal não pode diminuir.
- **Sem migration, sem mudança de backend**: os 4 campos usados (`media_url`, `media_type`, `subject`, `body_text`) já existem em `DbCampaign` (`src/types/database.ts`).
- **Sem teste automatizado novo** (decisão explícita do spec — mudança puramente visual, sem lógica de negócio nova além de uma função pura de truncamento de texto). Verificação via Playwright manual na última task.
- **Reusar ícones já importados**: `EnvelopeSimple`, `WhatsappLogo` (já importados). Para tipos de mídia não-imagem, importar apenas `VideoCamera` e `FileText` de `@phosphor-icons/react` (documento cobre também áudio — o app nunca produz `media_type === 'audio'`, qualquer arquivo não-imagem/não-vídeo é classificado como `'document'` em `CampaignCreateModal.tsx`).
- **Consistência visual**: manter `rounded-lg` (mesmo raio já usado no quadrado de ícone existente, linha 493) e a mesma paleta de cores do resto do arquivo (`text-brand-blue`, `text-green-600`, `text-muted-foreground`).

## File Structure

| Arquivo | Responsabilidade |
|---|---|
| `src/pages/CalendarPage.tsx` (modify) | Único arquivo tocado — interface `CalendarCampaign`, query Supabase, nova função `previewText()`, e o card do painel lateral (miniatura + linha de texto). |

---

### Task 1: Estender interface e query com os campos de mídia/texto

**Files:**
- Modify: `src/pages/CalendarPage.tsx:18-27` (interface `CalendarCampaign`)
- Modify: `src/pages/CalendarPage.tsx:106` (query Supabase)

**Interfaces:**
- Produces: `CalendarCampaign` ganha 4 campos novos opcionais: `media_url: string | null`, `media_type: string | null`, `subject: string | null`, `body_text: string | null`, `body_variants: { body: string }[] | null` — consumidos pela Task 2 (`previewText()`) e Task 3 (renderização da miniatura).

- [ ] **Step 1: Estender a interface `CalendarCampaign`**

Encontre este bloco exato:

```typescript
interface CalendarCampaign {
  id: string
  name: string
  channel: CampaignChannel
  status: CampaignStatus
  scheduled_at: string | null
  created_at: string
  sent_count: number
  total_recipients: number
}
```

Substitua por:

```typescript
interface CalendarCampaign {
  id: string
  name: string
  channel: CampaignChannel
  status: CampaignStatus
  scheduled_at: string | null
  created_at: string
  sent_count: number
  total_recipients: number
  media_url: string | null
  media_type: string | null
  subject: string | null
  body_text: string | null
  body_variants: { body: string }[] | null
}
```

- [ ] **Step 2: Estender o `.select()` da query**

Encontre esta linha exata:

```typescript
        .select('id, name, channel, status, scheduled_at, created_at, sent_count, total_recipients')
```

Substitua por:

```typescript
        .select('id, name, channel, status, scheduled_at, created_at, sent_count, total_recipients, media_url, media_type, subject, body_text, body_variants')
```

- [ ] **Step 3: Verificar com tsc**

Rode: `npx tsc --noEmit`
Esperado: PASS (os novos campos são opcionais/nuláveis, não quebram nenhum uso existente de `CalendarCampaign`).

- [ ] **Step 4: Commit**

```bash
git add src/pages/CalendarPage.tsx
git commit -m "feat(calendar): adiciona campos de midia e texto na query do calendario"
```

---

### Task 2: Função `previewText()` — deriva o texto de preview do card

**Files:**
- Modify: `src/pages/CalendarPage.tsx` (nova função, próxima às outras funções auxiliares do arquivo)

**Interfaces:**
- Consumes: `CalendarCampaign` (Task 1).
- Produces: `previewText(c: CalendarCampaign): string | null` — consumida pela Task 4 (renderização da linha de preview).

- [ ] **Step 1: Adicionar a função**

Encontre a função `formatTime` (bloco exato):

```typescript
// Formata hora de scheduled_at quando não é meia-noite (hora real foi definida)
function formatTime(iso: string | null): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (d.getHours() === 0 && d.getMinutes() === 0) return null
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}
```

Adicione, imediatamente depois (mesmo nível, antes do `type FilterChannel = ...`):

```typescript

// Deriva o texto de preview do card: assunto (email) ou início do corpo
// (WhatsApp — com fallback pra primeira variante A/B/C se body_text estiver
// vazio). Trunca em 40 caracteres pra caber numa linha sem quebrar o layout.
function previewText(c: CalendarCampaign): string | null {
  const raw = c.channel === 'email'
    ? c.subject
    : (c.body_text || c.body_variants?.[0]?.body) ?? null
  const text = (raw ?? '').trim()
  if (!text) return null
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}
```

**Nota:** `(c.body_text || c.body_variants?.[0]?.body) ?? null` — JavaScript não permite combinar `||` e `??` sem parênteses explícitos ao redor de um dos dois (é `SyntaxError`, não uma questão de precedência). Os parênteses aqui são obrigatórios, não estilísticos.

- [ ] **Step 2: Verificar com tsc**

Rode: `npx tsc --noEmit`
Esperado: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/pages/CalendarPage.tsx
git commit -m "feat(calendar): adiciona previewText para derivar texto de preview do card"
```

---

### Task 3: Miniatura de mídia no card do painel lateral

**Files:**
- Modify: `src/pages/CalendarPage.tsx` (state novo + bloco JSX do ícone/miniatura dentro do `.map()` do painel lateral)

**Interfaces:**
- Consumes: `CalendarCampaign.media_url`/`media_type` (Task 1).

- [ ] **Step 1: Importar os 2 ícones novos**

Encontre o bloco de import de ícones (linhas 4-10):

```typescript
import {
  CaretLeft, CaretRight,
  EnvelopeSimple, WhatsappLogo,
  CalendarBlank, MegaphoneSimple,
  CheckCircle, Clock, ArrowClockwise, XCircle,
  Plus,
} from '@phosphor-icons/react'
```

Substitua por:

```typescript
import {
  CaretLeft, CaretRight,
  EnvelopeSimple, WhatsappLogo,
  CalendarBlank, MegaphoneSimple,
  CheckCircle, Clock, ArrowClockwise, XCircle,
  Plus, VideoCamera, FileText,
} from '@phosphor-icons/react'
```

- [ ] **Step 2: Adicionar state pra imagens quebradas**

Encontre este bloco exato (dentro de `export default function CalendarPage()`, junto aos outros `useState`):

```typescript
  const [panelTab,      setPanelTab]      = useState<PanelTab>('all')
```

Substitua por:

```typescript
  const [panelTab,      setPanelTab]      = useState<PanelTab>('all')
  const [brokenImageIds, setBrokenImageIds] = useState<Set<string>>(new Set())
```

- [ ] **Step 3: Substituir o quadrado de ícone pela miniatura**

Encontre este bloco exato (dentro do `.map()` da lista de campanhas do painel lateral):

```typescript
                        <div className="flex items-start gap-2.5">
                          <div className={[
                            'w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5',
                            isEmail ? 'bg-brand-blue/10' : 'bg-green-100 dark:bg-green-950/40',
                          ].join(' ')}>
                            {isEmail
                              ? <EnvelopeSimple size={14} className="text-brand-blue" weight="fill" />
                              : <WhatsappLogo   size={14} className="text-green-600"   weight="fill" />
                            }
                          </div>
```

Substitua por:

```typescript
                        <div className="flex items-start gap-2.5">
                          {c.media_type === 'image' && c.media_url && !brokenImageIds.has(c.id) ? (
                            <img
                              src={c.media_url}
                              alt=""
                              className="w-16 h-16 rounded-lg object-cover flex-shrink-0"
                              onError={() => setBrokenImageIds(prev => new Set(prev).add(c.id))}
                            />
                          ) : (
                            <div className={[
                              'w-16 h-16 rounded-lg flex items-center justify-center flex-shrink-0',
                              isEmail ? 'bg-brand-blue/10' : 'bg-green-100 dark:bg-green-950/40',
                            ].join(' ')}>
                              {c.media_type === 'video'
                                ? <VideoCamera size={20} className={isEmail ? 'text-brand-blue' : 'text-green-600'} weight="fill" />
                                : c.media_type === 'document'
                                ? <FileText size={20} className={isEmail ? 'text-brand-blue' : 'text-green-600'} weight="fill" />
                                : isEmail
                                ? <EnvelopeSimple size={14} className="text-brand-blue" weight="fill" />
                                : <WhatsappLogo   size={14} className="text-green-600"   weight="fill" />
                              }
                            </div>
                          )}
```

Note: a linha `mt-0.5` do wrapper original foi removida — com o quadrado passando de 32px pra 64px, o alinhamento superior manual não é mais necessário (o `items-start` do container pai já alinha bem os dois blocos de altura diferente).

- [ ] **Step 4: Verificar com tsc e build**

Rode: `npx tsc --noEmit && npm run build`
Esperado: ambos PASS.

- [ ] **Step 5: Commit**

```bash
git add src/pages/CalendarPage.tsx
git commit -m "feat(calendar): miniatura de midia no card do painel lateral do calendario"
```

---

### Task 4: Linha de preview de texto no card do painel lateral

**Files:**
- Modify: `src/pages/CalendarPage.tsx` (bloco JSX do texto do card, dentro do mesmo `.map()` da Task 3)

**Interfaces:**
- Consumes: `previewText()` (Task 2).

- [ ] **Step 1: Adicionar a chamada de `previewText` no corpo do `.map()`**

Encontre este bloco exato (declaração das variáveis locais de cada campanha no `.map()`):

```typescript
                selectedCampaigns.map(c => {
                  const sm      = STATUS_META[c.status]
                  const isEmail = c.channel === 'email'
                  const rate    = c.total_recipients > 0
                    ? Math.round((c.sent_count / c.total_recipients) * 100)
                    : null
                  const time = formatTime(c.scheduled_at)
```

Substitua por:

```typescript
                selectedCampaigns.map(c => {
                  const sm      = STATUS_META[c.status]
                  const isEmail = c.channel === 'email'
                  const rate    = c.total_recipients > 0
                    ? Math.round((c.sent_count / c.total_recipients) * 100)
                    : null
                  const time    = formatTime(c.scheduled_at)
                  const preview = previewText(c)
```

- [ ] **Step 2: Renderizar a linha de preview**

Encontre este bloco exato (nome da campanha + horário, dentro do card):

```typescript
                          <div className="flex-1 min-w-0">
                            <div className="flex items-start justify-between gap-1">
                              <p className="text-sm font-semibold truncate group-hover:text-brand-blue transition-colors">
                                {c.name}
                              </p>
                              {time && (
                                <span className="text-[10px] text-muted-foreground font-mono flex-shrink-0 mt-0.5">
                                  {time}
                                </span>
                              )}
                            </div>
                            <span className={`flex items-center gap-1 text-[10px] font-medium mt-0.5 ${sm.color}`}>
                              {sm.icon} {sm.label}
                            </span>
```

Substitua por:

```typescript
                          <div className="flex-1 min-w-0">
                            <div className="flex items-start justify-between gap-1">
                              <p className="text-sm font-semibold truncate group-hover:text-brand-blue transition-colors">
                                {c.name}
                              </p>
                              {time && (
                                <span className="text-[10px] text-muted-foreground font-mono flex-shrink-0 mt-0.5">
                                  {time}
                                </span>
                              )}
                            </div>
                            {preview && (
                              <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                                {preview}
                              </p>
                            )}
                            <span className={`flex items-center gap-1 text-[10px] font-medium mt-0.5 ${sm.color}`}>
                              {sm.icon} {sm.label}
                            </span>
```

- [ ] **Step 3: Verificar com tsc e build**

Rode: `npx tsc --noEmit && npm run build`
Esperado: ambos PASS.

- [ ] **Step 4: Commit**

```bash
git add src/pages/CalendarPage.tsx
git commit -m "feat(calendar): linha de preview de texto no card do painel lateral"
```

---

### Task 5: Verificação funcional real (Playwright)

**Files:** nenhum (task de verificação, sem código novo)

- [ ] **Step 1: Navegar até `/calendar` numa sessão autenticada**

Usar a mesma conta de teste já usada em verificações anteriores desta sessão (`Acessos/DizPara.md`).

- [ ] **Step 2: Confirmar os 5 cenários do spec**

- Clicar num dia com campanha WhatsApp que tenha `media_type = 'image'` e `media_url` válido → confirmar que a miniatura real aparece (não o ícone de canal).
- Clicar num dia com campanha de mídia tipo vídeo ou documento (se existir alguma no ambiente de teste, ou criar uma campanha de teste com esse tipo de mídia) → confirmar ícone de câmera/documento no quadrado, não uma tentativa de imagem quebrada.
- Clicar num dia com campanha sem mídia nenhuma → confirmar que o quadrado mostra o ícone de canal (envelope/WhatsApp), igual ao comportamento anterior a esta feature.
- Clicar num dia com campanha cujo assunto/corpo tenha mais de 40 caracteres → confirmar truncamento com "…" numa única linha, sem quebrar o layout do card.
- Confirmar visualmente que o **grid mensal** (as células pequenas, sem clicar em nenhum dia) está pixel-a-pixel idêntico ao comportamento anterior a esta feature — nenhuma miniatura, nenhum texto extra ali.

- [ ] **Step 3: Reportar qualquer desvio encontrado antes de considerar a feature concluída**

Se algum dos 5 cenários acima não corresponder ao esperado, corrigir antes de finalizar — não há tarefa de "deploy" nesta feature (é só frontend, segue o fluxo normal de git push + Easypanel já estabelecido no projeto, fora do escopo deste plano).
