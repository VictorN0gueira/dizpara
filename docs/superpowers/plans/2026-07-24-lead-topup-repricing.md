# Reajuste dos pacotes de leads extras + correção de preços mensais desatualizados — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) ou superpowers:executing-plans pra executar este plano tarefa a tarefa. Steps usam checkbox (`- [ ]`) pra tracking.

**Goal:** Recalibrar os 3 pacotes de leads extras (top-up) pra nenhum ficar mais barato por lead que o plano mensal mais barato, fechar uma via de checkout que ainda aceita os Price IDs retirados (v1/v2), e corrigir 4 lugares onde o preço mensal dos planos Básico/Starter aparece desatualizado (R$55/R$125 em vez de R$67/R$147).

**Architecture:** Mudança pontual de valores em 8 arquivos já existentes — sem migration, sem Price ID novo na Stripe. A quantidade de leads por pacote é resolvida por um mapa `Record<string, number>` já existente (`TOPUP_PRICE_TO_LEADS`) no lado do webhook; mudar o valor ali já recalibra o preço por lead, porque o valor em R$ cobrado pela Stripe não muda.

**Tech Stack:** React + TypeScript + Vite (frontend, `src/pages/`); Supabase self-hosted com Edge Functions em Deno (`supabase/functions/`); deploy 100% manual via SSH (sem CI/CD).

## Global Constraints

- Nenhum Price ID novo criado na Stripe. Nenhum valor em R$ cobrado é alterado — só a quantidade de leads entregue por pacote e textos de exibição desatualizados.
- Nenhuma migration SQL. `add_extra_leads` já recebe a quantidade dinamicamente (não hardcoded), não precisa de mudança.
- Os Price IDs v1/v2 continuam em `TOPUP_PRICE_TO_LEADS` (`stripe-webhook/index.ts`) — servem pra resolver webhooks de compras já concluídas no passado sob o preço antigo. NUNCA remover essas entradas.
- Os Price IDs v1/v2 SAEM de `TOPUP_PRICES` (`create-checkout-session/index.ts`) — depois desta mudança, ninguém consegue iniciar uma compra NOVA com esse preço. Isso não afeta compras já em andamento ou já concluídas (o allowlist só governa criação de nova sessão de checkout).
- Deploy de Edge Function é manual: copiar o arquivo `.ts` via SFTP pro caminho real da função no servidor (`/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/<nome-da-funcao>/index.ts`) e reiniciar só o container `functions` (`docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions`, executado em `/etc/easypanel/projects/dizpara/supabase/code/supabase/code`). Deploy de produção só acontece após confirmação explícita do usuário — as tasks abaixo terminam no commit local, não no deploy.

---

### Task 1: `stripe-webhook/index.ts` — recalibrar a quantidade de leads por pacote

**Files:**
- Modify: `supabase/functions/stripe-webhook/index.ts:49-65`

**Interfaces:**
- Consome: nada de outra task.
- Produz: `TOPUP_PRICE_TO_LEADS` com os 3 valores v3 atualizados — a task 3 (`Billing.tsx`) precisa exibir exatamente os mesmos números (150/350/700), então eles devem bater.

- [ ] **Step 1: Ler o bloco atual pra confirmar que não mudou desde a escrita deste plano**

O bloco atual (linhas 49-65) é:
```ts
// Pacotes extras de leads (one-time payments). Cada Price ID mapeia
// para a quantidade de leads que o cliente recebe quando o pagamento
// for confirmado. Valores precisam coincidir com src/pages/Billing.tsx.
const TOPUP_PRICE_TO_LEADS: Record<string, number> = {
  // Top-ups v3 (R$55/200 · R$125/500 · R$240/1k)
  'price_1TfMqtDEIM6JilOtOvCzhNP6': 200,    // R$55 / 200 leads
  'price_1TfMqtDEIM6JilOtMRSOWeDc': 500,    // R$125 / 500 leads
  'price_1TfMquDEIM6JilOtk0w9KTD5': 1000,   // R$240 / 1.000 leads
  // Top-ups v2 (R$69 / R$249 / R$429) — retrocompat
  'price_1TZDunDEIM6JilOtTDPzB72O': 1000,   // R$ 69
  'price_1TZDusDEIM6JilOtGe3duk9K': 5000,   // R$ 249
  'price_1TZDuuDEIM6JilOtOkcUWUL0': 10000,  // R$ 429
  // Top-ups v1 — retrocompat com compras em andamento
  'price_1TYxmBDEIM6JilOtroX2QcM9': 1000,   // R$ 29
  'price_1TYxmDDEIM6JilOtCX6FIZep': 5000,   // R$ 119
  'price_1TYxmEDEIM6JilOtnf0rKuyO': 10000,  // R$ 199
}
```
Se o arquivo estiver diferente disso, PARE e reporte — não prossiga cegamente.

- [ ] **Step 2: Substituir só as 3 linhas v3, mantendo v1/v2 intactas**

```ts
// Pacotes extras de leads (one-time payments). Cada Price ID mapeia
// para a quantidade de leads que o cliente recebe quando o pagamento
// for confirmado. Valores precisam coincidir com src/pages/Billing.tsx.
const TOPUP_PRICE_TO_LEADS: Record<string, number> = {
  // Top-ups v3 (preço R$55/125/240 inalterado — quantidade reajustada em
  // 2026-07-24 pra nenhum pacote ficar mais barato por lead que o plano
  // Básico, R$0,335/lead. Manter em sync com leadTopups em src/pages/Billing.tsx)
  'price_1TfMqtDEIM6JilOtOvCzhNP6': 150,    // R$55 / 150 leads (era 200)
  'price_1TfMqtDEIM6JilOtMRSOWeDc': 350,    // R$125 / 350 leads (era 500)
  'price_1TfMquDEIM6JilOtk0w9KTD5': 700,    // R$240 / 700 leads (era 1.000)
  // Top-ups v2 (R$69 / R$249 / R$429) — retrocompat, retirados de venda em
  // create-checkout-session (TOPUP_PRICES), mas mantidos aqui pra resolver
  // webhooks de compras já concluídas no passado sob esse preço.
  'price_1TZDunDEIM6JilOtTDPzB72O': 1000,   // R$ 69
  'price_1TZDusDEIM6JilOtGe3duk9K': 5000,   // R$ 249
  'price_1TZDuuDEIM6JilOtOkcUWUL0': 10000,  // R$ 429
  // Top-ups v1 — retrocompat com compras em andamento
  'price_1TYxmBDEIM6JilOtroX2QcM9': 1000,   // R$ 29
  'price_1TYxmDDEIM6JilOtCX6FIZep': 5000,   // R$ 119
  'price_1TYxmEDEIM6JilOtnf0rKuyO': 10000,  // R$ 199
}
```

- [ ] **Step 3: Verificar com `deno check`**

Run: `deno check --no-lock supabase/functions/stripe-webhook/index.ts`
Expected: mesma contagem de erros que o baseline pré-existente do arquivo (rode o mesmo comando ANTES de editar se não souber o baseline, e compare). Nenhum erro novo introduzido por esta mudança.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/stripe-webhook/index.ts
git commit -m "fix(billing): reduz quantidade dos pacotes extras de leads v3 (200/500/1000 -> 150/350/700)"
```

---

### Task 2: `create-checkout-session/index.ts` — fechar a via de compra dos Price IDs v1/v2

**Files:**
- Modify: `supabase/functions/create-checkout-session/index.ts:14-27`

**Interfaces:**
- Consome: nada.
- Produz: `TOPUP_PRICES` só com os 3 Price IDs v3 — nenhuma outra task depende disso, mas é o que fecha o achado de segurança do spec.

- [ ] **Step 1: Ler o bloco atual pra confirmar que não mudou**

```ts
const TOPUP_PRICES = new Set<string>([
  // Top-ups v3 (R$55/200 · R$125/500 · R$240/1k)
  'price_1TfMqtDEIM6JilOtOvCzhNP6', // 200 leads R$55
  'price_1TfMqtDEIM6JilOtMRSOWeDc', // 500 leads R$125
  'price_1TfMquDEIM6JilOtk0w9KTD5', // 1.000 leads R$240
  // Top-ups v2 (R$69 / R$249 / R$429) — retrocompat
  'price_1TZDunDEIM6JilOtTDPzB72O', // 1k leads R$69
  'price_1TZDusDEIM6JilOtGe3duk9K', // 5k leads R$249
  'price_1TZDuuDEIM6JilOtOkcUWUL0', // 10k leads R$429
  // Top-ups v1 — retrocompat
  'price_1TYxmBDEIM6JilOtroX2QcM9', // 1k leads R$29
  'price_1TYxmDDEIM6JilOtCX6FIZep', // 5k leads R$119
  'price_1TYxmEDEIM6JilOtnf0rKuyO', // 10k leads R$199
])
```
Se diferente, PARE e reporte.

- [ ] **Step 2: Substituir por só as 3 entradas v3, com comentário explicando por que v1/v2 saíram**

```ts
// Top-ups v1/v2 removidos desta allowlist em 2026-07-24 — não vendidos mais
// (sem botão na UI), e continuavam aceitando checkout novo com preço muito
// abaixo do pretendido. TOPUP_PRICE_TO_LEADS em stripe-webhook/index.ts
// mantém as entradas v1/v2 pra resolver webhooks de compras já concluídas.
const TOPUP_PRICES = new Set<string>([
  'price_1TfMqtDEIM6JilOtOvCzhNP6', // 150 leads R$55
  'price_1TfMqtDEIM6JilOtMRSOWeDc', // 350 leads R$125
  'price_1TfMquDEIM6JilOtk0w9KTD5', // 700 leads R$240
])
```

- [ ] **Step 3: Verificar com `deno check`**

Run: `deno check --no-lock supabase/functions/create-checkout-session/index.ts`
Expected: mesma contagem de erros do baseline pré-existente, nenhum erro novo.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/create-checkout-session/index.ts
git commit -m "fix(billing): remove Price IDs v1/v2 retirados da allowlist de checkout de pacotes extras"
```

---

### Task 3: `Billing.tsx` — atualizar os cards de pacote extra na tela de Planos

**Files:**
- Modify: `src/pages/Billing.tsx:77-81`

**Interfaces:**
- Consome: os mesmos 3 Price IDs da task 1/2 (inalterados).
- Produz: `leadTopups` com `amount` 150/350/700 — precisa bater com o que a task 1 credita de verdade.

- [ ] **Step 1: Confirmar que nenhum outro arquivo usa as strings de `key` antes de renomear**

Run: `grep -rn "topup_200\|topup_500\|topup_1k" src/`
Expected: só as 3 ocorrências dentro do próprio array em `src/pages/Billing.tsx` (linhas 78-80) — nenhum outro arquivo referencia essas strings. Se aparecer algo em outro arquivo, PARE e reporte antes de renomear.

- [ ] **Step 2: Ler o array atual pra confirmar que não mudou**

```tsx
export const leadTopups: LeadTopup[] = [
  { key: 'topup_200', amount: 200,  price: 'R$ 55',  priceCents: 5500,  priceId: 'price_1TfMqtDEIM6JilOtOvCzhNP6' },
  { key: 'topup_500', amount: 500,  price: 'R$ 125', priceCents: 12500, priceId: 'price_1TfMqtDEIM6JilOtMRSOWeDc', highlight: true },
  { key: 'topup_1k',  amount: 1000, price: 'R$ 240', priceCents: 24000, priceId: 'price_1TfMquDEIM6JilOtk0w9KTD5' },
]
```
Se diferente, PARE e reporte.

- [ ] **Step 3: Substituir por**

```tsx
export const leadTopups: LeadTopup[] = [
  { key: 'topup_150', amount: 150,  price: 'R$ 55',  priceCents: 5500,  priceId: 'price_1TfMqtDEIM6JilOtOvCzhNP6' },
  { key: 'topup_350', amount: 350,  price: 'R$ 125', priceCents: 12500, priceId: 'price_1TfMqtDEIM6JilOtMRSOWeDc', highlight: true },
  { key: 'topup_700', amount: 700,  price: 'R$ 240', priceCents: 24000, priceId: 'price_1TfMquDEIM6JilOtk0w9KTD5' },
]
```
Nota: o texto "R$ X,XXX por lead" abaixo do preço, dentro de `TopUpSection` (linha ~483, `R$ {(tp.priceCents / 100 / tp.amount).toFixed(3)...}`), já calcula a partir de `amount` — não precisa editar esse trecho, ele reflete o novo valor sozinho.

- [ ] **Step 4: Verificar com tsc e build**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros novos.

Run: `npm run build`
Expected: build limpo (`✓ built in ...`).

- [ ] **Step 5: Verificação visual**

Abrir `/billing` (org autenticada) no navegador de desenvolvimento (`npm run dev`), rolar até a seção de pacotes extras de leads, e confirmar que os 3 cards mostram "150 leads extras" / "350 leads extras" / "700 leads extras" com os preços R$55/R$125/R$240 inalterados, e que o texto "R$ X por lead" abaixo mudou (maior que antes, já que a quantidade caiu).

- [ ] **Step 6: Commit**

```bash
git add src/pages/Billing.tsx
git commit -m "fix(billing): atualiza os cards de pacote extra pra refletir a nova quantidade (150/350/700)"
```

---

### Task 4: `Landing.tsx` — corrigir a seção de pacotes extras da landing page

**Files:**
- Modify: `src/pages/Landing.tsx:1409-1419`

**Interfaces:**
- Consome: os mesmos números da task 3 (150/350/700 por R$55/125/240) — precisa bater exatamente.

- [ ] **Step 1: Ler o bloco atual pra confirmar que não mudou**

```tsx
              <div className="flex-1 text-center sm:text-left">
                <p className="text-sm font-bold text-foreground mb-0.5">Acabou seus leads no meio do mês?</p>
                <p className="text-xs text-muted-foreground">
                  Compre pacotes extras avulsos a partir de <strong className="text-foreground">R$ 69 por 1.000 leads</strong>. Disponível em todos os planos.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 justify-center">
                <span className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-white border border-border">1k · R$ 69</span>
                <span className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-white border border-brand-cyan/40">5k · R$ 249</span>
                <span className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-white border border-border">10k · R$ 429</span>
              </div>
```
Se diferente, PARE e reporte.

- [ ] **Step 2: Substituir por**

```tsx
              <div className="flex-1 text-center sm:text-left">
                <p className="text-sm font-bold text-foreground mb-0.5">Acabou seus leads no meio do mês?</p>
                <p className="text-xs text-muted-foreground">
                  Compre pacotes extras avulsos a partir de <strong className="text-foreground">R$ 55</strong>. Disponível em todos os planos.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 justify-center">
                <span className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-white border border-border">150 leads · R$ 55</span>
                <span className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-white border border-brand-cyan/40">350 leads · R$ 125</span>
                <span className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-white border border-border">700 leads · R$ 240</span>
              </div>
```

- [ ] **Step 3: Verificar com tsc e build**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros novos.

Run: `npm run build`
Expected: build limpo.

- [ ] **Step 4: Verificação visual**

Abrir `/` (landing, sem login — se a sessão estiver logada, rodar `localStorage.clear()` no console do navegador e recarregar) e rolar até a seção "Acabou seus leads no meio do mês?". Confirmar que os 3 chips mostram "150 leads · R$ 55", "350 leads · R$ 125", "700 leads · R$ 240", e que os números batem exatamente com o que `/billing` mostra (task 3).

- [ ] **Step 5: Commit**

```bash
git add src/pages/Landing.tsx
git commit -m "fix(landing): corrige pacotes extras de leads (pacote v2 exibido não batia com o que o sistema vende)"
```

---

### Task 5: `transactional-templates.ts` — corrigir preço mensal desatualizado nos e-mails de plano

**Files:**
- Modify: `supabase/functions/_shared/transactional-templates.ts:23-29`

**Interfaces:**
- Consome: nada.
- Produz: `PLAN_PRICES` com os valores corretos — usado por outras funções de template no mesmo arquivo (upgrade/downgrade/renovação); nenhuma mudança de assinatura de função.

- [ ] **Step 1: Ler o bloco atual pra confirmar que não mudou**

```ts
// Precos sincronizados com src/pages/Billing.tsx (planos 2026 v4)
const PLAN_PRICES: Record<string, string> = {
  basico: 'R$ 55,00',
  inicial: 'R$ 125,00',
  pro: 'R$ 347,00',
  business: 'sob consulta',
}
```
Se diferente, PARE e reporte.

- [ ] **Step 2: Substituir por**

```ts
// Precos sincronizados com src/pages/Billing.tsx — atualizado em 2026-07-24
const PLAN_PRICES: Record<string, string> = {
  basico: 'R$ 67,00',
  inicial: 'R$ 147,00',
  pro: 'R$ 347,00',
  business: 'sob consulta',
}
```

- [ ] **Step 3: Verificar com `deno check`**

Run: `deno check --no-lock supabase/functions/_shared/transactional-templates.ts`
Expected: mesma contagem de erros do baseline pré-existente.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/_shared/transactional-templates.ts
git commit -m "fix(billing): corrige preco mensal desatualizado nos e-mails de plano (Basico R\$55->R\$67, Starter R\$125->R\$147)"
```

---

### Task 6: `Afiliados.tsx` — corrigir tabela de comissões

**Files:**
- Modify: `src/pages/legal/Afiliados.tsx:80-81`

- [ ] **Step 1: Ler o bloco atual pra confirmar que não mudou**

```tsx
                  { plan: 'Básico', price: 'R$55/mês', pct: '20%', earn: 'R$11,00/mês' },
                  { plan: 'Starter', price: 'R$125/mês', pct: '25%', earn: 'R$31,25/mês' },
                  { plan: 'Pro', price: 'R$347/mês', pct: '30%', earn: 'R$104,10/mês' },
```
Se diferente, PARE e reporte.

- [ ] **Step 2: Substituir as 2 primeiras linhas (Pro não muda)**

```tsx
                  { plan: 'Básico', price: 'R$67/mês', pct: '20%', earn: 'R$13,40/mês' },
                  { plan: 'Starter', price: 'R$147/mês', pct: '25%', earn: 'R$36,75/mês' },
                  { plan: 'Pro', price: 'R$347/mês', pct: '30%', earn: 'R$104,10/mês' },
```
(20% de R$67 = R$13,40; 25% de R$147 = R$36,75 — conferido antes de escrever este plano.)

- [ ] **Step 3: Verificar com tsc**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros novos.

- [ ] **Step 4: Commit**

```bash
git add src/pages/legal/Afiliados.tsx
git commit -m "fix(afiliados): corrige preco mensal desatualizado na tabela de comissoes (Basico/Starter)"
```

---

### Task 7: `Parceiros.tsx` — corrigir tabela de comissões

**Files:**
- Modify: `src/pages/legal/Parceiros.tsx:82-83`

- [ ] **Step 1: Ler o bloco atual pra confirmar que não mudou**

```tsx
                  { plan: 'Básico (R$55/mês)', commission: '20% recorrente' },
                  { plan: 'Starter (R$125/mês)', commission: '25% recorrente' },
                  { plan: 'Pro (R$347/mês)', commission: '30% recorrente' },
```
Se diferente, PARE e reporte.

- [ ] **Step 2: Substituir as 2 primeiras linhas (Pro não muda)**

```tsx
                  { plan: 'Básico (R$67/mês)', commission: '20% recorrente' },
                  { plan: 'Starter (R$147/mês)', commission: '25% recorrente' },
                  { plan: 'Pro (R$347/mês)', commission: '30% recorrente' },
```

- [ ] **Step 3: Verificar com tsc**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros novos.

- [ ] **Step 4: Commit**

```bash
git add src/pages/legal/Parceiros.tsx
git commit -m "fix(parceiros): corrige preco mensal desatualizado na tabela de comissoes (Basico/Starter)"
```

---

### Task 8: `Ajuda.tsx` — corrigir menção ao plano "Ultra" (obsoleto)

**Files:**
- Modify: `src/pages/legal/Ajuda.tsx:920`

- [ ] **Step 1: Ler a linha atual pra confirmar que não mudou**

```tsx
            <P>O número de instâncias simultâneas varia por plano: Starter (1 instância), Pro (2 instâncias), Ultra (3 instâncias).</P>
```
Se diferente, PARE e reporte.

- [ ] **Step 2: Substituir por**

```tsx
            <P>O número de instâncias simultâneas varia por plano: Starter (1 instância), Pro (3 instâncias), Business (5+ instâncias).</P>
```
(Números conferidos contra `PLAN_WHATSAPP_LIMITS` em `supabase/functions/_shared/transactional-templates.ts` — `inicial: 1, pro: 3, business: 5` — e contra a própria tabela comparativa desta página, linha 176: `['Instâncias WhatsApp', '—', '1', '3', '5+']`.)

- [ ] **Step 3: Verificar com tsc**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros novos.

- [ ] **Step 4: Commit**

```bash
git add src/pages/legal/Ajuda.tsx
git commit -m "fix(ajuda): corrige mencao ao plano Ultra (nao existe mais) e numero de instancias do Pro"
```

---

### Task 9: Verificação final de branch inteira + build

**Files:** nenhum (só verificação — não cria/edita arquivo).

- [ ] **Step 1: Rodar a suíte estática completa**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros.

Run: `npm run build`
Expected: build limpo.

Run: `deno check --no-lock supabase/functions/stripe-webhook/index.ts supabase/functions/create-checkout-session/index.ts supabase/functions/_shared/transactional-templates.ts`
Expected: mesma contagem de erros do baseline pré-existente de cada arquivo (nenhum novo).

- [ ] **Step 2: Conferir consistência cruzada entre os 3 arquivos que compõem o fluxo de compra**

Abrir os 3 arquivos e confirmar visualmente que os mesmos 3 números (150/350/700) e os mesmos 3 Price IDs aparecem em:
- `supabase/functions/stripe-webhook/index.ts` (`TOPUP_PRICE_TO_LEADS`, entradas v3)
- `supabase/functions/create-checkout-session/index.ts` (`TOPUP_PRICES`, agora só 3 entradas)
- `src/pages/Billing.tsx` (`leadTopups`)

Se qualquer um divergir, o cliente veria um número na tela e receberia outro depois de pagar — tratar como bloqueante.

- [ ] **Step 3: Revisão de código (dispatch de um `code-reviewer` ou `security-reviewer` sobre o diff completo, se usando subagent-driven-development)**

Focar em: (a) nenhuma entrada v1/v2 foi removida de `TOPUP_PRICE_TO_LEADS` (só de `TOPUP_PRICES`); (b) os 3 números batem entre os 3 arquivos do fluxo de compra (step 2 acima); (c) nenhum Price ID foi inventado ou alterado — só quantidades e allowlist; (d) nenhuma migration foi criada; (e) os cálculos de comissão em `Afiliados.tsx` (20%/25% de R$67/R$147) estão certos.

- [ ] **Step 4: Relatar ao usuário e aguardar aprovação explícita antes de qualquer deploy**

Resumo do que mudou (9 commits, 8 arquivos), e perguntar se quer deployar agora. Deploy manual necessário em 2 frentes:
- **Edge Functions** (`stripe-webhook`, `create-checkout-session`, `_shared/transactional-templates.ts`): SFTP dos arquivos atualizados pro caminho real no servidor + `docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions` (ver `Acessos/Servidor VPS.md`).
- **Frontend** (`Billing.tsx`, `Landing.tsx`, `Afiliados.tsx`, `Parceiros.tsx`, `Ajuda.tsx`): `git push origin main` + clique "Implantar" no serviço `dizpara-front` no Easypanel (autoDeploy está desligado, não acontece sozinho).
- Nenhuma migration a aplicar.
