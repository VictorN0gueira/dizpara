# Repactuação dos pacotes extras de leads (top-up) — Design

> Escopo final inclui 2 partes: (1) reajuste dos pacotes de leads extras (o pedido original) e (2) correção de preços mensais desatualizados (R$55/R$125 em vez de R$67/R$147) encontrados de carona numa varredura por "tudo relacionado a esses valores" — espalhados em e-mails de plano e nas páginas de afiliados/parceiros — mais uma menção obsoleta ao plano "Ultra" na Central de Ajuda. Nenhuma das duas partes muda o preço real de nada — só corrige exibição desatualizada ou pacotes que não existem mais pra compra.

## Contexto

Os pacotes de leads extras (comprados avulsamente quando a cota mensal acaba) estavam desalinhados do preço por lead dos planos mensais. O plano Básico entrega 200 leads/mês por R$67 (R$0,335/lead); o Starter, 450 por R$147 (R$0,327/lead); o Pro, 1.300 por R$347 (R$0,267/lead).

Durante a investigação, foi confirmado que a landing page (`src/pages/Landing.tsx`) está anunciando uma geração de pacotes (v2) que a tela de Planos não vende mais — `src/pages/Billing.tsx` só renderiza botão de compra pros 3 pacotes v3 (200/500/1.000 leads por R$55/125/240). **Correção sobre uma suposição inicial**: uma leitura direta de `supabase/functions/create-checkout-session/index.ts` (linhas 14-27) mostrou que os Price IDs v1 e v2 (1k/5k/10k por R$29/119/199 e R$69/249/429) **continuam na allowlist `TOPUP_PRICES`, aceitos pela função de checkout** — não foram removidos como uma exploração anterior havia relatado. Ou seja, não é só "propaganda desatualizada": é uma via viva de comprar leads bem abaixo do preço pretendido, bastaria uma chamada direta à função com esse `priceId` (sem passar pela UI do Billing, que não expõe mais botão pra esses IDs). A tela de Planos dentro do sistema (`src/pages/Billing.tsx`) já vende uma geração mais nova (v3): 200 leads por R$55, 500 por R$125, 1.000 por R$240 — o que já dá R$0,24–0,275/lead, mais barato que todo plano mensal (incluindo o Pro), mas não tão desproporcional quanto o v1/v2 que a landing ainda anuncia e que o checkout ainda aceita.

## Decisão

Não criar novos preços na Stripe. A quantidade de leads que cada Price ID libera é resolvida inteiramente no nosso próprio código (`TOPUP_PRICE_TO_LEADS`, em `supabase/functions/stripe-webhook/index.ts`) — não é um atributo do objeto Price na Stripe. Isso permite recalibrar o preço por lead apenas reduzindo a quantidade de leads entregue por cada Price ID já existente, sem criar nenhum Price ID novo na Stripe. Como achado adicional (item 4), a allowlist `TOPUP_PRICES` de `create-checkout-session` — que é código nosso, não a Stripe — também é enxugada pra parar de aceitar checkout novo com os Price IDs v1/v2 retirados.

Nova tabela (preço inalterado, quantidade reduzida):

| Price ID (Stripe, inalterado) | Preço | Leads hoje | Leads novo | R$/lead |
|---|---|---|---|---|
| `price_1TfMqtDEIM6JilOtOvCzhNP6` | R$55 | 200 | **150** | R$0,367 |
| `price_1TfMqtDEIM6JilOtMRSOWeDc` | R$125 | 500 | **350** | R$0,357 |
| `price_1TfMquDEIM6JilOtk0w9KTD5` | R$240 | 1.000 | **700** | R$0,343 |

Essa tabela garante que nenhum pacote extra fica mais barato por lead do que o plano mais barato (Básico, R$0,335/lead) — hoje o pacote de 1.000 leads (R$0,24/lead) é mais barato que todos os planos, inclusive o Pro. Mantém um desconto de volume leve entre os 3 tamanhos (R$0,367 → R$0,357 → R$0,343), só que numa faixa que nunca compete com a assinatura mensal.

## Arquivos afetados

### 1. `supabase/functions/stripe-webhook/index.ts` — `TOPUP_PRICE_TO_LEADS`

Atualizar só os 3 valores das entradas "v3" (as chaves/Price IDs continuam idênticas):
```ts
// Top-ups v3 (atualmente vendidos, preço inalterado — só a quantidade de leads
// entregue por compra foi reajustada pra não ficar mais barata que os planos.
// Manter em sync com leadTopups em src/pages/Billing.tsx)
'price_1TfMqtDEIM6JilOtOvCzhNP6': 150,   // R$55 / 150 leads (era 200)
'price_1TfMqtDEIM6JilOtMRSOWeDc': 350,   // R$125 / 350 leads (era 500)
'price_1TfMquDEIM6JilOtk0w9KTD5': 700,   // R$240 / 700 leads (era 1.000)
```
As entradas v1/v2 (retrocompat) não são tocadas — servem só pra webhooks históricos, não afetam vendas novas.

### 2. `src/pages/Billing.tsx` — array `leadTopups`

Atualizar o campo `amount` dos 3 itens (200→150, 500→350, 1000→700) e renomear as `key` (`topup_200`→`topup_150`, `topup_500`→`topup_350`, `topup_1k`→`topup_700`) pra refletir o novo valor — a tarefa de implementação deve confirmar via grep que nenhum outro arquivo referencia essas strings de `key` antes de renomear (não devem ser usadas em nada além de identificação local de React/UI, mas precisa confirmar). `price`/`priceCents`/`priceId` continuam idênticos. Adicionar comentário cruzado apontando pra `TOPUP_PRICE_TO_LEADS` no webhook.

### 3. `src/pages/Landing.tsx` — seção "Acabou seus leads no meio do mês?"

Reescrever os 3 chips inline (hoje "1k · R$ 69" / "5k · R$ 249" / "10k · R$ 429", pacote que não existe mais) para refletir os pacotes reais: "150 leads · R$55", "350 leads · R$125", "700 leads · R$240". Reescrever também o texto de apoio (hoje "a partir de R$ 69 por 1.000 leads") já que a nova numeração não é redonda por "milhar" — usar uma frase que não dependa de arredondamento por 1.000 (ex.: "a partir de R$55 por pacote").

### 4. `supabase/functions/create-checkout-session/index.ts` — fechar a via de compra dos pacotes v1/v2 retirados

Achado ao ler o arquivo direto (corrige suposição inicial errada): o `Set` `TOPUP_PRICES` (linhas 14-27) ainda contém os 6 Price IDs de v1 e v2 (1k/5k/10k por R$29/119/199 e R$69/249/429), então `create-checkout-session` ainda aceita e processa checkout pra esses preços antigos — mesmo sem nenhum botão na UI apontando pra eles. Remover as 6 entradas v1/v2 do `Set`, deixando só as 3 v3 (200/500/1.000 por R$55/125/240, cujos valores de leads também mudam pra 150/350/700 no webhook — task 1). Atualizar os comentários das 3 linhas v3 restantes de `// 200 leads R$55` etc. pra `// 150 leads R$55` etc.

**Por que é seguro remover:** `TOPUP_PRICES` só governa a criação de uma *nova* sessão de checkout (linha 80, `mode === 'payment' && ... !TOPUP_PRICES.has(priceId)` rejeita com 400). Não afeta processamento de webhooks de compras já concluídas — isso é `TOPUP_PRICE_TO_LEADS` em `stripe-webhook/index.ts`, que **mantém** as entradas v1/v2 intactas por retrocompatibilidade histórica (task 1 já cobre isso). Ou seja: quem já comprou sob o preço antigo continua tendo o webhook resolvido corretamente; ninguém mais consegue *iniciar* uma compra nova com esse preço.

### 5. `supabase/functions/_shared/transactional-templates.ts` — `PLAN_PRICES` (bug pré-existente, não relacionado a top-up)

Achado durante a varredura, sem relação com os pacotes extras: a tabela `PLAN_PRICES` (usada nos e-mails de troca de plano/renovação) está com o preço mensal desatualizado — `basico: 'R$ 55,00'` e `inicial: 'R$ 125,00'`, quando o preço real e vigente (igual ao que `Billing.tsx`/`Landing.tsx` mostram) é `R$ 67,00` e `R$ 147,00`. `pro: 'R$ 347,00'` já está correto. Corrigir os 2 valores nesta mesma leva, já que o usuário aprovou. Atualizar também o comentário da linha 23 (hoje diz "planos 2026 v4", desatualizado) pra refletir que está em sync com o preço vigente.

### 6. `src/pages/legal/Afiliados.tsx` — tabela "Comissões por plano" (mesmo bug do item 5)

Linhas 80-81: `{ plan: 'Básico', price: 'R$55/mês', pct: '20%', earn: 'R$11,00/mês' }` e `{ plan: 'Starter', price: 'R$125/mês', pct: '25%', earn: 'R$31,25/mês' }` — mesmo preço mensal desatualizado do item 5, com a comissão (`earn`) calculada em cima do valor errado. Corrigir pra `price: 'R$67/mês'` com `earn` recalculado (20% de 67 = R$13,40/mês) e `price: 'R$147/mês'` com `earn` recalculado (25% de 147 = R$36,75/mês). A linha do Pro (R$347, 30%, R$104,10) já está correta, não mexer.

### 7. `src/pages/legal/Parceiros.tsx` — tabela "Comissões" (mesmo bug do item 5, sem valor de `earn` pré-calculado)

Linhas 82-83: `{ plan: 'Básico (R$55/mês)', commission: '20% recorrente' }` e `{ plan: 'Starter (R$125/mês)', commission: '25% recorrente' }` — corrigir pra `'Básico (R$67/mês)'` e `'Starter (R$147/mês)'`. A linha do Pro (R$347) já está correta.

### 8. `src/pages/legal/Ajuda.tsx` — menção a plano "Ultra" inexistente (achado à parte, não é preço)

Linha 920: `"O número de instâncias simultâneas varia por plano: Starter (1 instância), Pro (2 instâncias), Ultra (3 instâncias)."` — o plano "Ultra" não existe mais (a nomenclatura atual é Básico/Starter/Pro/Business, confirmada na própria tabela comparativa mais acima nesta mesma página, linha 176: `['Instâncias WhatsApp', '—', '1', '3', '5+']`) e o número do Pro está errado (diz 2, o real é 3). Corrigir a frase pra `"Starter (1 instância), Pro (3 instâncias), Business (5+ instâncias)."`, consistente com `PLAN_WHATSAPP_LIMITS` em `supabase/functions/_shared/transactional-templates.ts` e com a tabela da própria página.

## Fora de escopo

- Nenhuma mudança nos objetos Price/produto na própria Stripe (nenhum Price ID novo criado, nenhum valor cobrado alterado). A allowlist `TOPUP_PRICES` (código nosso, não a Stripe) É alterada — ver item 4.
- Nenhuma migration — `add_extra_leads` já recebe a quantidade dinamicamente, sem hardcode.
- O e-mail de confirmação de compra do pacote extra (`topupPurchaseTemplate`, dentro de `transactional-templates.ts`) já recebe o valor calculado pelo webhook como parâmetro — vai refletir o novo número automaticamente, sem edição. Só a tabela `PLAN_PRICES` (item 5) é editada nesse arquivo.
- Entradas v1/v2 de `TOPUP_PRICE_TO_LEADS` (retrocompat histórico).
- Mudar o preço ou a cota real dos planos mensais em si (o que a Stripe cobra, quantos leads cada plano libera) — os itens 5-7 só corrigem **texto/exibição** que ficou dessincronizada do preço já vigente (R$67/R$147), não mudam o preço de ninguém.
- Qualquer outra menção a "Ultra" ou nomenclatura de plano fora da já encontrada em `Ajuda.tsx` (item 8) — confirmado por busca que é a única ocorrência no repositório.

## Risco / atenção

- **Consistência manual entre 2 runtimes:** o valor exibido em `Billing.tsx` (Vite/React) e o valor realmente creditado por `stripe-webhook/index.ts` (Deno Edge Function) vivem em arquivos e ambientes de build separados — não há uma fonte única compartilhada. Divergência entre os dois faria o app prometer uma quantidade e a Stripe/webhook creditar outra. Mitigado com comentário cruzado nos dois arquivos apontando um pro outro.
- **Não afeta compras já concluídas:** a mudança só se aplica a compras novas processadas pelo webhook a partir do deploy — `extra_leads` de organizações que já compraram sob a quantidade antiga não é alterado retroativamente (correto — já pagaram e já receberam sob o preço vigente na hora da compra).

## Verificação

- Estática: `npx tsc -p tsconfig.app.json --noEmit`, `npm run build`, `deno check --no-lock` no `stripe-webhook` e no `create-checkout-session` (comparar contra baseline de erros pré-existentes, se houver).
- Visual: `Billing.tsx` exibe 150/350/700 nos 3 cards de pacote; `Landing.tsx` exibe os mesmos 3 números, consistente com Billing; `Afiliados.tsx` e `Parceiros.tsx` exibem R$67/R$147 (Básico/Starter) nas tabelas de comissão, com `earn` recalculado onde existir; `Ajuda.tsx` não menciona mais "Ultra" e mostra Pro com 3 instâncias.
- Rastreamento de código (não é possível testar uma compra Stripe real ponta a ponta neste ambiente): confirmar que `create-checkout-session` continua aceitando os mesmos 3 Price IDs sem alteração; confirmar que `TOPUP_PRICE_TO_LEADS[priceId]` retorna o novo valor pros 3 IDs v3; confirmar que a chamada a `add_extra_leads(org_id, novo_valor, session_id)` no webhook usa o valor atualizado.
- Deploy: `stripe-webhook` e `create-checkout-session` via SSH manual (SFTP + restart do container `functions`, self-hosted); frontend via git push + "Implantar" no `dizpara-front` no Easypanel. Nenhuma migration.
