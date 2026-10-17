# Distribuição de leads por cidade na busca — design

## Intenção e o porquê

Hoje, quando o usuário busca leads em mais de uma cidade (seja escolhendo
manualmente no autocomplete, seja via o modo "Escolher raio", que adiciona
cidades vizinhas automaticamente), a cota de leads pedida é sempre
**dividida igualmente** entre as cidades (`collect-leads/index.ts:1118-1122`,
`slotForEntry = Math.ceil(remaining / entriesLeft)`, recalculado a cada
chamada ao Google). Se uma cidade render menos resultados do que a fatia
dela, o que sobra flui automaticamente pra próxima — mas não existe
nenhuma forma de o usuário **escolher** essa divisão de propósito.

Motivação do dono (confirmada via brainstorming): principalmente garantir
que uma cidade menor não fique com zero lead só porque uma cidade maior
"engole" a cota — mas o controle também deve servir pra priorizar uma
cidade de propósito quando ele souber que ela tem mais potencial.

## Goals

- Controle de distribuição por cidade (slider) na tela "Buscar leads",
  mostrando o número de leads resultante por cidade (não só %).
- Vale tanto pra cidades escolhidas manualmente quanto pras que entram
  automaticamente pelo modo "Escolher raio" — mesma régua, mesma UI.
- Redistribuição automática do que sobra continua existindo (igual hoje),
  só que agora parte da proporção escolhida pelo usuário em vez de sempre
  igual.
- Zero regressão no caminho sem pesos: 1 cidade, ou busca em texto livre,
  continuam idênticos ao comportamento atual.

## Non-goals

- Pesos diferentes por NICHO (ex.: cidade A prioritária pro nicho
  "Dentista", cidade B pro nicho "Academia") — o % é sempre do total
  geral; dentro da fatia de cada cidade, os nichos continuam divididos
  igualmente entre si, sem mudança nenhuma aí.
- Persistir/lembrar a distribuição escolhida entre buscas diferentes — a
  distribuição é só do estado da busca atual, não é salva em lugar nenhum.
- Qualquer mudança na arquitetura de chamadas ao Google Places (continua
  1 chamada por combinação nicho×cidade, teto de 30 chamadas por busca,
  paginação de até 3 páginas/60 resultados por combinação — ver seção
  "Limites do Google" abaixo, que não muda).
- Texto livre (cidade digitada sem selecionar sugestão do autocomplete)
  não ganha slider — ver "Cidades estruturadas vs. texto livre" abaixo.

## Anti-goals (o que tornaria isso um fracasso mesmo funcionando)

- UI inutilizável com muitas cidades (até 10, quando o raio traz várias)
  — não pode virar uma parede de sliders confusa.
- Resetar os ajustes do usuário sem ele perceber por quê — se o conjunto
  de cidades mudar (raio), o reset pra igual precisa ser visualmente
  óbvio, não uma mudança silenciosa de números.
- Pesos que não somam exatamente o total pedido por causa de arredondamento
  (ex.: pedir 50 leads e o sistema tentar só 49 ou 51 por erro de cálculo).

## Contexto técnico — o que já existe

### Frontend (`src/features/leads/components/LeadSearchModal.tsx`)

- `selectedCities: Municipio[]` — cidades escolhidas manualmente (via
  `CityAutocomplete`, `src/shared/ui/city-autocomplete.tsx`).
- `radiusMode: boolean`, `radiusKm: number` (padrão 25), `nearbyCities:
  NearbyCity[]` — cidades dentro do raio escolhido, calculadas por
  `findCitiesWithinRadius` (`src/shared/lib/nearbyCities.ts`), exibidas
  no componente `RadiusMap` (`src/shared/ui/radius-map.tsx`, mapa
  Leaflet + slider de km com `<input type="range">`).
- Um `useEffect` sincroniza o campo `location` do formulário:
  ```
  effectiveCities = radiusMode
    ? capEffectiveCities(selectedCities, nearbyCities, MAX_EFFECTIVE_CITIES) // cap = 10
    : selectedCities
  setValue('location', buildLocationFieldValue(effectiveCities, cityFreeText))
  ```
- `buildLocationFieldValue` (`src/shared/lib/locationFieldValue.ts`) junta
  `"${nome} - ${uf}"` de cada cidade estruturada, NESSA ORDEM, seguido do
  texto livre, tudo separado por vírgula, numa string só.
- No submit, essa string vai em `body.location` pro `collect-leads`.

### Backend (`supabase/functions/collect-leads/index.ts`)

- `cities = parseCommaList(body.location, 10)` — repartição ingênua por
  vírgula (não distingue cidade estruturada de texto livre — ambos viram
  strings soltas na mesma lista).
- `multiCity = cities.length > 1`.
- Monta `initialEntries` = produto cartesiano nicho × cidade (até 10×10,
  mas `apiCap = Math.min(..., 30)` limita a NO MÁXIMO 30 chamadas reais
  ao Google por busca).
- Loop sobre as entradas: `slotForEntry = Math.ceil(remaining /
  entriesLeft)` — recalculado a cada iteração, sempre igual entre o que
  resta, SEM nenhuma entrada de peso do usuário hoje.

### Limites do Google Places API (New) — não mudam com esta feature

- Cada chamada `searchText` é baseada em UM texto só (não existe
  parâmetro pra combinar cidades ou "raio" numa chamada — por isso a
  arquitetura já é 1 chamada por combinação nicho×cidade).
- Cada chamada devolve no máximo 20 resultados por página, com paginação
  de até 3 páginas (`collect-leads/index.ts:214`, `for (let page = 0;
  page < 3; page++)`) → 60 resultados no TOTAL por combinação, teto fixo
  do Google.
- Teto de 30 chamadas por busca do usuário (`apiCap`) já existe e
  continua valendo igual.

## O desenho

### Modelo de dados — pesos por cidade

Novo estado no `LeadSearchModal.tsx`:

```ts
cityWeights: Record<string /* codigoIbge */, number> // 0-100, soma = 100
```

- Populado/resetado automaticamente pra divisão igual sempre que o
  CONJUNTO de `effectiveCities` mudar (comparar por uma chave estável,
  ex.: lista ordenada de `codigoIbge` unida por vírgula, guardada num
  `ref`; se mudou desde o último render, reseta).
- Isso cobre tanto adicionar/remover cidade manualmente quanto o raio
  trazendo/perdendo vizinhas ao mexer no slider de km.

### Cidades estruturadas vs. texto livre

O controle de peso só existe pras cidades STRUCTURADAS (`Municipio`,
vêm do autocomplete ou do raio — têm `codigoIbge`). Texto livre digitado
sem selecionar sugestão não ganha slider (não tem como calcular % de algo
sem identidade clara). Regra pro backend: pesos explícitos cobrem as
primeiras N posições da lista de cidades (N = tamanho do array de pesos,
que `buildLocationFieldValue` sempre coloca ANTES do texto livre); o que
sobrar do total (se algo sobrar) se divide igualmente entre as entradas
de texto livre, do jeito que já funciona hoje. Sem pesos explícitos
(busca de 1 cidade só, ou só texto livre), comportamento idêntico ao
atual — zero mudança.

### UI — slider por cidade

Nova seção no modal, abaixo do campo de cidade/mapa de raio, visível só
quando `effectiveCities.length > 1`:

- Uma linha por cidade: nome — UF, um `<input type="range">` (mesmo
  padrão já usado no slider de raio do `RadiusMap`, pra manter
  consistência visual), e um número ao lado mostrando o resultado em
  LEADS (não só %) — ex. "Vitória da Conquista — BA — 35 leads (70%)",
  recalculado ao vivo contra o valor atual de "Buscar até" (5/15/50/…).
- Mexer num slider redistribui proporcionalmente os outros pra manter a
  soma em 100% (algoritmo de "constrained sliders" — a implementação
  exata fica pro builder, como função pura testável, ex.
  `rebalanceWeights(pesosAtuais, cidadeMexida, novoValor)`).
- Um link/botão "Redefinir para igual" pra voltar rápido sem arrastar
  cidade por cidade.
- Com muitas cidades (o raio pode trazer até 10), a lista fica dentro da
  área já rolável do modal — sem mecanismo especial de colapso por
  enquanto; confirmar visualmente em QA se isso basta (CLAUDE.md: visual
  real no browser antes de considerar pronto, não só teste automatizado).

### Payload — frontend → backend

Novo campo no corpo da requisição pro `collect-leads`, só quando
`effectiveCities.length > 1`:

```ts
cityWeights?: number[] // mesma ordem das cidades estruturadas no início de `location`
```

### Backend — alocação ponderada

- Validação na borda (nunca confiar no peso vindo do cliente): se
  `cityWeights` ausente, tamanho não bate com o esperado, algum valor
  negativo, ou a soma foge muito de 100 (tolerância de arredondamento) →
  cai no comportamento ATUAL (divisão igual), silenciosamente, sem
  quebrar a busca.
- Converter pesos (%) em alvo de leads por cidade usando arredondamento
  com "método do maior resto" (largest remainder method) — garante que a
  soma dos alvos bate EXATAMENTE com `maxResults`, mesmo com
  arredondamento de %.
- **Decisão do dono (achado da revisão do builder-check):** o método do
  maior resto puro pode ZERAR uma cidade com peso baixo mas > 0 (ex.: 3
  cidades 5%/5%/90% com `maxResults=10` → 0,5/0,5/9 → só uma das duas de
  5% ganha o resto, a outra fica em 0) — contradiz o motivo principal da
  feature (garantir mínimo). Por isso o cálculo precisa de um passo
  prévio: **toda cidade com peso > 0 reserva 1 lead de alvo antes da
  distribuição do resto**, DESDE QUE `maxResults` seja pelo menos igual
  ao número de cidades com peso > 0 (se não for — ex. 5 cidades
  ponderadas e `maxResults=3` — não dá pra garantir 1 pra cada; nesse
  caso cai pro método do maior resto puro sem a reserva, já que a
  garantia é fisicamente impossível). Depois da reserva, o restante de
  `maxResults` (descontado 1 por cidade já reservada) é distribuído
  proporcionalmente aos pesos entre TODAS as cidades (inclusive as que já
  reservaram), de novo com maior resto pra fechar a soma exata. O
  frontend precisa implementar a MESMA regra na pré-visualização ao vivo
  dos sliders (mesma função pura, ou pelo menos a mesma lógica), senão o
  número mostrado na tela diverge do que a busca de verdade vai alocar.
- Alimentar esses alvos como ponto de partida do loop existente de
  `slotForEntry` (em vez do "sempre igual" assumido hoje) — preservando
  a lógica JÁ EXISTENTE de "o que sobra flui pra próxima entrada" sem
  reescrevê-la, só mudando de onde vem o valor inicial. Mecânica exata
  (como isso se combina com múltiplos nichos por cidade) fica pro builder
  decidir ao ler o loop de perto — a intenção é clara, a implementação
  não deve EXIGIR reescrever a lógica de overflow que já funciona.

## Constraints

- Nenhuma migration, nenhuma tabela nova — pesos não são persistidos em
  lugar nenhum, vivem só no estado do formulário e no payload da
  requisição.
- Nenhuma Edge Function nova — mudança confinada a
  `supabase/functions/collect-leads/index.ts` (lógica de alocação) e ao
  frontend (`LeadSearchModal.tsx` + um componente novo de slider de
  distribuição + função pura de rebalanceamento).
- TDD obrigatório em toda lógica nova (função de rebalanceamento no
  frontend, alocação ponderada no backend), seguindo o padrão já usado
  nesta sessão: Vitest + `react-dom/client`/`act` pro componente, Deno
  test pro backend.
- QA ao vivo em produção depois do deploy, com busca real pequena
  (poucos leads) confirmando que a proporção pedida bate com o que
  chegou — respeitando a cota do usuário (sem gastar mais do que o
  necessário pra validar).

## O que fica pro builder decidir

- Algoritmo exato de rebalanceamento proporcional ao arrastar um slider.
- Mecânica exata de como os alvos por cidade se combinam com múltiplos
  nichos dentro do loop existente do `collect-leads`.
- Componente/layout exato da UI (reusar classes/padrões já usados no
  modal — `CityAutocomplete`, `RadiusMap` — pra manter consistência).
- Nome exato dos campos/funções novos, desde que sigam a convenção do
  projeto.
