# Ajuste manual de aquecimento do WhatsApp pelo superadmin — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar ao superadmin um controle na tela `AdminOrgDetail.tsx` para ajustar o dia de aquecimento (`connected_at`) de qualquer instância WhatsApp `connected` de uma org, sem precisar de SSH/psql manual.

**Architecture:** Uma nova ação (`set_wa_warmup_level`) na Edge Function única de admin (`admin-actions/index.ts`), seguindo o padrão exato de `disconnectWaInstances`/`grantTrial` (validação → mutação via `service_role` → `auditLog`). No frontend, um painel inline por instância dentro do card "WhatsApp" já existente, com 6 chips de dia + campo de motivo + botão "Aplicar", usando o hook `useMutation`/`adminCall` já padrão na tela.

**Tech Stack:** Deno Edge Function (TypeScript), React + TanStack Query, Supabase service_role client.

Spec de referência: `docs/superpowers/specs/2026-07-27-admin-warmup-override-design.md`

---

### Task 1: Backend — ação `set_wa_warmup_level`

**Files:**
- Modify: `supabase/functions/admin-actions/index.ts:87` (adicionar `case`)
- Modify: `supabase/functions/admin-actions/index.ts:1016-1017` (adicionar a função nova, depois de `disconnectWaInstances`/antes do comentário `// 4. Conceder trial...`)

- [ ] **Step 1: Adicionar o `case` no switch de ações**

Em `supabase/functions/admin-actions/index.ts`, na linha 87 (imediatamente depois de `case 'grant_trial':`), adicionar:

```typescript
      case 'grant_trial':             return withCors(await grantTrial(ctx, payload))
      case 'set_wa_warmup_level':      return withCors(await setWaWarmupLevel(ctx, payload))
```

- [ ] **Step 2: Adicionar a função handler**

Imediatamente antes da linha `// 4. Conceder trial temporário — ativa org por N dias sem Stripe (admin override)` (linha 1018 do arquivo original, antes de `async function grantTrial`), inserir:

```typescript
// 3.5. Ajustar manualmente o dia de aquecimento de uma instância WhatsApp
// (ferramenta de teste — elimina a necessidade de UPDATE via SSH/psql pra
// simular um número maduro ou num dia específico do warm-up).
async function setWaWarmupLevel(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.instance_id)) return jsonResponse({ error: 'instance_id inválido' }, 400)
  const instanceId = String(p.instance_id)

  const targetDay = Number(p.target_day)
  if (!Number.isInteger(targetDay) || targetDay < 1 || targetDay > 365) {
    return jsonResponse({ error: 'target_day deve ser um inteiro entre 1 e 365' }, 400)
  }

  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

  const { data: instance, error: fetchErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .select('id, org_id, instance_name, status, connected_at')
    .eq('id', instanceId)
    .maybeSingle()
  if (fetchErr) throw fetchErr
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)
  if (instance.status !== 'connected') {
    return jsonResponse({ error: 'Só é possível ajustar o aquecimento de uma instância conectada' }, 400)
  }

  // -1h de margem pra não cair exatamente na borda de virada de dia que
  // getWarmupState() calcula (Math.floor((now - connectedMs) / 86_400_000) + 1) —
  // sem isso, um cálculo de borda poderia mostrar target_day - 1 em vez de target_day.
  const targetConnectedAt = new Date(Date.now() - (targetDay - 1) * 86_400_000 - 3_600_000).toISOString()

  const { error: updateErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .update({ connected_at: targetConnectedAt })
    .eq('id', instanceId)
  if (updateErr) throw updateErr

  const auditId = await auditLog(ctx, {
    action: 'set_wa_warmup_level',
    target_org_id: instance.org_id,
    before: { connected_at: instance.connected_at },
    after: { connected_at: targetConnectedAt, target_day: targetDay },
    metadata: { reason, instance_name: instance.instance_name },
  })
  return jsonResponse({ ok: true, connected_at: targetConnectedAt, day_number: targetDay, audit_id: auditId })
}

// 4. Conceder trial temporário — ativa org por N dias sem Stripe (admin override)
```

Note: a última linha do bloco acima (`// 4. Conceder trial...`) já existe no arquivo — é só o marcador de onde a função nova termina e o código existente continua. Não duplicar esse comentário.

- [ ] **Step 3: Verificar tipos**

Run: `cd supabase/functions/admin-actions && deno check index.ts`
Expected: sem novos erros (o arquivo já tem o ruído estrutural pré-existente de `SupabaseClient<any>` documentado em sessões anteriores — comparar contagem antes/depois com `git stash` se aparecer algo novo).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/admin-actions/index.ts
git commit -m "feat(admin): adiciona ação set_wa_warmup_level pra ajustar aquecimento sem SSH"
```

---

### Task 2: Frontend — estado, constante de chips e mutation

**Files:**
- Modify: `src/pages/admin/AdminOrgDetail.tsx:5-11` (imports)
- Modify: `src/pages/admin/AdminOrgDetail.tsx:21` (constante nova, ao lado de `ROLE_LABELS`)
- Modify: `src/pages/admin/AdminOrgDetail.tsx:364` (novo estado)
- Modify: `src/pages/admin/AdminOrgDetail.tsx:388` (nova mutation, ao lado de `disconnectWaMutation`)

- [ ] **Step 1: Adicionar import de `Thermometer` e de `getWarmupState`**

Em `src/pages/admin/AdminOrgDetail.tsx`, trocar o bloco de import de ícones (linhas 5-11):

```typescript
import {
  ArrowLeft, Buildings, CircleNotch, Prohibit, CheckCircle, PencilSimple,
  CreditCard, Users, Lightning, Warning, Trash, ArrowsClockwise,
  WhatsappLogo, EnvelopeSimple, WifiHigh, WifiSlash, QrCode, SmileyXEyes,
  GoogleLogo, Plugs, Timer, Gift, ClockCounterClockwise, Brain, Plus, Eye, EyeSlash,
  Database, Thermometer,
} from '@phosphor-icons/react'
```

E adicionar, junto dos outros imports de módulo (depois da linha `import type { Plan } from '@/types/database'`):

```typescript
import { getWarmupState } from '@/lib/warmup'
```

- [ ] **Step 2: Adicionar a constante `WARMUP_DAY_CHIPS`**

Imediatamente depois da declaração de `ROLE_COLORS` (linha 26, antes de `interface OrgDetail`), adicionar:

```typescript
const WARMUP_DAY_CHIPS: { label: string; day: number }[] = [
  { label: 'Dia 1', day: 1 },
  { label: 'Dia 3', day: 3 },
  { label: 'Dia 5', day: 5 },
  { label: 'Dia 7', day: 7 },
  { label: 'Dia 9', day: 9 },
  { label: 'Maduro', day: 11 },
]
```

- [ ] **Step 3: Adicionar estado local**

Na linha 364 (imediatamente depois de `const [disconnectReason, setDisconnectReason] = useState('')`), adicionar:

```typescript
  const [expandedWarmupId, setExpandedWarmupId] = useState<string | null>(null)
  const [selectedWarmupDay, setSelectedWarmupDay] = useState<number | null>(null)
  const [warmupReason, setWarmupReason] = useState('')
```

- [ ] **Step 4: Adicionar a mutation**

Imediatamente depois do bloco `disconnectWaMutation` (que termina na linha 392 com `})`), adicionar:

```typescript
  const setWarmupMutation = useMutation({
    mutationFn: (vars: { instanceId: string; targetDay: number; reason: string }) =>
      adminCall('set_wa_warmup_level', { instance_id: vars.instanceId, target_day: vars.targetDay, reason: vars.reason }),
    onSuccess: (d) => {
      toast.success(`Aquecimento ajustado para dia ${d['day_number'] as number}`)
      invalidate()
      qc.invalidateQueries({ queryKey: ['admin-org-wa', orgId] })
      setExpandedWarmupId(null)
      setSelectedWarmupDay(null)
      setWarmupReason('')
    },
    onError: (e: Error) => toast.error(e.message),
  })
```

Nota: `invalidate()` não inclui a query `['admin-org-wa', orgId]` (achado ao ler o código — o helper compartilhado nunca precisou disso antes, já que nenhuma mutation existente mudava dados de `whatsapp_instances`). Por isso a chamada extra explícita a `qc.invalidateQueries` aqui — sem ela, o painel mostraria o dia antigo até um refresh manual da página.

- [ ] **Step 5: Verificar tipos**

Run: `npx tsc -b --noEmit`
Expected: sem erros novos (a mutation ainda não é usada em JSX nesta etapa — só declarada; isso é esperado, `noUnusedLocals` não está habilitado neste projeto pra variáveis desse tipo, mas confirmar rodando o comando).

- [ ] **Step 6: Commit**

```bash
git add src/pages/admin/AdminOrgDetail.tsx
git commit -m "feat(admin): adiciona estado e mutation pro ajuste de aquecimento"
```

---

### Task 3: Frontend — painel inline na lista de instâncias

**Files:**
- Modify: `src/pages/admin/AdminOrgDetail.tsx:884-905` (o `.map` que renderiza cada instância WhatsApp)

- [ ] **Step 1: Substituir o bloco de renderização de cada instância**

Trocar o bloco atual (dentro de `{waInstances.map(inst => { ... })}`, linhas 884-905 do arquivo original):

```tsx
              {waInstances.map(inst => {
                const statusMap = {
                  connected:    { label: 'Conectado',    cls: 'bg-green-500/10 text-green-600 border-green-500/20',  icon: <WifiHigh size={11} weight="bold" /> },
                  disconnected: { label: 'Desconectado', cls: 'bg-muted text-muted-foreground border-border',          icon: <WifiSlash size={11} weight="bold" /> },
                  qr_pending:   { label: 'Aguard. QR',   cls: 'bg-amber-500/10 text-amber-600 border-amber-500/20',  icon: <QrCode size={11} weight="bold" /> },
                  error:        { label: 'Erro',          cls: 'bg-red-500/10 text-red-500 border-red-500/20',        icon: <SmileyXEyes size={11} weight="bold" /> },
                }[inst.status] ?? { label: inst.status, cls: 'bg-muted text-muted-foreground border-border', icon: null }
                return (
                  <div key={inst.id} className="px-5 py-3 flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{inst.instance_name}</p>
                      <p className="text-[11px] text-muted-foreground truncate">
                        {inst.phone_number ?? (inst.status === 'connected' ? '—' : 'Sem número')}
                      </p>
                    </div>
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${statusMap.cls}`}>
                      {statusMap.icon}{statusMap.label}
                    </span>
                  </div>
                )
              })}
```

pelo bloco novo:

```tsx
              {waInstances.map(inst => {
                const statusMap = {
                  connected:    { label: 'Conectado',    cls: 'bg-green-500/10 text-green-600 border-green-500/20',  icon: <WifiHigh size={11} weight="bold" /> },
                  disconnected: { label: 'Desconectado', cls: 'bg-muted text-muted-foreground border-border',          icon: <WifiSlash size={11} weight="bold" /> },
                  qr_pending:   { label: 'Aguard. QR',   cls: 'bg-amber-500/10 text-amber-600 border-amber-500/20',  icon: <QrCode size={11} weight="bold" /> },
                  error:        { label: 'Erro',          cls: 'bg-red-500/10 text-red-500 border-red-500/20',        icon: <SmileyXEyes size={11} weight="bold" /> },
                }[inst.status] ?? { label: inst.status, cls: 'bg-muted text-muted-foreground border-border', icon: null }
                const isWarmupOpen = expandedWarmupId === inst.id
                return (
                  <div key={inst.id}>
                    <div className="px-5 py-3 flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{inst.instance_name}</p>
                        <p className="text-[11px] text-muted-foreground truncate">
                          {inst.phone_number ?? (inst.status === 'connected' ? '—' : 'Sem número')}
                        </p>
                      </div>
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${statusMap.cls}`}>
                        {statusMap.icon}{statusMap.label}
                      </span>
                      {inst.status === 'connected' && (
                        <button
                          type="button"
                          title="Ajustar aquecimento"
                          onClick={() => {
                            setExpandedWarmupId(isWarmupOpen ? null : inst.id)
                            setSelectedWarmupDay(null)
                            setWarmupReason('')
                          }}
                          className={`p-1.5 rounded-lg transition-colors flex-shrink-0 ${isWarmupOpen ? 'bg-orange-100 text-orange-600' : 'text-muted-foreground hover:bg-muted'}`}
                        >
                          <Thermometer size={14} />
                        </button>
                      )}
                    </div>
                    {isWarmupOpen && (
                      <div className="px-5 pb-4 -mt-1 space-y-2.5 bg-orange-50/50 border-t border-orange-100">
                        <p className="text-[11px] text-muted-foreground pt-3">
                          Dia atual: <strong>{getWarmupState(inst.connected_at).dayNumber}</strong> de aquecimento — isso muda o teto/velocidade de envio REAL da instância, não é só um contador visual.
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {WARMUP_DAY_CHIPS.map(chip => (
                            <button
                              key={chip.day}
                              type="button"
                              onClick={() => setSelectedWarmupDay(chip.day)}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
                                selectedWarmupDay === chip.day
                                  ? 'bg-orange-500 text-white border-orange-500'
                                  : 'bg-white text-muted-foreground border-border hover:border-orange-300'
                              }`}
                            >
                              {chip.label}
                            </button>
                          ))}
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            placeholder="Motivo (obrigatório, min 5 chars)"
                            value={warmupReason}
                            onChange={e => setWarmupReason(e.target.value)}
                            className="h-8 text-xs border rounded-md px-2 flex-1"
                          />
                          <Button
                            size="sm" variant="outline"
                            className="text-orange-600 border-orange-300 hover:bg-orange-50"
                            onClick={() => setWarmupMutation.mutate({ instanceId: inst.id, targetDay: selectedWarmupDay!, reason: warmupReason })}
                            disabled={setWarmupMutation.isPending || selectedWarmupDay === null || warmupReason.trim().length < 5}
                          >
                            {setWarmupMutation.isPending ? <CircleNotch size={13} className="animate-spin" /> : <Thermometer size={13} />}
                            Aplicar
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
```

- [ ] **Step 2: Verificar tipos e lint**

Run: `npx tsc -b --noEmit && npm run lint`
Expected: `tsc` limpo. `lint`: 0 erros, mesma contagem de warnings do baseline documentado (28) — nenhum warning novo.

- [ ] **Step 3: Smoke visual manual**

Rodar `npm run dev`, logar como superadmin, abrir o detalhe de uma org com pelo menos uma instância WhatsApp `connected`, clicar no ícone de termômetro, confirmar que o painel abre mostrando o dia atual correto, selecionar um chip, digitar um motivo com 5+ caracteres, clicar "Aplicar", confirmar toast de sucesso e que o "Dia atual" exibido no painel (reabrindo) reflete o novo valor.

- [ ] **Step 4: Commit**

```bash
git add src/pages/admin/AdminOrgDetail.tsx
git commit -m "feat(admin): painel inline pra ajustar dia de aquecimento por instância WhatsApp"
```

---

### Task 4: Verificação final

- [ ] **Step 1: Suite completa**

Run: `npx tsc -b --noEmit && npm run lint && npm run test`
Expected: `tsc` limpo, `lint` 0 erros/28 warnings, `test` 215/215 (mesmo baseline — esta feature não adiciona nem remove testes automatizados, consistente com a ausência de suíte de teste pra `admin-actions/index.ts` e pras telas de `src/pages/admin/` hoje).

- [ ] **Step 2: Deploy (quando autorizado)**

Este plano não inclui deploy — segue a mesma convenção desta sessão (commitar tudo localmente, aplicar em produção só quando explicitamente pedido). Deploy real: subir `supabase/functions/admin-actions/index.ts` via SFTP+SSH (runbook em `Acessos/Servidor VPS.md`) e reiniciar o container `functions`; o frontend sobe via `deploymentUrl` do serviço `dizpara-front` (achado documentado no mesmo runbook nesta sessão).
