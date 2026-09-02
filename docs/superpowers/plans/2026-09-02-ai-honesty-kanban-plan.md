# IA Mais Honesta + Selo de Avaliação no Kanban Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tornar as 3 Edge Functions de qualificação por IA mais céticas/honestas por padrão (sem inflar avaliações positivas), e fazer o selo de avaliação da IA aparecer no card do Kanban sempre que o lead foi avaliado — não só quando uma tag específica de alta confiança existe.

**Architecture:** Um parágrafo de instrução "cético por padrão" é injetado no início do prompt de cada uma das 3 funções (texto adaptado ao vocabulário de cada uma). No frontend, uma função pura `resolveAiBadgeMeta` decide sentimento+tooltip a partir da entrada mais recente de `lead.ai_notes`, e `AiQualifierBadge` passa a usá-la em vez de depender de `lead.tags`.

**Tech Stack:** React 19 + TypeScript + Vite (frontend), Supabase self-hosted Deno Edge Functions (backend), Vitest (frontend), deploy manual via SSH (backend) e Easypanel (frontend).

**Spec:** `docs/superpowers/specs/2026-09-02-ai-honesty-kanban-design.md`

---

### Task 1: Prompt "cético por padrão" nas 3 Edge Functions

**Files:**
- Modify: `supabase/functions/qualify-leads-manual/index.ts`
- Modify: `supabase/functions/classify-lead-responses/index.ts`
- Modify: `supabase/functions/trigger-processor/index.ts`

- [ ] **Passo 1: `qualify-leads-manual/index.ts`**

Localizar (dentro da função `classifyProfile`):
```ts
  const prompt = `Você avalia o PERFIL de um lead comercial capturado (Google Maps/CSV/manual), não uma conversa de vendas em andamento.

${businessContext}Dados do lead:
```

Trocar por:
```ts
  const prompt = `Você avalia o PERFIL de um lead comercial capturado (Google Maps/CSV/manual), não uma conversa de vendas em andamento.

Você é cético por padrão — não existe pressão pra encontrar algo positivo em todo perfil. Muitos leads são genuinamente medianos ou fracos, e dizer isso claramente (classificação "fraco", com confiança alta se a evidência apoiar) é tão valioso quanto identificar um bom lead. Só classifique como "promissor" se houver evidência REAL e forte nos dados objetivos abaixo. Não arredonde pra cima: avaliação mediana, poucos dados ou nenhum sinal de encaixe não vira "promissor" só por existir.

${businessContext}Dados do lead:
```

- [ ] **Passo 2: `classify-lead-responses/index.ts`**

Localizar (dentro da função `classifyIntent`):
```ts
  const prompt = `Você lê uma conversa de WhatsApp entre uma empresa e um lead comercial, e classifica a
INTENÇÃO da resposta mais recente do lead (a última linha marcada "Lead:").

${businessContext}Histórico da conversa (mais antiga primeiro):
```

Trocar por:
```ts
  const prompt = `Você lê uma conversa de WhatsApp entre uma empresa e um lead comercial, e classifica a
INTENÇÃO da resposta mais recente do lead (a última linha marcada "Lead:").

Você é cético por padrão — não existe pressão pra encontrar interesse em toda resposta. Muitas respostas são genuinamente evasivas ou desinteressadas, e dizer isso claramente (classificação "sem_interesse", com confiança alta se a evidência apoiar) é tão valioso quanto identificar interesse real. Só classifique como "interessado" se houver evidência REAL e clara na mensagem. Não arredonde pra cima: uma resposta educada mas vaga não vira "interessado" só por ser educada.

${businessContext}Histórico da conversa (mais antiga primeiro):
```

- [ ] **Passo 3: `trigger-processor/index.ts`**

Localizar (dentro da função `actionAiQualifyLead`):
```ts
  const prompt = `Você é um especialista sênior em análise de intenção comercial via WhatsApp para o mercado brasileiro. Sua missão é classificar respostas de leads com MÁXIMA PRECISÃO — errar custará dinheiro real (qualificar errado desperdiça tempo de vendedor; descartar errado perde cliente).

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
PRINCÍPIO ABSOLUTO — LEIA ANTES DE TUDO:
```

Trocar por:
```ts
  const prompt = `Você é um especialista sênior em análise de intenção comercial via WhatsApp para o mercado brasileiro. Sua missão é classificar respostas de leads com MÁXIMA PRECISÃO — errar custará dinheiro real (qualificar errado desperdiça tempo de vendedor; descartar errado perde cliente).

Você é cético por padrão — não existe pressão pra encontrar interesse em toda conversa. Muitas conversas são genuinamente mornas ou negativas, e dizer isso claramente (classificação "negativo", com confiança alta se a evidência apoiar) é tão valioso quanto identificar interesse real. Só classifique como "interesse" se houver evidência REAL e clara na conversa. Não arredonde pra cima: silêncio, respostas monossilábicas ou educação genérica não viram "interesse" só por não serem hostis.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
PRINCÍPIO ABSOLUTO — LEIA ANTES DE TUDO:
```

(Não conflita com o "PRINCÍPIO ABSOLUTO" existente — aquele trata de dúvida genuína → "neutro"; o novo parágrafo trata do viés de sempre inflar pra positivo mesmo sem dúvida real.)

- [ ] **Passo 4: Verificar tipos**

```bash
cd supabase/functions && deno check qualify-leads-manual/index.ts classify-lead-responses/index.ts
deno check trigger-processor/index.ts 2>&1 | grep -c "error:"
```
Esperado: `qualify-leads-manual`/`classify-lead-responses` sem erros novos. `trigger-processor` já tem 41 ocorrências de "error:" nesse grep antes desta mudança (proxy impreciso — confirmar contagem idêntica antes/depois via `git stash`/`git stash pop` se quiser o número exato de diagnósticos `[ERROR]` reais); o que importa é a contagem não mudar.

- [ ] **Passo 5: Commit**

```bash
git add supabase/functions/qualify-leads-manual/index.ts supabase/functions/classify-lead-responses/index.ts supabase/functions/trigger-processor/index.ts
git commit -m "feat(ai): torna as 3 funcoes de qualificacao ceticas por padrao"
```

---

### Task 2: Helper puro `resolveAiBadgeMeta` + testes

**Files:**
- Create: `src/features/pipeline/components/aiQualifierBadge.ts`
- Create: `src/features/pipeline/components/__tests__/aiQualifierBadge.test.ts`

- [ ] **Passo 1: Escrever o helper**

`src/features/pipeline/components/aiQualifierBadge.ts`:

```ts
import type { AiNoteEntry } from '@/shared/types/database'

export type BadgeSentiment = 'positivo' | 'neutro' | 'negativo'

export interface AiBadgeMeta {
  sentiment: BadgeSentiment
  tooltip: string
}

// Resolve o selo de IA do Kanban a partir da entrada mais recente de
// ai_notes — aparece sempre que há pelo menos uma avaliação, mesmo que não
// tenha virado tag (o corte de confiança de 75% só decide se uma TAG é
// gravada, não afeta isto). Ver docs/superpowers/specs/2026-09-02-ai-honesty-kanban-design.md.
export function resolveAiBadgeMeta(aiNotes: AiNoteEntry[] | null | undefined): AiBadgeMeta | null {
  if (!aiNotes || aiNotes.length === 0) return null
  const latest = aiNotes[aiNotes.length - 1]

  if (latest.origem === 'legado') {
    return {
      sentiment: 'neutro',
      tooltip: (latest.texto_legado ?? 'Avaliação anterior ao redesenho').slice(0, 200),
    }
  }

  return {
    sentiment: latest.sentimento ?? 'neutro',
    tooltip: latest.recomendacao ?? 'Avaliado pela IA',
  }
}
```

- [ ] **Passo 2: Escrever os testes**

`src/features/pipeline/components/__tests__/aiQualifierBadge.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { resolveAiBadgeMeta } from '../aiQualifierBadge'
import type { AiNoteEntry } from '@/shared/types/database'

function makeEntry(overrides: Partial<AiNoteEntry> = {}): AiNoteEntry {
  return {
    data: '2026-09-02T12:00:00-03:00',
    origem: 'perfil',
    classificacao: 'promissor',
    sentimento: 'positivo',
    confianca: 0.9,
    pontos_fortes: [],
    pontos_atencao: [],
    recomendacao: 'Ligar hoje',
    altera_pipeline: false,
    texto_legado: null,
    ...overrides,
  }
}

describe('resolveAiBadgeMeta', () => {
  it('retorna null quando ai_notes é null', () => {
    expect(resolveAiBadgeMeta(null)).toBeNull()
  })

  it('retorna null quando ai_notes é array vazio', () => {
    expect(resolveAiBadgeMeta([])).toBeNull()
  })

  it('usa sentimento e recomendacao da entrada mais recente (última do array)', () => {
    const result = resolveAiBadgeMeta([
      makeEntry({ sentimento: 'negativo', recomendacao: 'Não vale a pena' }),
      makeEntry({ sentimento: 'positivo', recomendacao: 'Ligar hoje' }),
    ])
    expect(result).toEqual({ sentiment: 'positivo', tooltip: 'Ligar hoje' })
  })

  it('trata entrada legado como neutro, usando texto_legado no tooltip', () => {
    const result = resolveAiBadgeMeta([
      makeEntry({ origem: 'legado', sentimento: null, recomendacao: null, texto_legado: 'Nota antiga' }),
    ])
    expect(result).toEqual({ sentiment: 'neutro', tooltip: 'Nota antiga' })
  })

  it('sentimento nulo em entrada nao-legado vira neutro', () => {
    const result = resolveAiBadgeMeta([makeEntry({ sentimento: null })])
    expect(result?.sentiment).toBe('neutro')
  })

  it('recomendacao ausente usa texto padrao "Avaliado pela IA"', () => {
    const result = resolveAiBadgeMeta([makeEntry({ recomendacao: null })])
    expect(result?.tooltip).toBe('Avaliado pela IA')
  })
})
```

- [ ] **Passo 3: Rodar os testes**

```bash
pnpm test -- aiQualifierBadge
```
Esperado: 6 testes passando.

- [ ] **Passo 4: Commit**

```bash
git add src/features/pipeline/components/aiQualifierBadge.ts src/features/pipeline/components/__tests__/aiQualifierBadge.test.ts
git commit -m "feat(ai): adiciona resolveAiBadgeMeta para o selo de IA do Kanban"
```

---

### Task 3: `AiQualifierBadge` usa `ai_notes` + `SENTIMENT_META` exportado

**Files:**
- Modify: `src/features/leads/components/AiNoteCard.tsx`
- Modify: `src/features/pipeline/components/LeadCardParts.tsx`
- Modify: `src/features/pipeline/components/KanbanCard.tsx`

- [ ] **Passo 1: Exportar `SENTIMENT_META` em `AiNoteCard.tsx`**

Localizar (linha 5 do arquivo):
```ts
const SENTIMENT_META: Record<'positivo' | 'neutro' | 'negativo', {
```

Trocar por:
```ts
export const SENTIMENT_META: Record<'positivo' | 'neutro' | 'negativo', {
```

(só adiciona `export` — nenhuma outra mudança neste arquivo.)

- [ ] **Passo 2: Reescrever `AiQualifierBadge` em `LeadCardParts.tsx`**

Adicionar aos imports do topo do arquivo:
```ts
import { resolveAiBadgeMeta } from './aiQualifierBadge'
import { SENTIMENT_META } from '@/features/leads/components/AiNoteCard'
import { cn } from '@/shared/lib/utils'
import type { AiNoteEntry } from '@/shared/types/database'
```

Localizar:
```tsx
export function AiQualifierBadge({ tags }: { tags: string[] }) {
  const aiTag = tags.find(t => t in AI_TAG_META)
  if (!aiTag) return null
  return (
    <span
      title={AI_TAG_META[aiTag]}
      className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-violet-100 dark:bg-violet-950/50 shrink-0"
    >
      <Robot size={10} weight="fill" className="text-violet-600 dark:text-violet-400" />
    </span>
  )
}
```

Trocar por:
```tsx
export function AiQualifierBadge({ aiNotes }: { aiNotes: AiNoteEntry[] | null }) {
  const meta = resolveAiBadgeMeta(aiNotes)
  if (!meta) return null
  const colors = SENTIMENT_META[meta.sentiment]
  return (
    <span
      title={meta.tooltip}
      className={cn('inline-flex items-center justify-center w-4 h-4 rounded-full shrink-0', colors.bg)}
    >
      <Robot size={10} weight="fill" className={colors.text} />
    </span>
  )
}
```

`AI_TAG_META` permanece no arquivo sem mudanças — ainda usado por `LeadTagsFooter` (não tocar essa função).

- [ ] **Passo 3: Atualizar o call site em `KanbanCard.tsx`**

Localizar (dentro do JSX principal, linha ~88):
```tsx
          <AiQualifierBadge tags={lead.tags} />
```

Trocar por:
```tsx
          <AiQualifierBadge aiNotes={lead.ai_notes} />
```

- [ ] **Passo 4: Verificar build, lint e testes**

```bash
pnpm build
pnpm lint
pnpm test
```
Esperado: sem erros novos; os 6 testes de `aiQualifierBadge.test.ts` (Task 2) e todos os demais continuam passando.

- [ ] **Passo 5: Commit**

```bash
git add src/features/leads/components/AiNoteCard.tsx src/features/pipeline/components/LeadCardParts.tsx src/features/pipeline/components/KanbanCard.tsx
git commit -m "feat(ai): selo do Kanban usa ai_notes em vez de tags, com cor por sentimento"
```

---

### Task 4: Verificação local + deploy completo + verificação ao vivo (controller, não subagente)

**Por quê fica com o controller**: envolve SSH/produção real (3 Edge Functions + frontend) — o usuário já autorizou disparar deploys automaticamente, seguindo o mesmo padrão usado nas 2 features anteriores desta sessão.

- [ ] **Passo 1: Verificação local completa**

```bash
pnpm build
pnpm lint
pnpm test
cd supabase/functions && deno check qualify-leads-manual/index.ts classify-lead-responses/index.ts
```
Esperado: tudo limpo, incluindo os novos testes de `aiQualifierBadge.test.ts`.

- [ ] **Passo 2: Deploy das 3 Edge Functions via SSH**

Usar `ssh_exec.py` (modo `--put` para `trigger-processor/index.ts`, que é grande). Fazer backup dos 3 arquivos atuais no servidor antes de sobrescrever (`cp arquivo arquivo.bak_$(date +%s)`), subir os 3 arquivos modificados, mover pro caminho real (`/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/<nome>/index.ts`), reiniciar só o container `functions` (`docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions`), confirmar `running`, e rodar o boot-health check (POST sem auth em cada função, esperar 401/403/400, nunca 500).

- [ ] **Passo 3: Deploy do frontend via Easypanel**

```bash
git push
```
Disparar o webhook de deploy do serviço `dizpara-front` (URL documentada em `Acessos/Easypanel.md`). Aguardar o build e confirmar por conteúdo (não só hash do arquivo, que pode variar entre builds mesmo com conteúdo idêntico) que o bundle `Pipeline`/`Settings` em produção contém as strings novas esperadas (ex.: buscar por um trecho do novo `AiQualifierBadge` ou simplesmente confirmar via teste ao vivo no Passo 5).

- [ ] **Passo 4: Verificação ao vivo — honestidade do prompt**

Rodar "Qualificar por IA" em pelo menos 2 leads reais de perfis bem diferentes (um claramente forte, um claramente mediano/fraco) e confirmar que a IA não força "promissor" no caso mediano — aceitável que o resultado seja "fraco" ou "neutro" com justificativa real, não elogios genéricos.

- [ ] **Passo 5: Verificação ao vivo — selo no Kanban**

Abrir a tela de Pipeline e localizar os leads recém-qualificados no Passo 4. Confirmar que:
- Ambos mostram o selo de IA (ícone colorido) no card, incluindo o que ficou "neutro"/mediano (que hoje, antes desta mudança, não teria tag nem selo nenhum por não atingir 75% de confiança em "fraco").
- A cor do selo bate com o sentimento mostrado no `AiNoteCard` da tela de Leads pro mesmo lead.
- O tooltip (hover) mostra a recomendação real da IA, não um rótulo genérico fixo.

- [ ] **Passo 6: Fechar a tarefa**

Se qualquer verificação dos Passos 4-5 falhar, corrigir imediatamente antes de considerar a feature concluída. Reportar ao usuário o que foi verificado ao vivo e qualquer achado/bug real corrigido no processo.
