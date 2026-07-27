# Anotações da IA — separar da nota pessoal do usuário

## Contexto

Hoje a IA escreve automaticamente no mesmo campo `leads.notes` que o usuário usa pra anotações pessoais ("Notas pessoais" no card do lead). Isso mistura dois papéis diferentes: o que o vendedor anotou manualmente vs. o que a IA concluiu ao analisar uma resposta/perfil. O usuário quer os dois separados visualmente e no banco, com uma seção nova, claramente identificada como IA (ícone animado, cores da marca), e sem misturar mais.

## Escopo confirmado

**3 pontos de escrita automática da IA** (todos hoje em `leads.notes`, passam a escrever em `leads.ai_notes`):

1. `supabase/functions/trigger-processor/index.ts`, função `actionAiQualifyLead` — dois sites: descarte (~linha 1355-1373) e qualificação (~linha 1418-1434). É o fluxo do print original (qualificação por resposta de WhatsApp).
2. `supabase/functions/classify-lead-responses/index.ts` (~linha 222-230) — classificação de intenção da resposta (tags interessado/sem_interesse/dúvida).
3. `supabase/functions/qualify-leads-manual/index.ts` (~linha 255-265) — qualificação de perfil do Radar ("perfil promissor").

**Fora de escopo, propositalmente:** `actionAddNote` (`trigger-processor/index.ts:737-757`) continua escrevendo em `notes` — é uma ação de automação que o próprio usuário configura em Automations.tsx ("adicionar nota"), categoria diferente de "IA decidiu isso sozinha".

**Leitura:** `qualify-leads-manual/index.ts` já injeta "Notas do vendedor" (de `lead.notes`) no prompt de qualificação de perfil, como contexto de negócio. Passa a injetar TAMBÉM "Notas da IA" (de `lead.ai_notes`) — decisão do usuário: o Radar deve considerar as duas fontes.

**Sem migração de dados antigos.** O histórico já escrito em `notes` por qualificações passadas fica onde está — só as escritas novas vão para `ai_notes`, a partir do deploy.

**Sem edição pelo usuário.** "Anotações da IA" é um registro do que a IA concluiu — exibição só-leitura, sem textarea, sem botão de editar/apagar (diferente de "Notas pessoais", que continua editável).

**Posição no card:** a nova seção aparece ACIMA de "Notas pessoais", e só quando `ai_notes` não é vazio (nunca mostra caixa vazia).

## Arquitetura

### 1. Migration — nova coluna

```sql
-- supabase/migrations/310_lead_ai_notes.sql
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS ai_notes text;
NOTIFY pgrst, 'reload schema';
```

Aditivo, sem CHECK, sem default — mesma simplicidade de `notes` (migration 039, que também é só uma coluna text nullable).

### 2. Backend — os 3 write sites

Cada site já constrói uma string `updatedNotes` (entrada existente + `\n` + nova entrada, com timestamp) e grava em `notes`. A mudança é: ler/escrever `ai_notes` em vez de `notes`, no MESMO padrão de concatenação já usado — timestamp + texto, sem timestamp adicional novo, sem reformular o texto do log.

**`trigger-processor/index.ts`:**
- Interface `Lead` (linha 61-76): adicionar `ai_notes: string | null`. O `select('*')` (linha 230) já traz a coluna nova automaticamente — não precisa mudar a query.
- Linhas 1364-1366 (descarte) e 1373: trocar `lead.notes`/`notes: updatedNotes` por `lead.ai_notes`/`ai_notes: updatedNotes`.
- Linhas 1423-1425 e 1434 (qualificação): mesma troca.

**`classify-lead-responses/index.ts`:**
- Interface `LeadRow` (linha ~23-30): adicionar `ai_notes: string | null`.
- Linha 177: `.select('id, org_id, name, tags, notes, status')` → adicionar `ai_notes` na lista.
- Linhas 227-230: trocar `leadRow.notes`/`notes: updatedNotes` por `leadRow.ai_notes`/`ai_notes: updatedNotes`.

**`qualify-leads-manual/index.ts`:**
- Interface `LeadRow`: adicionar `ai_notes: string | null`.
- Linha 199: `.select('id, org_id, name, category, rating, review_count, notes, tags, ...')` → adicionar `ai_notes` na lista.
- Linhas 262-265: trocar `leadRow.notes`/`notes: updatedNotes` por `leadRow.ai_notes`/`ai_notes: updatedNotes` (essa escrita).
- Linha 72 (prompt, leitura — continua lendo `notes` normalmente): adicionar uma linha nova imediatamente depois, lendo de `ai_notes`:
  ```
  - Notas da IA: ${(lead.ai_notes ?? '').slice(0, 300) || '(sem notas da IA)'}
  ```

### 3. Frontend — tipo + UI

**`src/types/database.ts`**, `DbLead` (linha ~198, ao lado de `notes: string | null`): adicionar `ai_notes: string | null`.

**`src/components/features/leads/LeadDetailModal.tsx`** — nova seção antes de `<Section title="Notas pessoais">` (linha 977):
- Ícone animado aprovado: blob com gradiente `linear-gradient(135deg, #0A0A93 0%, #008BFE 50%, #09C0E0 100%)` (o mesmo `bg-gradient-brand` já definido em `tailwind.config.ts`), morfando forma via `@keyframes` (mesmo efeito do mockup aprovado), com um brilho (glifo de sparkle, SVG inline) girando/pulsando no centro pra ficar claro que é IA mesmo pequeno.
- Cabeçalho: ícone (30px) + label "ANOTAÇÕES DA IA" (mesmo estilo `text-[11px] font-bold uppercase tracking-wider` do `Section`) + selo pequeno "IA" com o mesmo gradiente.
- Corpo: `lead.ai_notes`, texto simples (`whitespace-pre-wrap`, sem textarea), mesma tipografia da caixa de notas pessoais.
- Só renderiza o bloco inteiro quando `lead.ai_notes` tem conteúdo (`lead.ai_notes?.trim()`).

## Fora de escopo (YAGNI)

- Migrar histórico antigo de `notes` pra `ai_notes` — decisão do usuário, fica pra depois se algum dia for pedido.
- Tornar "Anotações da IA" editável ou com botão de limpar — é só-leitura por decisão.
- Reusar o ícone animado em outras telas (Kanban, lista de leads) — não foi pedido, escopo é só o card de detalhe do lead.
- Mudar o texto/formato das entradas de log (timestamp + descrição) — só muda ONDE grava, não o conteúdo.

## Testes

Nenhum dos 3 arquivos backend tem suite de teste dedicada hoje (mesma situação de `send-whatsapp` — cobertos por `_shared/*.test.ts`, não pelos `index.ts` dos handlers). Verificação por `deno check` (comparar contagem de erros antes/depois, mesmo padrão usado nesta sessão) + teste manual real pós-deploy: qualificar um lead de teste via WhatsApp e confirmar que a nota aparece em "Anotações da IA", não em "Notas pessoais".

Frontend: `npx tsc -b --noEmit` + `npm run lint` — sem suite de componente pra `LeadDetailModal.tsx` hoje, verificação visual manual.
