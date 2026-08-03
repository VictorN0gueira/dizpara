# Redesenho do PlanChangeNotification — Design

## Contexto

`src/components/PlanChangeNotification.tsx` mostra uma notificação quando o plano da org muda: um modal central pra upgrade (`UpgradeModal`) e um card fixo no canto inferior direito pra downgrade (`DowngradeCard`). O usuário reportou (screenshot) que o card de downgrade está "muito feio... escuro e horrível".

**Causa raiz identificada:** o componente força um tema escuro fixo via inline styles em HSL/hex cru (`background: 'hsl(240,87%,9%)'`, etc.), **independente do tema claro/escuro real do app**. O resto do app usa classes `dark:` do Tailwind (ver `CampaignCreateModal.tsx`) e se adapta ao tema do usuário — este componente nunca seguiu esse padrão, resultando num card escuro destoando de um app em tema claro.

**Segundo problema identificado durante o brainstorming:** as listas de recursos ganhos/perdidos (`UPGRADE_FEATURES`/`DOWNGRADE_LOST`) são arrays estáticos por plano de ORIGEM/DESTINO isolado — não comparam de verdade o par (from, to). Downgrade de Business→Básico mostra a MESMA lista que Business→Pro, mesmo perdendo muito mais recursos no primeiro caso. O usuário pediu explicitamente pra sempre refletir a diferença real entre os dois planos específicos.

## Decisão de arquitetura: reaproveitar `PLAN_FEATURE_MATRIX`

`src/lib/planFeatures.ts` já é a fonte única de verdade de recursos por plano (25 linhas, usada por `Landing.tsx` e `Billing.tsx` — unificada na Fase 5.4 do plano original justamente para não haver duas cópias divergentes). Cada linha (`PlanFeatureRow`) tem `label` + valor por plano (`string` pra texto/número, `boolean` pra recurso on/off).

Em vez de manter `UPGRADE_FEATURES`/`DOWNGRADE_LOST` como arrays hardcoded, `PlanChangeNotification.tsx` passa a **computar a diferença real** entre `event.from` e `event.to` a cada linha da matriz:

```ts
interface PlanFeatureDiff {
  label: string
  from: PlanFeatureValue
  to: PlanFeatureValue
}

function diffPlanFeatures(from: Plan, to: Plan): PlanFeatureDiff[] {
  return PLAN_FEATURE_MATRIX
    .filter(row => row[from] !== row[to])
    .map(row => ({ label: row.label, from: row[from], to: row[to] }))
}
```

Isso funciona corretamente pra QUALQUER par de planos, incluindo pulando tiers (Business→Básico pula Pro e Starter) — a matriz já tem o valor absoluto de cada plano em cada linha, então a comparação direta (`!==`) captura tudo que mudou sem precisar de lógica cumulativa manual.

**Aplicado nos dois lados** (decisão do usuário): tanto `UpgradeModal` ("o que você ganhou") quanto `DowngradeCard` ("o que mudou") usam a mesma função `diffPlanFeatures(event.from, event.to)`. Não precisa decidir "ganho ou perda" por item — o componente raiz (`PlanChangeNotification`) já determinou a direção uma vez via `isUpgrade` (`PLAN_ORDER[to] > PLAN_ORDER[from]`) antes de escolher qual dos dois sub-componentes renderizar, então TODA linha da diferença dentro de `UpgradeModal` é necessariamente um ganho, e TODA linha dentro de `DowngradeCard` é necessariamente uma perda — a direção do evento já garante isso, sem heurística de comparação numérica por item.

**Removidos do arquivo:** os arrays `UPGRADE_FEATURES` e `DOWNGRADE_LOST` (25-94 linhas do arquivo atual) — substituídos inteiramente pela função de diff acima.

## Renderização de cada item da diferença

Cada `PlanFeatureDiff` é renderizado de um jeito que não exige interpretar se "25 → 1" é bom ou ruim via parsing numérico (frágil com valores como "Ilimitados"/"—"/"1.300"):

- **Ambos os valores são `boolean`:** É um recurso on/off. Só aparece na lista quando muda de fato (`true→false` = perdido, `false→true` = ganho) — o componente já sabe qual é qual pela direção da chamada (upgrade vs downgrade), não precisa decidir por conteúdo.
- **Qualquer um dos valores é `string`:** Mostra o rótulo + "`{from} → {to}`" lado a lado (ex.: "Fluxos PLUS · 25 → 1"). A seta already comunica a direção; não precisa decidir "bom/ruim" por regra numérica.

## Lista longa: mostrar 5-6 + "ver mais"

Business→Básico pode mudar ~16 recursos de uma vez (validado no mockup). Em vez de um card gigante ou uma lista cortada arbitrariamente, o card mostra os primeiros 5 itens da diferença + um link "+N recursos adicionais" que expande a lista completa **dentro do mesmo card**, com `max-height` + scroll interno (220px) pra não estourar a tela. Um segundo clique ("Mostrar menos") recolhe de volta. Mesmo comportamento nos dois componentes (`UpgradeModal` e `DowngradeCard`).

Os 5 primeiros itens seguem a ordem natural da `PLAN_FEATURE_MATRIX` (que já está ordenada por relevância/uso — leads, radar, fluxos, WhatsApp primeiro) — não precisa de lógica de "relevância" adicional.

## Visual: Direção A (Editorial minimal), aprovada pelo usuário

- Fundo branco/superfície clara por padrão, com suporte real a tema escuro via classes `dark:` do Tailwind (não mais inline HSL fixo) — mesmo padrão do resto do app (`bg-white dark:bg-zinc-900`, `border-zinc-200 dark:border-zinc-800`, `text-zinc-900 dark:text-zinc-50`, etc., ajustado durante a implementação pros tokens exatos já usados em `CampaignCreateModal.tsx`).
- Barra de acento no topo: âmbar pro downgrade (mantém a semântica de aviso já usada — `#d97706`→`#f59e0b`), gradiente azul-marca (`#0A0A93`→`#008BFE`→`#09C0E0`) pro upgrade (já existia, mantido).
- Ícone com fundo suave (âmbar claro pro aviso), badges de plano (`PlanChip`) mantidos como estão hoje (já usam cores por plano coerentes com a marca) mas adaptados pra ter contraste correto em fundo claro E escuro.
- Botões primário (gradiente azul-marca) e secundário (borda neutra) mantidos como estão — já funcionam bem, só precisam herdar cores light/dark corretas.
- Card de downgrade continua fixo `bottom-5 right-5`; modal de upgrade continua central com blur de fundo — nenhuma mudança de posicionamento/comportamento de exibição (auto-dismiss em 18s pro upgrade, nunca auto-dispensa pro downgrade).

## Fora de escopo (não tocar nesta mudança)

- `PlanChip` (badge de plano) mantém as mesmas 4 combinações de cor por plano, só ajustado para ter contraste correto em tema claro E escuro — não é redesenhado.
- Lógica de quando o evento de mudança de plano é disparado (`useOrg`/`planChangeEvent`/`dismissPlanChangeEvent`) — não é tocada, só o consumo dos dados de features.
- `PLAN_FEATURE_MATRIX` em si (`src/lib/planFeatures.ts`) — não é modificado, só importado e lido.
