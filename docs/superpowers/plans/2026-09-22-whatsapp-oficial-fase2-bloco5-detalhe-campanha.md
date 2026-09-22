# Fase 2 do WhatsApp Oficial — Bloco 5: Tela de Detalhe da Campanha Oficial — Plano de Implementação

> **Para quem for executar:** USE o skill `superpowers:subagent-driven-development`. Passos usam `- [ ]` para rastreamento.

> **STATUS: CONCLUÍDO em 2026-09-22.** As 5 tasks entregues, revisadas e deployadas. Detalhe da campanha ganhou badge "API Meta", bloco de template vinculado (nome/categoria/idioma/corpo/status), custo real EXATO por `campaign_id` (com fallback pra aproximação antiga só quando não há dado exato), e os 3 banners de pausa faltando (`quality_degraded` + achados `org_suspended`/`wa_disconnected`).
>
> **1 achado HIGH real corrigido em revisão, antes do deploy** (tela sensível — cobrança/billing): o painel de custo mostrava o rótulo "(aproximado)" e o rodapé "campanha anterior ao rastreamento exato" mesmo quando a causa real era só "ainda não há nenhum evento de custo registrado" (situação genuína hoje — zero linhas em `whatsapp_official_usage_log` em toda a produção) — corrigido distinguindo os 2 estados (`hasAnyData`), evitando uma afirmação factualmente falsa numa tela de custo. 2 achados MEDIUM também corrigidos na mesma leva: "Previsto" ficava escondido em campanhas Meta que ainda não começaram a enviar; "custo por resposta" não respeitava o mesmo limite de 3000 destinatários que métricas irmãs (`openRate`/`clickRate`) já respeitavam.
>
> **Limitação honesta de verificação, registrada sem inflar**: como não existe NENHUMA linha em `whatsapp_official_usage_log` em produção hoje, o caminho de custo EXATO (`campaign_id` com breakdown real por categoria/billable) nunca foi observado renderizando com dado real — só o caminho "zero dado" (painel mostrando estado neutro) e o caminho de fallback aproximado foram confirmados ao vivo. Fica como verificação pendente pra quando a primeira campanha real gerar um evento de custo. Os banners de pausa novos (`quality_degraded`/`wa_disconnected`/`org_suspended`) foram confirmados visualmente via interceptação de rede no Playwright (mock client-side da resposta da API, sem tocar o banco de produção), não via dado real de produção — nenhuma campanha real está pausada por esses motivos hoje.
>
> Deploy do frontend confirmado por container novo + 4 strings literais reais no chunk (`CampaignDetail-*.js` contém "API Meta", "Custo do canal oficial", "Nenhum evento de custo" e o texto do banner de qualidade). Nenhum backend foi tocado neste bloco. Detalhe completo em `docs/superpowers/plans/2026-09-22-whatsapp-oficial-fase2-bloco5-detalhe-campanha.md`.

**Goal:** `src/features/campaigns/CampaignDetail.tsx` ganha, para campanhas usando canal Meta: badge de provider no header, bloco de template vinculado, custo real EXATO (usando `whatsapp_official_usage_log.campaign_id`, que já existe desde o Bloco 2 mas nunca foi usado aqui), e banner de `pause_reason='quality_degraded'` (mais 2 valores igualmente ausentes achados na pesquisa: `org_suspended`/`wa_disconnected`).

**Arquitetura:** A query de custo atual é uma APROXIMAÇÃO por instância+período (o comentário que a justifica está desatualizado — a premissa "a tabela não tem campaign_id" deixou de ser verdade desde a migration 525). Este bloco troca pra uma query EXATA por `campaign_id`, com fallback pra aproximação antiga só quando não há linha exata (campanhas anteriores ao Bloco 2, cujo `usage_log` nunca foi correlacionado por campanha). 2 tipos TS estavam desatualizados em relação ao banco — corrigidos na Task 1.

**Tech Stack:** React 18, TypeScript, TanStack Query, Supabase JS.

**Contexto que o implementador PRECISA saber (confirmado por leitura de código real nesta sessão, via agente de exploração dedicado):**

- `CampaignDetail.tsx` tem 2423 linhas, export default `CampaignDetailPage`. Todos os números de linha abaixo foram confirmados nesta sessão — releia a região exata antes de editar.
- **Header** (`:1053-1077`, badge em `:1064`): hoje só mostra `<Badge variant="outline">{isSequence ? 'Sequência' : isEmail ? 'Email' : 'WhatsApp'}</Badge>` — nenhuma checagem de `provider` de instância existe perto do header. `isEmail`/`isSequence` (`:635-636`) derivam de `campaign.channel`/`campaign.campaign_type`.
- **Query de custo atual** (`:807-868`, JSX `:1311-1327`): filtra `whatsapp_official_usage_log` por `instance_id` (resolvido via união de `campaign.whatsapp_instance_id` + `instanceConfigs` + `recipients[].whatsapp_instance_id`) e uma janela de datas (`started_at`→`completed_at`/agora), somando só `cost_usd` bruto — SEM breakdown por categoria/billable. O comentário de cabeçalho (`:807-816`) explica a aproximação citando "a tabela não tem campaign_id" — **isso está desatualizado**: a coluna existe desde a migration 525 (mesma que criou `campaigns.whatsapp_template_id`).
- **`DbWhatsAppOfficialUsageLog`** (`database.ts:748-758`) **está com 2 campos faltando**: `campaign_id` (migration 525) e `wamid` (migration 522) — ambos existem de verdade no banco, mas não no tipo TS. Precisa corrigir ANTES de conseguir tipar corretamente um `.select('campaign_id', ...)`.
- **Banners de pausa** (`:1192-1248`): só 4 dos 8 valores possíveis de `pause_reason` têm banner (`daily_limit`, `rate_limit`, `error`, `no_engagement`). Faltam banners pra `org_suspended`, `wa_disconnected` E `quality_degraded` (`user` não precisa — é pausa manual). O tipo `DbCampaign.pause_reason` (`database.ts:364`) só lista 5 valores (`'user' | 'daily_limit' | 'rate_limit' | 'error' | 'no_engagement' | null`) — **faltam 3**: `org_suspended` (migration 371), `wa_disconnected` (migration 487), `quality_degraded` (migration 522). A CHECK constraint viva do banco (confirmada por texto de migration, a mais recente é a 522) deveria ter os 8 valores — **confirme ao vivo via SSH antes de assumir isso** (`SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'campaigns_pause_reason_check'`), CLAUDE.md deste projeto documenta histórico real de CHECK constraint reescrita perdendo valores.
- `Campaigns.tsx:241-246` (`pauseBadgeFor`, lista de campanhas) já tem um fallback genérico "Pausada" pros 3 valores que faltam — não quebra, mas mostra rótulo genérico em vez de específico.
- `extractTemplateBodyText` (extrai o texto do componente BODY de `whatsapp_templates.components`) existe só como função LOCAL não-exportada em `CampaignCreateModal.tsx:242-253` (Bloco 4 anterior) — copie/reimplemente local em `CampaignDetail.tsx`, não vale a pena extrair pra um lib compartilhado só por isso (a função tem 5 linhas).
- `resolvePrice(category, prices)` já é exportada de `src/shared/lib/whatsappConversationPrice.ts` (Bloco 4 anterior) — reuse pra calcular custo "previsto".
- `WhatsAppOfficialCostPanel.tsx` (`src/features/admin/components/`, 326 linhas) já tem o padrão de agregação client-side por categoria (`Map<categoria, {...}>`, `:188-197`) e uma tabela HTML de exibição (`:272-293`) — é a melhor referência de estilo pro breakdown de custo desta task, adapte em vez de inventar do zero.
- `STATUS_CONFIG`/`CATEGORY_CONFIG` de `WhatsAppTemplates.tsx:33-49` (cores por status/categoria de template) são locais, não exportados — reimplemente local ou copie as cores, não vale a pena extrair só por isso.
- Rota do estúdio de templates: `/connections/templates` (confirmado em `App.tsx:300`).
- `campaign_steps.whatsapp_template_id` também existe (migration 525) mas o wizard (Bloco 4) só implementou o seletor pra campanha SIMPLES, não por-step de sequência — uma sequência Meta pode ter `campaign.whatsapp_template_id === null` mesmo usando templates de verdade nos passos. **Decisão de escopo pra esta task**: o bloco de template só cobre campanha SIMPLES (`campaign.whatsapp_template_id`), mesma limitação já aceita no Bloco 4 — documentar isso no código.
- `recipients` (`:166-183`) já é limitado a 3000 registros (comentário `:169-170`) — usar pra calcular "custo por resposta" (`replied_at !== null`), aceitando a mesma limitação de campanhas muito grandes já documentada.

---

### Task 1: Corrigir os 2 tipos TS desatualizados

**Files:**
- Modify: `src/shared/types/database.ts`

- [x] **Step 1: Confirmar ao vivo o estado real da CHECK constraint** via SSH/psql (dry-run não é necessário — é só leitura):

```sql
SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'campaigns_pause_reason_check';
```

Confirme que a lista viva bate com o esperado pela migration 522 (`user, daily_limit, rate_limit, error, no_engagement, org_suspended, wa_disconnected, quality_degraded`, 8 valores). Se divergir, documente o valor real encontrado e ajuste os steps seguintes de acordo — não assuma o texto da migration sem essa confirmação (CLAUDE.md documenta histórico real de divergência).

- [x] **Step 2: Corrigir `DbCampaign.pause_reason`** (`database.ts:364`). Código ATUAL:

```ts
pause_reason: 'user' | 'daily_limit' | 'rate_limit' | 'error' | 'no_engagement' | null
```

SUBSTITUA por (ajuste conforme a confirmação do Step 1):

```ts
pause_reason: 'user' | 'daily_limit' | 'rate_limit' | 'error' | 'no_engagement' | 'org_suspended' | 'wa_disconnected' | 'quality_degraded' | null
```

- [x] **Step 3: Corrigir `DbWhatsAppOfficialUsageLog`** (`database.ts:748-758`). Adicionar `campaign_id: string | null` (logo após `instance_id`, migration 525) e `wamid: string | null` (migration 522, pra dedup — não é usado nesta task, mas o tipo deve refletir o banco real). Atualize o comentário do cabeçalho da interface pra citar as 2 migrations.

- [x] **Step 4: `pnpm build`** (nunca `npx tsc --noEmit -p .`), confirmar limpo.

- [x] **Step 5: Commit**

```bash
git add src/shared/types/database.ts
git commit -m "$(cat <<'EOF'
fix(types): corrige DbCampaign.pause_reason e DbWhatsAppOfficialUsageLog

pause_reason tinha só 5 dos 8 valores aceitos pela CHECK constraint viva
(faltavam org_suspended, wa_disconnected, quality_degraded -- migrations
371/487/522). DbWhatsAppOfficialUsageLog nao tinha campaign_id (migration
525) nem wamid (migration 522), apesar de existirem de verdade no banco.
Pre-requisito pro Bloco 5 (detalhe da campanha oficial).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Badge de provider + bloco de template vinculado

**Files:**
- Modify: `src/features/campaigns/CampaignDetail.tsx`

- [x] **Step 1: Releia o header (`:1053-1077`) e a query `waInstance` (`:111-123`) antes de editar.**

- [x] **Step 2: Estender a query `waInstance` pra trazer `provider`** (hoje só seleciona `connected_at`):

```ts
const { data: waInstance } = useQuery<{ connected_at: string | null; provider: string | null } | null>({
  queryKey: ['campaign-wa-instance', id],
  queryFn: async () => {
    if (!campaign?.whatsapp_instance_id) return null
    const { data } = await supabase
      .from('whatsapp_instances')
      .select('connected_at, provider')
      .eq('id', campaign.whatsapp_instance_id)
      .maybeSingle()
    return data as { connected_at: string | null; provider: string | null } | null
  },
  enabled: !!campaign?.whatsapp_instance_id && campaign?.channel === 'whatsapp',
})
```

**Limitação de escopo (documentar no código)**: esta query só cobre campanha SIMPLES (`campaign.whatsapp_instance_id`). Sequência/split multi-instância usam `instanceConfigs`/`recipients[].whatsapp_instance_id` — o badge de provider, nesta task, só aparece pra campanha simples com instância Meta. Não perseguir cobertura de sequência/split aqui (mesma decisão de escopo já tomada em partes do Bloco 4).

- [x] **Step 3: Adicionar o badge no header**, logo depois do badge de canal existente (`:1064`):

```tsx
<Badge variant="outline">{isSequence ? 'Sequência' : isEmail ? 'Email' : 'WhatsApp'}</Badge>
{waInstance?.provider === 'meta_official' && (
  <Badge variant="outline" className="border-indigo-300 text-indigo-700 dark:border-indigo-700 dark:text-indigo-400">
    API Meta
  </Badge>
)}
```

(Cor indigo pra manter consistência com a cor já escolhida pro card Meta no wizard, Bloco 4.)

- [x] **Step 4: Query do template vinculado** — só quando `campaign.whatsapp_template_id` existe:

```ts
const { data: linkedTemplate } = useQuery<DbWhatsAppTemplate | null>({
  queryKey: ['campaign-template', campaign?.whatsapp_template_id],
  queryFn: async () => {
    const { data, error } = await supabase
      .from('whatsapp_templates')
      .select('*')
      .eq('id', campaign!.whatsapp_template_id!)
      .maybeSingle()
    if (error) throw error
    return data as DbWhatsAppTemplate | null
  },
  enabled: !!campaign?.whatsapp_template_id,
})
```

Adicione `DbWhatsAppTemplate` ao import de `@/shared/types/database` (linha 65) se ainda não estiver lá.

- [x] **Step 5: Helper de texto do corpo** (copiado/adaptado de `CampaignCreateModal.tsx:242-253`, função local não-exportada — reimplemente aqui, é pequena):

```ts
function extractTemplateBodyText(components: unknown[]): string {
  const body = components.find((c): c is { type: string; text?: string } =>
    typeof c === 'object' && c !== null && (c as { type?: unknown }).type === 'BODY'
  )
  return body?.text ?? ''
}
```

- [x] **Step 6: Bloco de UI do template**, em algum ponto lógico da página (perto do bloco de custo antigo, `:1311`, ou do resumo da campanha — escolha o ponto mais coerente com o layout real ao reler o arquivo). Mostre: nome, categoria (com cor, reaproveitando as cores de `CATEGORY_CONFIG` de `WhatsAppTemplates.tsx:45-49` — copie os valores, não importe o objeto não-exportado), idioma, corpo (via `extractTemplateBodyText`), status (com cor, reaproveitando `STATUS_CONFIG:33-40`), e — se `status==='rejected'` e `rejection_reason` existir — o motivo. Link pro estúdio: `<Link to="/connections/templates">Ver no estúdio de templates →</Link>`.

Estrutura sugerida (ajuste ao padrão visual real do arquivo):

```tsx
{linkedTemplate && (
  <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-2">
    <div className="flex items-center justify-between">
      <p className="text-sm font-semibold flex items-center gap-2">
        <FileText size={16} /> Template: {linkedTemplate.name}
      </p>
      <Link to="/connections/templates" className="text-xs text-brand-blue hover:underline">
        Ver no estúdio de templates →
      </Link>
    </div>
    <div className="flex items-center gap-2 text-xs">
      <span className="px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-700 dark:text-blue-400 font-semibold">
        {linkedTemplate.category}
      </span>
      <span className="text-muted-foreground">{linkedTemplate.language}</span>
      <span className={linkedTemplate.status === 'approved' ? 'text-green-700 dark:text-green-400' : 'text-amber-700 dark:text-amber-400'}>
        {linkedTemplate.status}
      </span>
    </div>
    <p className="text-xs font-mono whitespace-pre-wrap text-muted-foreground">
      {extractTemplateBodyText(linkedTemplate.components)}
    </p>
    {linkedTemplate.status === 'rejected' && linkedTemplate.rejection_reason && (
      <p className="text-xs text-red-600 dark:text-red-400">Motivo da rejeição: {linkedTemplate.rejection_reason}</p>
    )}
  </div>
)}
```

- [x] **Step 7: `pnpm build`**, confirmar limpo.

- [x] **Step 8: Verificação visual real** (Playwright, org "DizPara Admin", login `santoosvictor447@gmail.com`): abra o detalhe de uma campanha Meta com template vinculado (ex.: a campanha real `Teste - 09`, que já tem `whatsapp_template_id` = `teste_bloco_c_final` desde testes do Bloco 2) e confirme visualmente o badge "API Meta" e o bloco de template com nome/categoria/corpo corretos. Abra também uma campanha Email/Evolution e confirme que nem o badge nem o bloco de template aparecem (regressão zero).

- [x] **Step 9: Commit**

```bash
git add src/features/campaigns/CampaignDetail.tsx
git commit -m "$(cat <<'EOF'
feat(campaigns): badge de provider + bloco de template no detalhe

Campanha usando canal oficial da Meta ganha um badge "API Meta" no
header (ao lado do badge de canal existente) e um bloco mostrando o
template aprovado vinculado (nome, categoria, idioma, corpo, status,
link pro estudio) -- ate agora essa informacao so existia no banco,
sem nenhuma tela pra consultar. Escopo: so campanha simples
(campaign.whatsapp_instance_id/whatsapp_template_id) -- sequencia com
template por-step fica como limitacao conhecida, mesma decisao do
Bloco 4.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Custo real exato (substituindo a aproximação)

**Files:**
- Modify: `src/features/campaigns/CampaignDetail.tsx`

- [x] **Step 1: Releia a query de custo atual (`:807-868`) e o JSX (`:1311-1327`) por completo antes de editar.**

- [x] **Step 2: Nova query exata por `campaign_id`, com fallback pra aproximação antiga.** SUBSTITUA a query `metaOfficialCost` inteira por:

```ts
// Fase 2, Bloco 5: whatsapp_official_usage_log.campaign_id existe desde a
// migration 525 (Bloco 2) -- o comentario antigo desta query ("a tabela nao
// tem campaign_id") ficou desatualizado. Tenta o vinculo EXATO primeiro; só
// cai na aproximacao por instancia+periodo (comportamento antigo, preservado
// abaixo) para campanhas cujo usage_log e anterior a essa migration, onde
// campaign_id nunca foi populado (nao ha como retroagir dados historicos).
const { data: metaOfficialCost } = useQuery<{
  totalUsd: number
  breakdown: { category: string; count: number; costUsd: number; billableCostUsd: number }[]
  isApproximate: boolean
} | null>({
  queryKey: [
    'campaign-meta-official-cost-v2',
    id,
    campaign?.whatsapp_instance_id,
    campaign?.started_at,
    campaign?.completed_at,
    campaign?.status,
    (instanceConfigs ?? []).map(c => c.instance_id).join(','),
    recipients?.length,
  ],
  queryFn: async () => {
    if (!campaign) return null

    // Tentativa 1: vinculo exato por campaign_id.
    const { data: exactRows, error: exactErr } = await supabase
      .from('whatsapp_official_usage_log')
      .select('category, billable, cost_usd')
      .eq('campaign_id', id!)
    if (exactErr) throw exactErr

    const buildResult = (rows: { category: string; billable: boolean; cost_usd: number }[], isApproximate: boolean) => {
      const byCategory = new Map<string, { count: number; costUsd: number; billableCostUsd: number }>()
      let totalUsd = 0
      for (const row of rows) {
        const cost = Number(row.cost_usd ?? 0)
        totalUsd += cost
        const entry = byCategory.get(row.category) ?? { count: 0, costUsd: 0, billableCostUsd: 0 }
        entry.count += 1
        entry.costUsd += cost
        if (row.billable) entry.billableCostUsd += cost
        byCategory.set(row.category, entry)
      }
      const breakdown = Array.from(byCategory.entries()).map(([category, v]) => ({ category, ...v }))
      return { totalUsd, breakdown, isApproximate }
    }

    if (exactRows && exactRows.length > 0) {
      return buildResult(exactRows, false)
    }

    // Fallback: aproximacao antiga por instancia+periodo (campanhas
    // anteriores a migration 525, sem campaign_id no usage_log historico).
    if (!campaign.started_at) return null
    const candidateIds = new Set<string>()
    if (campaign.whatsapp_instance_id) candidateIds.add(campaign.whatsapp_instance_id)
    for (const cfg of instanceConfigs ?? []) candidateIds.add(cfg.instance_id)
    for (const r of recipients ?? []) if (r.whatsapp_instance_id) candidateIds.add(r.whatsapp_instance_id)
    if (candidateIds.size === 0) return null
    const { data: metaInstances, error: instErr } = await supabase
      .from('whatsapp_instances')
      .select('id')
      .eq('provider', 'meta_official')
      .in('id', Array.from(candidateIds))
    if (instErr) throw instErr
    const metaInstanceIds = (metaInstances ?? []).map(i => i.id)
    if (metaInstanceIds.length === 0) return null
    const periodEnd = campaign.completed_at ?? new Date().toISOString()
    const { data: approxRows, error: approxErr } = await supabase
      .from('whatsapp_official_usage_log')
      .select('category, billable, cost_usd')
      .in('instance_id', metaInstanceIds)
      .gte('created_at', campaign.started_at)
      .lte('created_at', periodEnd)
    if (approxErr) throw approxErr
    if (!approxRows || approxRows.length === 0) return null
    return buildResult(approxRows, true)
  },
  enabled: !isEmail && !!campaign,
})
```

- [x] **Step 3: Custo "previsto"**, calculado a partir do template vinculado (Task 2) e `conversationPrices` (buscar todos os preços BR, mesmo padrão de `WhatsAppTemplates.tsx:79-87`/`CampaignCreateModal.tsx:668-677`):

```ts
const { data: conversationPrices } = useQuery<DbWhatsAppConversationPrice[]>({
  queryKey: ['whatsapp-conversation-prices'],
  queryFn: async () => {
    const { data, error } = await supabase.from('whatsapp_conversation_prices').select('*').eq('country', 'BR')
    if (error) throw error
    return data ?? []
  },
  enabled: !isEmail && !!campaign,
})

const predictedCostUsd = useMemo(() => {
  if (!linkedTemplate || !conversationPrices) return null
  const priceUsd = resolvePrice(linkedTemplate.category, conversationPrices)
  if (priceUsd === null) return null
  return (campaign?.total_recipients ?? 0) * priceUsd
}, [linkedTemplate, conversationPrices, campaign?.total_recipients])
```

Importe `resolvePrice` de `@/shared/lib/whatsappConversationPrice` e `DbWhatsAppConversationPrice` de `@/shared/types/database`.

- [x] **Step 4: Custo por destinatário e por resposta**:

```ts
const responseCount = useMemo(() => (recipients ?? []).filter(r => r.replied_at !== null).length, [recipients])
const recipientCount = campaign?.total_recipients ?? recipients?.length ?? 0
const costPerRecipient = metaOfficialCost && recipientCount > 0 ? metaOfficialCost.totalUsd / recipientCount : null
const costPerResponse = metaOfficialCost && responseCount > 0 ? metaOfficialCost.totalUsd / responseCount : null
```

Confirme que `replied_at` existe em `DbCampaignRecipient` (já confirmado pela pesquisa, `database.ts:516`) antes de usar.

- [x] **Step 5: Reescrever o JSX do bloco de custo** (`:1311-1327`), substituindo o número único por um bloco completo — previsto vs. realizado, breakdown por categoria, billable vs. não-billable, custo por destinatário/resposta, e um aviso quando `isApproximate` for `true` (reaproveitando o texto de aviso já existente sobre aproximação, mas só mostrando quando de fato caiu no fallback). Use `WhatsAppOfficialCostPanel.tsx:272-293` como referência de estrutura de tabela pro breakdown por categoria. Rótulos de categoria em português (reaproveite `CATEGORY_CONFIG` de `WhatsAppTemplates.tsx:45-49` como fonte de labels/cores, copiando os valores).

```tsx
{metaOfficialCost && (
  <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-3">
    <div className="flex items-center gap-2">
      <CurrencyCircleDollar size={16} className="text-brand-blue" />
      <p className="text-sm font-semibold">Custo do canal oficial da Meta</p>
    </div>
    <div className="grid grid-cols-2 gap-3 text-xs">
      <div>
        <p className="text-muted-foreground">Previsto</p>
        <p className="font-semibold text-foreground">{predictedCostUsd !== null ? formatBRL(predictedCostUsd) : '—'}</p>
      </div>
      <div>
        <p className="text-muted-foreground">Realizado{metaOfficialCost.isApproximate ? ' (aproximado)' : ''}</p>
        <p className="font-semibold text-foreground">{formatBRL(metaOfficialCost.totalUsd)}</p>
      </div>
    </div>
    <table className="w-full text-xs">
      <thead>
        <tr className="text-muted-foreground text-left">
          <th className="font-normal pb-1">Categoria</th>
          <th className="font-normal pb-1 text-right">Mensagens</th>
          <th className="font-normal pb-1 text-right">Custo</th>
          <th className="font-normal pb-1 text-right">Faturável</th>
        </tr>
      </thead>
      <tbody>
        {metaOfficialCost.breakdown.map(row => (
          <tr key={row.category} className="border-t border-border/50">
            <td className="py-1">{row.category}</td>
            <td className="py-1 text-right">{row.count}</td>
            <td className="py-1 text-right">{formatBRL(row.costUsd)}</td>
            <td className="py-1 text-right">{formatBRL(row.billableCostUsd)}</td>
          </tr>
        ))}
      </tbody>
    </table>
    <div className="grid grid-cols-2 gap-3 text-xs pt-1 border-t border-border/50">
      <div>
        <p className="text-muted-foreground">Custo por destinatário</p>
        <p className="font-semibold">{costPerRecipient !== null ? formatBRL(costPerRecipient) : '—'}</p>
      </div>
      <div>
        <p className="text-muted-foreground">Custo por resposta obtida</p>
        <p className="font-semibold">{costPerResponse !== null ? formatBRL(costPerResponse) : '—'}</p>
      </div>
    </div>
    {metaOfficialCost.isApproximate && (
      <p className="text-[11px] text-muted-foreground opacity-70">
        Campanha anterior ao rastreamento exato por campanha — valor aproximado por instância + período de envio.
      </p>
    )}
  </div>
)}
```

- [x] **Step 6: `pnpm build`**, confirmar limpo.

- [x] **Step 7: Verificação visual real** (org "DizPara Admin"): abra o detalhe de uma campanha Meta com histórico de custo real (verificar via SQL qual campanha tem linhas em `whatsapp_official_usage_log` antes de escolher qual testar) e confirme que o breakdown aparece corretamente. Se nenhuma campanha tiver `campaign_id` populado no usage_log (situação provável, já que o metering por campanha é recente), confirme ao menos que o fallback aproximado continua funcionando (mesmo comportamento de antes desta task) e que `isApproximate` mostra o aviso.

- [x] **Step 8: Commit**

```bash
git add src/features/campaigns/CampaignDetail.tsx
git commit -m "$(cat <<'EOF'
feat(campaigns): custo real exato por campaign_id, com fallback aproximado

whatsapp_official_usage_log.campaign_id existe desde a migration 525
mas nunca foi usado nesta tela -- a query de custo era só uma
aproximacao por instancia+periodo mesmo depois do vinculo exato
existir. Agora tenta o vinculo exato primeiro (breakdown por
categoria/billable, previsto vs realizado, custo por destinatario e
por resposta) e so cai na aproximacao antiga pra campanhas anteriores
a essa migration, marcando visivelmente quando isso acontece.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Banners de pausa faltando + rótulos específicos na lista

**Files:**
- Modify: `src/features/campaigns/CampaignDetail.tsx`
- Modify: `src/features/campaigns/Campaigns.tsx`

- [x] **Step 1: Releia os 4 banners existentes (`:1192-1248`) e replique o MESMO padrão visual** pros 3 valores faltando. Adicione, na mesma região, 3 novos blocos:

```tsx
{campaign.status === 'pausada' && campaign.pause_reason === 'quality_degraded' && (
  <div className="rounded-xl border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 p-4 flex items-start gap-3">
    <ShieldWarning size={20} className="text-red-500 dark:text-red-400 flex-shrink-0 mt-0.5" weight="fill" />
    <div className="flex-1 min-w-0">
      <p className="text-sm font-semibold text-red-800 dark:text-red-300">
        Campanha pausada — qualidade do número caiu
      </p>
      <p className="text-xs text-red-700/80 dark:text-red-400/80 mt-1 leading-relaxed">
        A Meta classificou a qualidade deste número como crítica (RED). A campanha foi pausada preventivamente para evitar banimento. Revise a instância em Conexões antes de usar <strong>"Retomar"</strong>.
      </p>
    </div>
  </div>
)}

{campaign.status === 'pausada' && campaign.pause_reason === 'wa_disconnected' && (
  <div className="rounded-xl border border-amber-200 dark:border-amber-800/50 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-start gap-3">
    <WarningCircle size={20} className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" weight="fill" />
    <div className="flex-1 min-w-0">
      <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
        Campanha pausada — WhatsApp desconectado
      </p>
      <p className="text-xs text-amber-700/80 dark:text-amber-400/80 mt-1 leading-relaxed">
        A instância WhatsApp usada por esta campanha foi desconectada. Reconecte em Conexões e use <strong>"Retomar"</strong> quando estiver pronto.
      </p>
    </div>
  </div>
)}

{campaign.status === 'pausada' && campaign.pause_reason === 'org_suspended' && (
  <div className="rounded-xl border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 p-4 flex items-start gap-3">
    <XCircle size={20} className="text-red-500 dark:text-red-400 flex-shrink-0 mt-0.5" weight="fill" />
    <div className="flex-1 min-w-0">
      <p className="text-sm font-semibold text-red-800 dark:text-red-300">
        Campanha pausada — organização suspensa
      </p>
      <p className="text-xs text-red-700/80 dark:text-red-400/80 mt-1 leading-relaxed">
        A organização foi suspensa administrativamente. Entre em contato com o suporte para mais informações.
      </p>
    </div>
  </div>
)}
```

Confirme se `ShieldWarning`/`WarningCircle`/`XCircle` já estão importados de `@phosphor-icons/react` no topo do arquivo (a pesquisa confirmou que `WarningCircle`/`XCircle` já estão; `ShieldWarning` NÃO estava — adicione ao import existente).

- [x] **Step 2: Corrigir `pauseBadgeFor` em `Campaigns.tsx:241-246`** pra dar rótulos específicos em vez do fallback genérico "Pausada":

```tsx
function pauseBadgeFor(c: DbCampaign): AnalyticsRow['pauseBadge'] {
  if (c.status !== 'pausada' || !c.pause_reason) return null
  if (c.pause_reason === 'error') return { label: 'Erro', className: 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400' }
  if (c.pause_reason === 'no_engagement') return { label: 'Sem resposta', className: 'bg-orange-100 text-orange-700 dark:bg-orange-950/40 dark:text-orange-400' }
  if (c.pause_reason === 'quality_degraded') return { label: 'Qualidade baixa', className: 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400' }
  if (c.pause_reason === 'wa_disconnected') return { label: 'Desconectado', className: 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400' }
  if (c.pause_reason === 'org_suspended') return { label: 'Org. suspensa', className: 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400' }
  return { label: c.pause_reason === 'rate_limit' ? 'Limite' : 'Pausada', className: 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400' }
}
```

- [x] **Step 3: `pnpm build`**, confirmar limpo.

- [x] **Step 4: Verificação**: como é difícil reproduzir ao vivo uma campanha real pausada por `quality_degraded`/`wa_disconnected`/`org_suspended` sem manipular dado de produção (evite fazer isso — se tentar e for bloqueado pelo classificador de auto-mode, não contorne, só documente), a verificação pode ser feita por leitura de código + um teste isolado renderizando o componente com um `campaign` mockado localmente (se o arquivo tiver testes) OU só por revisão cuidadosa da condição JSX. Seja honesto no relatório sobre qual verificação foi possível.

- [x] **Step 5: Commit**

```bash
git add src/features/campaigns/CampaignDetail.tsx src/features/campaigns/Campaigns.tsx
git commit -m "$(cat <<'EOF'
fix(campaigns): banners de pausa faltando (quality_degraded + 2 achados)

O tipo pause_reason tinha 8 valores possiveis no banco mas so 4 tinham
banner no detalhe da campanha. Adicionados quality_degraded (pedido
original do Bloco 5), org_suspended e wa_disconnected (achados durante
a pesquisa -- mesma classe de gap, corrigidos juntos por serem o
mesmo padrao JSX). pauseBadgeFor (lista de campanhas) ganha rotulos
especificos pros 3 em vez do fallback generico "Pausada".

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Deploy e verificação funcional real

> **Não pausar pra pedir confirmação de novo** — autorização já dada nesta sessão pra seguir por todos os blocos. Se bloqueado por classificador de segurança do harness, reportar BLOCKED — o controller assume o comando sensível.

**Files:** nenhum arquivo novo. Deploy é só frontend — nenhum backend foi tocado neste bloco.

- [x] **Step 1: `git push origin main`.**
- [x] **Step 2: `pnpm build` local limpo** (confirmar de novo, com todas as tasks juntas).
- [x] **Step 3: Disparar o deploy do frontend** via Easypanel, confirmar container novo.
- [x] **Step 4: Verificação por conteúdo real** — achar o chunk real de `CampaignDetail-*.js` no site publicado e confirmar por fetch+grep uma string literal nova (ex. "API Meta" ou "Custo do canal oficial da Meta").
- [x] **Step 5: Teste funcional real na org "DizPara Admin"**: abrir o detalhe da campanha `Teste - 09` (Meta + template vinculado desde o Bloco 2) e confirmar visualmente badge, bloco de template, e bloco de custo (aproximado ou exato, dependendo do que os dados reais permitirem). Ser honesto sobre o que foi de fato observado vs. inferido.
- [x] **Step 6: Marcar os checkboxes deste plano e commitar.**
- [x] **Step 7: Atualizar o macro plano** com `STATUS: CONCLUÍDO` no Bloco 5, resumindo achados reais.

---

## Verificação

- Campanha Meta simples mostra badge "API Meta" no header; campanha Email/Evolution não mostra.
- Campanha Meta com `whatsapp_template_id` mostra o bloco de template (nome/categoria/idioma/corpo/status).
- Custo real usa `campaign_id` quando disponível (breakdown por categoria/billable, previsto vs. realizado, por destinatário/resposta); cai no fallback aproximado (com aviso visível) pra campanhas antigas sem esse vínculo.
- Banners de `quality_degraded`/`org_suspended`/`wa_disconnected` aparecem quando aplicável, com o mesmo padrão visual dos 4 já existentes.
- `pnpm build` limpo em cada task; deploy confirmado por conteúdo real, não hash.
