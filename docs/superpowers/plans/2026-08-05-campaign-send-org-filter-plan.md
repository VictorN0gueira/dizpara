# Envio de Campanha Filtrado por Org Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deixar o "Enviar agora" de `/admin/campanhas` disparar pra toda a audiência (padrão, igual hoje) OU só pra organizações específicas + opcionalmente leads da Landing — útil pra testar um template antes de mandar pra todo mundo.

**Architecture:** `platform_campaign_audience()` ganha dois parâmetros opcionais (`p_org_ids`, `p_include_landing_leads`) com defaults que preservam o comportamento atual quando chamada sem argumentos. `send-platform-campaign` (GET de contagem e POST de envio) repassa esses filtros pra RPC. O botão "Enviar agora" abre um modal novo (`SendCampaignModal`) com seleção de modo, ao invés do diálogo de confirmação genérico de hoje.

**Tech Stack:** Supabase Postgres (migration), Deno Edge Function, React + TypeScript.

---

### Task 1: Migration 447 — `platform_campaign_audience()` ganha filtro de org

**Files:**
- Create: `supabase/migrations/447_campaign_audience_org_filter.sql`

**Contexto:** a função atual (migration 442, corrigida na 444) não tem parâmetros. Postgres trata funções com listas de parâmetros diferentes como *overloads distintos* — criar a nova versão de 2 parâmetros sem remover a de 0 parâmetros deixaria uma chamada `platform_campaign_audience()` ambígua (duas funções bateriam). Por isso o `DROP FUNCTION` explícito vem primeiro.

- [ ] **Step 1: Escrever a migration**

```sql
-- Envio de campanha filtrado por org (testes controlados) — ver
-- docs/superpowers/specs/2026-08-05-campaign-send-org-filter-design.md.
--
-- DROP explícito antes do CREATE: a versão antiga (0 parâmetros) e a nova
-- (2 parâmetros, ambos com DEFAULT) são overloads DISTINTOS pro Postgres —
-- sem o DROP, uma chamada platform_campaign_audience() no futuro ficaria
-- ambígua entre as duas.
DROP FUNCTION IF EXISTS public.platform_campaign_audience();

-- p_org_ids IS NULL (omitido) → sem restrição de org, igual comportamento
-- de hoje. p_org_ids preenchido (mesmo com array vazio) → só perfis dessas
-- orgs — array vazio restringe pra ZERO perfis, de propósito (é o caso de
-- "modo orgs específicas, nada selecionado ainda").
-- p_include_landing_leads = false → a branch de landing_leads é omitida.
CREATE FUNCTION public.platform_campaign_audience(
  p_org_ids uuid[] DEFAULT NULL,
  p_include_landing_leads boolean DEFAULT true
)
RETURNS TABLE (email text, origin text, ref_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH profile_emails AS (
    SELECT u.email::text AS email, p.id AS profile_id
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    WHERE p.email_marketing_opt_in = true AND u.email IS NOT NULL
      AND (p_org_ids IS NULL OR p.org_id = ANY(p_org_ids))
  ),
  combined AS (
    SELECT lower(pe.email) AS email_lower, pe.email AS email_out, 'profile'::text AS origin_out, pe.profile_id AS ref_id_out
    FROM profile_emails pe
    UNION ALL
    SELECT lower(ll.email), ll.email, 'landing_lead'::text, ll.id
    FROM public.landing_leads ll
    WHERE p_include_landing_leads = true
      AND ll.subscribed_newsletter = true AND ll.unsubscribed = false
  )
  SELECT DISTINCT ON (c.email_lower) c.email_out, c.origin_out, c.ref_id_out
  FROM combined c
  ORDER BY c.email_lower, (c.origin_out = 'profile') DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.platform_campaign_audience(uuid[], boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_campaign_audience(uuid[], boolean) TO service_role;
```

- [ ] **Step 2: Commit (deploy fica pro Task 5)**

```bash
git add supabase/migrations/447_campaign_audience_org_filter.sql
git commit -m "feat(db): platform_campaign_audience() ganha filtro opcional de org + leads da Landing"
```

---

### Task 2: `src/lib/admin.ts` — helpers ganham filtros opcionais

**Files:**
- Modify: `src/lib/admin.ts`

**Contexto crítico:** a distinção entre "parâmetro omitido" (`undefined`) e "array vazio" tem que sobreviver até a Edge Function. `orgIds === undefined` → não manda o parâmetro (modo "todos"). `orgIds` é um array, mesmo `[]` → manda o parâmetro presente (modo "orgs específicas", inclusive com zero selecionadas).

- [ ] **Step 1: Substituir `getPlatformCampaignAudienceCount`**

Localizar:

```typescript
export async function getPlatformCampaignAudienceCount(): Promise<number> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-platform-campaign?count=true`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${session.access_token}` },
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro ao contar audiência')
  }
  const data = await res.json()
  return data.count as number
}
```

Substituir por:

```typescript
export async function getPlatformCampaignAudienceCount(orgIds?: string[], includeLandingLeads?: boolean): Promise<number> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const params = new URLSearchParams({ count: 'true' })
  // orgIds !== undefined (mesmo []) → modo "orgs específicas": manda o
  // parâmetro presente. orgIds === undefined → modo "todos": omite, a
  // Edge Function trata ausência como null (sem restrição).
  if (orgIds !== undefined) params.set('org_ids', orgIds.join(','))
  if (includeLandingLeads !== undefined) params.set('include_landing_leads', String(includeLandingLeads))

  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-platform-campaign?${params.toString()}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${session.access_token}` },
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro ao contar audiência')
  }
  const data = await res.json()
  return data.count as number
}
```

- [ ] **Step 2: Substituir `sendPlatformCampaign`**

Localizar:

```typescript
export async function sendPlatformCampaign(templateId: string): Promise<PlatformCampaignSendResult> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-platform-campaign`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ template_id: templateId }),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro ao enviar campanha')
  }
  return res.json()
}
```

Substituir por:

```typescript
export async function sendPlatformCampaign(templateId: string, orgIds?: string[], includeLandingLeads?: boolean): Promise<PlatformCampaignSendResult> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida')

  const body: Record<string, unknown> = { template_id: templateId }
  // Mesma regra da contagem: só inclui a chave se o chamador passou algo
  // (mesmo array vazio) — omitir a chave por completo é o que sinaliza
  // "modo todos" pro lado do servidor.
  if (orgIds !== undefined) body.org_ids = orgIds
  if (includeLandingLeads !== undefined) body.include_landing_leads = includeLandingLeads

  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-platform-campaign`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Erro ao enviar campanha')
  }
  return res.json()
}
```

- [ ] **Step 3: Build local**

Run: `pnpm build`
Expected: sem erros de TypeScript (os novos parâmetros são opcionais, as chamadas existentes em `AdminCampaigns.tsx` continuam válidas sem alteração nenhuma até o Task 4).

- [ ] **Step 4: Commit**

```bash
git add src/lib/admin.ts
git commit -m "feat(admin): getPlatformCampaignAudienceCount/sendPlatformCampaign aceitam filtro de org"
```

---

### Task 3: `send-platform-campaign` — parsear e repassar os filtros

**Files:**
- Modify: `supabase/functions/send-platform-campaign/index.ts`

- [ ] **Step 1: GET (contagem) — parsear `org_ids`/`include_landing_leads` da query string**

Localizar:

```typescript
  // ── GET ?count=true — só a contagem da audiência, sem enviar ─────────────
  if (req.method === 'GET') {
    const { data: audience, error: audErr } = await ctx.adminClient.rpc('platform_campaign_audience')
    if (audErr) return jsonResponse({ error: 'Erro ao calcular audiência: ' + audErr.message }, 500, req)
    return jsonResponse({ count: ((audience ?? []) as AudienceRow[]).length }, 200, req)
  }
```

Substituir por:

```typescript
  // ── GET ?count=true — só a contagem da audiência, sem enviar ─────────────
  if (req.method === 'GET') {
    // org_ids ausente da query string → null (sem restrição, "modo todos").
    // Presente (mesmo string vazia, de um array [] no cliente) → filtra,
    // inclusive pra zero perfis se nenhum UUID válido sobrar depois do filter.
    const orgIdsRaw = url.searchParams.get('org_ids')
    const orgIds = orgIdsRaw === null ? null : orgIdsRaw.split(',').filter(s => isValidUuid(s))
    const includeLandingLeadsRaw = url.searchParams.get('include_landing_leads')
    const includeLandingLeads = includeLandingLeadsRaw === null ? true : includeLandingLeadsRaw !== 'false'

    const { data: audience, error: audErr } = await ctx.adminClient.rpc('platform_campaign_audience', {
      p_org_ids: orgIds,
      p_include_landing_leads: includeLandingLeads,
    })
    if (audErr) return jsonResponse({ error: 'Erro ao calcular audiência: ' + audErr.message }, 500, req)
    return jsonResponse({ count: ((audience ?? []) as AudienceRow[]).length }, 200, req)
  }
```

- [ ] **Step 2: POST (envio) — parsear `org_ids`/`include_landing_leads` do body**

Localizar:

```typescript
  let templateId: string | undefined
  try {
    const body = await req.json()
    templateId = body?.template_id
  } catch {
    return jsonResponse({ error: 'JSON inválido' }, 400, req)
  }
  if (!isValidUuid(templateId)) return jsonResponse({ error: 'template_id inválido' }, 400, req)
```

Substituir por:

```typescript
  let templateId: string | undefined
  let orgIds: string[] | null = null
  let includeLandingLeads = true
  try {
    const body = await req.json()
    templateId = body?.template_id
    // Array.isArray true mesmo pra [] — é exatamente o que diferencia
    // "modo orgs específicas com zero selecionadas" de "chave ausente"
    // (undefined no cliente, corpo sem essa chave, Array.isArray false).
    if (Array.isArray(body?.org_ids)) {
      orgIds = (body.org_ids as unknown[]).filter((v): v is string => isValidUuid(v))
    }
    if (typeof body?.include_landing_leads === 'boolean') {
      includeLandingLeads = body.include_landing_leads
    }
  } catch {
    return jsonResponse({ error: 'JSON inválido' }, 400, req)
  }
  if (!isValidUuid(templateId)) return jsonResponse({ error: 'template_id inválido' }, 400, req)
```

- [ ] **Step 3: Repassar os filtros na chamada da RPC no envio real**

Localizar:

```typescript
  const { data: audienceRaw, error: audErr } = await ctx.adminClient.rpc('platform_campaign_audience')
  if (audErr) return jsonResponse({ error: 'Erro ao calcular audiência: ' + audErr.message }, 500, req)
  const audience = (audienceRaw ?? []) as AudienceRow[]
```

Substituir por:

```typescript
  const { data: audienceRaw, error: audErr } = await ctx.adminClient.rpc('platform_campaign_audience', {
    p_org_ids: orgIds,
    p_include_landing_leads: includeLandingLeads,
  })
  if (audErr) return jsonResponse({ error: 'Erro ao calcular audiência: ' + audErr.message }, 500, req)
  const audience = (audienceRaw ?? []) as AudienceRow[]
```

- [ ] **Step 4: Verify**

Read the modified file back and confirm: (a) the GET branch and POST branch both build `orgIds`/`includeLandingLeads` correctly per the rules above, (b) both RPC calls (`GET` count and the real send) pass `{ p_org_ids: orgIds, p_include_landing_leads: includeLandingLeads }`, (c) no other part of the file (attachment fetch, circuit breaker, unsubscribe handling) was touched. This file cannot be built/type-checked locally (Deno file), so a careful manual read-back is the verification here.

- [ ] **Step 5: Commit (deploy fica pro Task 5)**

```bash
git add supabase/functions/send-platform-campaign/index.ts
git commit -m "feat(email): send-platform-campaign repassa filtro de org/landing-leads pra RPC"
```

---

### Task 4: `SendCampaignModal` em `AdminCampaigns.tsx`

**Files:**
- Modify: `src/pages/admin/AdminCampaigns.tsx`

**Contexto:** `TemplateRow` hoje chama `confirm()` (de `useAlertDialog`, um `AlertDialog` genérico) direto no `handleSendClick`. Isso não comporta uma lista de checkboxes, então vira um `Dialog` customizado próprio (`SendCampaignModal`), igual ao `TemplateModal` já existente no mesmo arquivo. `useQuery` e `supabase` já estão importados no topo do arquivo.

- [ ] **Step 1: Substituir `TemplateRow` inteiro**

Localizar a função `TemplateRow` completa (do `function TemplateRow({` até o `}` que a fecha, logo antes de `function TemplateModal({`) e substituir por:

```tsx
function TemplateRow({
  template, onEdit, onDelete, onSent,
}: {
  template: DbPlatformCampaignTemplate
  onEdit: () => void
  onDelete: () => void
  onSent: () => void
}) {
  const { confirm, dialog } = useAlertDialog()
  const [counting, setCounting] = useState(false)
  const [audienceCount, setAudienceCount] = useState<number | null>(null)
  const [showSendModal, setShowSendModal] = useState(false)

  async function checkCount(): Promise<number> {
    setCounting(true)
    try {
      const count = await getPlatformCampaignAudienceCount()
      setAudienceCount(count)
      return count
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao contar audiência')
      throw e
    } finally {
      setCounting(false)
    }
  }

  return (
    <div className="px-5 py-3 flex items-center gap-3 text-sm">
      {dialog}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="font-semibold truncate">{template.subject}</p>
          <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
            {CATEGORY_LABELS[template.category]}
          </span>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Criado em {new Date(template.created_at).toLocaleDateString('pt-BR')}
          {audienceCount !== null && ` · ${audienceCount} destinatário${audienceCount !== 1 ? 's' : ''} agora`}
        </p>
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        <Button size="sm" variant="ghost" onClick={checkCount} disabled={counting} title="Ver quantos vão receber">
          {counting ? <CircleNotch size={12} className="animate-spin" /> : <Users size={12} />}
        </Button>
        <Button size="sm" variant="ghost" onClick={onEdit} title="Editar template">
          <PencilSimple size={12} />
        </Button>
        <Button size="sm" variant="outline" onClick={onDelete} title="Excluir template">
          <Trash size={12} />
        </Button>
        <Button size="sm" onClick={() => setShowSendModal(true)}>
          <PaperPlaneTilt size={12} />
          Enviar agora
        </Button>
      </div>
      <SendCampaignModal
        open={showSendModal}
        template={template}
        onClose={() => setShowSendModal(false)}
        onSent={onSent}
      />
    </div>
  )
}
```

- [ ] **Step 2: Adicionar o componente `SendCampaignModal`**

Logo depois do fechamento de `TemplateRow` (antes de `function TemplateModal({`), adicionar:

```tsx
interface OrgLite { id: string; name: string }

function SendCampaignModal({
  open, template, onClose, onSent,
}: {
  open: boolean
  template: DbPlatformCampaignTemplate
  onClose: () => void
  onSent: () => void
}) {
  const [mode, setMode] = useState<'todos' | 'orgs'>('todos')
  const [selectedOrgIds, setSelectedOrgIds] = useState<Set<string>>(new Set())
  const [includeLandingLeads, setIncludeLandingLeads] = useState(true)
  const [count, setCount] = useState<number | null>(null)
  const [counting, setCounting] = useState(false)
  const [sending, setSending] = useState(false)

  const { data: orgs = [] } = useQuery<OrgLite[]>({
    queryKey: ['admin-campaign-send-orgs'],
    queryFn: async () => {
      const { data, error } = await supabase.from('organizations').select('id, name').order('name')
      if (error) throw error
      return (data ?? []) as OrgLite[]
    },
    enabled: open,
  })

  // undefined em modo 'todos' (parâmetro omitido, RPC trata como null/sem
  // restrição); array (mesmo vazio) em modo 'orgs' — ver Task 2/3 pra por
  // que isso não pode virar null quando a seleção está vazia.
  const orgIdsParam = mode === 'orgs' ? Array.from(selectedOrgIds) : undefined
  const includeLandingParam = mode === 'orgs' ? includeLandingLeads : undefined

  async function refreshCount() {
    setCounting(true)
    try {
      const c = await getPlatformCampaignAudienceCount(orgIdsParam, includeLandingParam)
      setCount(c)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao contar audiência')
    } finally {
      setCounting(false)
    }
  }

  useEffect(() => {
    if (open) refreshCount()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, includeLandingLeads, selectedOrgIds])

  useEffect(() => {
    if (!open) {
      setMode('todos')
      setSelectedOrgIds(new Set())
      setIncludeLandingLeads(true)
      setCount(null)
    }
  }, [open])

  function toggleOrg(id: string) {
    setSelectedOrgIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  async function handleConfirm() {
    setSending(true)
    try {
      const result = await sendPlatformCampaign(template.id, orgIdsParam, includeLandingParam)
      toast.success(`Enviado: ${result.success_count}/${result.recipient_count}${result.failure_count > 0 ? ` (${result.failure_count} falha${result.failure_count !== 1 ? 's' : ''})` : ''}`)
      onSent()
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao enviar')
    } finally {
      setSending(false)
    }
  }

  const nothingToSend = mode === 'orgs' && selectedOrgIds.size === 0 && !includeLandingLeads

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Enviar campanha agora?</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            &quot;{template.subject}&quot; será enviado agora mesmo. Esta ação não pode ser desfeita.
          </p>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="radio" checked={mode === 'todos'} onChange={() => setMode('todos')} />
              Enviar pra todos os destinatários
            </label>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="radio" checked={mode === 'orgs'} onChange={() => setMode('orgs')} />
              Enviar só pra orgs específicas (teste)
            </label>
          </div>
          {mode === 'orgs' && (
            <div className="space-y-2 pl-6 border-l-2">
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {orgs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Nenhuma organização encontrada.</p>
                ) : (
                  orgs.map(o => (
                    <label key={o.id} className="flex items-center gap-2 text-sm cursor-pointer">
                      <input type="checkbox" checked={selectedOrgIds.has(o.id)} onChange={() => toggleOrg(o.id)} />
                      {o.name}
                    </label>
                  ))
                )}
              </div>
              <label className="flex items-center gap-2 text-sm cursor-pointer pt-2 border-t">
                <input
                  type="checkbox"
                  checked={includeLandingLeads}
                  onChange={e => setIncludeLandingLeads(e.target.checked)}
                />
                Incluir também leads da Landing
              </label>
            </div>
          )}
          <p className="text-sm font-semibold">
            {counting
              ? <CircleNotch size={14} className="animate-spin inline" />
              : `${count ?? 0} destinatário${count !== 1 ? 's' : ''}`}
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={sending}>Cancelar</Button>
          <Button onClick={handleConfirm} disabled={sending || counting || nothingToSend}>
            {sending ? <CircleNotch size={14} className="animate-spin" /> : <PaperPlaneTilt size={14} />}
            Enviar agora
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
```

- [ ] **Step 3: Build local**

Run: `pnpm build`
Expected: sem erros de TypeScript.

- [ ] **Step 4: Rodar toda a suíte de testes**

Run: `pnpm test`
Expected: todos os testes passam (este task não mexe em arquivo de teste).

- [ ] **Step 5: Commit**

```bash
git add src/pages/admin/AdminCampaigns.tsx
git commit -m "feat(admin): modal de envio com filtro de org (teste controlado)"
```

---

### Task 5: Deploy e verificação ao vivo

- [ ] **Step 1: Push**

```bash
git status -sb
git push origin main
```

- [ ] **Step 2: Deploy da migration 447**

SFTP do arquivo pra `/root/447_org_filter.sql` (path relativo, jail do SFTP), dry-run:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'BEGIN;' -f /dev/stdin -c 'ROLLBACK;' < /root/447_org_filter.sql
```

Depois aplicar de verdade:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f /dev/stdin < /root/447_org_filter.sql
```

Confirmar que a função nova existe com a assinatura certa e que a chamada sem argumentos continua funcionando igual antes:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT count(*) FROM public.platform_campaign_audience();"
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT proname, pronargs FROM pg_proc WHERE proname = 'platform_campaign_audience';"
```

Expected: a primeira query devolve a mesma contagem de antes desta mudança (audiência completa, sem filtro); a segunda mostra 1 linha só, `pronargs = 2`.

- [ ] **Step 3: Deploy da Edge Function**

Backup do arquivo atual no servidor, SFTP do novo `index.ts` (path relativo, mover via `ssh exec`) pra `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/send-platform-campaign/index.ts`, depois:

```bash
cd /etc/easypanel/projects/dizpara/supabase/code/supabase/code
docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions
docker inspect dizpara_supabase-functions-1 --format "{{.State.Status}}"
```

Expected: `running`.

- [ ] **Step 4: Deploy do frontend**

Disparar deploy do `dizpara-front` → aguardar container saudável → comparar hash do bundle servido com o `pnpm build` local mais recente.

- [ ] **Step 5: Verificação ao vivo — modo "todos" (regressão)**

Logar como superadmin, editar um template existente, clicar "Enviar agora": confirmar que abre o modal novo com "Enviar pra todos os destinatários" já marcado por padrão e a contagem batendo com a audiência completa (mesmo número de antes desta mudança). Cancelar sem enviar.

- [ ] **Step 6: Verificação ao vivo — modo "orgs específicas"**

Clicar "Enviar agora" de novo, mudar pro modo "orgs específicas", marcar só a própria org de teste, desmarcar "Incluir também leads da Landing", confirmar que a contagem muda pra refletir só os perfis opt-in dessa org. Marcar o checkbox de novo e confirmar que a contagem sobe (se houver leads da Landing cadastrados). Disparar o envio e confirmar no banco:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT * FROM public.platform_campaign_sends ORDER BY sent_at DESC LIMIT 1;"
```

Expected: `recipient_count` bate com o número mostrado no modal antes do envio.

- [ ] **Step 7: Verificação ao vivo — zero orgs selecionadas bloqueia o envio**

No modo "orgs específicas", com nenhuma org marcada e "Incluir também leads da Landing" desmarcado, confirmar que o botão "Enviar agora" fica desabilitado (não é possível disparar um envio de zero destinatários por engano).
