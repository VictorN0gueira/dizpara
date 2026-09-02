# WhatsApp Anti-Ban v2 — Frontend + Legal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surface the new backend anti-ban protections in the UI (safer defaults, link-warning, no-engagement banner, chip health badge in the campaign modal), and add the ban-liability disclaimer to the Terms of Use with forced re-acceptance plus an in-app warning.

**Architecture:** Small, additive changes to existing components — no new components, no new pages. `src/types/database.ts`'s `pause_reason` union gets one new literal. `CampaignDetail.tsx` gets one more banner mirroring the existing `daily_limit`/`rate_limit`/`error` banners. `CampaignCreateModal.tsx` gets two default-value flips, one new warning banner, one disclaimer line, and one new render site for the already-shipped `InstanceHealthBadge`. `Termos.tsx`'s `sections` array gets a new entry with renumbering. The terms-version constant is extracted from its two hardcoded duplicates into `src/lib/termsVersion.ts`.

**Tech Stack:** React 19 + TypeScript, TanStack Query (already used by `InstanceHealthBadge`), Vite build, Vitest for unit tests.

## Global Constraints

- **This plan depends on the backend plan** (`2026-07-20-whatsapp-antiban-backend.md`) having deployed migrations 261–263 for full correctness (`no_engagement` pause_reason value, `reply_rate_pct` in `get_instance_health`) — but every task here is safe to implement and build/typecheck independently; only the *runtime behavior* of the `no_engagement` banner depends on that deploy having happened first.
- **Never invent new visual patterns.** Every new UI element mirrors an existing sibling exactly (banner mirrors `daily_limit`'s banner; badge reuses `InstanceHealthBadge` unmodified; toggle defaults follow the existing toggle JSX unchanged).
- **`TERMS_VERSION` bump forces re-acceptance for ALL users** via the existing `TermsGate` modal — this is a deliberate, user-approved consequence, not a bug to avoid.
- **Terms wording**: the new section is an explicit ban/suspension liability disclaimer — no other unrelated changes to `Termos.tsx`'s existing sections.
- **Verification**: `npx tsc --noEmit` and `npm run test` and `npm run build` must stay green after every task touching frontend files.
- **Deploy is git push + Easypanel "Implantar"** (frontend), separate from the backend's SSH deploy — the last task in this plan is a guided deploy checklist for this half only.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/types/database.ts` (modify) | Add `'no_engagement'` to the `pause_reason` union. |
| `src/pages/CampaignDetail.tsx` (modify) | Add the `no_engagement` pause banner (mirrors `daily_limit`). |
| `src/components/features/campaigns/CampaignCreateModal.tsx` (modify) | A6 safer defaults, A8 link/media warning, B3 disclaimer, A9 health badge in the instance selector. |
| `src/lib/termsVersion.ts` (new) | Single source of truth for `TERMS_VERSION`. |
| `src/pages/Auth.tsx` (modify) | Use `TERMS_VERSION` instead of the hardcoded string. |
| `src/contexts/OrgContext.tsx` (modify) | Use `TERMS_VERSION` instead of the hardcoded string (2 sites). |
| `src/pages/legal/Termos.tsx` (modify) | New section 5 (ban/suspension disclaimer), renumbered 6–11, updated dates. |
| `src/pages/legal/Ajuda.tsx` (modify) | Mention the new anti-ban protections in the WhatsApp campaign article. |

---

### Task 1: Add `no_engagement` to the `pause_reason` type union

**Files:**
- Modify: `src/types/database.ts:236`

**Interfaces:**
- Produces: `pause_reason: 'user' | 'daily_limit' | 'rate_limit' | 'error' | 'no_engagement' | null` — consumed by Task 2 (`CampaignDetail.tsx`).

- [ ] **Step 1: Update the union**

Find this exact line:

```typescript
  pause_reason: 'user' | 'daily_limit' | 'rate_limit' | 'error' | null
```

Replace with:

```typescript
  pause_reason: 'user' | 'daily_limit' | 'rate_limit' | 'error' | 'no_engagement' | null
```

- [ ] **Step 2: Verify with tsc**

Run: `npx tsc --noEmit`
Expected: PASS (no new errors — this widens a union, which is backward-compatible with all existing comparisons).

- [ ] **Step 3: Commit**

```bash
git add src/types/database.ts
git commit -m "feat(antiban): adiciona no_engagement ao union de pause_reason"
```

---

### Task 2: `no_engagement` banner in `CampaignDetail.tsx`

**Files:**
- Modify: `src/pages/CampaignDetail.tsx` (after the `error` banner, ~line 827)

**Interfaces:**
- Consumes: `campaign.pause_reason === 'no_engagement'` (Task 1's type union) and `campaign.status === 'pausada'`.

- [ ] **Step 1: Add the banner**

Find this exact block:

```typescript
      {campaign.status === 'pausada' && campaign.pause_reason === 'error' && (
        <div className="rounded-xl border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 p-4 flex items-start gap-3">
          <XCircle size={20} className="text-red-500 dark:text-red-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-red-800 dark:text-red-300">
              Campanha pausada por erros de envio
            </p>
            <p className="text-xs text-red-700/80 dark:text-red-400/80 mt-1 leading-relaxed">
              Um número elevado de falhas foi detectado e a campanha foi pausada automaticamente para evitar mais tentativas. Verifique os destinatários com falha, corrija o problema e use <strong>"Retomar"</strong> quando estiver pronto.
            </p>
          </div>
        </div>
      )}
```

Replace with:

```typescript
      {campaign.status === 'pausada' && campaign.pause_reason === 'error' && (
        <div className="rounded-xl border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 p-4 flex items-start gap-3">
          <XCircle size={20} className="text-red-500 dark:text-red-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-red-800 dark:text-red-300">
              Campanha pausada por erros de envio
            </p>
            <p className="text-xs text-red-700/80 dark:text-red-400/80 mt-1 leading-relaxed">
              Um número elevado de falhas foi detectado e a campanha foi pausada automaticamente para evitar mais tentativas. Verifique os destinatários com falha, corrija o problema e use <strong>"Retomar"</strong> quando estiver pronto.
            </p>
          </div>
        </div>
      )}

      {campaign.status === 'pausada' && campaign.pause_reason === 'no_engagement' && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/50 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-start gap-3">
          <WarningCircle size={20} className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
              Campanha pausada — nenhuma resposta detectada
            </p>
            <p className="text-xs text-amber-700/80 dark:text-amber-400/80 mt-1 leading-relaxed">
              Um número alto de mensagens foi enviado sem nenhuma resposta dos destinatários — um sinal forte de restrição silenciosa (shadow-ban) pelo WhatsApp/Meta. Revise a mensagem e a lista de leads antes de usar <strong>"Retomar"</strong>.
            </p>
          </div>
        </div>
      )}
```

`WarningCircle` is already imported in this file (line 13) — no import changes needed.

- [ ] **Step 2: Verify with tsc and build**

Run: `npx tsc --noEmit && npm run build`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(antiban): banner de campanha pausada por sentinela de engajamento"
```

---

### Task 3: Safer defaults in `CampaignCreateModal.tsx` (A6)

**Files:**
- Modify: `src/components/features/campaigns/CampaignCreateModal.tsx:504,506`

- [ ] **Step 1: Flip the two defaults**

Find this exact block:

```typescript
  // Anti-ban settings
  const [sendSpeed, setSendSpeed] = useState<SendSpeed>(prefill?.send_speed ?? 'medio')
  const [dailyLimitEnabled, setDailyLimitEnabled] = useState(prefill?.daily_limit != null)
  const [dailyLimit, setDailyLimit] = useState(prefill?.daily_limit ?? 100)
  const [randomInterval, setRandomInterval] = useState(prefill?.random_interval ?? false)
```

Replace with:

```typescript
  // Anti-ban settings
  const [sendSpeed, setSendSpeed] = useState<SendSpeed>(prefill?.send_speed ?? 'medio')
  // Defaults mais seguros: limite diário e intervalo aleatório ativos por padrão
  // em campanha nova (sem prefill) — reduz o risco de banimento sem exigir que
  // o usuário conheça as boas práticas anti-ban de antemão.
  const [dailyLimitEnabled, setDailyLimitEnabled] = useState(prefill ? prefill.daily_limit != null : true)
  const [dailyLimit, setDailyLimit] = useState(prefill?.daily_limit ?? 100)
  const [randomInterval, setRandomInterval] = useState(prefill?.random_interval ?? true)
```

- [ ] **Step 2: Verify with tsc**

Run: `npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "feat(antiban): defaults mais seguros (limite diario e intervalo aleatorio ativos)"
```

---

### Task 4: Link/media warning banner (A8 frontend)

**Files:**
- Modify: `src/components/features/campaigns/CampaignCreateModal.tsx` (anti-ban panel, after the "Horário de funcionamento" toggle, ~line 3114)

**Interfaces:**
- Consumes: `activeBody` (existing var, used by `WhatsAppPhonePreview` at line 3209) and `mediaFile` (existing state).

- [ ] **Step 1: Add the warning**

Find this exact block (end of the "Horário de funcionamento" toggle, right before "Encerramento automático"):

```typescript
                            <button
                              type="button"
                              onClick={() => setWorkHoursEnabled(v => !v)}
                              className={`w-10 rounded-full transition-all flex items-center px-0.5 ${workHoursEnabled ? 'bg-amber-500' : 'bg-muted-foreground/20'}`}
                              style={{ height: 22 }}
                            >
                              <div className={`w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${workHoursEnabled ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                          </div>
                        </div>

                        {/* Encerramento automático */}
```

Replace with:

```typescript
                            <button
                              type="button"
                              onClick={() => setWorkHoursEnabled(v => !v)}
                              className={`w-10 rounded-full transition-all flex items-center px-0.5 ${workHoursEnabled ? 'bg-amber-500' : 'bg-muted-foreground/20'}`}
                              style={{ height: 22 }}
                            >
                              <div className={`w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${workHoursEnabled ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                          </div>
                        </div>

                        {/* Aviso: link/mídia na mensagem — pesa no spam score de leads frios */}
                        {(/^https?:\/\/|www\./i.test(activeBody) || mediaFile) && (
                          <div className="flex items-start gap-2 py-2 border-t">
                            <Warning size={13} className="text-amber-500 flex-shrink-0 mt-0.5" />
                            <p className="text-[10px] text-amber-600 dark:text-amber-400 leading-relaxed">
                              Links e mídia na primeira mensagem aumentam o risco de spam/banimento. Considere enviar o link só depois da primeira resposta do lead.
                            </p>
                          </div>
                        )}

                        {/* Encerramento automático */}
```

`Warning` is already imported in this file (line 34) — no import changes needed.

- [ ] **Step 2: Verify with tsc**

Run: `npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "feat(antiban): aviso de link/midia na primeira mensagem"
```

---

### Task 5: In-app ban-liability disclaimer (B3 frontend)

**Files:**
- Modify: `src/components/features/campaigns/CampaignCreateModal.tsx` (anti-ban panel footer, after the "Encerramento automático" toggle, ~line 3150)

**Interfaces:**
- Produces: a permanent, non-dismissible disclaimer line with a link to `/termos` — matches Task 8's terms changes in wording intent, but is written independently since it renders regardless of whether the user has read the terms page.

- [ ] **Step 1: Add the disclaimer**

Find this exact block (end of the anti-ban panel, right before its closing `</div></div>`):

```typescript
                            <button
                              type="button"
                              onClick={() => setEndAtEnabled(v => !v)}
                              className={`w-10 rounded-full transition-all flex items-center px-0.5 ${endAtEnabled ? 'bg-foreground' : 'bg-muted-foreground/20'}`}
                              style={{ height: 22 }}
                            >
                              <div className={`w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${endAtEnabled ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                          </div>
                        </div>

                      </div>
                    </div>
                  )}

                  {/* Summary */}
```

Replace with:

```typescript
                            <button
                              type="button"
                              onClick={() => setEndAtEnabled(v => !v)}
                              className={`w-10 rounded-full transition-all flex items-center px-0.5 ${endAtEnabled ? 'bg-foreground' : 'bg-muted-foreground/20'}`}
                              style={{ height: 22 }}
                            >
                              <div className={`w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${endAtEnabled ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                          </div>
                        </div>

                        {/* Isenção de responsabilidade por banimento — permanente, não dispensável */}
                        <p className="text-[10px] text-muted-foreground/80 leading-relaxed pt-2 border-t">
                          O envio em massa pode resultar em banimento do seu número pelo WhatsApp/Meta, mesmo com as proteções acima ativas. O DizPara não se responsabiliza por banimentos — veja os{' '}
                          <a href="/termos" target="_blank" rel="noopener noreferrer" className="underline font-medium">Termos de Uso</a>.
                        </p>

                      </div>
                    </div>
                  )}

                  {/* Summary */}
```

- [ ] **Step 2: Verify with tsc and build**

Run: `npx tsc --noEmit && npm run build`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "feat(antiban): aviso permanente de isencao de responsabilidade no modal de campanha"
```

---

### Task 6: Chip health badge in the campaign instance selector (A9)

**Files:**
- Modify: `src/components/features/campaigns/CampaignCreateModal.tsx` (import + single-instance selector, ~line 2096–2123)

**Interfaces:**
- Consumes: `InstanceHealthBadge` (already shipped, `src/components/features/connections/InstanceHealthBadge.tsx`, prop `instanceId: string`) — no changes to that component in this plan; its RPC (`get_instance_health`) gains `reply_rate_pct` in the backend plan's migration 263, which the existing component simply ignores today (additive field, no frontend read of it yet — a future, separate enhancement can surface it in the tooltip).

- [ ] **Step 1: Add the import**

Find this exact line (~line 54, after `MessageTemplatesModal`'s import):

```typescript
import { MessageTemplatesModal } from './MessageTemplates'
```

Replace with:

```typescript
import { MessageTemplatesModal } from './MessageTemplates'
import { InstanceHealthBadge } from '@/components/features/connections/InstanceHealthBadge'
```

- [ ] **Step 2: Render the badge next to the single-instance selector**

Find this exact block (~line 2096):

```typescript
                  {!isSequence && channel === 'whatsapp' && (
                    <div className="space-y-1.5">
                      <Label>
                        {(whatsappInstances?.length ?? 0) > 1 ? 'Conexões WhatsApp *' : 'Instância WhatsApp *'}
                      </Label>

                      {(whatsappInstances?.length ?? 0) <= 1 ? (
                        <>
                          <CustomSelect
                            value={watch('whatsapp_instance_id') ?? ''}
                            onValueChange={v => {
                              setValue('whatsapp_instance_id', v, { shouldValidate: true })
                              setInstanceSplitEntries([{ id: crypto.randomUUID(), instance_id: v, split_pct: 100 }])
                            }}
                            placeholder="Selecione uma instância..."
                            options={(whatsappInstances ?? []).map(i => ({
                              value: i.id,
                              label: i.instance_name,
                              sublabel: i.phone_number ?? undefined,
                            }))}
                          />
                          {whatsappInstances?.length === 0 && (
                            <p className="text-xs text-amber-600">Nenhuma instância conectada. Configure em Conexões.</p>
                          )}
                          {errors.whatsapp_instance_id && (
                            <p className="text-xs text-destructive">{errors.whatsapp_instance_id.message}</p>
                          )}
                        </>
                      ) : (
```

Replace with:

```typescript
                  {!isSequence && channel === 'whatsapp' && (
                    <div className="space-y-1.5">
                      <Label>
                        {(whatsappInstances?.length ?? 0) > 1 ? 'Conexões WhatsApp *' : 'Instância WhatsApp *'}
                      </Label>

                      {(whatsappInstances?.length ?? 0) <= 1 ? (
                        <>
                          <div className="flex items-center gap-2">
                            <div className="flex-1">
                              <CustomSelect
                                value={watch('whatsapp_instance_id') ?? ''}
                                onValueChange={v => {
                                  setValue('whatsapp_instance_id', v, { shouldValidate: true })
                                  setInstanceSplitEntries([{ id: crypto.randomUUID(), instance_id: v, split_pct: 100 }])
                                }}
                                placeholder="Selecione uma instância..."
                                options={(whatsappInstances ?? []).map(i => ({
                                  value: i.id,
                                  label: i.instance_name,
                                  sublabel: i.phone_number ?? undefined,
                                }))}
                              />
                            </div>
                            {_selectedInstanceId && <InstanceHealthBadge instanceId={_selectedInstanceId} />}
                          </div>
                          {whatsappInstances?.length === 0 && (
                            <p className="text-xs text-amber-600">Nenhuma instância conectada. Configure em Conexões.</p>
                          )}
                          {errors.whatsapp_instance_id && (
                            <p className="text-xs text-destructive">{errors.whatsapp_instance_id.message}</p>
                          )}
                        </>
                      ) : (
```

- [ ] **Step 3: Verify with tsc and build**

Run: `npx tsc --noEmit && npm run build`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "feat(antiban): badge de saude do chip no seletor de instancia do modal"
```

---

### Task 7: Extract `TERMS_VERSION` into a shared constant

**Files:**
- Create: `src/lib/termsVersion.ts`
- Modify: `src/pages/Auth.tsx:284`
- Modify: `src/contexts/OrgContext.tsx:359,376,379`

**Interfaces:**
- Produces: `export const TERMS_VERSION = '2026-07-accept'` — consumed by Task 8 (`Auth.tsx`) and by `OrgContext.tsx` in this same task.

- [ ] **Step 1: Create the constant file**

```typescript
// src/lib/termsVersion.ts
// Versão atual dos Termos de Uso. Bump aqui força TODOS os usuários a
// re-aceitar via o TermsGate (modal bloqueante) no próximo login — usado
// quando uma mudança material é adicionada aos Termos (ex: nova cláusula
// de isenção de responsabilidade).
export const TERMS_VERSION = '2026-07-accept'
```

- [ ] **Step 2: Use it in `Auth.tsx`**

Find this exact block (~line 280):

```typescript
      // Registrar aceite dos termos (profile criado pelo trigger no signup)
      if (body.user?.id) {
        await supabase.from('profiles').update({
          accepted_terms_at: new Date().toISOString(),
          terms_version: '2026-05-accept',
        }).eq('id', body.user.id)
      }
```

Replace with:

```typescript
      // Registrar aceite dos termos (profile criado pelo trigger no signup)
      if (body.user?.id) {
        await supabase.from('profiles').update({
          accepted_terms_at: new Date().toISOString(),
          terms_version: TERMS_VERSION,
        }).eq('id', body.user.id)
      }
```

Add the import near the top of `Auth.tsx` alongside the other `@/lib` imports:

```typescript
import { TERMS_VERSION } from '@/lib/termsVersion'
```

- [ ] **Step 3: Use it in `OrgContext.tsx`**

Find this exact block (~line 357):

```typescript
  // '2026-05-accept' = aceite explícito pelo usuário
  // '2026-05' (sem sufixo) = backfill retroativo da migration 093 — exige aceite
  const termsAccepted = !loading && profile?.terms_version === '2026-05-accept'
```

Replace with:

```typescript
  // TERMS_VERSION = aceite explícito pelo usuário na versão atual dos Termos.
  // Qualquer valor diferente (incluindo backfills retroativos de versões
  // antigas) exige novo aceite via TermsGate.
  const termsAccepted = !loading && profile?.terms_version === TERMS_VERSION
```

Find this exact block (~line 371):

```typescript
  async function acceptTerms() {
    if (!user) return
    const now = new Date().toISOString()
    const { error } = await supabase.from('profiles').update({
      accepted_terms_at: now,
      terms_version: '2026-05-accept',
    }).eq('id', user.id)
    if (error) throw error
    setProfile(p => p ? { ...p, accepted_terms_at: now, terms_version: '2026-05-accept' } : p)
  }
```

Replace with:

```typescript
  async function acceptTerms() {
    if (!user) return
    const now = new Date().toISOString()
    const { error } = await supabase.from('profiles').update({
      accepted_terms_at: now,
      terms_version: TERMS_VERSION,
    }).eq('id', user.id)
    if (error) throw error
    setProfile(p => p ? { ...p, accepted_terms_at: now, terms_version: TERMS_VERSION } : p)
  }
```

Add the import near the top of `OrgContext.tsx` alongside the other `@/lib` imports:

```typescript
import { TERMS_VERSION } from '@/lib/termsVersion'
```

- [ ] **Step 4: Verify with tsc and build**

Run: `npx tsc --noEmit && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/termsVersion.ts src/pages/Auth.tsx src/contexts/OrgContext.tsx
git commit -m "refactor(antiban): extrai TERMS_VERSION para constante compartilhada"
```

---

### Task 8: Terms of Use — new ban-liability section + version bump

**Files:**
- Modify: `src/pages/legal/Termos.tsx` (full `sections` array rewrite + 2 date strings)

**Interfaces:**
- Consumes: `TERMS_VERSION` from Task 7 is already bumped to `'2026-07-accept'` — this task supplies the actual legal text that version bump represents.

- [ ] **Step 1: Replace the `sections` array**

Find this exact block (the entire `sections` array, lines 5–83):

```typescript
const sections = [
  {
    title: '1. Aceitação dos Termos',
    body: `Ao criar uma conta ou acessar a plataforma DizPara, operada pela VN One (CNPJ 62.924.262/0001-08), doravante denominada "DizPara", você concorda com estes Termos de Uso. Se você representar uma empresa, declara ter poderes para aceitar estes termos em nome da organização.

Estes termos devem ser lidos em conjunto com nossa Política de Privacidade e com a Política de LGPD, que integram o presente instrumento por referência.`,
  },
  {
    title: '2. Descrição do Serviço',
    body: `O DizPara é uma plataforma SaaS (Software as a Service) de captura e disparo de leads que oferece:

• Coleta de dados de empresas via Google Maps Places API, incluindo nome, telefone, e-mail, endereço e avaliações;
• Disparo de campanhas por e-mail via servidor SMTP configurado pelo próprio usuário;
• Disparo de mensagens via WhatsApp;
• Dashboard de acompanhamento de métricas de campanhas;
• Gestão multi-usuário com isolamento de dados por organização.

O serviço é fornecido em modelo de assinatura mensal, com planos Básico, Starter e Pro.`,
  },
  {
    title: '3. Cadastro e Conta',
    body: `Para utilizar o DizPara, você deve: (a) ter pelo menos 18 anos ou a maioridade legal aplicável; (b) fornecer informações verdadeiras e completas no cadastro; (c) manter suas credenciais de acesso em segurança; (d) notificar imediatamente o DizPara em caso de uso não autorizado da sua conta.

Cada conta está vinculada a uma única organização. Você é responsável por todas as ações realizadas através da sua conta.`,
  },
  {
    title: '4. Uso Aceitável',
    body: `Ao utilizar o DizPara, você concorda em NÃO:

• Enviar spam ou mensagens não solicitadas em volume que viole as políticas anti-spam (CAN-SPAM, LGPD, Marco Civil da Internet);
• Coletar dados de pessoas físicas sem base legal adequada prevista na LGPD;
• Usar a plataforma para phishing, golpes ou atividades fraudulentas;
• Tentar burlar limites de cotas ou planos;
• Revender ou sublicenciar o acesso à plataforma sem autorização prévia;
• Realizar engenharia reversa do software.

O DizPara pode suspender contas que violem estas diretrizes sem aviso prévio.`,
  },
  {
    title: '5. Planos e Pagamento',
    body: `Os planos de assinatura são cobrados mensalmente via cartão de crédito processado pelo Stripe. As cobranças são automáticas na data de renovação.

Não há reembolso por períodos não utilizados, exceto quando exigido por lei. O downgrade de plano entra em vigor no próximo ciclo. O upgrade é imediato com ajuste proporcional (pro-rata).

Os preços podem ser alterados com aviso de 30 dias. O uso continuado após a vigência do reajuste implica aceitação.`,
  },
  {
    title: '6. Propriedade Intelectual',
    body: `O DizPara e todos os seus elementos (código-fonte, design, marca, documentação) são propriedade exclusiva da VN One. A assinatura concede uma licença limitada, não exclusiva e intransferível para usar a plataforma.

Seus dados (leads capturados, conteúdo de campanhas, configurações) permanecem de sua propriedade. Ao encerrar a conta, você tem 30 dias para exportar seus dados.`,
  },
  {
    title: '7. Limitação de Responsabilidade',
    body: `O DizPara não se responsabiliza por: (a) resultados de vendas ou conversões geradas via campanhas; (b) suspensão de números WhatsApp por violação das políticas do Meta; (c) bloqueios de e-mail por provedores receptores (spam filters); (d) precisão ou completude dos dados fornecidos pelo Google Maps.

A responsabilidade máxima do DizPara está limitada ao valor pago nos últimos 3 meses de assinatura.`,
  },
  {
    title: '8. Privacidade e LGPD',
    body: `O tratamento de dados pessoais pelo DizPara segue nossa Política de Privacidade e as disposições da Lei nº 13.709/2018 (LGPD). Dados de leads capturados ficam armazenados nos servidores do Supabase (AWS São Paulo - sa-east-1) e nunca são compartilhados com terceiros para fins comerciais.

Consulte nossa Política de LGPD para detalhes sobre seus direitos como titular de dados.`,
  },
  {
    title: '9. Rescisão',
    body: `Você pode cancelar a assinatura a qualquer momento pelo painel de Faturamento. O acesso permanece ativo até o fim do período já pago. O DizPara pode encerrar contas que violem estes termos, com ou sem aviso prévio.

Após o encerramento, os dados são mantidos por 90 dias em backup antes da exclusão definitiva.`,
  },
  {
    title: '10. Disposições Gerais',
    body: `Estes termos são regidos pela legislação brasileira. O foro eleito para dirimir eventuais conflitos é o da Comarca de Recife/PE, com renúncia a qualquer outro.

Caso alguma disposição destes termos seja considerada inválida ou inexequível, as demais permanecem em plena vigência.

Última atualização: 16 de maio de 2026.`,
  },
]
```

Replace with:

```typescript
const sections = [
  {
    title: '1. Aceitação dos Termos',
    body: `Ao criar uma conta ou acessar a plataforma DizPara, operada pela VN One (CNPJ 62.924.262/0001-08), doravante denominada "DizPara", você concorda com estes Termos de Uso. Se você representar uma empresa, declara ter poderes para aceitar estes termos em nome da organização.

Estes termos devem ser lidos em conjunto com nossa Política de Privacidade e com a Política de LGPD, que integram o presente instrumento por referência.`,
  },
  {
    title: '2. Descrição do Serviço',
    body: `O DizPara é uma plataforma SaaS (Software as a Service) de captura e disparo de leads que oferece:

• Coleta de dados de empresas via Google Maps Places API, incluindo nome, telefone, e-mail, endereço e avaliações;
• Disparo de campanhas por e-mail via servidor SMTP configurado pelo próprio usuário;
• Disparo de mensagens via WhatsApp;
• Dashboard de acompanhamento de métricas de campanhas;
• Gestão multi-usuário com isolamento de dados por organização.

O serviço é fornecido em modelo de assinatura mensal, com planos Básico, Starter e Pro.`,
  },
  {
    title: '3. Cadastro e Conta',
    body: `Para utilizar o DizPara, você deve: (a) ter pelo menos 18 anos ou a maioridade legal aplicável; (b) fornecer informações verdadeiras e completas no cadastro; (c) manter suas credenciais de acesso em segurança; (d) notificar imediatamente o DizPara em caso de uso não autorizado da sua conta.

Cada conta está vinculada a uma única organização. Você é responsável por todas as ações realizadas através da sua conta.`,
  },
  {
    title: '4. Uso Aceitável',
    body: `Ao utilizar o DizPara, você concorda em NÃO:

• Enviar spam ou mensagens não solicitadas em volume que viole as políticas anti-spam (CAN-SPAM, LGPD, Marco Civil da Internet);
• Coletar dados de pessoas físicas sem base legal adequada prevista na LGPD;
• Usar a plataforma para phishing, golpes ou atividades fraudulentas;
• Tentar burlar limites de cotas ou planos;
• Revender ou sublicenciar o acesso à plataforma sem autorização prévia;
• Realizar engenharia reversa do software.

O DizPara pode suspender contas que violem estas diretrizes sem aviso prévio.`,
  },
  {
    title: '5. Riscos do WhatsApp e Isenção de Responsabilidade por Banimentos',
    body: `O envio de mensagens em massa via WhatsApp está sujeito às políticas de uso e aos algoritmos de detecção de spam da Meta/WhatsApp, que estão fora do controle do DizPara. Banimentos, suspensões temporárias ou restrições de número podem ocorrer mesmo quando as boas práticas da plataforma são seguidas integralmente.

O DizPara oferece mecanismos de mitigação de risco (aquecimento gradual de número, controle de velocidade de envio, limites diários, variação de conteúdo, pausas automáticas, entre outros) como cortesia técnica, mas NÃO GARANTE a ausência de banimento e NÃO SE RESPONSABILIZA por banimentos, suspensões, restrições ou qualquer penalidade aplicada pelo WhatsApp/Meta ao número do usuário, nem por perdas financeiras, comerciais ou de qualquer natureza decorrentes dessas ações.

O usuário é o único responsável pela decisão de uso do seu número de WhatsApp para disparo em massa, pelo conteúdo enviado e pelo volume de envio escolhido, e declara estar ciente do risco inerente a essa atividade.`,
  },
  {
    title: '6. Planos e Pagamento',
    body: `Os planos de assinatura são cobrados mensalmente via cartão de crédito processado pelo Stripe. As cobranças são automáticas na data de renovação.

Não há reembolso por períodos não utilizados, exceto quando exigido por lei. O downgrade de plano entra em vigor no próximo ciclo. O upgrade é imediato com ajuste proporcional (pro-rata).

Os preços podem ser alterados com aviso de 30 dias. O uso continuado após a vigência do reajuste implica aceitação.`,
  },
  {
    title: '7. Propriedade Intelectual',
    body: `O DizPara e todos os seus elementos (código-fonte, design, marca, documentação) são propriedade exclusiva da VN One. A assinatura concede uma licença limitada, não exclusiva e intransferível para usar a plataforma.

Seus dados (leads capturados, conteúdo de campanhas, configurações) permanecem de sua propriedade. Ao encerrar a conta, você tem 30 dias para exportar seus dados.`,
  },
  {
    title: '8. Limitação de Responsabilidade',
    body: `O DizPara não se responsabiliza por: (a) resultados de vendas ou conversões geradas via campanhas; (b) suspensão de números WhatsApp por violação das políticas do Meta — ver seção 5 acima para o tratamento específico deste risco; (c) bloqueios de e-mail por provedores receptores (spam filters); (d) precisão ou completude dos dados fornecidos pelo Google Maps.

A responsabilidade máxima do DizPara está limitada ao valor pago nos últimos 3 meses de assinatura.`,
  },
  {
    title: '9. Privacidade e LGPD',
    body: `O tratamento de dados pessoais pelo DizPara segue nossa Política de Privacidade e as disposições da Lei nº 13.709/2018 (LGPD). Dados de leads capturados ficam armazenados nos servidores do Supabase (AWS São Paulo - sa-east-1) e nunca são compartilhados com terceiros para fins comerciais.

Consulte nossa Política de LGPD para detalhes sobre seus direitos como titular de dados.`,
  },
  {
    title: '10. Rescisão',
    body: `Você pode cancelar a assinatura a qualquer momento pelo painel de Faturamento. O acesso permanece ativo até o fim do período já pago. O DizPara pode encerrar contas que violem estes termos, com ou sem aviso prévio.

Após o encerramento, os dados são mantidos por 90 dias em backup antes da exclusão definitiva.`,
  },
  {
    title: '11. Disposições Gerais',
    body: `Estes termos são regidos pela legislação brasileira. O foro eleito para dirimir eventuais conflitos é o da Comarca de Recife/PE, com renúncia a qualquer outro.

Caso alguma disposição destes termos seja considerada inválida ou inexequível, as demais permanecem em plena vigência.

Última atualização: 20 de julho de 2026.`,
  },
]
```

- [ ] **Step 2: Update the header date and the "Resumo rápido" callout**

Find this exact block (~line 109):

```typescript
          <p className="text-white/60">Última atualização: 16 de maio de 2026</p>
```

Replace with:

```typescript
          <p className="text-white/60">Última atualização: 20 de julho de 2026</p>
```

Find this exact block (~line 116):

```typescript
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 mb-10">
            <p className="text-amber-800 text-sm">
              <strong>Resumo rápido:</strong> O DizPara é uma ferramenta de prospecção. Você é responsável pelo conteúdo das campanhas que dispara e pelo cumprimento das leis anti-spam e da LGPD. Não é permitido usar a plataforma para fins ilícitos.
            </p>
          </div>
```

Replace with:

```typescript
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 mb-10">
            <p className="text-amber-800 text-sm">
              <strong>Resumo rápido:</strong> O DizPara é uma ferramenta de prospecção. Você é responsável pelo conteúdo das campanhas que dispara e pelo cumprimento das leis anti-spam e da LGPD. Não é permitido usar a plataforma para fins ilícitos. Disparos em massa via WhatsApp podem resultar em banimento do número pela Meta — o DizPara oferece proteções de mitigação, mas não garante nem se responsabiliza por banimentos (seção 5).
            </p>
          </div>
```

- [ ] **Step 3: Verify with tsc and build**

Run: `npx tsc --noEmit && npm run build`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/pages/legal/Termos.tsx
git commit -m "feat(antiban): nova secao de isencao de responsabilidade por banimento nos termos"
```

---

### Task 9: Update the WhatsApp campaign article in `Ajuda.tsx`

**Files:**
- Modify: `src/pages/legal/Ajuda.tsx:~586-605`

- [ ] **Step 1: Mention the new protections**

Find this exact block:

```typescript
            <P>Campanhas de WhatsApp enviam mensagens personalizadas para os telefones dos seus leads usando uma instância WhatsApp conectada. O envio respeita intervalos automáticos para evitar banimentos.</P>
```

Replace with:

```typescript
            <P>Campanhas de WhatsApp enviam mensagens personalizadas para os telefones dos seus leads usando uma instância WhatsApp conectada. O envio respeita intervalos automáticos, variação de conteúdo (spintax) e pausas de descanso para reduzir o risco de banimento.</P>
```

Find this exact block:

```typescript
            <Callout type="warning">
              O WhatsApp monitora comportamento de disparo em massa. Recomendamos: mensagens curtas e naturais, volume gradual (máx. 200/dia por número), sempre incluir opt-out ("Responda SAIR para não receber mais").
            </Callout>
```

Replace with:

```typescript
            <Callout type="warning">
              O WhatsApp monitora comportamento de disparo em massa. Recomendamos: mensagens curtas e naturais, volume gradual (máx. 200/dia por número), sempre incluir opt-out ("Responda SAIR para não receber mais"). O DizPara pausa automaticamente a campanha se detectar um número alto de mensagens sem nenhuma resposta — sinal de possível restrição silenciosa pelo WhatsApp. Ainda assim, banimentos podem ocorrer mesmo seguindo as boas práticas — veja os Termos de Uso.
            </Callout>
```

- [ ] **Step 2: Verify with tsc and build**

Run: `npx tsc --noEmit && npm run build`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/pages/legal/Ajuda.tsx
git commit -m "docs(antiban): atualiza artigo de campanha whatsapp com novas protecoes"
```

---

### Task 10: Deploy (guided — git push + Easypanel)

**Files:** none (operational task)

- [ ] **Step 1: Run full verification**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: all three green.

- [ ] **Step 2: Push and deploy**

Push to the branch this project deploys from, then trigger "Implantar" in Easypanel per the established convention for this project.

- [ ] **Step 3: Functional check (Playwright, admin test account)**

- Create/edit a WhatsApp campaign and confirm: `randomInterval`/`dailyLimitEnabled` default to on for a new campaign; the link/media warning appears when the body contains a URL; the permanent disclaimer line is visible; the health badge renders next to the instance selector when an instance is selected.
- Open `/termos` and confirm the new section 5 renders with the renumbered sections following it, and the updated date.
- Log out and back in (or otherwise trigger `TermsGate`) to confirm re-acceptance is requested.
- Open a campaign paused with `pause_reason='no_engagement'` (if one exists from the backend plan's testing) and confirm the new banner renders — otherwise this can only be confirmed once the backend plan has deployed and produced a real occurrence.

- [ ] **Step 4: Report back**

Summarize what was deployed and the functional check results.
