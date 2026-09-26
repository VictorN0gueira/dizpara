# Bloco 6b-3 — Wizard: custo por modo, resumo da janela de serviço, confirmação de pagamento

> **Para quem for executar:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans pra executar este plano tarefa a tarefa. Passos usam checkbox (`- [ ]`) pra rastreamento.

**Objetivo:** último sub-bloco do Bloco 6b. Hoje a estimativa de custo do wizard trata "tem template vinculado" como binário — cobra por TODOS os destinatários selecionados, mesmo que o modo seja `'combined'` (que só manda template pra quem está FORA da janela de 24h) ou `'free'` (que nunca manda template). Este bloco corrige a conta pra refletir o `message_mode` de verdade, adiciona um resumo de "quantos grátis / quantos pagos" na etapa de Destinatários, e bloqueia a criação da campanha com uma confirmação explícita quando a WABA não tem pagamento configurado (`billing_status`, migration 532/Bloco 5) e a campanha teria custo real.

**Escopo explicitamente FORA deste bloco:** qualquer mudança de backend (o cálculo de custo aqui é só uma ESTIMATIVA de UI — o backend, Bloco 6a, já decide de verdade quem recebe template vs. livre via `dispatchMetaMessage`); sequência (`sequenceSteps`) continua fora do escopo dos hooks de modo/custo, igual aos blocos 6b-1/6b-2.

**Tech stack:** React 18 + TypeScript.

---

## Contexto herdado (confirmado nesta sessão por leitura direta do código real — não redescobrir)

- O bloco de custo estimado hoje fica em `CampaignCreateModal.tsx:4240-4283`, dentro de `{step === 2 && (...)}` (etapa Destinatários). É uma IIFE que: se não há `chosenTemplate`, mostra aviso "sem custo, só dentro de 24h"; se há template mas sem preço cadastrado (`resolvePrice` retorna `null`), mostra aviso de "preço não cadastrado"; caso normal, `costUsd = recipientCount * priceUsd` onde `recipientCount = selectedLeads.size` (TODOS os selecionados, sem excluir quem está dentro da janela). **Confirmado: não há NENHUMA referência a `metaMessageState.mode` neste bloco** — o cálculo trata qualquer template vinculado como "cobra todo mundo", mesmo em modo `'combined'`/`'free'`.
- **Regra de negócio real, já documentada no CLAUDE.md deste projeto** (achado da Fase 2, migração de billing CBP→PMP da Meta em julho/2025): categoria `MARKETING` é **sempre cobrada** por mensagem entregue; categorias `UTILITY`/`AUTHENTICATION` só são cobradas **fora** da janela de atendimento aberta (CSW ≈ mesma janela de 24h que `within24hSetWizard` já estima) — dentro da janela, essas 2 categorias são gratuitas mesmo enviadas via template. Isso nunca foi aplicado na estimativa de custo do wizard (que sempre cobra pelo total, ignorando categoria E janela).
- `within24hSetWizard` (linhas 1174-1199) já calcula, via RPC `get_leads_last_whatsapp_reply_by_instance(p_lead_ids, p_instance_id)`, quais leads selecionados responderam nas últimas 24h — hoje só usado pra exibição (botão "selecionar todos dentro da janela", linha 3768; badge por lead, linha 3854). **Nunca usado no cálculo de custo.**
- `CampaignCreateModal.tsx` **NÃO lê `billing_status`** em nenhum lugar (grep confirmou 0 ocorrências) — a coluna já existe em `whatsapp_instances` (migration 532, Bloco 5) e `selectedInstance`/`whatsappInstances` (que vêm de um select com `*`) já trazem esse campo, só não é lido no wizard.
- O botão final do modal (linhas ~5037-5052) sempre chama `goNext` (nunca uma função de submit dedicada); quando `step === STEPS.length - 1` (Agendamento, o último), `goNext` chama `handleSubmit(onSubmit)()` (react-hook-form validando e disparando `onSubmit`, que começa na linha 1564). **Ponto de inserção recomendado pra confirmação de pagamento**: dentro de `goNext`, no ramo que trata o ÚLTIMO step, ANTES de chamar `handleSubmit(onSubmit)()` — intercepta a criação/agendamento de verdade sem duplicar as validações que já existem dentro de `onSubmit`.
- `selectedLeads: Set<string>` (linha 337-339) só é preenchido de verdade na etapa Destinatários (`step===2`) — seu `size` só é > 0 antes disso em caso de duplicação de campanha (`prefill?.initialLeadIds`). Isso significa que a confirmação de pagamento (que depende de saber quantos destinatários existem) só pode ser calculada com segurança na etapa final (Agendamento) ou usando o mesmo `selectedLeads` que já existe (preenchido) nesse ponto do fluxo.
- Dialog de confirmação já usado no projeto: `useAlertDialog` (`src/shared/ui/alert-dialog.tsx`), `const { confirm, dialog } = useAlertDialog()`, `confirm({ title, description, confirmLabel, cancelLabel?, variant?, onConfirm })`. **`CampaignCreateModal.tsx` JÁ importa e usa isso** — linha 61 (`import { useAlertDialog } from '@/shared/ui/alert-dialog'`) e linha 287 (`const { confirm, dialog: closeConfirmDialog } = useAlertDialog()`) — **reusar essa MESMA instância já em escopo**, não criar uma segunda. `variant` default do componente é `'destructive'`; pra uma confirmação de pagamento (não destrutiva), passar `variant: 'default'` explicitamente.
- `MetaCostEstimate`/`WindowSplitSummary` (nomes citados no plano macro) **não existem em nenhum arquivo do projeto ainda** — confirmado por grep.

---

### Task 1: `computeMetaCostEstimate` — cálculo puro consciente de modo/categoria/janela

**Arquivos:**
- Criar: `src/features/campaigns/lib/computeMetaCostEstimate.ts`
- Criar: `src/features/campaigns/lib/computeMetaCostEstimate.test.ts`

- [ ] **Passo 1: escrever os testes primeiro** — tabela de casos:
  1. `mode='free'` → `payableCount: 0`, `freeCount` = total, `costUsd: 0`, independente de categoria/janela.
  2. `mode='template'`, `category='MARKETING'` → `payableCount` = total de destinatários (MARKETING sempre cobra, janela não importa).
  3. `mode='template'`, `category='UTILITY'`, com N dentro da janela e M fora → `payableCount = M` (só fora da janela é cobrado; dentro é grátis via CSW), `freeCount = N`.
  4. `mode='template'`, `category='AUTHENTICATION'` → mesmo comportamento do caso 3 (mesma regra que UTILITY).
  5. `mode='combined'` → `payableCount` = quantidade FORA da janela (só esses recebem template no combinado; os de dentro recebem mensagem livre, sempre grátis) — categoria não muda esse número no modo combinado, já que quem recebe template no combinado está, por definição, fora de qualquer janela aberta.
  6. `priceUsd=null` (sem preço cadastrado pra categoria) → retorna `{payableCount, freeCount, costUsd: null}` (não calcula custo, mas ainda calcula as contagens — a UI decide como mostrar "preço não cadastrado" separadamente).
  7. `recipientCount=0` → todos os campos zerados, sem dividir por zero nem erro.

- [ ] **Passo 2: rodar e confirmar falha**

- [ ] **Passo 3: implementar**

```ts
// src/features/campaigns/lib/computeMetaCostEstimate.ts
//
// Estimativa de custo consciente do message_mode (Bloco 6a/6b) e da regra
// real de billing da Meta (PMP, documentada no CLAUDE.md deste projeto):
// MARKETING é sempre cobrado por mensagem entregue; UTILITY/AUTHENTICATION
// só são cobrados FORA da janela de atendimento aberta (mesma janela de
// 24h que within24hSetWizard já estima) -- dentro da janela essas 2
// categorias são gratuitas mesmo enviadas via template. Achado real: a
// estimativa anterior (antes deste bloco) tratava "tem template" como
// binário, cobrando por TODOS os destinatários em qualquer modo/categoria.
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import type { WhatsAppTemplateCategory } from '@/shared/types/database'

export interface MetaCostEstimateInput {
  mode: MessageMode
  category: WhatsAppTemplateCategory
  recipientCount: number
  outsideWindowCount: number // quantos dos destinatários NÃO responderam nas últimas 24h
  priceUsd: number | null // null = sem preço cadastrado pra essa categoria (whatsapp_conversation_prices)
}

export interface MetaCostEstimateResult {
  payableCount: number
  freeCount: number
  costUsd: number | null
}

export function computeMetaCostEstimate({ mode, category, recipientCount, outsideWindowCount, priceUsd }: MetaCostEstimateInput): MetaCostEstimateResult {
  const insideWindowCount = Math.max(0, recipientCount - outsideWindowCount)

  let payableCount: number
  if (mode === 'free') {
    payableCount = 0
  } else if (mode === 'combined') {
    // só quem está FORA da janela recebe template no combinado -- quem
    // está dentro recebe mensagem livre, sempre grátis.
    payableCount = outsideWindowCount
  } else {
    // mode === 'template': MARKETING sempre cobra todo mundo; UTILITY/
    // AUTHENTICATION só cobram fora da janela (dentro é grátis via CSW).
    payableCount = category === 'MARKETING' ? recipientCount : outsideWindowCount
  }

  const freeCount = recipientCount - payableCount
  const costUsd = priceUsd === null ? null : payableCount * priceUsd

  return { payableCount, freeCount, costUsd }
}
```

(`insideWindowCount` calculado mas não usado no retorno de propósito — é só documentação de leitura do raciocínio; remover se o linter reclamar de variável não usada, não é essencial ao contrato público da função.)

- [ ] **Passo 4: rodar e confirmar que os 7 casos passam**

- [ ] **Passo 5: commit**

```bash
git add src/features/campaigns/lib/computeMetaCostEstimate.ts src/features/campaigns/lib/computeMetaCostEstimate.test.ts
git commit -m "feat(whatsapp-oficial): computeMetaCostEstimate considera modo/categoria/janela de 24h"
```

---

### Task 2: `MetaCostEstimate.tsx` — extrai e religa o bloco de custo

**Arquivos:**
- Criar: `src/features/campaigns/components/wizard/meta/MetaCostEstimate.tsx`
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: ler o bloco IIFE completo (linhas 4240-4283) antes de extrair**, pra preservar EXATAMENTE os 3 estados visuais que já existem (sem template; sem preço cadastrado; custo calculado) — só a fórmula do custo muda, o resto do texto/estilo permanece.

- [ ] **Passo 2: criar o componente**, recebendo os dados já resolvidos pelo pai (não faz fetch própria):

```tsx
// src/features/campaigns/components/wizard/meta/MetaCostEstimate.tsx
//
// Extraído do bloco IIFE inline que existia em CampaignCreateModal.tsx
// (linhas 4240-4283 antes desta task) -- agora usa computeMetaCostEstimate
// pra refletir message_mode/categoria/janela de 24h em vez de cobrar por
// todo mundo sempre que existe um template vinculado.
import { CurrencyCircleDollar } from '@phosphor-icons/react'
import { formatBRL, USD_TO_BRL } from '@/shared/lib/currency'
import { computeMetaCostEstimate } from '../../../lib/computeMetaCostEstimate'
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import type { DbWhatsAppTemplate } from '@/shared/types/database'

interface Props {
  mode: MessageMode
  template: DbWhatsAppTemplate | null
  recipientCount: number
  outsideWindowCount: number
  priceUsd: number | null
}

export function MetaCostEstimate({ mode, template, recipientCount, outsideWindowCount, priceUsd }: Props) {
  if (!template) {
    return (
      <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 px-3.5 py-2.5 mt-2 flex items-start gap-2">
        <CurrencyCircleDollar size={16} className="text-blue-600 dark:text-blue-400 flex-shrink-0 mt-0.5" />
        <p className="text-xs text-muted-foreground leading-snug">
          Sem template selecionado: a mensagem só é entregue a leads que responderam nas últimas 24h (sem custo). Fora dessa janela, o envio falha e não é cobrado.
        </p>
      </div>
    )
  }

  const { payableCount, freeCount, costUsd } = computeMetaCostEstimate({
    mode, category: template.category, recipientCount, outsideWindowCount, priceUsd,
  })

  if (priceUsd === null) {
    return (
      <div className="rounded-xl border border-muted-foreground/20 bg-muted/20 px-3.5 py-2.5 mt-2 flex items-start gap-2">
        <CurrencyCircleDollar size={16} className="text-muted-foreground flex-shrink-0 mt-0.5" />
        <p className="text-xs text-muted-foreground leading-snug">
          Preço não cadastrado para a categoria {template.category} — não é possível estimar o custo.
        </p>
      </div>
    )
  }

  const priceLabel = priceUsd.toLocaleString('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 4 })
  const fxLabel = USD_TO_BRL.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3.5 py-2.5 mt-2 flex items-start gap-2">
      <CurrencyCircleDollar size={16} className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
      <div className="text-xs text-muted-foreground leading-snug">
        <p className="text-foreground font-semibold">
          Custo estimado (template {template.category}): {payableCount} pagos × US$ {priceLabel} × R$ {fxLabel} = {formatBRL(costUsd ?? 0)}
          {freeCount > 0 && ` · ${freeCount} grátis (dentro da janela de 24h)`}
        </p>
        <p className="mt-1 opacity-80">
          {mode === 'combined'
            ? 'Modo combinado: quem está na janela de 24h recebe mensagem livre (grátis); os demais recebem o template (pago).'
            : 'Entregue a qualquer hora, dentro ou fora da janela de 24h — cobrado pela Meta por mensagem enviada com sucesso.'}
        </p>
      </div>
    </div>
  )
}
```

- [ ] **Passo 3: religar no wizard**, substituindo a IIFE (linhas 4240-4283) por `<MetaCostEstimate mode={metaMessageState.mode} template={chosenTemplate ?? null} recipientCount={selectedLeads.size} outsideWindowCount={selectedLeads.size - [...selectedLeads].filter(id => within24hSetWizard.has(id)).length} priceUsd={chosenTemplate ? resolvePrice(chosenTemplate.category, conversationPrices ?? []) : null} />`, mantendo o mesmo guard externo `{usesMetaOfficialInstance && selectedLeads.size > 0 && (...)}`.

- [ ] **Passo 4: `pnpm build`**

- [ ] **Passo 5: commit**

```bash
git add src/features/campaigns/components/wizard/meta/MetaCostEstimate.tsx src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): MetaCostEstimate reflete modo/categoria/janela de 24h no custo"
```

---

### Task 3: `WindowSplitSummary.tsx` — resumo de grátis/pago na etapa de Destinatários

**Contexto:** um resumo mais simples e visível, focado em CONTAGEM (não em R$), pra o usuário entender rápido "quantos vão de graça, quantos vão pagos" antes mesmo de rolar até o bloco de custo detalhado.

**Arquivos:**
- Criar: `src/features/campaigns/components/wizard/meta/WindowSplitSummary.tsx`
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: criar o componente**, reusando a mesma lógica de `computeMetaCostEstimate` (só lendo `payableCount`/`freeCount`, ignorando `costUsd`):

```tsx
// src/features/campaigns/components/wizard/meta/WindowSplitSummary.tsx
//
// Resumo compacto (sem R$, só contagem) de quantos destinatários vão
// receber mensagem GRÁTIS (dentro da janela) vs PAGA (via template) --
// complementa MetaCostEstimate, que foca no valor em R$. Só relevante em
// modo 'combined' (nos modos 'template'/'free' puros todo mundo tem o
// mesmo destino, não há split pra resumir).
import { computeMetaCostEstimate } from '../../../lib/computeMetaCostEstimate'
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import type { DbWhatsAppTemplate } from '@/shared/types/database'

interface Props {
  mode: MessageMode
  template: DbWhatsAppTemplate | null
  recipientCount: number
  outsideWindowCount: number
}

export function WindowSplitSummary({ mode, template, recipientCount, outsideWindowCount }: Props) {
  if (mode !== 'combined' || !template || recipientCount === 0) return null
  const { payableCount, freeCount } = computeMetaCostEstimate({ mode, category: template.category, recipientCount, outsideWindowCount, priceUsd: 0 })
  return (
    <p className="text-[11px] text-muted-foreground">
      {freeCount} livre (grátis) · {payableCount} template (pago)
    </p>
  )
}
```

- [ ] **Passo 2: integrar na etapa de Destinatários**, logo acima ou abaixo da lista de leads selecionados (achar o ponto onde `selectedLeads.size`/contador de destinatários já é exibido hoje, ex. perto da linha 3768 citada no levantamento de contexto).

- [ ] **Passo 3: `pnpm build`**

- [ ] **Passo 4: commit**

```bash
git add src/features/campaigns/components/wizard/meta/WindowSplitSummary.tsx src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): WindowSplitSummary mostra grátis/pago na etapa de destinatarios"
```

---

### Task 4: confirmação de pagamento antes de criar/agendar

**Contexto:** hoje não existe NENHUMA checagem de `billing_status` no wizard. Se a WABA não tem pagamento configurado (`billing_status !== 'ok'`) e a campanha teria custo real (`payableCount > 0`), a criação prosseguiria e só falharia depois, no envio de verdade (Bloco 6a, pausa `meta_billing`) — melhor avisar ANTES.

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: ler o ramo de `goNext` que trata o ÚLTIMO step (Agendamento) antes de editar** — confirmar o trecho exato `if (isSequence) setValue('body_text', '_'); handleSubmit(onSubmit)()` e o que vem imediatamente antes, pra inserir a checagem no lugar certo (antes dessa chamada, não depois).

- [ ] **Passo 2: adicionar a checagem**, só quando `waProvider === 'meta_official'` e há custo real esperado:

```ts
    if (waProvider === 'meta_official' && selectedInstance && metaMessageState.template) {
      const category = metaMessageState.template.category
      const outsideCount = selectedLeads.size - [...selectedLeads].filter(id => within24hSetWizard.has(id)).length
      const { payableCount } = computeMetaCostEstimate({
        mode: metaMessageState.mode, category, recipientCount: selectedLeads.size, outsideWindowCount: outsideCount, priceUsd: 0,
      })
      if (payableCount > 0 && selectedInstance.billing_status !== 'ok') {
        confirm({
          title: 'Pagamento pode não estar configurado na Meta',
          description: `Esta campanha enviaria pelo menos ${payableCount} mensagem(ns) paga(s), mas não conseguimos confirmar que o pagamento está configurado no WhatsApp Manager da Meta para esta conexão. Se não estiver, os envios pagos falham (a campanha pausa automaticamente até você configurar). Deseja continuar mesmo assim?`,
          confirmLabel: 'Continuar mesmo assim',
          variant: 'default',
          onConfirm: () => {
            if (isSequence) setValue('body_text', '_')
            handleSubmit(onSubmit)()
          },
        })
        return
      }
    }
    if (isSequence) setValue('body_text', '_')
    handleSubmit(onSubmit)()
```

(Import de `computeMetaCostEstimate` já deve existir desde a Task 1/2 — confirmar antes de duplicar. `confirm`/`useAlertDialog` já estão em escopo no componente, linha 287 — NÃO criar uma segunda instância do hook.)

- [ ] **Passo 3: confirmar que `{closeConfirmDialog}` (o JSX do dialog, retornado por `useAlertDialog`) já é renderizado em algum ponto do componente** — se não for (confira com grep pela variável `closeConfirmDialog` no JSX), adicionar `{closeConfirmDialog}` uma vez, próximo ao final do JSX do modal, senão o `confirm()` desta task não mostra nada na tela.

- [ ] **Passo 4: `pnpm build`**

- [ ] **Passo 5: teste manual local** (`pnpm dev`, org "DizPara Admin") — escolher um template MARKETING aprovado, modo "Só template", avançar até Agendamento e clicar "Criar campanha"; confirmar que o diálogo de aviso aparece (a WABA de teste está sem pagamento configurado, `billing_status` deve estar `'unknown'` ou `'missing'` — bom caso de teste real). Clicar "Continuar mesmo assim" e confirmar que a campanha é criada normalmente.

- [ ] **Passo 6: commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): confirma pagamento da Meta antes de criar campanha com custo real"
```

---

### Task 5: verificação final

- [ ] **Passo 1: `pnpm build` + `pnpm vitest run`** — nenhuma falha nova.

- [ ] **Passo 2: registrar limitações conhecidas**: a estimativa de custo continua sendo só isso — uma ESTIMATIVA client-side (câmbio fixo `USD_TO_BRL`, não cotação em tempo real, mesmo padrão já usado no resto do projeto); `billing_status` pode estar desatualizado por até 1 dia (só atualiza via cron diário ou ao abrir Conexões, Bloco 5) — a confirmação de pagamento é um AVISO, não uma garantia; sequência continua sem custo/janela calculados (fora de escopo, como nos blocos 6b-1/6b-2 anteriores). **Isso fecha o Bloco 6b por completo (6b-1+6b-2+6b-3) e, com o Bloco 6a, fecha o Bloco 6 inteiro do plano macro.** Atualizar `~/.claude/plans/eventual-toasting-diffie.md` marcando Bloco 6 como CONCLUÍDO. **NÃO fazer deploy em produção nesta task.**
