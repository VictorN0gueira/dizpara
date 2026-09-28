# Migrar conexão WhatsApp oficial pra outro Gerenciador de Negócios — Plano de Implementação

> **Para quem for executar:** use o skill `subagent-driven-development` (recomendado) ou `executing-plans` pra rodar este plano tarefa por tarefa. Os passos usam checkbox (`- [ ]`) pra acompanhamento.

**Goal:** Dar ao admin/dono da organização (e ao superadmin da plataforma, via painel admin) um jeito de desregistrar um número WhatsApp oficial (Meta) da conexão atual, liberando-o pra ser reconectado escolhendo outro Gerenciador de Negócios — sem precisar de acesso direto à Graph API.

**Architecture:** Um helper compartilhado (`_shared/whatsapp/deregister-number.ts`) concentra a lógica de negócio (checagem de campanha ativa + chamada à Graph API + atualização do banco); dois pontos de entrada reusam esse helper: `manage-whatsapp-instance` (organização, JWT do próprio usuário) e `admin-actions` (superadmin, `service_role`, mesmo padrão de `reconcileMetaWebhook`). Cada ponto de entrada já resolve e valida a instância (com o escopo de org correto pra cada caso) *antes* de chamar o helper — o helper em si não faz nenhuma decisão de permissão/escopo, só executa a ação sobre a instância que recebe.

**Tech Stack:** Deno (Supabase Edge Functions), Postgres/PostgREST, React + TanStack Query (frontend), Graph API da Meta (`POST /{phone_number_id}/deregister`).

---

## ⚠️ Pré-requisito obrigatório antes da Tarefa 1

**Não iniciar a Tarefa 1 até confirmar, manualmente e ao vivo, que o fluxo completo funciona.** Isso já está em andamento na sessão que originou este plano — usar a própria org de teste "DizPara Admin" (`1ebf2337-4e4e-4180-839b-3da2a7218f77`):

1. Chamar `POST https://graph.facebook.com/v21.0/{phone_number_id}/deregister` manualmente (Graph API Explorer, com o token do System User) pro número de teste
2. Confirmar que o número fica livre/desconectado na Meta
3. Reconectar via `Conectar API oficial da Meta` no DizPara, escolhendo um Gerenciador de Negócios diferente do original no popup
4. Confirmar que `meta-embedded-signup-callback` (casa por `phone_number_id`, `supabase/functions/meta-embedded-signup-callback/index.ts:295-298`) atualiza a MESMA linha de `whatsapp_instances`, sem duplicar
5. Confirmar que um envio de mensagem real funciona depois da reconexão

Se esse teste revelar que o comportamento da Meta é diferente do assumido neste plano (ex.: o `deregister` exige um corpo diferente, ou o reconnect não deixa escolher outro negócio), **parar e revisar o plano antes de codificar** — não implementar a partir de suposição.

---

## Tarefa 1: Helper compartilhado `deregister-number.ts`

**Arquivos:**
- Criar: `supabase/functions/_shared/whatsapp/deregister-number.ts`
- Teste: `supabase/functions/_shared/whatsapp/deregister-number.test.ts`

- [ ] **Passo 1: Escrever o teste que falha**

```typescript
// supabase/functions/_shared/whatsapp/deregister-number.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { deregisterMetaWhatsappNumber } from './deregister-number.ts'

interface Campaign { id: string; org_id: string; name: string; status: string; whatsapp_instance_id: string | null }
interface Config { campaign_id: string; instance_id: string }
interface Instance { id: string; org_id: string; instance_name: string; phone_number_id: string | null; status: string; webhook_registered: boolean }

interface FakeState {
  campaigns: Campaign[]
  configs: Config[]
  instances: Instance[]
  metaCalls: { path: string; token: string }[]
  metaResponse: { ok: boolean; status: number; rawBody: string }
}

function makeFakeState(overrides: Partial<FakeState> = {}): FakeState {
  return {
    campaigns: [], configs: [], instances: [], metaCalls: [],
    metaResponse: { ok: true, status: 200, rawBody: '{"success":true}' },
    ...overrides,
  }
}

// deno-lint-ignore no-explicit-any
function makeFakeSupabase(state: FakeState): any {
  return {
    rpc(fnName: string, params: Record<string, unknown>) {
      if (fnName === 'get_meta_token') return Promise.resolve({ data: 'fake-token', error: null })
      throw new Error(`rpc inesperada: ${fnName}`)
    },
    from(table: string) {
      const filters: Record<string, unknown> = {}
      const builder = {
        eq(col: string, val: unknown) { filters[col] = val; return builder },
        in(col: string, vals: unknown[]) { filters[`${col}__in`] = vals; return builder },
        select(_cols?: string) { return builder },
        // deno-lint-ignore no-explicit-any
        update(patch: Record<string, any>) {
          return {
            eq(col: string, val: unknown) {
              if (table === 'whatsapp_instances') {
                const target = state.instances.find(i => i.id === val)
                if (target) Object.assign(target, patch)
              }
              return Promise.resolve({ error: null })
            },
          }
        },
        // deno-lint-ignore no-explicit-any
        then(resolve: any) {
          let rows: unknown[] = []
          if (table === 'campaigns') {
            rows = state.campaigns.filter(c => {
              if (filters['whatsapp_instance_id'] !== undefined && c.whatsapp_instance_id !== filters['whatsapp_instance_id']) return false
              const statusIn = filters['status__in'] as string[] | undefined
              if (statusIn && !statusIn.includes(c.status)) return false
              return true
            })
          }
          if (table === 'campaign_instance_configs') {
            rows = state.configs.filter(c => c.instance_id === filters['instance_id'])
          }
          return Promise.resolve(resolve({ data: rows, error: null }))
        },
      }
      return builder
    },
  }
}

const baseInstance = { id: 'i1', org_id: 'o1', instance_name: 'Conexão Teste', phone_number_id: '123456', status: 'connected', webhook_registered: true }

Deno.test('deregisterMetaWhatsappNumber - bloqueia se há campanha enviando vinculada diretamente', async () => {
  const state = makeFakeState({
    campaigns: [{ id: 'c1', org_id: 'o1', name: 'Campanha Ativa', status: 'enviando', whatsapp_instance_id: 'i1' }],
  })
  const supabase = makeFakeSupabase(state)
  const result = await deregisterMetaWhatsappNumber(supabase, baseInstance)
  assertEquals(result.kind, 'blocked_by_campaigns')
  if (result.kind === 'blocked_by_campaigns') {
    assertEquals(result.campaignNames, ['Campanha Ativa'])
  }
})

Deno.test('deregisterMetaWhatsappNumber - bloqueia se há campanha agendada vinculada via campaign_instance_configs', async () => {
  const state = makeFakeState({
    campaigns: [{ id: 'c2', org_id: 'o1', name: 'Campanha Multi', status: 'agendada', whatsapp_instance_id: null }],
    configs: [{ campaign_id: 'c2', instance_id: 'i1' }],
  })
  const supabase = makeFakeSupabase(state)
  const result = await deregisterMetaWhatsappNumber(supabase, baseInstance)
  assertEquals(result.kind, 'blocked_by_campaigns')
})

Deno.test('deregisterMetaWhatsappNumber - sem campanha ativa, chama a Graph API e marca desconectado', async () => {
  const state = makeFakeState()
  state.instances.push({ ...baseInstance })
  const supabase = makeFakeSupabase(state)
  const result = await deregisterMetaWhatsappNumber(supabase, baseInstance)
  assertEquals(result.kind, 'ok')
  assertEquals(state.instances[0].status, 'disconnected')
  assertEquals(state.instances[0].webhook_registered, false)
})

Deno.test('deregisterMetaWhatsappNumber - recusa instância sem phone_number_id', async () => {
  const supabase = makeFakeSupabase(makeFakeState())
  const result = await deregisterMetaWhatsappNumber(supabase, { ...baseInstance, phone_number_id: null })
  assertEquals(result.kind, 'missing_phone_number_id')
})
```

- [ ] **Passo 2: Rodar o teste e confirmar que falha** (o arquivo `deregister-number.ts` ainda não existe)

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read supabase/functions/_shared/whatsapp/deregister-number.test.ts`
Expected: FAIL com "Module not found" ou erro de import

- [ ] **Passo 3: Implementar o helper**

```typescript
// supabase/functions/_shared/whatsapp/deregister-number.ts
//
// Desregistra um número WhatsApp oficial (Meta) da WABA atual, liberando-o
// pra ser reconectado escolhendo outro Gerenciador de Negócios. Motivado por
// achado real (2026-09-28): a Meta pode registrar um número num portfólio
// sem CNPJ real/não verificável, bloqueando pagamento para sempre -- sem
// este caminho, o único jeito de corrigir era via chamada manual à Graph
// API (Graph API Explorer), deixando o cliente sempre dependente do time do
// DizPara.
//
// Reusado por dois pontos de entrada com modelos de permissão diferentes
// (manage-whatsapp-instance: JWT do próprio dono da org; admin-actions:
// superadmin via service_role) -- cada um resolve e valida a instância com
// o escopo de org correto ANTES de chamar este helper. Este arquivo não
// toma nenhuma decisão de permissão/escopo, só executa a ação.
import { metaGraphPost } from './meta.ts'

export interface DeregisterInstance {
  id: string
  org_id: string
  instance_name: string
  phone_number_id: string | null
}

export type DeregisterResult =
  | { kind: 'ok' }
  | { kind: 'blocked_by_campaigns'; campaignNames: string[] }
  | { kind: 'missing_phone_number_id' }
  | { kind: 'token_unavailable' }
  | { kind: 'meta_error'; message: string }

// deno-lint-ignore no-explicit-any
export async function deregisterMetaWhatsappNumber(supabase: any, inst: DeregisterInstance): Promise<DeregisterResult> {
  if (!inst.phone_number_id) return { kind: 'missing_phone_number_id' }

  // Campanhas com vínculo DIRETO (campaigns.whatsapp_instance_id, modo
  // legado single-instance) -- mesmo par de status usado em
  // pauseCampaignsForDegradedInstance (account-update.ts).
  const { data: directCampaigns } = await supabase
    .from('campaigns')
    .select('id, name')
    .eq('whatsapp_instance_id', inst.id)
    .in('status', ['enviando', 'agendada'])

  // Campanhas com vínculo INDIRETO (campaign_instance_configs, multi-instância).
  const { data: configs } = await supabase
    .from('campaign_instance_configs')
    .select('campaign_id')
    .eq('instance_id', inst.id)
  const multiCampaignIds = (configs ?? []).map((c: { campaign_id: string }) => c.campaign_id)
  let multiCampaigns: { id: string; name: string }[] = []
  if (multiCampaignIds.length > 0) {
    const { data } = await supabase
      .from('campaigns')
      .select('id, name')
      .in('id', multiCampaignIds)
      .in('status', ['enviando', 'agendada'])
    multiCampaigns = data ?? []
  }

  const allBlocking = [...(directCampaigns ?? []), ...multiCampaigns]
  if (allBlocking.length > 0) {
    return { kind: 'blocked_by_campaigns', campaignNames: allBlocking.map((c) => c.name) }
  }

  const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: inst.id })
  if (tokenErr || !accessToken) return { kind: 'token_unavailable' }

  const res = await metaGraphPost(`/${inst.phone_number_id}/deregister`, accessToken, {})
  if (!res.ok) return { kind: 'meta_error', message: res.rawBody }

  await supabase
    .from('whatsapp_instances')
    .update({ status: 'disconnected', webhook_registered: false })
    .eq('id', inst.id)

  return { kind: 'ok' }
}
```

- [ ] **Passo 4: Rodar o teste e confirmar que passa**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read supabase/functions/_shared/whatsapp/deregister-number.test.ts`
Expected: `4 passed | 0 failed`

- [ ] **Passo 5: Commit**

```bash
git add supabase/functions/_shared/whatsapp/deregister-number.ts supabase/functions/_shared/whatsapp/deregister-number.test.ts
git commit -m "feat(whatsapp-oficial): helper compartilhado pra desregistrar numero da Meta"
```

---

## Tarefa 2: Ação `deregister_number` em `manage-whatsapp-instance` (organização)

**Arquivos:**
- Modificar: `supabase/functions/manage-whatsapp-instance/index.ts:30` (tipo `Action`), `:93` (`validActions`), `:126` (guard de ações permitidas pra `meta_official`), acrescentar novo `case` após o `case 'logout'` (linha ~306)

- [ ] **Passo 1: Adicionar a nova ação aos tipos e listas de validação**

Em `supabase/functions/manage-whatsapp-instance/index.ts:30`, trocar:

```typescript
type Action = 'delete' | 'logout' | 'restart' | 'connectionState' | 'rename'
```

por:

```typescript
type Action = 'delete' | 'logout' | 'restart' | 'connectionState' | 'rename' | 'deregister_number'
```

Em `supabase/functions/manage-whatsapp-instance/index.ts:93`, trocar:

```typescript
  const validActions: Action[] = ['delete', 'logout', 'restart', 'connectionState', 'rename']
```

por:

```typescript
  const validActions: Action[] = ['delete', 'logout', 'restart', 'connectionState', 'rename', 'deregister_number']
```

Em `supabase/functions/manage-whatsapp-instance/index.ts:126`, trocar:

```typescript
  if (inst.provider === 'meta_official' && !['delete', 'rename', 'logout'].includes(action)) {
```

por:

```typescript
  if (inst.provider === 'meta_official' && !['delete', 'rename', 'logout', 'deregister_number'].includes(action)) {
```

- [ ] **Passo 2: Adicionar o import do helper**

No topo do arquivo, junto aos outros imports (após a linha `import { logError } from '../_shared/log-error.ts'`):

```typescript
import { deregisterMetaWhatsappNumber } from '../_shared/whatsapp/deregister-number.ts'
```

- [ ] **Passo 3: Adicionar o novo `case`, logo depois do fechamento do `case 'logout'` (após a linha ~306, antes do comentário `// ─── RESTART`)**

```typescript
      // ─── DEREGISTER_NUMBER — libera o número da WABA atual pra reconectar
      // em outro Gerenciador de Negócios (achado real 2026-09-28: um número
      // pode ficar preso num portfólio sem CNPJ/não verificável, bloqueando
      // pagamento pra sempre, sem nenhum caminho de correção pelo cliente). ──
      case 'deregister_number': {
        if (inst.provider !== 'meta_official') {
          return new Response(JSON.stringify({ error: 'Esta ação só se aplica a instâncias da API oficial da Meta' }), {
            status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
          })
        }
        const result = await deregisterMetaWhatsappNumber(supabase, inst)
        if (result.kind === 'blocked_by_campaigns') {
          return new Response(JSON.stringify({
            error: `Pause as campanhas em andamento antes de continuar: ${result.campaignNames.join(', ')}`,
          }), { status: 409, headers: { ...CORS, 'Content-Type': 'application/json' } })
        }
        if (result.kind === 'missing_phone_number_id') {
          return new Response(JSON.stringify({ error: 'Instância sem número de telefone configurado' }), {
            status: 409, headers: { ...CORS, 'Content-Type': 'application/json' },
          })
        }
        if (result.kind === 'token_unavailable') {
          return new Response(JSON.stringify({ error: 'Token da Meta indisponível para essa instância' }), {
            status: 502, headers: { ...CORS, 'Content-Type': 'application/json' },
          })
        }
        if (result.kind === 'meta_error') {
          await logError(supabase, { functionName: 'manage-whatsapp-instance', error: new Error(result.message), orgId: profile.org_id, context: { action: 'deregister_number', instance_id } })
          return new Response(JSON.stringify({ error: 'Falha ao desregistrar o número na Meta — tente novamente em instantes' }), {
            status: 502, headers: { ...CORS, 'Content-Type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ ok: true, action: 'deregister_number' }), {
          headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }

```

- [ ] **Passo 4: Verificar `deno check` sem erros novos**

Run: `deno check --config supabase/functions/deno.json supabase/functions/manage-whatsapp-instance/index.ts`
Expected: sem erro novo (comparar contra baseline via `git stash` do arquivo, mesmo processo já usado no projeto)

- [ ] **Passo 5: Commit**

```bash
git add supabase/functions/manage-whatsapp-instance/index.ts
git commit -m "feat(whatsapp-oficial): acao deregister_number para admin/dono da org"
```

---

## Tarefa 3: Ação `deregister_whatsapp_number` em `admin-actions` (superadmin)

**Arquivos:**
- Modificar: `supabase/functions/admin-actions/index.ts` — acrescentar `case` no dispatcher (perto da linha 117-123) e a função handler (perto da linha 1842, depois de `reconcileMetaWebhook`)

- [ ] **Passo 1: Adicionar o import do helper**

Junto aos outros imports do topo do arquivo:

```typescript
import { deregisterMetaWhatsappNumber } from '../_shared/whatsapp/deregister-number.ts'
```

- [ ] **Passo 2: Registrar a ação no dispatcher**, logo após a linha `case 'reconcile_meta_webhook':   return withCors(await reconcileMetaWebhook(ctx, payload))`:

```typescript
      case 'deregister_whatsapp_number': return withCors(await deregisterWhatsappNumber(ctx, payload))
```

- [ ] **Passo 3: Escrever a função handler**, logo depois do fim de `reconcileMetaWebhook` (após a linha ~1842):

```typescript
// Equivalente admin de deregister_number (manage-whatsapp-instance) --
// mesmo padrão de reconcileMetaWebhook logo acima: org_id vem SEMPRE do
// próprio registro da instância (nunca de um campo enviado pelo cliente),
// já que ctx.adminClient é service_role e enxerga qualquer org.
async function deregisterWhatsappNumber(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.instance_id)) return jsonResponse({ error: 'instance_id inválido' }, 400)
  const instanceId = String(p.instance_id)

  const { data: instance, error: fetchErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .select('id, org_id, instance_name, provider, phone_number_id, webhook_registered, status')
    .eq('id', instanceId)
    .maybeSingle()
  if (fetchErr) throw fetchErr
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)
  if (instance.provider !== 'meta_official') return jsonResponse({ error: 'Esta ação só se aplica a instâncias da API oficial da Meta' }, 400)

  const result = await deregisterMetaWhatsappNumber(ctx.adminClient, instance)

  if (result.kind === 'blocked_by_campaigns') {
    return jsonResponse({ ok: false, message: `Pause as campanhas em andamento antes de continuar: ${result.campaignNames.join(', ')}` }, 409)
  }
  if (result.kind === 'missing_phone_number_id') {
    return jsonResponse({ ok: false, message: 'Instância sem número de telefone configurado' }, 409)
  }
  if (result.kind === 'token_unavailable') {
    return jsonResponse({ ok: false, message: 'Token da Meta indisponível para essa instância' }, 502)
  }
  if (result.kind === 'meta_error') {
    await logError(ctx.adminClient, { functionName: 'admin-actions', error: new Error(result.message), context: { action: 'deregister_whatsapp_number', instanceId } })
    return jsonResponse({ ok: false, message: 'Falha ao desregistrar o número na Meta' }, 502)
  }

  const auditId = await auditLog(ctx, {
    action: 'deregister_whatsapp_number',
    target_org_id: instance.org_id,
    before: { status: instance.status, webhook_registered: instance.webhook_registered },
    after: { status: 'disconnected', webhook_registered: false },
    metadata: { instance_name: instance.instance_name },
  })
  return jsonResponse({ ok: true, audit_id: auditId, message: 'Número desregistrado com sucesso — pode ser reconectado escolhendo outro Gerenciador de Negócios.' })
}
```

- [ ] **Passo 4: Verificar `deno check` sem erros novos**

Run: `deno check --config supabase/functions/deno.json supabase/functions/admin-actions/index.ts`
Expected: sem erro novo

- [ ] **Passo 5: Commit**

```bash
git add supabase/functions/admin-actions/index.ts
git commit -m "feat(whatsapp-oficial): acao deregister_whatsapp_number para superadmin"
```

---

## Tarefa 4: Botão no frontend — organização (`Connections.tsx`)

**Arquivos:**
- Modificar: `src/features/settings/Connections.tsx:1179-1198` (assinatura de `callManage`), acrescentar mutation perto da linha 1220 (`logoutMutation`), acrescentar botão perto da linha 2083 (depois do botão "Desconectar")

- [ ] **Passo 1: Ampliar o tipo de ação aceito por `callManage`**

Em `src/features/settings/Connections.tsx:1180`, trocar:

```typescript
  async function callManage(
    action: 'delete' | 'logout' | 'restart' | 'connectionState' | 'rename',
    instance_id: string,
    extra?: Record<string, unknown>,
  ) {
```

por:

```typescript
  async function callManage(
    action: 'delete' | 'logout' | 'restart' | 'connectionState' | 'rename' | 'deregister_number',
    instance_id: string,
    extra?: Record<string, unknown>,
  ) {
```

- [ ] **Passo 2: Adicionar a mutation**, logo depois do fim de `logoutMutation` (após a linha ~1225, mesmo bloco):

```typescript
  const deregisterNumberMutation = useMutation({
    mutationFn: (id: string) => callManage('deregister_number', id),
    onSuccess: () => {
      invalidateWhatsappInstances(qc)
      toast.success('Número desregistrado — reconecte escolhendo o Gerenciador de Negócios correto.')
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : 'Erro ao desregistrar número'),
  })
```

- [ ] **Passo 3: Adicionar o botão**, logo depois do fechamento do bloco "Desconectar" (após a linha 2083, antes do comentário `{/* Re-registrar webhook`):

```typescript
                {/* Trocar de empresa — Meta apenas (achado real 2026-09-28:
                    a Meta pode registrar o número num Gerenciador de
                    Negócios sem CNPJ/não verificável, bloqueando pagamento
                    pra sempre). Visível pra owner/admin, mesmo gate de role
                    já aplicado no backend (manage-whatsapp-instance). */}
                {isMetaOfficial && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs gap-1 text-amber-600 hover:text-amber-700"
                    onClick={() => confirm({
                      title: `Trocar de empresa em "${getWaInstanceDisplayName(inst)}"?`,
                      description: 'Isso vai desconectar o número da Meta e apagar os templates aprovados desta conexão. Você precisará reconectar escolhendo o Gerenciador de Negócios correto e recriar os templates. Campanhas ativas usando este número serão bloqueadas até você reconectar.',
                      confirmLabel: 'Desregistrar',
                      onConfirm: () => deregisterNumberMutation.mutate(inst.id),
                    })}
                    disabled={deregisterNumberMutation.isPending}
                    title="Desregistrar o número da Meta pra reconectar em outro Gerenciador de Negócios"
                  >
                    {deregisterNumberMutation.isPending ? <CircleNotch size={12} className="animate-spin" /> : <ArrowsClockwise size={12} />}
                    Trocar de empresa
                  </Button>
                )}

```

- [ ] **Passo 4: Confirmar que `ArrowsClockwise` já está importado do Phosphor Icons**

Run: `grep -n "ArrowsClockwise" src/features/settings/Connections.tsx`
Expected: já aparece no bloco de imports do topo (usado em outro botão de reconciliar). Se não aparecer, adicionar ao import existente de `@phosphor-icons/react` no topo do arquivo.

- [ ] **Passo 5: Verificar build**

Run: `pnpm build`
Expected: build limpo, sem erro novo de TypeScript

- [ ] **Passo 6: Commit**

```bash
git add src/features/settings/Connections.tsx
git commit -m "feat(whatsapp-oficial): botao trocar de empresa em Conexoes"
```

---

## Tarefa 5: Botão no painel superadmin (`AdminOrgDetail.tsx`)

**Arquivos:**
- Modificar: `src/features/admin/AdminOrgDetail.tsx` — acrescentar mutation perto da linha 561 (depois de `reconcileMetaWebhookMutation`), acrescentar botão perto da linha 1176 (dentro do bloco `{inst.provider === 'meta_official' && (...)}`)

- [ ] **Passo 1: Adicionar a mutation**, logo depois do fim de `reconcileMetaWebhookMutation` (após a linha ~561):

```typescript
  // Equivalente admin do botão "Trocar de empresa" que o dono da org já tem
  // em Conexões — suporte/superadmin resolvendo em nome do cliente quando
  // ele não conseguir sozinho.
  const deregisterWhatsappNumberMutation = useMutation({
    mutationFn: (vars: { instanceId: string }) =>
      adminCall('deregister_whatsapp_number', { instance_id: vars.instanceId }),
    onSuccess: (d) => {
      if (d['ok']) toast.success(d['message'] as string)
      else toast.error(d['message'] as string)
      qc.invalidateQueries({ queryKey: ['admin-org-wa', orgId] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
```

- [ ] **Passo 2: Adicionar o botão**, dentro do bloco `{inst.provider === 'meta_official' && (...)}`, logo depois do botão "Reconciliar webhook" (após a linha ~1175):

```typescript
                        <Button
                          size="sm" variant="outline"
                          className="h-6 text-[10px] px-2 text-amber-600 hover:text-amber-700"
                          onClick={() => {
                            if (!window.confirm(`Desregistrar o número de "${inst.instance_name}"? Isso apaga os templates aprovados e exige reconexão escolhendo outro Gerenciador de Negócios.`)) return
                            deregisterWhatsappNumberMutation.mutate({ instanceId: inst.id })
                          }}
                          disabled={deregisterWhatsappNumberMutation.isPending}
                          title="Desregistrar da Meta pra reconectar em outro Gerenciador de Negócios"
                        >
                          {deregisterWhatsappNumberMutation.isPending ? <CircleNotch size={12} className="animate-spin" /> : <ArrowsClockwise size={12} />}
                          Trocar de empresa
                        </Button>
```

(usa `window.confirm` nativo, mesmo padrão simples já usado em outras ações pontuais deste painel admin — não precisa do `AlertDialog` custom do app cliente aqui)

- [ ] **Passo 3: Verificar build**

Run: `pnpm build`
Expected: build limpo

- [ ] **Passo 4: Commit**

```bash
git add src/features/admin/AdminOrgDetail.tsx
git commit -m "feat(whatsapp-oficial): botao trocar de empresa no painel superadmin"
```

---

## Tarefa 6: Regressão final e documentação

- [ ] **Passo 1: Rodar suíte completa do backend**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions`
Expected: todos os testes existentes + os 4 novos de `deregister-number.test.ts` passando, `0 failed`

- [ ] **Passo 2: Rodar suíte completa do frontend**

Run: `pnpm vitest run`
Expected: todos os testes passando

- [ ] **Passo 3: Build final**

Run: `pnpm build`
Expected: limpo

- [ ] **Passo 4: Atualizar `docs/ARQUITETURA.md`** com um parágrafo curto explicando a existência dessa ação (desregistro de número Meta) e por que ela existe (Gerenciador de Negócios sem CNPJ verificável trava pagamento pra sempre sem esse caminho)

- [ ] **Passo 5: Commit final**

```bash
git add docs/ARQUITETURA.md
git commit -m "docs(whatsapp-oficial): documenta acao de trocar empresa Meta"
```

---

## Deploy

Backend (Edge Functions) via SSH/SFTP com backup `.bak_<timestamp>` + `docker restart dizpara_supabase-functions-1` + boot-health-check (nunca 500), mesmo processo já usado no projeto inteiro. Frontend via `git push origin main` + build do Easypanel, verificado por conteúdo real de chunk (string literal nova, não hash do bundle).

**Confirmar com o usuário antes de qualquer deploy real em produção** — ações de deploy neste projeto sempre exigem essa confirmação explícita.
