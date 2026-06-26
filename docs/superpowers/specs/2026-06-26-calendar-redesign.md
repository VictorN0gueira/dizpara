# Calendar Redesign — Spec

**Data:** 2026-06-26  
**Status:** Aprovado  
**Escopo:** Frontend only — `src/pages/CalendarPage.tsx` apenas. Sem migrations, sem Edge Functions novas, sem novos arquivos de componentes.

---

## Objetivo

Transformar o Calendário de uma grade estática e quase vazia em uma ferramenta de planejamento de campanhas visualmente rica, com filtros, métricas e interações polidas — tudo a partir dos dados já carregados.

---

## Dados disponíveis (sem mudanças no backend)

A query existente já traz tudo necessário:
```ts
select('id, name, channel, status, scheduled_at, created_at, sent_count, total_recipients')
```

Campos usados pelas novas features:
- `status` → stats strip, dot de status por dia, cor da borda lateral dos chips, filtros
- `channel` → filtro canal, chips, tabs no painel
- `scheduled_at` → exibição de horário nos chips e no painel
- `sent_count / total_recipients` → barra de progresso no painel

---

## Arquitetura de componentes (tudo dentro de CalendarPage.tsx)

```
CalendarPage
  ├── StatsStrip         — 4 métricas derivadas via useMemo
  ├── FilterBar          — estado local: filterChannel + filterStatus
  ├── CalendarGrid
  │   ├── WeekdayHeader
  │   └── DayCell        — recebe dayCampaigns filtradas
  └── SidePanel          — tabs All/Email/WhatsApp dentro do painel
```

Nenhum componente precisa ser extraído para arquivo separado — o arquivo ficará abaixo de 700 linhas.

---

## Features em detalhe

### 1. Stats Strip

Uma linha de 4 cards imediatamente abaixo do header, derivada via `useMemo` dos `monthCampaigns`:

| Card | Métrica | Cor |
|------|---------|-----|
| Total | `monthCampaigns.length` | neutral |
| Agendadas | `status === 'agendada'` | amber |
| Concluídas | `status === 'concluida'` | green |
| Erros | `status === 'erro'` | red |

Layout: `flex gap-3`, cada card é `px-4 py-2.5 rounded-xl border bg-card` com número grande + label pequeno.

### 2. Filtros

Estado local: `filterChannel: 'all' | 'email' | 'whatsapp'` e `filterStatus: 'all' | 'agendada' | 'concluida' | 'erro'`.

Chips inline na mesma linha do header, alinhados à direita:
- Canal: `Todos · Email · WhatsApp`
- Status: `Todos · Agendada · Concluída · Erro`

Os filtros afetam `filteredCampaigns` (useMemo) que substitui `campaigns` na renderização do grid e do painel.

Resetar ao mudar de mês: `useEffect` zera os filtros quando `month` ou `year` muda.

### 3. Células do grid — DayCell

**Dot de status** no canto superior direito do número do dia:
- Lógica de prioridade: `erro > enviando > agendada > pausada > concluida > rascunho`
- Dot: `w-1.5 h-1.5 rounded-full` com cor mapeada do STATUS_META

**Chips redesenhados:**
- Estrutura: `border-l-2` colorido por status (não por canal) + ícone de canal + nome + hora (se agendada)
- Cores da borda esquerda por status: amber (agendada), green (concluida), red (erro), cyan (enviando), muted (rascunho/pausada)
- Fundo do chip: sempre `bg-muted/40` para neutralidade visual; a borda lateral dá a identidade de status
- Horário: `scheduled_at` formatado como `HH:mm` à direita, se presente

**Fundo da célula:**
- Dias com campanhas: `bg-brand-blue/[0.02]` (levíssimo tint para destacar sem poluir)
- Hover: `hover:bg-muted/40`
- Selected: `bg-brand-blue/5 ring-1 ring-inset ring-brand-blue/30` (mantido)

### 4. Painel lateral

**Tabs** dentro do painel: `Todos | Email | WhatsApp` via estado local `panelTab`.

**Cada item de campanha:**
- Ícone canal + nome + status badge + horário no canto direito
- Barra de progresso existente (mantida)
- `Link` para `/campaigns/:id` (mantido)

**Empty state por tab:** mensagem específica quando a tab filtrada está vazia mas outras não:
- "Nenhuma campanha de email neste dia" (se tab Email mas há WhatsApp)
- "Nenhuma campanha neste dia" (quando genuinamente vazio)

### 5. Navegação por teclado

`useEffect` com `keydown` listener:
```ts
ArrowLeft  → prevMonth()
ArrowRight → nextMonth()
Escape     → setSelectedDate(null)
```

Cleanup no unmount. Listener não dispara se foco estiver em `<input>` ou `<textarea>` (guarda com `e.target.tagName`).

### 6. Correção de bug: todayStr UTC vs local

**Antes (bug):**
```ts
const todayStr = today.toISOString().slice(0, 10)  // UTC
const dateStr  = day.toISOString().slice(0, 10)    // UTC de meia-noite local → ambíguo
```

**Depois (correto):**
```ts
function localDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
}
const todayStr = localDateStr(today)
const dateStr  = localDateStr(day)  // day = new Date(year, month, d) → já é meia-noite local
```

Isso unifica a lógica com `campaignDate()` que já usa hora local.

---

## Estado adicional necessário

```ts
const [filterChannel, setFilterChannel] = useState<'all'|'email'|'whatsapp'>('all')
const [filterStatus, setFilterStatus]   = useState<'all'|'agendada'|'concluida'|'erro'>('all')
const [panelTab, setPanelTab]           = useState<'all'|'email'|'whatsapp'>('all')
```

Reset dos filtros ao trocar de mês:
```ts
useEffect(() => {
  setFilterChannel('all')
  setFilterStatus('all')
}, [month, year])
```

Reset da panelTab ao fechar painel ou trocar data selecionada:
```ts
useEffect(() => { setPanelTab('all') }, [selectedDate])
```

---

## filteredCampaigns (useMemo)

```ts
const filteredCampaigns = useMemo(() => {
  return campaigns.filter(c => {
    if (filterChannel !== 'all' && c.channel !== filterChannel) return false
    if (filterStatus  !== 'all' && c.status  !== filterStatus)  return false
    return true
  })
}, [campaigns, filterChannel, filterStatus])
```

`byDate` e `monthCampaigns` passam a usar `filteredCampaigns` em vez de `campaigns`.  
Stats strip usa sempre `monthCampaigns` sem filtro (para mostrar totais reais do mês).

---

## Imports adicionais necessários

```ts
import { useEffect } from 'react'   // já tem useState, só adicionar useEffect
import { FunnelSimple } from '@phosphor-icons/react'  // para ícone de filtro (opcional)
```

---

## Spec Self-Review

- [x] Sem placeholders ou TBDs — tudo especificado
- [x] Stats strip usa `monthCampaigns` sem filtro → não confunde o usuário quando filtra
- [x] `filteredCampaigns` não afeta stats (intenção confirmada)
- [x] `panelTab` reseta ao mudar `selectedDate` — sem estado stale
- [x] Filtros resetam ao mudar mês — sem confusão entre meses
- [x] Bug `todayStr` corrigido com `localDateStr()` 
- [x] Arquivo fica abaixo de 700 linhas (estimado ~650)
- [x] Nenhuma ambiguidade: borda lateral por status, fundo por canal seria confuso — decidido: borda por status, ícone identifica canal
