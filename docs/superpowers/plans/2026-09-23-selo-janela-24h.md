# Selo "dentro da janela de 24h" — Leads, Kanban e Wizard de Campanha

> **STATUS: CONCLUÍDO em 2026-09-23.** As 6 tasks entregues e verificadas em produção: badge sensível ao tempo em `LeadRow.tsx` (verde <24h / cinza ≥24h), filtro "Dentro de 24h" em `Leads.tsx`, ícone `ChatCircleDots` no Kanban (`KanbanColumn.tsx`/`KanbanCard.tsx`), e no wizard de campanha (`CampaignCreateModal.tsx`) um badge + botão "📨 Só dentro de 24h" usando uma RPC nova **instance-scoped** (`get_leads_last_whatsapp_reply_by_instance`, migration 526) — deliberadamente diferente da RPC org-wide reusada nos outros 3 pontos, porque a janela de 24h da Meta é por par instância+telefone, não por org. Deploy confirmado por string literal real nos 3 chunks lazy-loaded afetados (`Leads-*.js`, `Pipeline-*.js`, `CampaignCreateModal-*.js`), nunca só pelo hash do bundle principal. Teste funcional real em produção (org "DizPara Admin", Playwright) confirmou os 3 pontos funcionando; o único caso não observável ao vivo foi o positivo (badge verde renderizado) nos 3 lugares, porque nenhum lead da org de teste tinha uma resposta real dentro das últimas 24h no momento do teste — limitação de dado, não de lógica, e consistente nos 3 pontos (não 3 bugs, 1 fato do dado de teste). Detalhe task-a-task com evidência abaixo.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tornar visível, em 3 telas, se um lead respondeu no WhatsApp dentro das últimas 24h (a janela de "customer service window" da Meta que dispensa template aprovado) — hoje essa informação existe no banco mas não é destacada em lugar nenhum como um sinal de "dentro/fora da janela".

**Architecture:** Reaproveitar ao máximo infraestrutura já existente. `Leads.tsx` já busca, em lote, o timestamp da última resposta de WhatsApp de cada lead (`get_leads_last_whatsapp_reply`, RPC org-wide, migration 290) e já renderiza um badge "respondeu · há Xh" (`LeadRow.tsx:145-153`) — só que sempre verde, sem distinguir "há 10 minutos" de "há 6 meses". O trabalho real é: (1) tornar esse badge sensível ao tempo; (2) adicionar um filtro; (3) estender o mesmo dado pro Kanban, que hoje não busca nada disso; (4) no wizard de campanha, onde a precisão importa de verdade (a janela da Meta é por CONEXÃO, não por org), criar uma RPC nova e pequena, instance-scoped, em vez de reusar a org-wide.

**Tech Stack:** React 19 + TypeScript + Vite, TanStack Query, Supabase self-hosted (Postgres + RPCs SQL).

---

## Contexto confirmado antes de escrever este plano

- **RPC existente** (`supabase/migrations/290_leads_contact_pause.sql:47-58`), já em produção, já correta pro caso org-wide:
  ```sql
  CREATE OR REPLACE FUNCTION public.get_leads_last_whatsapp_reply(p_lead_ids uuid[])
  RETURNS TABLE(lead_id uuid, last_reply_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT wm.lead_id, max(wm.sent_at) AS last_reply_at
    FROM public.whatsapp_messages wm
    WHERE wm.org_id = public.my_org_id() AND wm.direction = 'inbound' AND wm.lead_id = ANY(p_lead_ids)
    GROUP BY wm.lead_id;
  $$;
  REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated;
  ```
  Sem filtro de `instance_id` — dá o último inbound de QUALQUER conexão da org. Correto pra uma tela geral de leads ("esse lead conversou com a gente recentemente, em algum número"), **errado** pro wizard de campanha, onde o que importa é se o lead respondeu especificamente pro NÚMERO que vai disparar (a janela de 24h da Meta é por par instância+telefone — `_shared/whatsapp/window-check.ts`, já confirmado neste mesmo plano de sessão).

- **Já consumida em `Leads.tsx:861-874`**: `lastWaReplyByLead` (`Map<lead_id, last_reply_at>`), passada como prop `respondedAt` pra `LeadRow` (`Leads.tsx:2394`).

- **Badge atual, sempre verde, independente de quão antigo** (`LeadRow.tsx:145-153`):
  ```tsx
  {respondedAt && (
    <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400 flex-shrink-0 font-medium flex items-center gap-0.5"
      title={`Respondeu no WhatsApp em ${new Date(respondedAt).toLocaleString('pt-BR')}`}>
      <ChatCircleDots size={9} weight="fill" />
      respondeu · {formatDistanceToNow(new Date(respondedAt), { locale: ptBR })}
    </span>
  )}
  ```

- **Filtros existentes em `Leads.tsx`**: bloco de botões-pill toggle (`Leads.tsx:1645-1749` — Favoritos/Meus leads/Tem e-mail/Tem telefone/Sem contato/Opt-out e-mail/Opt-out WhatsApp), cada um `useState` boolean + `<button>` com classe condicional. Um filtro novo encaixa logo após a linha 1749 (fim de "Opt-out WhatsApp"), mesmo padrão.

- **Kanban** (`Pipeline.tsx` → `KanbanBoard.tsx` → `KanbanColumn.tsx` → `KanbanCard.tsx`): nenhum nível da árvore busca `whatsapp_messages`/instâncias hoje. `KanbanColumn.tsx:84-109` já tem um precedente EXATO a copiar — `channelMap`, uma query em lote por `leadIds` da coluna, guardada num `Map`, passada como prop pro `KanbanCard` (`channels?: Set<string>`, `KanbanCard.tsx:9-18`, renderizado em `KanbanCard.tsx:117-130`).

- **Wizard** (`CampaignCreateModal.tsx`): recipient picker em `displayLeads.map(lead => {...})` (~linha 3640, número pode ter mudado — releia antes de editar, várias tasks tocaram este arquivo hoje). Já sabe `selectedMetaInstanceId` (linha ~754) quando canal é Meta oficial. Hoje NÃO mostra nenhuma info de "respondeu recentemente" — seria uma adição nova, não uma extensão.

- **Por que isso importa pra usuária**: sem template aprovado, uma campanha Meta só entrega a leads que responderam nas últimas 24h (fora disso, falha com `outside_24h_window`, sem custo mas sem entrega). Saber ANTES de montar a campanha quem está "dentro da janela" evita selecionar leads que vão falhar.

---

## File Structure

| Arquivo | Ação |
|---|---|
| `supabase/migrations/526_leads_last_whatsapp_reply_by_instance.sql` | **Criar** — RPC nova, instance-scoped, só pro wizard |
| `src/features/leads/components/LeadRow.tsx` | Modificar — badge sensível ao tempo |
| `src/features/leads/Leads.tsx` | Modificar — filtro novo "Dentro da janela de 24h" |
| `src/features/pipeline/components/KanbanColumn.tsx` | Modificar — busca em lote + Map, mesmo padrão de `channelMap` |
| `src/features/pipeline/components/KanbanCard.tsx` | Modificar — badge novo, mesmo padrão de `channels` |
| `src/features/campaigns/components/CampaignCreateModal.tsx` | Modificar — badge + filtro no recipient picker, canal Meta oficial |

---

### Task 1: Migration — RPC instance-scoped pro wizard

**Files:**
- Create: `supabase/migrations/526_leads_last_whatsapp_reply_by_instance.sql`

**Por que uma RPC nova em vez de estender a existente**: `get_leads_last_whatsapp_reply(p_lead_ids)` já tem 1 caller em produção (`Leads.tsx:864`) sem parâmetro de instância — mudar sua assinatura quebraria esse caller ou exigiria um parâmetro opcional com comportamento duplo (mais confuso que 2 funções pequenas e explícitas). Mesmo espírito de `get_leads_contacted_today`/`get_leads_last_whatsapp_reply` já existentes: uma função, um propósito.

- [x] **Step 1: Releia a definição viva da RPC irmã** via `pg_get_functiondef` (dry-run SSH) antes de escrever a nova, pra confirmar que o texto acima ainda bate com o banco real (pode ter sido alterada por alguma migration não capturada nesta sessão). (Confirmado idêntico ao documentado — sem drift.)

- [x] **Step 2: Escreva a migration**:

```sql
-- Migration 526: RPC instance-scoped de "última resposta no WhatsApp" -- irmã
-- de get_leads_last_whatsapp_reply (migration 290), que é org-wide (ignora
-- QUAL conexao respondeu). Para o wizard de campanha isso nao serve: a janela
-- de 24h da Meta (customer service window) e por PAR instancia+telefone, nao
-- por org (_shared/whatsapp/window-check.ts, isWithin24hWindow). Uma funcao
-- nova em vez de mudar a assinatura da existente -- Leads.tsx ja chama a
-- org-wide sem parametro de instancia, mudar isso quebraria esse caller.
CREATE OR REPLACE FUNCTION public.get_leads_last_whatsapp_reply_by_instance(
  p_lead_ids uuid[],
  p_instance_id uuid
)
RETURNS TABLE(lead_id uuid, last_reply_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT wm.lead_id, max(wm.sent_at) AS last_reply_at
  FROM public.whatsapp_messages wm
  JOIN public.whatsapp_instances wi ON wi.id = wm.instance_id
  WHERE wm.instance_id = p_instance_id
    AND wm.direction = 'inbound'
    AND wm.lead_id = ANY(p_lead_ids)
    AND wi.org_id = public.my_org_id()
  GROUP BY wm.lead_id;
$$;

REVOKE ALL ON FUNCTION public.get_leads_last_whatsapp_reply_by_instance(uuid[], uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_leads_last_whatsapp_reply_by_instance(uuid[], uuid) FROM anon;
REVOKE ALL ON FUNCTION public.get_leads_last_whatsapp_reply_by_instance(uuid[], uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.get_leads_last_whatsapp_reply_by_instance(uuid[], uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
```

**Atenção ao padrão de GRANT deste projeto** (CLAUDE.md): o `REVOKE ALL ... FROM PUBLIC, anon, authenticated` seguido de `GRANT ... TO authenticated` é o padrão correto pra fechar de vez qualquer grant herdado de `PUBLIC` — não pule o `REVOKE ... FROM authenticated` mesmo sabendo que vai conceder de volta em seguida, é isso que evita o gap documentado no CLAUDE.md sobre `PUBLIC` conceder implicitamente pra todo role.

O `JOIN whatsapp_instances` + `wi.org_id = my_org_id()` garante isolamento: mesmo que `p_instance_id` viesse de um valor malicioso de outra org, a query não retornaria linha nenhuma (a instância não pertenceria à org do chamador, então `wi.org_id = my_org_id()` nunca bate).

- [x] **Step 3: Dry-run em transação** (`BEGIN;`/`ROLLBACK;` via SSH) antes de aplicar de verdade — padrão obrigatório deste projeto pra toda migration. (Limpo: `CREATE FUNCTION`/3x `REVOKE`/`GRANT`/`NOTIFY`, função confirmada com `prosecdef=t` dentro da transação, depois `ROLLBACK`.)

- [x] **Step 4: Aplicar de verdade** (só depois do dry-run limpo) e confirmar `has_function_privilege` pras 3 roles (`public`/`anon`/`authenticated`) ao vivo — `anon` e `public` devem ser `false`, `authenticated` `true`. (Aplicado sem erro. Grants confirmados ao vivo: `public=f`, `anon=f`, `authenticated=t`.)

- [x] **Step 5: Teste funcional mínimo** — chamar a RPC via SQL direto contra um lead/instância reais da org "DizPara Admin". **Achado de teste (não é bug)**: chamar a RPC direto via `psql` como superuser retorna sempre vazio, mesmo pro par correto — `my_org_id()` depende de `auth.uid()`/JWT claims, inexistentes numa sessão psql crua. Corrigido simulando a sessão real (`SET LOCAL request.jwt.claims`, `SET LOCAL role authenticated`, dentro de `BEGIN;`/`ROLLBACK;`, mesmo mecanismo que o PostgREST usa) com um `profile.id` real da org de teste. Com isso: instância REAL (`e18c0700-...`) retornou exatamente 1 linha com o `last_reply_at` esperado (`2026-09-21 17:22:45+00`, batendo com o dado real de `whatsapp_messages`); instância ERRADA/inexistente retornou vazio — confirma o isolamento por instância funcionando.

- [x] **Step 6: Commit** (`e563f46`)

---

### Task 2: `LeadRow.tsx` — badge sensível ao tempo

**Files:**
- Modify: `src/features/leads/components/LeadRow.tsx`

**Contexto:** hoje o badge "respondeu · há Xh" (`:145-153`) é sempre verde, não importa se foi há 10 minutos ou há 6 meses. Precisa distinguir "dentro da janela de 24h" (ainda dá pra mandar texto livre) de "respondeu, mas já passou da janela" (só template resolve).

- [x] **Step 1: Releia o componente real** (`LeadRow.tsx`, o bloco `:139-160` inteiro) — confirme a prop `respondedAt` (tipo, de onde vem) e os imports já existentes (`formatDistanceToNow`, `ptBR`, `ChatCircleDots`).

- [x] **Step 2: Derive "dentro da janela"** logo antes do JSX do badge:

```tsx
const isWithin24h = respondedAt ? (Date.now() - new Date(respondedAt).getTime()) < 24 * 60 * 60 * 1000 : false
```

- [x] **Step 3: Ajuste o badge** pra refletir os dois estados — mantenha o verde + destaque quando `isWithin24h`, mude pra um estilo neutro/cinza (ainda informativo, mas sem sugerir "responde agora") quando não:

```tsx
{respondedAt && (
  <span
    className={cn(
      'text-[9px] px-1.5 py-0.5 rounded-md flex-shrink-0 font-medium flex items-center gap-0.5',
      isWithin24h
        ? 'bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400'
        : 'bg-muted text-muted-foreground',
    )}
    title={
      isWithin24h
        ? `Dentro da janela de 24h -- respondeu no WhatsApp em ${new Date(respondedAt).toLocaleString('pt-BR')}`
        : `Fora da janela de 24h -- última resposta no WhatsApp em ${new Date(respondedAt).toLocaleString('pt-BR')}`
    }
  >
    <ChatCircleDots size={9} weight="fill" />
    {isWithin24h ? 'dentro de 24h' : `respondeu · ${formatDistanceToNow(new Date(respondedAt), { locale: ptBR })}`}
  </span>
)}
```

Confirme que `cn` (utilitário de classnames) já está importado neste arquivo — se não, importe de `@/shared/lib/utils`.

- [x] **Step 4: `pnpm build`** limpo.

- [x] **Step 5: Commit** (`a21aca4`). Verificado ao vivo contra produção: lead com resposta antiga mostra corretamente o badge cinza "respondeu · há Xd". **Ressalva honesta**: a org de teste não tinha, no momento, nenhum lead com resposta há menos de 24h — o estado verde "dentro de 24h" foi confirmado só por leitura de código (lógica idêntica ao plano), não visualmente ao vivo.

---

### Task 3: `Leads.tsx` — filtro "Dentro da janela de 24h"

**Files:**
- Modify: `src/features/leads/Leads.tsx`

**Contexto:** `lastWaReplyByLead` já existe (`:871-874`), calculado a partir de `lastWaReplyData` que só cobre a PÁGINA atual de `leads` (a paginação é server-side). Um filtro "mostrar só dentro da janela" filtrando client-side essa página já carregada é o alcance certo pra esta task (YAGNI: filtrar no servidor exigiria reescrever a query principal de leads pra fazer JOIN com `whatsapp_messages`, bem mais invasivo, sem pedido explícito pra isso).

- [x] **Step 1: Releia o bloco de filtros-pill** (`:1645-1749`) e o estado de paginação/filtros ao redor (`resetPagination`, `clearSelection`, `activeFilterCount` em `:1319-1335`) pra seguir o mesmo padrão exato.

- [x] **Step 2: Novo estado**, junto dos outros filtros boolean:

```tsx
const [within24hFilter, setWithin24hFilter] = useState(false)
```

- [x] **Step 3: Novo botão-pill**, logo após o de "Opt-out WhatsApp" (fim do bloco em `:1749`):

```tsx
<button
  onClick={() => { setWithin24hFilter(v => !v); resetPagination(); clearSelection() }}
  className={`px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
    within24hFilter
      ? 'bg-green-500/10 border-green-500/40 text-green-700 dark:text-green-400'
      : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
  }`}
  title="Só leads que responderam no WhatsApp nas últimas 24h"
>
  Dentro de 24h
</button>
```

- [x] **Step 4: Aplique o filtro** na exibição de `leads` (client-side, sobre a página já carregada — releia como os outros filtros booleanos client-side, se houver algum, são aplicados; se todos os filtros existentes forem server-side via `applyLeadFilters`, aplique este via um `useMemo` separado logo antes da renderização, filtrando por `lastWaReplyByLead.get(lead.id)` dentro de 24h). Ajuste também `activeFilterCount` e qualquer lógica de "limpar filtros" (`clearAllFilters`) pra incluir este novo. **Correção extra do implementador, não prevista no plano**: `onToggle` do `LeadRow` (shift-click range select) passou a receber `visibleLeads.map(l => l.id)` em vez de `leads.map(l => l.id)` — com o filtro ativo, usar a lista não-filtrada calcularia o intervalo do shift-click errado. Também adicionado um estado vazio dedicado ("Nenhum lead dentro da janela de 24h") em vez do genérico com CTAs de adicionar/buscar, que seriam enganosas aqui.

**Atenção**: como `lastWaReplyByLead` só é calculado para os leads já na página carregada, este filtro reduz o que já está na tela — não busca mais leads de outras páginas. Se isso for uma limitação relevante, documente no `title` do botão ou deixe como está (aceitável pra v1, sem pedido explícito de filtro server-side).

- [x] **Step 5: `pnpm build`** limpo.

- [x] **Step 6: Verificação visual real** — org "DizPara Admin" (77 leads reais): botão aparece no lugar certo, alterna visualmente (verde quando ativo), `activeFilterCount` reage corretamente ("1 filtro ativo"), lista foi de 20 pra 0 ao ativar (confirmado como resultado correto — só 1 lead da página tem badge de resposta, e está fora da janela, consistente com o achado das Tasks 2/4).

- [x] **Step 7: Commit** (`52f6549`)

---

### Task 4: Kanban — badge "dentro de 24h" no card

**Files:**
- Modify: `src/features/pipeline/components/KanbanColumn.tsx`
- Modify: `src/features/pipeline/components/KanbanCard.tsx`

**Contexto:** o Kanban não busca nada de WhatsApp hoje. `channelMap` (`KanbanColumn.tsx:84-109`) é o precedente exato a copiar — query em lote por `leadIds` da coluna, guardada num `Map`, passada como prop nova pro `KanbanCard`.

- [x] **Step 1: Releia `KanbanColumn.tsx` inteiro**, com atenção especial ao bloco `channelMap` (`:84-109`) — confirme a query real (`queryKey`, fonte de `leadIds`) pra replicar o padrão exato, e o ponto onde `KanbanCard` é renderizado (`:246-258`).

- [x] **Step 2: Query em lote**, seguindo o padrão de `channelMap`, usando a RPC org-wide já existente (`get_leads_last_whatsapp_reply` — aqui NÃO precisa da versão instance-scoped da Task 1, o Kanban é uma visão geral, mesmo raciocínio de `Leads.tsx`):

```tsx
// Mesmo padrao de channelMap acima -- busca em lote por leadIds da coluna.
// Usa a RPC org-wide (get_leads_last_whatsapp_reply, migration 290), nao a
// instance-scoped (migration 526, so pro wizard) -- o Kanban e visao geral,
// mesmo raciocinio ja usado em Leads.tsx.
const { data: lastWaReplyData } = useQuery<{ lead_id: string; last_reply_at: string }[]>({
  queryKey: ['leads-last-whatsapp-reply', orgId, leadIds.join(',')],
  queryFn: async () => {
    const { data, error } = await supabase.rpc('get_leads_last_whatsapp_reply' as never, { p_lead_ids: leadIds } as never)
    if (error) throw error
    return (data ?? []) as { lead_id: string; last_reply_at: string }[]
  },
  enabled: leadIds.length > 0,
})
const within24hSet = useMemo(() => {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000
  return new Set(
    (lastWaReplyData ?? [])
      .filter(r => new Date(r.last_reply_at).getTime() >= cutoff)
      .map(r => r.lead_id),
  )
}, [lastWaReplyData])
```

Ajuste `leadIds`/`orgId` pros nomes reais de variável já usados em `channelMap` (releia antes de escrever — pode ser `leads.map(l => l.id)` inline, ou uma variável já memoizada).

- [x] **Step 3: Passe como prop nova pro `KanbanCard`**, ao lado de `channels`:

```tsx
<KanbanCard
  ...
  channels={channelMap.get(lead.id)}
  isWithin24h={within24hSet.has(lead.id)}
  ...
/>
```

- [x] **Step 4: `KanbanCard.tsx`** — nova prop na interface (`:9-18`) (destructurada também na assinatura da função, `isWithin24h = false`, necessário pra prop chegar ao JSX — não estava explícito no plano):

```tsx
interface KanbanCardProps {
  ...
  channels?: Set<string>
  isWithin24h?: boolean
  ...
}
```

E renderize um indicador pequeno no mesmo bloco de `channels` (`:117-130`), só quando `isWithin24h`:

```tsx
{isWithin24h && (
  <span title="Respondeu no WhatsApp nas últimas 24h">
    <ChatCircleDots size={11} weight="fill" className="text-green-500 opacity-80" />
  </span>
)}
```

Confirme que `ChatCircleDots` (Phosphor) já está importado ou importe.

- [x] **Step 5: `pnpm build`** limpo.

- [x] **Step 6: Verificação visual real** — org "DizPara Admin", `/pipeline`: 32 cards carregados, zero erros de console, zero badges (caso negativo confirmado — nenhum lead da org tem resposta há menos de 24h no momento, consistente com o mesmo achado das Tasks 2/3). **Não confirmado visualmente**: o ícone realmente aparecendo (nenhum exemplo positivo disponível na org de teste) — limitação de dados, não de lógica (idêntica à já commitada em `LeadRow.tsx`/`Leads.tsx`).

- [x] **Step 7: Commit** (`0e2b889`)

---

### Task 5: Wizard — badge + filtro no recipient picker (canal Meta oficial)

**Files:**
- Modify: `src/features/campaigns/components/CampaignCreateModal.tsx`

**Contexto:** aqui a precisão importa de verdade — usa a RPC instance-scoped da Task 1, filtrada pela conexão que vai efetivamente disparar (`selectedMetaInstanceId`). Só faz sentido mostrar isso quando o canal é Meta oficial (Evolution não tem essa restrição de janela).

- [x] **Step 1: Releia o recipient picker real** (`displayLeads.map(lead => {...})`, procure a string "Selecione os leads que receberão esta campanha" pra achar o bloco atualizado — números de linha de hoje cedo podem ter mudado). Confirme `selectedMetaInstanceId` e `waProvider` já em escopo (ambos usados por outras partes do arquivo, Bloco 4).

- [x] **Step 2: Query em lote**, só quando `waProvider === 'meta_official'`:

```tsx
// So relevante pro canal Meta oficial -- Evolution nao tem janela de 24h.
// Usa a RPC instance-scoped (migration 526), filtrada pela conexao que vai
// EFETIVAMENTE disparar -- diferente da RPC org-wide usada em Leads.tsx/
// Kanban, aqui precisa ser exata: a janela da Meta e por par
// instancia+telefone, um lead pode ter respondido pra OUTRO numero da
// mesma org e mesmo assim falhar aqui.
const { data: within24hDataWizard } = useQuery<{ lead_id: string; last_reply_at: string }[]>({
  queryKey: ['leads-last-whatsapp-reply-instance', selectedMetaInstanceId, displayLeads.map(l => l.id).join(',')],
  queryFn: async () => {
    const { data, error } = await supabase.rpc('get_leads_last_whatsapp_reply_by_instance' as never, {
      p_lead_ids: displayLeads.map(l => l.id),
      p_instance_id: selectedMetaInstanceId,
    } as never)
    if (error) throw error
    return (data ?? []) as { lead_id: string; last_reply_at: string }[]
  },
  enabled: waProvider === 'meta_official' && !!selectedMetaInstanceId && displayLeads.length > 0,
})
const within24hSetWizard = useMemo(() => {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000
  return new Set(
    (within24hDataWizard ?? [])
      .filter(r => new Date(r.last_reply_at).getTime() >= cutoff)
      .map(r => r.lead_id),
  )
}, [within24hDataWizard])
```

- [x] **Step 3: Badge por lead**, no `.map()` de `displayLeads`, junto de onde o nome/contato do lead já é exibido — só quando `waProvider === 'meta_official'`:

```tsx
{waProvider === 'meta_official' && within24hSetWizard.has(lead.id) && (
  <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400 font-medium flex-shrink-0">
    dentro de 24h
  </span>
)}
```

- [x] **Step 4: Filtro/atalho**, mesmo espírito do já existente "🔥 Só quentes" (`:3580-3596`, seleciona só leads com score 71+) — um botão "📨 Só dentro de 24h" que seleciona só os leads com `within24hSetWizard.has(lead.id)`, visível só quando `waProvider === 'meta_official'` e `within24hSetWizard.size > 0`:

```tsx
{waProvider === 'meta_official' && within24hSetWizard.size > 0 && (
  <button
    type="button"
    onClick={() => {
      const next = new Set(selectedLeads)
      displayLeads.forEach(l => { if (within24hSetWizard.has(l.id)) next.add(l.id) })
      setSelectedLeads(next)
    }}
    className="text-xs font-semibold whitespace-nowrap px-2 py-0.5 rounded-md bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400 border border-green-300/60 dark:border-green-800 hover:bg-green-200 dark:hover:bg-green-900/50 transition-colors"
    title="Selecionar só os leads dentro da janela de 24h"
  >
    📨 Só dentro de 24h
  </button>
)}
```

Posicione ao lado do botão "🔥 Só quentes" já existente, mesmo padrão visual.

- [x] **Step 5: `pnpm build`** limpo.

- [x] **Step 6: Verificação visual real** — org "DizPara Admin", canal WhatsApp API Meta: RPC disparou só pra esse canal (confirmado via rede) e trouxe o mesmo lead/instância/timestamp da Task 1 (`80f528ce-886d-4030-b36f-be0fbca8d18d` / `e18c0700-7e62-430d-ad36-6e98b527fe58`, resposta de `2026-09-21T17:22:45+00:00`, ~48.5h antes do teste) — corretamente FORA da janela de 24h, então nem o badge nem o botão apareceram pra esse lead (comportamento certo, não bug). **Não confirmado visualmente**: o caso POSITIVO (badge verde renderizado) — nenhum lead na org de teste tem resposta real dentro das últimas 24h no momento do teste, mesma limitação de dado já registrada nas Tasks 2-4.

- [x] **Step 7: Commit** (`4ee3c69`, verificado via `git show` pelo controller — diff bate exatamente com os Steps 2-4 desta task)

---

### Task 6: Deploy e verificação final

- [x] **Step 1:** Confirmado — todos os commits (`a21aca4`, `0e2b889`, `52f6549`, `4ee3c69`, mais os de doc `7ef61c6`/`d766d52`/`d6d828c`/`2117b0d`) já estavam em `origin/main`; `git status` limpo antes do deploy.

- [x] **Step 2:** Migration 526 já aplicada e verificada na Task 1 (grants corretos nas 3 roles, teste funcional via sessão JWT simulada). Nada pendente.

- [x] **Step 3: Deploy do frontend disparado via Easypanel** (`GET /api/deploy/...`, build concluído em ~2min30s — hash do bundle principal mudou de `index-D30or1vg.js` pra `index-oH-3QLy7.js`). **Verificação por string literal real nos 3 chunks lazy-loaded relevantes** (não só pelo hash do bundle principal):
  - `assets/Leads-DbvSlP-f.js`: contém `"Dentro de 24h"` (texto do filtro), `"Nenhum lead dentro da janela de 24h"` (empty state) e a RPC `get_leads_last_whatsapp_reply`.
  - `assets/Pipeline-Q3muX1N2.js`: contém `ChatCircleDots` (ícone do Kanban) e a mesma RPC org-wide.
  - `assets/CampaignCreateModal-fhX2R3K0.js`: contém `"dentro de 24h"` (badge+botão do wizard) e a RPC nova instance-scoped `get_leads_last_whatsapp_reply_by_instance`.
  - `KanbanColumn.tsx`/`KanbanCard.tsx` não geram chunk próprio — foram bundlados dentro do chunk da rota `Pipeline`, confirmado pela presença do `ChatCircleDots` nele.

- [x] **Step 4: Verificação funcional real em produção**, org "DizPara Admin", via Playwright (login real, `santoosvictor447@gmail.com`):
  - **Leads**: botão "Dentro de 24h" presente e funcional — ao clicar, mostra o empty state dedicado "Nenhum lead dentro da janela de 24h" (caso negativo correto: nenhum lead da org tem resposta real nas últimas 24h no momento do teste, mesma limitação de dado das Tasks 2-3).
  - **Kanban** (`/pipeline`): página carrega normalmente, 0 erros de console, cards renderizando (caso negativo consistente com a Task 4 — nenhum lead qualifica pro ícone agora).
  - **Wizard**: fluxo completo Canal (3 cards, "WhatsApp API Meta" habilitado e selecionável) → Mensagem (instância `meta-1333247149872650` auto-selecionada, "100% Saudável") → Destinatários (0 erros de console, botão "🔥 Só quentes" presente, botão "📨 Só dentro de 24h" corretamente AUSENTE porque `within24hSetWizard.size === 0` no momento — mesmo caso negativo da Task 5). Nenhuma campanha foi de fato criada (fluxo interrompido na Etapa 3, sem submeter) — zero lixo deixado em produção.
  - Todos os 3 pontos consistentes entre si: mesma limitação de dado (nenhum lead com resposta real dentro de 24h agora) explica a ausência do caso positivo nos 3 lugares — não é 3 bugs, é 1 fato do dado de teste, já sinalizado em cada task individual.

- [x] **Step 5:** Plano marcado como `STATUS: CONCLUÍDO` (ver linha no topo do documento).

---

## Verificação (resumo)

- **Task 1:** RPC retorna certo pra instância certa, vazio pra instância errada/de outra org; grants corretos nas 3 roles.
- **Task 2:** badge muda de verde pra cinza cruzando a marca de 24h (teste com um lead que respondeu há mais e outro há menos de 24h, se a org de teste tiver os dois).
- **Task 3:** filtro reduz a lista visível aos leads com badge verde.
- **Task 4:** ícone aparece no card certo, ausente nos outros.
- **Task 5:** badge e botão de seleção rápida só aparecem em canal Meta, com o dado certo pra ESSA instância especificamente (não misturado com resposta a outra conexão da mesma org).
- **Task 6:** deploy verificado por conteúdo real, não por hash.

## Fora de escopo (decidido, não esquecido)

- **Filtro server-side em `Leads.tsx`** — o filtro desta v1 é client-side, sobre a página já carregada. Filtrar no servidor exigiria reescrever a query principal de leads com JOIN em `whatsapp_messages`, mudança bem mais invasiva sem pedido explícito.
- **Seletor de template por passo de sequência, botões/carrossel de template** — follow-ups já registrados em planos anteriores desta sessão, sem relação direta com este.
