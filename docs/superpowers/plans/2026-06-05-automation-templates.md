# Templates de Automação Pré-prontos — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adicionar uma galeria de templates pré-prontos na tela de Automações que permite criar automações comuns em 1 clique, com pré-preenchimento do formulário.

**Architecture:** Novo arquivo `src/data/automationTemplates.ts` com definições dos templates (mesmo padrão de `campaignTemplates.ts`). Seção "Templates" adicionada no topo da tela `Automations.tsx`, antes da lista de automações. Ao clicar num template, o estado do formulário de criação é pré-preenchido e o painel de criação é aberto automaticamente. Nenhuma migração de banco necessária — templates são apenas dados do frontend.

**Tech Stack:** TypeScript, React, componentes shadcn/ui existentes (padrão visual do sistema).

---

## Arquivos

- **Criar:** `src/data/automationTemplates.ts` — definições dos templates
- **Modificar:** `src/pages/Automations.tsx` — galeria de templates + pré-preenchimento

---

## Task 1: Criar automationTemplates.ts

**Files:** `src/data/automationTemplates.ts`

- [ ] **Step 1: Criar o arquivo de templates**

Conteúdo de `src/data/automationTemplates.ts`:

```typescript
import type { TriggerEventType, TriggerActionType } from '@/types/database'

export interface AutomationTemplate {
  id: string
  name: string
  description: string
  icon: string          // Emoji para ícone visual
  color: string         // Cor tailwind para destaque (ex: 'text-green-500')
  bgColor: string       // Fundo tailwind (ex: 'bg-green-500/10')
  badge?: string        // Badge opcional (ex: 'Pro' ou 'Popular')
  event_type: TriggerEventType
  conditions?: Record<string, unknown>
  action_type: TriggerActionType
  action_payload: Record<string, unknown>
  suggested_name: string
  plan_required?: 'pro' | 'business'
}

export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  // ── Boas-vindas ────────────────────────────────────────────────────────────
  {
    id: 'welcome-whatsapp',
    name: 'Boas-vindas no WhatsApp',
    description: 'Envia mensagem automática quando um novo lead é capturado.',
    icon: '👋',
    color: 'text-green-600 dark:text-green-400',
    bgColor: 'bg-green-500/10',
    badge: 'Popular',
    event_type: 'lead_created',
    action_type: 'send_whatsapp',
    action_payload: {
      message: 'Olá, {nome}! 👋\n\nVi que você tem interesse nos nossos serviços e gostaria de saber mais sobre como posso ajudar!\n\nQual o melhor momento para conversarmos? 📅',
    },
    suggested_name: 'Boas-vindas no WhatsApp',
  },
  {
    id: 'welcome-email',
    name: 'Boas-vindas por Email',
    description: 'Envia email de apresentação quando um lead é criado.',
    icon: '📧',
    color: 'text-brand-blue',
    bgColor: 'bg-brand-blue/10',
    event_type: 'lead_created',
    action_type: 'send_email',
    action_payload: {
      subject: 'Olá, {nome}! Bem-vindo(a) 👋',
      message: '<p>Olá, {nome}!</p><p>Que ótimo ter você aqui! Gostaríamos de apresentar nossos serviços e entender como podemos ajudar o seu negócio.</p><p>Entre em contato para marcarmos uma conversa!</p>',
    },
    suggested_name: 'Boas-vindas por Email',
  },

  // ── Follow-up ──────────────────────────────────────────────────────────────
  {
    id: 'followup-form',
    name: 'Follow-up após formulário',
    description: 'Envia WhatsApp quando alguém preenche seu formulário de captura.',
    icon: '📋',
    color: 'text-teal-600 dark:text-teal-400',
    bgColor: 'bg-teal-500/10',
    badge: 'Popular',
    event_type: 'form_submitted',
    action_type: 'send_whatsapp',
    action_payload: {
      message: 'Oi, {nome}! Acabei de receber seu contato pelo formulário. 😊\n\nPosso te ligar agora ou prefere continuarmos por aqui?\n\nQual seria o melhor horário para conversarmos?',
    },
    suggested_name: 'Resposta imediata ao formulário',
  },
  {
    id: 'tag-hot-lead',
    name: 'Marcar lead quente',
    description: 'Adiciona tag "quente" automaticamente quando um lead chega com score alto.',
    icon: '🔥',
    color: 'text-orange-600 dark:text-orange-400',
    bgColor: 'bg-orange-500/10',
    event_type: 'lead_created',
    conditions: { min_score: 70 },
    action_type: 'add_tag',
    action_payload: { tag: 'quente' },
    suggested_name: 'Tag: lead quente (score 70+)',
  },

  // ── Qualificação ──────────────────────────────────────────────────────────
  {
    id: 'ai-qualify',
    name: 'Qualificação por IA',
    description: 'Claude analisa a resposta do lead e atualiza o score automaticamente.',
    icon: '🤖',
    color: 'text-purple-600 dark:text-purple-400',
    bgColor: 'bg-purple-500/10',
    badge: 'Pro',
    event_type: 'message_received',
    action_type: 'ai_qualify_lead',
    action_payload: {},
    suggested_name: 'Qualificação automática por IA',
    plan_required: 'pro',
  },
  {
    id: 'qualify-status',
    name: 'Mover para qualificado',
    description: 'Quando uma tag "interesse" é adicionada, move o lead para "Qualificado".',
    icon: '✅',
    color: 'text-green-600 dark:text-green-400',
    bgColor: 'bg-green-500/10',
    event_type: 'tag_added',
    conditions: { tag: 'interesse' },
    action_type: 'change_status',
    action_payload: { status: 'qualificado' },
    suggested_name: 'Lead com interesse → Qualificado',
  },

  // ── Reativação ────────────────────────────────────────────────────────────
  {
    id: 'reactivation-whatsapp',
    name: 'Reativação de lead frio',
    description: 'Envia WhatsApp quando lead é marcado como "descartado" para uma última tentativa.',
    icon: '♻️',
    color: 'text-amber-600 dark:text-amber-400',
    bgColor: 'bg-amber-500/10',
    event_type: 'lead_status_changed',
    conditions: { status_to: 'descartado' },
    action_type: 'send_whatsapp',
    action_payload: {
      message: 'Oi, {nome}! Tudo bem?\n\nSei que o momento pode não ter sido ideal antes, mas queria saber se ainda podemos ajudar de alguma forma.\n\nQualquer coisa, estou por aqui! 😊',
    },
    suggested_name: 'Última tentativa — lead descartado',
  },
  {
    id: 'note-on-qualify',
    name: 'Nota automática na qualificação',
    description: 'Registra nota automática quando lead é qualificado para histórico.',
    icon: '📝',
    color: 'text-yellow-600 dark:text-yellow-400',
    bgColor: 'bg-yellow-500/10',
    event_type: 'lead_status_changed',
    conditions: { status_to: 'qualificado' },
    action_type: 'add_note',
    action_payload: { note: 'Lead qualificado automaticamente em {data}. Próximo passo: enviar proposta.' },
    suggested_name: 'Nota ao qualificar lead',
  },

  // ── Webhook / Integração ──────────────────────────────────────────────────
  {
    id: 'webhook-new-lead',
    name: 'Notificar sistema externo',
    description: 'Envia dados do novo lead para seu CRM, Zapier ou Make via webhook.',
    icon: '🔗',
    color: 'text-slate-600 dark:text-slate-400',
    bgColor: 'bg-slate-500/10',
    event_type: 'lead_created',
    action_type: 'send_webhook',
    action_payload: {
      url: '',
      payload: { lead_id: '{lead_id}', name: '{nome}', email: '{email}', phone: '{telefone}' },
    },
    suggested_name: 'Webhook: novo lead para CRM',
  },
]

export const TEMPLATE_CATEGORIES_AUTO = [
  { key: 'boas-vindas', label: 'Boas-vindas', ids: ['welcome-whatsapp', 'welcome-email'] },
  { key: 'follow-up', label: 'Follow-up', ids: ['followup-form', 'tag-hot-lead'] },
  { key: 'qualificacao', label: 'Qualificação', ids: ['ai-qualify', 'qualify-status'] },
  { key: 'reativacao', label: 'Reativação', ids: ['reactivation-whatsapp', 'note-on-qualify'] },
  { key: 'integracao', label: 'Integração', ids: ['webhook-new-lead'] },
]
```

- [ ] **Step 2: Commit**

```bash
git add src/data/automationTemplates.ts
git commit -m "feat(automations): adicionar definições de templates de automação"
```

---

## Task 2: Adicionar galeria de templates no Automations.tsx

**Files:** `src/pages/Automations.tsx`

- [ ] **Step 1: Importar templates e ícones necessários**

Adicionar no topo do arquivo `Automations.tsx`:

```typescript
import { AUTOMATION_TEMPLATES } from '@/data/automationTemplates'
import { Cards, ArrowRight } from '@phosphor-icons/react'
```

- [ ] **Step 2: Adicionar estado para controlar se galeria está expandida**

Dentro do componente:

```typescript
const [showTemplates, setShowTemplates] = useState(true)
```

- [ ] **Step 3: Localizar onde criar nova automação é iniciado**

```bash
grep -n "setShowCreate\|showCreate\|Criar automação\|Nova automação" src/pages/Automations.tsx | head -10
```

- [ ] **Step 4: Criar função que aplica template ao formulário**

Adicionar a função dentro do componente (antes do return):

```typescript
function applyTemplate(template: typeof AUTOMATION_TEMPLATES[0]) {
  // Verificar plano necessário
  if (template.plan_required === 'pro' && plan !== 'pro' && plan !== 'business') {
    toast.error('Esta automação requer o plano Pro ou superior')
    return
  }
  // Pré-preencher o formulário — o form de criação tem setters para cada campo
  // Abre o painel de criação + seta os valores iniciais via estado controlado
  setNewTriggerName(template.suggested_name)
  setNewEventType(template.event_type)
  setNewActionType(template.action_type)
  setNewActionPayload(template.action_payload)
  if (template.conditions) setNewConditions(template.conditions)
  setShowCreate(true)
  setShowTemplates(false)
}
```

> **Nota para o implementador:** Os nomes `setNewTriggerName`, `setNewEventType`, etc. precisam corresponder aos estados reais do formulário de criação em `Automations.tsx`. Após ler o arquivo, adapte os nomes conforme o estado real.

- [ ] **Step 5: Adicionar o bloco de templates no JSX antes da lista de automações**

Localizar o elemento que renderiza a lista de automações e inserir antes dele:

```tsx
{/* Galeria de Templates */}
<div className="mb-6">
  <button
    onClick={() => setShowTemplates(v => !v)}
    className="flex items-center gap-2 text-sm font-semibold text-foreground mb-3 hover:text-brand-blue transition-colors"
  >
    <Cards size={16} weight="duotone" />
    Templates rápidos
    <span className="text-xs text-muted-foreground font-normal ml-1">
      — crie uma automação em 1 clique
    </span>
    <ArrowRight
      size={14}
      className={`ml-auto transition-transform ${showTemplates ? 'rotate-90' : ''}`}
    />
  </button>

  {showTemplates && (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
      {AUTOMATION_TEMPLATES.map(template => (
        <button
          key={template.id}
          onClick={() => applyTemplate(template)}
          className="relative text-left p-4 rounded-xl border border-border bg-card hover:border-brand-blue/40 hover:shadow-sm transition-all duration-150 group"
        >
          {template.badge && (
            <span className={`absolute top-3 right-3 text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
              template.badge === 'Pro'
                ? 'bg-purple-500/15 text-purple-600 dark:text-purple-400'
                : 'bg-brand-blue/15 text-brand-blue'
            }`}>
              {template.badge}
            </span>
          )}
          <div className={`w-8 h-8 rounded-lg flex items-center justify-center text-base mb-3 ${template.bgColor}`}>
            {template.icon}
          </div>
          <p className="text-sm font-semibold text-foreground leading-tight mb-1">
            {template.name}
          </p>
          <p className="text-xs text-muted-foreground leading-snug line-clamp-2">
            {template.description}
          </p>
        </button>
      ))}
    </div>
  )}
</div>
```

- [ ] **Step 6: Build e verificar sem erros**

```bash
pnpm build 2>&1 | grep "error TS" | head -10
```

- [ ] **Step 7: Testar visualmente**

```bash
pnpm dev
```

1. Navegar para `/automations`
2. Verificar que a galeria de templates aparece
3. Clicar num template → verificar que formulário é pré-preenchido e abre
4. Verificar que template "Pro" mostra badge correto e bloqueia se plano for básico
5. Verificar que o botão "Templates rápidos" recolhe/expande a galeria

- [ ] **Step 8: Commit**

```bash
git add src/pages/Automations.tsx
git commit -m "feat(automations): galeria de templates pré-prontos com 1 clique"
```
