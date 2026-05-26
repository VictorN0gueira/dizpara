# Formulários V2 — Design Spec
**Data:** 2026-05-22  
**Status:** Aprovado para implementação

---

## Problema

O formulário atual é uma página única estática. Falta experiência dinâmica (como Typeform), tipos ricos de campo, lógica de ajuda por campo e configuração de layout no editor. Resultado: conversão baixa e personalização limitada.

---

## O Que Será Construído

### 1. Layout Mode: Classic vs. Step-by-step

Nova coluna `layout` em `capture_forms` (`'classic' | 'step'`).

**Classic** (padrão atual): todos os campos em uma página.

**Step-by-step** (novo): um campo por tela, estilo Typeform:
- Tela de boas-vindas (step 0) com título, subtítulo, descrição e botão "Começar →"
- Barra de progresso no topo (ex: "2 de 5")
- Transição suave de slide (CSS transform/translate)
- Botão "← Voltar" visível em cada step
- Teclado: `Enter` avança, `Backspace` em campo vazio volta
- Auto-avança em `yes_no`, `rating` e `multiple_choice` de seleção única
- Tela de confirmação final (step N+1) com `confirmation_message`

### 2. Novos Tipos de Campo

| Tipo | UX | Auto-avança |
|------|----|-------------|
| `rating` | Estrelas clicáveis (escala 1–5) ou NPS (0–10) | Sim |
| `multiple_choice` | Cards clicáveis, seleção única ou múltipla | Sim (se single) |
| `yes_no` | Dois botões grandes: Sim / Não | Sim |
| `date` | Input date nativo com estilo consistente | Não |

### 3. Melhorias por Campo (sem migração — JSONB)

Novos campos opcionais em `CaptureFormField`:

| Propriedade | Tipo | Usado em |
|-------------|------|----------|
| `description` | `string` | Todos — texto de ajuda abaixo do label |
| `scale` | `5 \| 10` | `rating` — 5 estrelas ou NPS 0-10 |
| `multi_select` | `boolean` | `multiple_choice` — seleção múltipla |
| `max_length` | `number` | `text`, `textarea` |

### 4. Editor (Forms.tsx)

- **Aba Geral**: toggle Classic / Step-by-step com descrição de cada modo
- **Aba Campos**: novos tipos com ícones; configurações extras por tipo (description, scale, multi_select, max_length)
- **Aba Preview**: preview reflete o modo selecionado (step mostra campo por campo)

### 5. Edge Function (submit-capture-form)

- `rating`: valida número inteiro no range da escala (1-5 ou 0-10)
- `multiple_choice`: aceita string ou array de strings; limita a 20 opções selecionadas
- `yes_no`: normaliza para `"sim"` ou `"não"`
- `date`: valida formato ISO `YYYY-MM-DD`

---

## Arquitetura de Dados

### Migration 055 (nova coluna)
```sql
alter table public.capture_forms
  add column if not exists layout text not null default 'classic'
  check (layout in ('classic', 'step'));
```

### Tipos TypeScript atualizados

```typescript
export interface CaptureFormField {
  key: string
  label: string
  type: 'text' | 'email' | 'phone' | 'textarea' | 'select' | 'number'
       | 'rating' | 'multiple_choice' | 'yes_no' | 'date'
  required: boolean
  options?: string[]       // select e multiple_choice
  placeholder?: string
  description?: string     // NOVO — help text
  scale?: 5 | 10           // NOVO — rating
  multi_select?: boolean   // NOVO — multiple_choice
  max_length?: number      // NOVO — text, textarea
}

export interface DbCaptureForm {
  // ... campos existentes ...
  layout: 'classic' | 'step'  // NOVO
}
```

---

## Plano de Implementação (ordem de execução)

### Fase 1 — Fundação (sem quebrar nada)
1. **Migration 055** — add `layout` column (`default 'classic'`)
2. **`src/types/database.ts`** — atualizar interfaces

### Fase 2 — Formulário público (`CaptureFormPublic.tsx`)
3. Renderizar novos tipos no modo classic: `rating`, `multiple_choice`, `yes_no`, `date`
4. Renderizar `field.description` como help text
5. Implementar modo step-by-step completo: welcome screen, progress bar, slide transitions, back button, keyboard nav, auto-advance

### Fase 3 — Editor (`Forms.tsx`)
6. Toggle layout (Classic / Step) na aba Geral
7. Adicionar novos tipos em `FIELD_TYPES` com ícones
8. Adicionar inputs de configuração por campo (`description`, `scale`, `multi_select`, `max_length`)
9. Atualizar `FormPreview` para refletir modo step

### Fase 4 — Edge function
10. Validações dos novos tipos em `submit-capture-form/index.ts`

### Fase 5 — Deploy
11. Deploy migration + edge function
12. Commit e push

---

## O Que NÃO Entra (fora do escopo desta versão)
- Lógica condicional (mostrar campo X se Y = Z) — complexidade alta, próxima versão
- Upload de arquivo — requer storage separado
- Assinatura digital — fora do contexto de leads
- Fonte customizada — pouco impacto, muito esforço
- Analytics de abandono por campo — próxima versão

---

## Riscos
- Formulários existentes com `layout = 'classic'` (default) continuam funcionando sem alteração
- Novos tipos de campo ignorados graciosamente pelo edge function antigo se enviados sem validação
- Migration é `add column if not exists` + `default 'classic'` — segura, sem dados quebrados
