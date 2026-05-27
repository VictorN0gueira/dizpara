# Responsividade Completa — DizPara
> **For agentic workers:** Use superpowers:executing-plans or superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** Tornar landing page e app autenticado totalmente responsivos para mobile, tablet e desktop sem quebrar nenhuma funcionalidade existente.

**Architecture:** Tailwind CSS breakpoints nativos (`sm` 640px, `md` 768px, `lg` 1024px). Nenhuma biblioteca de layout nova — apenas classes Tailwind responsivas e componentes React condicionais. Mudanças no `AppLayout` controlam toda a navegação mobile do app; cada página recebe ajustes pontuais de layout.

**Tech Stack:** React + Tailwind CSS + shadcn/ui + @phosphor-icons/react (já instalados)

---

## Breakpoints

| Nome | Largura | Comportamento |
|---|---|---|
| Mobile | < 768px | Bottom nav + drawer; tabelas viram cards |
| Tablet | 768–1023px | Sidebar colapsa para ícones (56px); layout de 2 colunas |
| Desktop | ≥ 1024px | Comportamento atual — sem mudança |

---

## 1. AppLayout + Sidebar + Header

### Sidebar
- **Desktop** (≥ 1024px): comportamento atual, sem mudança
- **Tablet** (768–1023px): largura fixa `w-14` (56px), só ícones, sem labels, sem grupos
- **Mobile** (< 768px): `hidden` — completamente escondida

### Bottom Navigation (mobile only — `md:hidden`)
Barra fixa `fixed bottom-0 left-0 right-0 z-40` com 5 itens:

| Item | Ícone | Rota |
|---|---|---|
| Dashboard | `ChartBar` | `/dashboard` |
| Leads | `Users` | `/leads` |
| Pipeline | `Kanban` | `/pipeline` |
| Campanhas | `MegaphoneSimple` | `/campaigns` |
| Mais | `List` | abre Drawer |

Item ativo: cor `brand-cyan`, fundo `brand-cyan/10`. Item inativo: `text-muted-foreground`.

### Drawer "Mais" (Sheet do shadcn/ui, side="bottom")
Itens secundários em grade 2×N:
- Automações, Calendário, Grupos, Smart Lists, Formulários, Conexões, Planos, Configurações
- Rodapé do drawer: Avatar + nome do usuário + botão Sair

### Header (mobile)
- Breadcrumb: truncado com `truncate max-w-[140px]`
- Barra de uso de leads (`hidden md:flex`): já oculta, sem mudança
- Sino e avatar: permanecem
- Adicionar `pb-16 md:pb-0` no `<main>` do AppLayout para compensar a bottom nav

---

## 2. Página de Leads

### Mobile (< 768px)
Substituir `<table>` por lista de cards:

```
┌─────────────────────────────────┐
│ [JV]  João Victor         [87]  │
│       81987348633               │
│       ● Qualificado             │
└─────────────────────────────────┘
```

- Avatar com iniciais (gradiente brand)
- Nome em `font-semibold`
- Telefone em `text-muted-foreground text-sm`
- Badge de status colorido
- Badge de score (cor por faixa: verde ≥80, amarelo ≥50, vermelho <50)
- Toque no card abre `LeadDetailModal` existente
- Botão de ação (3 pontos) no canto direito do card
- Barra de busca e filtros: permanecem no topo, layout responsivo

### Tablet/Desktop (≥ 768px)
Tabela atual — sem mudança.

---

## 3. Pipeline Kanban

### Mobile + Tablet (< 1024px)
Substituir layout horizontal por **abas de coluna**:

- Tabs horizontais no topo: `Novo (0) · Em Contato (1) · Qualificado (0) · Descartado (0)`
- Tab ativa: sublinhado + cor da coluna
- Conteúdo: scroll vertical com cards da coluna ativa
- Cards recebem botões de mover: `← [coluna anterior]` e `[próxima coluna] →`
- Botão "+ Adicionar lead" na coluna ativa
- Drag-and-drop desativado em mobile (complexidade vs. ganho)

### Desktop (≥ 1024px)
Kanban horizontal atual — sem mudança.

---

## 4. Campanhas

### Mobile (< 768px)
Lista de cards similar ao Leads:
- Nome da campanha + badge de status + canal (WhatsApp/Email)
- Progresso enviados/total
- Data de criação
- Toque abre `CampaignDetail`

### Tablet/Desktop (≥ 768px)
Tabela atual — sem mudança.

---

## 5. Dashboard

Grid de métricas:
- Desktop: `grid-cols-4`
- Tablet: `grid-cols-2`
- Mobile: `grid-cols-2` (cards menores) ou `grid-cols-1` para cards com gráfico

Gráficos (Recharts): `width="100%"` com `ResponsiveContainer` — verificar se já está configurado; ajustar se necessário.

---

## 6. Demais Páginas do App

| Página | Ajuste |
|---|---|
| Settings | Seções de formulário: `grid-cols-1` em mobile, `grid-cols-2` em md+ |
| Connections | Cards de integrações: 1 coluna em mobile |
| Billing | Planos empilhados verticalmente em mobile |
| Automations | Lista de triggers: `flex-col` em mobile |
| Forms | Lista de formulários: cards em mobile |
| Groups / SmartLists | Cards em mobile |
| CalendarPage | Verificar responsividade do calendário |
| CampaignDetail | Tabs de seções já responsivos; gráfico com `ResponsiveContainer` |
| LeadGroupDetail | Cards de leads em mobile |

---

## 7. Modais (global)

Todos os `DialogContent` do shadcn/ui:
- Adicionar `max-h-[90dvh] overflow-y-auto` 
- `w-[calc(100%-2rem)] sm:w-full` para não colar nas bordas
- Padding interno: `p-4 sm:p-6`
- Verificar: LeadDetailModal, LeadFormModal, CampaignCreateModal, AvatarCropModal, PipelineStagesSheet, LeadSearchModal, ScheduledSearchReportModal

---

## 8. Landing Page

### Navbar Mobile
- Esconder links de navegação (`hidden md:flex`)
- Exibir apenas: Logo + "Entrar" (link texto) + "Começar grátis →" (botão compacto)
- Menu hambúrguer: **não implementar** — links ficam no footer

### Hero
- Texto centralizado em mobile (`text-center sm:text-left`)
- CTAs: `flex-col sm:flex-row`
- Animação/demo: abaixo do texto em mobile, lado a lado em desktop

### Features
- Grid: `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3`
- Cards principais (4 primeiros): `grid-cols-1 md:grid-cols-2`

### Pricing
- Cards de planos: `grid-cols-1 md:grid-cols-3`
- Em mobile: empilhados, plano recomendado aparece primeiro

### KanbanDemo / CampaignAnimation
- `w-full max-w-full overflow-hidden`
- Scale reduzida se necessário via `transform scale-[0.85]` em mobile

### Seções de prova social / depoimentos
- Grid: `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3`

### Footer
- Multi-coluna → `grid-cols-2 sm:grid-cols-4`
- Links de navegação (Recursos, Preços, Blog) aparecem no footer em mobile

---

## 9. Componentes Utilitários Novos

| Componente | Arquivo | Descrição |
|---|---|---|
| `BottomNav` | `src/components/layout/BottomNav.tsx` | Barra de navegação inferior mobile |
| `MobileDrawer` | `src/components/layout/MobileDrawer.tsx` | Sheet "Mais" com itens secundários |

---

## 10. Itens de Qualidade e Teste

- Testar em viewport 375px (iPhone SE), 390px (iPhone 14), 768px (iPad), 1024px (iPad Pro landscape)
- Verificar que nenhum elemento ultrapassa a largura da tela (overflow-x hidden no body)
- Verificar que bottom nav não sobrepõe conteúdo (padding-bottom no main)
- Verificar que todos os modais abrem corretamente em mobile
- Verificar scroll em páginas longas com bottom nav fixo
- Garantir tap targets ≥ 44px (acessibilidade)
- Verificar dark mode em todos os novos componentes

---

## Fora de Escopo

- Gestos de swipe entre colunas do Kanban (complexidade desnecessária dado os botões de mover)
- App nativo (React Native / Capacitor)
- PWA / instalação na home screen
- Modo landscape específico para mobile
