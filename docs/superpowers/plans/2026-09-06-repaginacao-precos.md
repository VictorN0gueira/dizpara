# Repaginação de Preços — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans para executar este plano tarefa por tarefa. Steps usam checkbox (`- [ ]`) pra rastreamento.

**Goal:** Reprecificar os 3 planos de assinatura (Básico R$67→R$87, Starter R$147→R$187, Pro R$347→R$547) e 6 top-ups avulsos (leads e IA), em TODAS as telas/e-mails/Stripe, sem afetar a cobrança da única assinatura real existente (org "Josiane", Starter, R$147/mês).

**Architecture:** Stripe é a fonte da verdade do valor cobrado — Price objects são imutáveis, então cria-se 12 Price objects NOVOS e o código passa a referenciar os novos IDs. Os Price IDs de PLANO antigos (incluindo o da Josiane) permanecem para sempre nos 3 arquivos de roteamento (nunca removidos — é o que mantém a renovação dela funcionando). Os Price IDs de TOP-UP antigos saem do allowlist de checkout (não são mais vendidos) mas continuam no mapa de resolução do webhook (garante que uma compra em trânsito no momento do deploy ainda processe corretamente) — mesmo padrão que o próprio projeto já usou ao aposentar os top-ups v1/v2 em 2026-07-24.

**Tech Stack:** Stripe API (REST, chave secreta live), Deno Edge Functions, React 18 + Vite, PostgreSQL (sem alteração nesta tarefa).

**Spec:** `docs/superpowers/specs/2026-09-06-repaginacao-precos-design.md` — leia antes de começar.

**IMPORTANTE — execução:** Chave secreta Stripe é **live** (produção real, `sk_live_...`, `Acessos/Stripe.md`). Criar Price objects é seguro/reversível (não cobra ninguém, pode ser arquivado se errado), mas exige atenção redobrada em todo `unit_amount`/moeda antes de confirmar. As Tarefas 8 e 9 (deploy real de backend e frontend) EXIGEM confirmação explícita do usuário antes de executar, mesmo padrão já usado nesta sessão. Execução: CONTROLLER, inline, sequencial — mesmo raciocínio dos planos anteriores desta sessão (chave secreta viva + SSH concentrados no controller).

**Valores finais** (aprovados pelo usuário, ver spec pro cálculo completo):

| Item | Atual | Novo | Centavos novo |
|---|---|---|---|
| Básico mensal | R$67 | R$87 | 8700 |
| Básico anual (total) | R$724 | R$936 | 93600 |
| Starter mensal | R$147 | R$187 | 18700 |
| Starter anual (total) | R$1.588 | R$2.016 | 201600 |
| Pro mensal | R$347 | R$547 | 54700 |
| Pro anual (total) | R$3.748 | R$5.904 | 590400 |
| Top-up 150 leads | R$55 | R$65 | 6500 |
| Top-up 350 leads | R$125 | R$145 | 14500 |
| Top-up 700 leads | R$240 | R$290 | 29000 |
| Top-up IA 100 | R$29 | R$35 | 3500 |
| Top-up IA 500 | R$99 | R$119 | 11900 |
| Top-up IA 2.000 | R$279 | R$329 | 32900 |

---

### Task 1: Descobrir os Product IDs no Stripe e criar os 12 Price objects novos

**Files:** nenhum arquivo do repo — só chamadas à API do Stripe (script Python em scratchpad).

- [x] **Step 1: Descobrir o Product ID de cada plano/top-up buscando o Price atual (GET, só leitura)**

Script Python (usar `"C:\Users\santo\AppData\Local\Programs\Python\Python312\python"`, biblioteca `urllib.request` da stdlib, sem dependência nova):

```python
import urllib.request, json

SECRET_KEY = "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"

CURRENT_PRICE_IDS = {
    "basico_mensal": "price_1Tl9ZqDEIM6JilOtIjoS0x3j",
    "basico_anual": "price_1Tl9ZrDEIM6JilOtrlWNIOUr",
    "starter_mensal": "price_1Tl9ZrDEIM6JilOtK8jbYxBG",
    "starter_anual": "price_1Tl9ZsDEIM6JilOtprB7mASo",
    "pro_mensal": "price_1TcFaDDEIM6JilOtGkTue6md",
    "pro_anual": "price_1TcFbvDEIM6JilOt9xDHS7mP",
    "topup_leads_150": "price_1TfMqtDEIM6JilOtOvCzhNP6",
    "topup_leads_350": "price_1TfMqtDEIM6JilOtMRSOWeDc",
    "topup_leads_700": "price_1TfMquDEIM6JilOtk0w9KTD5",
    "topup_ia_100": "price_1TgFLqDEIM6JilOtaxTDQUPl",
    "topup_ia_500": "price_1TgFNsDEIM6JilOtPHB3he2c",
    "topup_ia_2k": "price_1TgFOnDEIM6JilOtz6PglWod",
}

def get(price_id):
    req = urllib.request.Request(
        f"https://api.stripe.com/v1/prices/{price_id}",
        headers={"Authorization": f"Bearer {SECRET_KEY}"},
    )
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read())

for key, pid in CURRENT_PRICE_IDS.items():
    p = get(pid)
    print(f"{key}: product={p['product']} currency={p['currency']} unit_amount={p['unit_amount']} "
          f"recurring={p.get('recurring')} active={p['active']}")
```

Rodar e anotar o `product` de cada um (mensal e anual do mesmo plano devem ter o MESMO product ID — confirmar isso também).

- [x] **Step 2: Parar aqui — conferir a saída do Step 1 antes de criar qualquer Price novo**

Confirmar visualmente: 6 `product` IDs distintos faz sentido (1 por plano + os de top-up), `currency` é `brl` em todos, `unit_amount` de cada bate com o valor atual documentado na tabela acima (ex.: `starter_mensal` deve mostrar `unit_amount=14700`).

- [x] **Step 3: Criar os 12 Price objects novos (POST — ação real, mas segura/reversível)**

Mesmo script, adicionando (usar o `product` descoberto no Step 1 para cada, `NEW_AMOUNTS` com os centavos da tabela do topo deste plano):

```python
NEW_AMOUNTS = {
    "basico_mensal": 8700, "basico_anual": 93600,
    "starter_mensal": 18700, "starter_anual": 201600,
    "pro_mensal": 54700, "pro_anual": 590400,
    "topup_leads_150": 6500, "topup_leads_350": 14500, "topup_leads_700": 29000,
    "topup_ia_100": 3500, "topup_ia_500": 11900, "topup_ia_2k": 32900,
}

def create_price(product_id, unit_amount, currency, recurring_interval=None):
    data = {"product": product_id, "unit_amount": str(unit_amount), "currency": currency}
    if recurring_interval:
        data["recurring[interval]"] = recurring_interval
    body = urllib.parse.urlencode(data).encode()
    req = urllib.request.Request(
        "https://api.stripe.com/v1/prices", data=body, method="POST",
        headers={"Authorization": f"Bearer {SECRET_KEY}", "Content-Type": "application/x-www-form-urlencoded"},
    )
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read())

# preencher com o product de cada chave (do Step 1) + recurring_interval='month' pros
# planos mensais, 'year' pros anuais, None (ausente) pros top-ups (mode=payment, sem recurring)
new_prices = {}
for key, product_id in PRODUCTS.items():  # PRODUCTS montado a partir da saida do Step 1
    interval = 'month' if key.endswith('_mensal') else ('year' if key.endswith('_anual') else None)
    result = create_price(product_id, NEW_AMOUNTS[key], 'brl', interval)
    new_prices[key] = result['id']
    print(f"{key}: NOVO price_id={result['id']} unit_amount={result['unit_amount']}")

print(json.dumps(new_prices, indent=2))
```

- [x] **Step 4: Verificar cada Price novo criado (GET) antes de prosseguir**

Repetir a chamada GET do Step 1 pra cada ID novo, conferir `active=true` e `unit_amount` exatamente igual ao pretendido. Guardar o JSON de `new_prices` (Step 3) — todas as tarefas seguintes dependem desses 12 IDs.

**Resultado real da execução (12/12 confirmados `active=true`, `currency=brl`, `unit_amount` batendo exato):**

```json
{
  "basico_mensal": "price_1UCkVBDEIM6JilOthtlaQWvW",
  "basico_anual": "price_1UCkVCDEIM6JilOtXkEUJ60m",
  "starter_mensal": "price_1UCkVDDEIM6JilOt2RaOn8EN",
  "starter_anual": "price_1UCkVDDEIM6JilOtzPUtTmNr",
  "pro_mensal": "price_1UCkVEDEIM6JilOtBYJqWgcM",
  "pro_anual": "price_1UCkVFDEIM6JilOtAq5VhKmL",
  "topup_leads_150": "price_1UCkVFDEIM6JilOt3KaDK3yJ",
  "topup_leads_350": "price_1UCkVGDEIM6JilOtOLhhSl2M",
  "topup_leads_700": "price_1UCkVHDEIM6JilOtfu4Qp93n",
  "topup_ia_100": "price_1UCkVIDEIM6JilOtPlmbiAfd",
  "topup_ia_500": "price_1UCkVIDEIM6JilOtgx8WPYKh",
  "topup_ia_2k": "price_1UCkVJDEIM6JilOtPF1RtX0F"
}
```

Achado: Básico e Starter compartilham o MESMO Product no Stripe (`prod_UXArOGwVHDKCko`) — Pro tem product próprio (`prod_UXArO70ZHtcW8k`). Não muda nada da execução, só documentando pra referência futura.

---

### Task 2: Atualizar o roteamento de ASSINATURA no backend (adicionar novo, manter antigo pra sempre)

**Files:**
- Modify: `supabase/functions/_shared/stripe-prices.ts`
- Modify: `supabase/functions/change-plan/index.ts` (PRICE_TO_PLAN, linha ~10)
- Modify: `supabase/functions/stripe-webhook/index.ts` (PRICE_TO_PLAN, linha ~17)

- [x] **Step 1: Ler o conteúdo atual de `SUBSCRIPTION_PRICES` em `_shared/stripe-prices.ts` (arquivo inteiro) antes de editar**

Confirmar a estrutura exata (é um `Set<string>` com comentários por versão) antes de adicionar.

- [x] **Step 2: Adicionar os 6 Price IDs novos de assinatura ao `SUBSCRIPTION_PRICES`, SEM remover nenhum existente**

(feito no TOPO do Set em vez do final — mantém a convenção já usada no arquivo de "versão mais nova primeiro"; também atualizados os comentários v5/v3 que viravam retrocompat para dizer isso explicitamente)

Adicionar ao final do `Set`, com comentário indicando a versão nova:

```ts
// Básico 2026 v6 (R$87 mensal / R$936 anual)
'<NOVO_basico_mensal>', // Básico mensal R$87
'<NOVO_basico_anual>',  // Básico anual R$936
// Starter 2026 v6 (R$187 mensal / R$2.016 anual)
'<NOVO_starter_mensal>', // Starter mensal R$187
'<NOVO_starter_anual>',  // Starter anual R$2.016
// Pro 2026 v4 (R$547 mensal / R$5.904 anual)
'<NOVO_pro_mensal>', // Pro mensal R$547
'<NOVO_pro_anual>',  // Pro anual R$5.904
```

(substituir `<NOVO_...>` pelos IDs reais obtidos na Task 1, Step 3)

- [x] **Step 3: Adicionar as mesmas 6 entradas em `PRICE_TO_PLAN` de `change-plan/index.ts`, sem remover nenhuma**

```ts
'<NOVO_basico_mensal>': 'basico',
'<NOVO_basico_anual>': 'basico',
'<NOVO_starter_mensal>': 'inicial',
'<NOVO_starter_anual>': 'inicial',
'<NOVO_pro_mensal>': 'pro',
'<NOVO_pro_anual>': 'pro',
```

- [x] **Step 4: Repetir o Step 3 EXATAMENTE em `stripe-webhook/index.ts` (PRICE_TO_PLAN espelhado, sem fonte compartilhada — as duas cópias precisam ficar idênticas)**

(também corrigido um comentário desatualizado na linha do Pro v3, que dizia "preço não mudou" — não é mais verdade nesta reprecificação)

- [x] **Step 5: Verificar tipos com `deno check`, comparando contra baseline**

Baseline 0 erros, depois da edição 0 erros — igual.

```bash
cd c:\Users\santo\Documents\Github\diz-para\supabase\functions
git stash
deno check --config deno.json _shared/stripe-prices.ts change-plan/index.ts stripe-webhook/index.ts 2>&1 | grep -c "error TS\|TS[0-9]"
```

Anotar o número (baseline). Depois:

```bash
git stash pop
deno check --config deno.json _shared/stripe-prices.ts change-plan/index.ts stripe-webhook/index.ts 2>&1 | grep -c "error TS\|TS[0-9]"
```

Esperado: mesmo número de antes.

- [x] **Step 6: Commit**

```bash
git add supabase/functions/_shared/stripe-prices.ts supabase/functions/change-plan/index.ts supabase/functions/stripe-webhook/index.ts
git commit -m "feat(billing): adiciona Price IDs novos de assinatura (Basico/Starter/Pro), mantem os antigos"
```

---

### Task 3: Atualizar o roteamento de TOP-UP no backend (troca completa no checkout, mantém histórico no webhook)

**Files:**
- Modify: `supabase/functions/create-checkout-session/index.ts` (TOPUP_PRICES linha ~20, AI_TOPUP_PRICES linha ~28)
- Modify: `supabase/functions/stripe-webhook/index.ts` (TOPUP_PRICE_TO_LEADS linha ~56, AI_TOPUP_PRICE_TO_QUALIFICATIONS linha ~78)

- [x] **Step 1: Em `create-checkout-session/index.ts`, trocar `TOPUP_PRICES` — REMOVER os 3 antigos, ADICIONAR os 3 novos**

Diferente da assinatura: top-up é compra única (`mode: 'payment'`), não tem renovação — uma vez comprado, o Price ID nunca mais é referenciado pra cobrança futura. Seguir o mesmo padrão que o próprio projeto já usou pra aposentar os top-ups v1/v2 (comentário na linha 16-19 do arquivo).

```ts
// Top-ups anteriores (150/350/700 leads R$55/125/240) aposentados em <DATA_DE_HOJE> —
// substituídos pelos valores novos abaixo. TOPUP_PRICE_TO_LEADS em stripe-webhook/index.ts
// mantém as entradas antigas pra resolver webhooks de compras já concluídas ou em trânsito.
const TOPUP_PRICES = new Set<string>([
  '<NOVO_topup_leads_150>', // 150 leads R$65
  '<NOVO_topup_leads_350>', // 350 leads R$145
  '<NOVO_topup_leads_700>', // 700 leads R$290
])
```

- [x] **Step 2: Mesma troca em `AI_TOPUP_PRICES`**

```ts
const AI_TOPUP_PRICES = new Set<string>([
  '<NOVO_topup_ia_100>', // 100 qualificações IA R$35
  '<NOVO_topup_ia_500>', // 500 qualificações IA R$119
  '<NOVO_topup_ia_2k>',  // 2.000 qualificações IA R$329
])
```

- [x] **Step 3: Em `stripe-webhook/index.ts`, ADICIONAR (nunca remover) as 6 entradas novas em `TOPUP_PRICE_TO_LEADS`/`AI_TOPUP_PRICE_TO_QUALIFICATIONS`, ao lado das antigas**

```ts
const TOPUP_PRICE_TO_LEADS: Record<string, number> = {
  // ...entradas antigas permanecem todas, sem remover nenhuma...
  '<NOVO_topup_leads_150>': 150,
  '<NOVO_topup_leads_350>': 350,
  '<NOVO_topup_leads_700>': 700,
}

const AI_TOPUP_PRICE_TO_QUALIFICATIONS: Record<string, number> = {
  // ...entradas antigas permanecem todas, sem remover nenhuma...
  '<NOVO_topup_ia_100>': 100,
  '<NOVO_topup_ia_500>': 500,
  '<NOVO_topup_ia_2k>': 2000,
}
```

- [x] **Step 4: `deno check` comparando baseline (mesmo padrão da Task 2, Step 5), incluindo os 2 arquivos desta tarefa**

Baseline 0, depois 0 — igual.

- [x] **Step 5: Commit**

```bash
git add supabase/functions/create-checkout-session/index.ts supabase/functions/stripe-webhook/index.ts
git commit -m "feat(billing): reprecifica topups de leads e IA, mantem historico no webhook"
```

---

### Task 4: Atualizar `Billing.tsx` (5 cópias de preço no mesmo arquivo)

**Files:**
- Modify: `src/features/billing/Billing.tsx`

- [x] **Step 1: Atualizar o objeto Básico em `plans[]` (linhas ~108-118)**

Trocar:
```ts
price: 'R$67',
monthly: 67,
annualMonthly: 60,
annualTotal: 724,
```
por:
```ts
price: 'R$87',
monthly: 87,
annualMonthly: 78,
annualTotal: 936,
```
E trocar `priceId`/`annualPriceId` (linhas ~117-118) pros 2 IDs novos do Básico (Task 1).

- [x] **Step 2: Mesma troca no objeto Starter (linhas ~142-152)**

```ts
price: 'R$187',
monthly: 187,
annualMonthly: 168,
annualTotal: 2016,
```
+ `priceId`/`annualPriceId` novos do Starter.

- [x] **Step 3: Mesma troca no objeto Pro (linhas ~182-192)**

```ts
price: 'R$547',
monthly: 547,
annualMonthly: 492,
annualTotal: 5904,
```
+ `priceId`/`annualPriceId` novos do Pro.

- [x] **Step 4: Atualizar `leadTopups` (linha ~79) e `aiTopups` (linha ~86)**

```ts
export const leadTopups: LeadTopup[] = [
  { key: 'topup_150', amount: 150, price: 'R$ 65',  priceCents: 6500,  priceId: '<NOVO_topup_leads_150>' },
  { key: 'topup_350', amount: 350, price: 'R$ 145', priceCents: 14500, priceId: '<NOVO_topup_leads_350>', highlight: true },
  { key: 'topup_700', amount: 700, price: 'R$ 290', priceCents: 29000, priceId: '<NOVO_topup_leads_700>' },
]

const aiTopups = [
  { key: 'ai_100', amount: 100,  price: 'R$ 35',  priceCents: 3500,  priceId: '<NOVO_topup_ia_100>' },
  { key: 'ai_500', amount: 500,  price: 'R$ 119', priceCents: 11900, priceId: '<NOVO_topup_ia_500>', highlight: true },
  { key: 'ai_2k',  amount: 2000, price: 'R$ 329', priceCents: 32900, priceId: '<NOVO_topup_ia_2k>' },
]
```

(preservar qualquer outro campo do objeto original que não seja price/priceCents/priceId — ex. `highlight`)

- [x] **Step 5: Atualizar `monthlyPriceMap`/`annualPriceMap` (linhas ~804-805) — usado no cálculo de reembolso do cancelamento**

```ts
const monthlyPriceMap: Record<string, number> = { basico: 87, inicial: 187, pro: 547, business: 0 }
const annualPriceMap: Record<string, number> = { basico: 936, inicial: 2016, pro: 5904, business: 0 }
```

- [x] **Step 6: Atualizar `planPrices` (linhas ~944-947) — banner "Plano atual"**

```ts
const planPrices: Record<string, string> = {
  basico: 'R$87',
  inicial: 'R$187',
  pro: 'R$547',
  business: 'Sob consulta',
}
```

- [x] **Step 7: NÃO alterar o selo "-10%" (linha ~1246)** — desconto anual novo fica entre 10,0% e 10,3% em todos os 3 planos, o texto continua correto.

- [x] **Step 8: Build limpo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```

Esperado: 0 erros de tipo. (confirmado)

- [x] **Step 9: Commit**

```bash
git add src/features/billing/Billing.tsx
git commit -m "feat(billing): atualiza precos de planos e topups na tela de Planos e Faturamento"
```

---

### Task 5: Atualizar `Landing.tsx` (array de planos duplicado, independente)

**Files:**
- Modify: `src/features/landing/Landing.tsx`

- [x] **Step 1: Atualizar o objeto Básico do array `plans[]` local (linhas ~254-260)**

Mesmos valores da Task 4 Step 1 (`price`, `monthly`, `annualMonthly`, `annualTotal`) — este array NÃO tem `priceId` (a Landing linka pra `/billing`, não faz checkout direto).

- [x] **Step 2: Mesma troca no objeto Starter (linhas ~287-292)**

- [x] **Step 3: Mesma troca no objeto Pro (linhas ~323-328)**

- [x] **Step 4: NÃO alterar o selo "-10%" (linha ~1151)** — mesmo motivo da Task 4 Step 7.

- [x] **Step 5: NÃO alterar os R$55/125/240 de leadTopups reexibidos na Landing (linhas ~1315-1321) nesta task** — eles são só texto solto; corrigir junto quando a Task 4 (fonte real dos topups) já tiver os valores novos. Ação: copiar os valores novos (R$65/145/240... **atenção: R$290**, não 240) pra cá também, já que são a mesma informação reexibida.

Trocar `R$ 55`/`R$ 125`/`R$ 240` (linhas 1315/1319/1320/1321) por `R$ 65`/`R$ 145`/`R$ 290`.

- [x] **Step 6: Build limpo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```

- [x] **Step 7: Commit**

```bash
git add src/features/landing/Landing.tsx
git commit -m "feat(landing): atualiza precos de planos e topups na landing page publica"
```

---

### Task 6: Atualizar e-mails transacionais (`PLAN_PRICES`)

**Files:**
- Modify: `supabase/functions/_shared/transactional-templates.ts` (linha ~24)

- [x] **Step 1: Atualizar `PLAN_PRICES`**

```ts
const PLAN_PRICES: Record<string, string> = {
  basico: 'R$ 87,00',
  inicial: 'R$ 187,00',
  pro: 'R$ 547,00',
  business: 'sob consulta',
}
```

`PLAN_LEADS`/`PLAN_FLOW_LIMITS`/`PLAN_WHATSAPP_LIMITS`/`PLAN_WHATSAPP_CAMPAIGNS`/`PLAN_STORAGE_CAP` (linhas 31-72) **não mudam** — cotas continuam as mesmas.

- [x] **Step 2: `deno check` comparando baseline neste arquivo**

Baseline 0, depois 0 — igual.

- [x] **Step 3: Commit**

```bash
git add supabase/functions/_shared/transactional-templates.ts
git commit -m "feat(billing): atualiza preco nos templates de e-mail transacional"
```

---

### Task 7: Rodar a suíte de testes Deno completa antes do deploy

- [x] **Step 1**

```bash
cd c:\Users\santo\Documents\Github\diz-para
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions
```

Esperado: `419 passed | 0 failed` (mesmo total já visto nesta sessão — nenhum teste novo foi adicionado, só constantes mudaram). Confirmado.

- [x] **Step 2: Push de tudo que já foi commitado (Tasks 2-6)**

```bash
git push origin main
```

---

### Task 8: Deploy do backend (4 Edge Functions) + verificação da Josiane antes e depois

**Files:** nenhum arquivo novo — deploy do que já foi commitado nas Tasks 2, 3 e 6.

- [ ] **Step 1: Parar aqui — pedir confirmação explícita do usuário antes de fazer deploy real do backend**

- [ ] **Step 2: ANTES de qualquer deploy, confirmar ao vivo (GET, só leitura) o Price ID atual da assinatura da Josiane**

```python
import urllib.request, json
SECRET_KEY = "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"
req = urllib.request.Request(
    "https://api.stripe.com/v1/subscriptions/sub_1UC0NqDEIM6JilOtdabVsiiZ",
    headers={"Authorization": f"Bearer {SECRET_KEY}"},
)
with urllib.request.urlopen(req) as resp:
    sub = json.loads(resp.read())
print("price atual:", sub['items']['data'][0]['price']['id'], "| status:", sub['status'])
```

Esperado: `price_1Tl9ZrDEIM6JilOtK8jbYxBG` (R$147, Starter) — este é o baseline "antes".

- [ ] **Step 3: Deploy de `stripe-prices.ts`, `change-plan/index.ts`, `stripe-webhook/index.ts`, `create-checkout-session/index.ts` e `transactional-templates.ts` via SSH**

Script Python (paramiko), mesmo padrão já usado nesta sessão: transferir cada arquivo pro volume `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/<pasta>/<arquivo>.ts`, backup `.bak_<timestamp>` antes de sobrescrever cada um. **Atenção**: `_shared/stripe-prices.ts` e `_shared/transactional-templates.ts` são compartilhados — confirmar via SSH ANTES de transferir se o volume remoto tem uma pasta `_shared/` única (referenciada por todas as functions via import relativo) ou se cada function tem sua própria cópia; adaptar o(s) caminho(s) de destino conforme o que for encontrado.

Depois de transferir todos: `docker restart dizpara_supabase-functions-1` (um único restart cobre todas as functions, já que rodam no mesmo container).

- [ ] **Step 4: Boot-health-check nas 4 functions tocadas**

```bash
curl -s -o /dev/null -w '%{http_code}' http://<IP_DO_CONTAINER>:9000/change-plan --max-time 10
curl -s -o /dev/null -w '%{http_code}' http://<IP_DO_CONTAINER>:9000/create-checkout-session --max-time 10
curl -s -o /dev/null -w '%{http_code}' http://<IP_DO_CONTAINER>:9000/stripe-webhook --max-time 10
```

Esperado: `401`/`400`/`405` — nunca `500`.

- [ ] **Step 5: DEPOIS do deploy, repetir o Step 2 (GET da assinatura da Josiane) — confirmar que NADA mudou**

Esperado: mesmo `price_1Tl9ZrDEIM6JilOtK8jbYxBG`, mesmo `status`. Se o Price ID mudou sozinho, é um incidente grave — parar tudo e investigar antes de continuar (não deveria ser possível dado o mecanismo confirmado na spec, mas é o ponto mais crítico do plano pra checar de verdade, não assumir).

- [ ] **Step 6: Teste funcional real — checkout novo (org de teste, NUNCA org de cliente real)**

Na org de teste `dizpara-admin` (`1ebf2337-4e4e-4180-839b-3da2a7218f77`), criar uma sessão de checkout de teste pro plano Starter (via a função `create-checkout-session` com o `priceId` novo do Starter) e confirmar que a sessão Stripe criada tem `amount_total=18700` (R$187). **Não é necessário completar o pagamento de verdade** — só confirmar que a sessão é criada com o valor certo (`GET /v1/checkout/sessions/<id>` depois de criar).

- [ ] **Step 7: Teste funcional — `change-plan` aceita o Price ID novo**

Na org de teste, chamar `change-plan` trocando pro `priceId` novo de outro plano (ex. Pro) e confirmar que NÃO retorna 400 "priceId inválido" (não precisa necessariamente completar a troca real se isso cobrar a org de teste de verdade — avaliar no momento se a org de teste tem um método de pagamento de teste associado; se não, validar só que o erro 400 de "priceId inválido" não ocorre mais, o que já prova que o mapa foi atualizado corretamente).

---

### Task 9: Deploy do frontend + verificação visual e funcional completa

**Files:** nenhum arquivo novo.

- [ ] **Step 1: Parar aqui — pedir confirmação explícita do usuário antes de fazer deploy real do frontend**

- [ ] **Step 2: Confirmar que tudo já foi commitado E pushado**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git status --short
git log --oneline -8
```

Esperado: working tree limpo, commits das Tasks 4-6 visíveis.

- [ ] **Step 3: Disparar o deploy (só após confirmação)**

```bash
curl -s -X POST "<URL_DO_WEBHOOK_EASYPANEL>"
```

(URL em `Acessos/Easypanel.md`)

- [ ] **Step 4: Verificar por CONTEÚDO de chunk**

Achar o chunk `Billing-<hash>.js` e o chunk da Landing dentro do bundle principal novo, confirmar as strings literais `"R$87"`, `"R$187"`, `"R$547"` presentes em ambos (nunca só o hash do bundle).

- [ ] **Step 5: Verificação visual final — Landing pública (sem login)**

Abrir `https://dizpara.com/` (ou a rota da landing), confirmar visualmente que os 3 cards mostram R$87/R$187/R$547 (mensal) e os valores anuais corretos ao alternar o toggle.

- [ ] **Step 6: Verificação visual — tela de Planos & Faturamento, logado como admin**

Confirmar: os 3 cards com preço novo, o banner "Plano atual" (se a org de teste estiver num desses planos) mostrando o valor novo, e simular a abertura do modal de cancelamento (sem confirmar o cancelamento) pra visualizar o reembolso estimado calculado com o preço novo.

- [ ] **Step 7: Verificação final — assinatura da Josiane, mais uma vez**

Repetir o GET da Task 8 Step 2 uma última vez, depois de todo o deploy concluído. Esperado: continua exatamente igual (`price_1Tl9ZrDEIM6JilOtK8jbYxBG`, R$147).

- [ ] **Step 8: Atualizar a spec com o resultado real da execução (Price IDs novos, confirmação final da Josiane) e commitar**

```bash
git add docs/superpowers/plans/2026-09-06-repaginacao-precos.md docs/superpowers/specs/2026-09-06-repaginacao-precos-design.md
git commit -m "docs: marca repaginacao de precos concluida e verificada ao vivo"
git push origin main
```
