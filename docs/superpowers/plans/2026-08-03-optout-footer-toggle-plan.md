# Toggle de aviso de opt-out no rodapé — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adicionar um toggle por campanha ("Aviso de opt-out no rodapé") na seção "Configurações anti-ban" que controla apenas se o rodapé `"Para não receber mais mensagens, responda PARAR."` é anexado às mensagens enviadas — sem nunca alterar o bloqueio automático (incondicional, exigência LGPD) que já ocorre quando um lead responde "PARAR".

**Architecture:** Nova coluna `campaigns.send_optout_footer boolean not null default true`. `appendOptOutFooter()` ganha um 3º parâmetro `shouldSend`; os dois pontos de chamada em `send-whatsapp/index.ts` passam `campaign.send_optout_footer`. `whatsapp-webhook/index.ts` (bloqueio ao responder PARAR) não é tocado.

**Tech Stack:** PostgreSQL (migration), Deno/TypeScript (Edge Functions), React/TypeScript (frontend), Deno.test (testes unitários).

---

### Task 1: Migration — nova coluna `campaigns.send_optout_footer`

**Files:**
- Create: `supabase/migrations/435_campaign_optout_footer_toggle.sql`

- [ ] **Step 1: Criar o arquivo da migration**

```sql
-- Toggle por campanha pra controlar se o rodapé de aviso de opt-out
-- ("Para não receber mais mensagens, responda PARAR.") é anexado às
-- mensagens enviadas. Pedido pelo usuário (2026-08-03) após ver o
-- rodapé numa conversa real e querer o mesmo padrão de configuração
-- das outras "Configurações anti-ban" (send_speed/daily_limit/etc).
--
-- IMPORTANTE: este toggle controla SÓ o envio do aviso. O bloqueio
-- automático que ocorre quando um lead responde "PARAR"/"SAIR"/"STOP"
-- (regex OPT_OUT em whatsapp-webhook/index.ts, seta
-- leads.unsubscribed_whatsapp=true) continua incondicional, ligado ou
-- não — é exigência legal (LGPD Art. 18 §2, direito de oposição) que
-- não deveria depender de configuração de anti-ban. Decisão deliberada
-- pra não abrir risco jurídico à plataforma.
--
-- DEFAULT true: toda campanha (nova ou já existente) mantém o
-- comportamento atual (aviso enviado) a menos que o usuário desligue
-- conscientemente — mesmo padrão de segurança-por-padrão de
-- daily_limit/random_interval (migration 249/253).
ALTER TABLE public.campaigns
  ADD COLUMN send_optout_footer boolean NOT NULL DEFAULT true;
```

- [ ] **Step 2: Testar em dry-run contra produção (BEGIN/ROLLBACK) antes de aplicar de verdade**

Seguir o padrão estabelecido do repo (ver `instrucoes/deploy-backend-vps.md`): SSH no servidor, enviar o arquivo, rodar:

```bash
(echo "BEGIN;"; cat 435_campaign_optout_footer_toggle.sql; echo "\d campaigns"; echo "ROLLBACK;") | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres
```

Esperado: `ALTER TABLE` sem erro, e `\d campaigns` mostrando a coluna nova `send_optout_footer | boolean | not null | default true` antes do `ROLLBACK`.

- [ ] **Step 3: Aplicar de verdade em produção**

```bash
cat 435_campaign_optout_footer_toggle.sql | docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1
```

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/435_campaign_optout_footer_toggle.sql
git commit -m "feat(campaigns): adiciona coluna send_optout_footer (toggle de aviso de opt-out)"
```

---

### Task 2: `appendOptOutFooter` ganha o parâmetro `shouldSend` (TDD)

**Files:**
- Modify: `supabase/functions/_shared/message-vars.ts:93-95`
- Modify: `supabase/functions/_shared/message-vars.test.ts` (adicionar ao final do arquivo)

- [ ] **Step 1: Escrever os testes que falham primeiro**

Adicionar ao final de `supabase/functions/_shared/message-vars.test.ts` (não existe nenhum teste de `appendOptOutFooter` neste arquivo hoje — só de `interpolateMessageBody`):

```ts
import { appendOptOutFooter } from './message-vars.ts'

const OPT_OUT_FOOTER_TEXT = '\n\n_Para não receber mais mensagens, responda PARAR._'

Deno.test('appendOptOutFooter - individual + shouldSend=true anexa o rodapé', () => {
  assertEquals(appendOptOutFooter('Olá!', false, true), `Olá!${OPT_OUT_FOOTER_TEXT}`)
})

Deno.test('appendOptOutFooter - individual + shouldSend=false NÃO anexa o rodapé', () => {
  assertEquals(appendOptOutFooter('Olá!', false, false), 'Olá!')
})

Deno.test('appendOptOutFooter - grupo + shouldSend=true ainda NÃO anexa (grupo nunca recebe)', () => {
  assertEquals(appendOptOutFooter('Bom dia grupo!', true, true), 'Bom dia grupo!')
})

Deno.test('appendOptOutFooter - grupo + shouldSend=false NÃO anexa', () => {
  assertEquals(appendOptOutFooter('Bom dia grupo!', true, false), 'Bom dia grupo!')
})
```

(a linha `import { appendOptOutFooter } from './message-vars.ts'` deve se juntar ao import já existente no topo do arquivo — `import { interpolateMessageBody, type MessageVarsLead } from './message-vars.ts'` — em vez de um segundo `import` duplicado.)

- [ ] **Step 2: Rodar os testes e confirmar que falham**

Run: `cd supabase/functions/_shared && deno test message-vars.test.ts`
Expected: FAIL — a assinatura atual de `appendOptOutFooter` só declara 2 parâmetros; o Deno/TS acusa erro de tipo (argumento excedente) ao chamar com 3 argumentos, ou (se TS não travar a chamada) o caso `shouldSend=false` falha porque a implementação atual sempre anexa o rodapé quando `isGroup=false`, ignorando um 3º parâmetro que ainda não existe.

- [ ] **Step 3: Implementar o 3º parâmetro**

Em `supabase/functions/_shared/message-vars.ts:93-95`, substituir:

```ts
export function appendOptOutFooter(body: string, isGroup: boolean): string {
  return isGroup ? body : `${body}${OPT_OUT_FOOTER}`
}
```

por:

```ts
export function appendOptOutFooter(body: string, isGroup: boolean, shouldSend: boolean): string {
  return (isGroup || !shouldSend) ? body : `${body}${OPT_OUT_FOOTER}`
}
```

- [ ] **Step 4: Rodar os testes de novo e confirmar que passam**

Run: `cd supabase/functions/_shared && deno test message-vars.test.ts`
Expected: PASS — todos os testes de `interpolateMessageBody` (já existentes) continuam passando, e os 4 novos de `appendOptOutFooter` também passam.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/message-vars.ts supabase/functions/_shared/message-vars.test.ts
git commit -m "feat(whatsapp): appendOptOutFooter aceita shouldSend pra controlar o rodape de opt-out"
```

---

### Task 3: `send-whatsapp/index.ts` — os dois pontos de envio passam a ler `campaign.send_optout_footer`

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts:1422` (fluxo multi-instância)
- Modify: `supabase/functions/send-whatsapp/index.ts:2295` (fluxo legado)

Nota: `campaign` já vem de `select('*, whatsapp_instances(*)')` (linhas 344-345 do mesmo arquivo), então a coluna nova já está no objeto sem precisar mudar a query. O padrão de leitura de um boolean solto no objeto `campaign` (não tipado) já existe pra `mention_all_groups` (linhas 1427/2298) — vamos seguir o mesmo padrão de cast.

- [ ] **Step 1: Atualizar o call site multi-instância**

Em `supabase/functions/send-whatsapp/index.ts:1422`, substituir:

```ts
          const body = appendOptOutFooter(interpolateMessageBody(rawBody, isGroupMulti ? null : lead, isGroupMulti, now), isGroupMulti)
```

por:

```ts
          const body = appendOptOutFooter(interpolateMessageBody(rawBody, isGroupMulti ? null : lead, isGroupMulti, now), isGroupMulti, (campaign as Record<string, unknown>).send_optout_footer !== false)
```

- [ ] **Step 2: Atualizar o call site legado**

Em `supabase/functions/send-whatsapp/index.ts:2295`, substituir:

```ts
      const body = appendOptOutFooter(interpolateMessageBody(rawBody, isGroupLegacy ? null : lead, isGroupLegacy, now), isGroupLegacy)
```

por:

```ts
      const body = appendOptOutFooter(interpolateMessageBody(rawBody, isGroupLegacy ? null : lead, isGroupLegacy, now), isGroupLegacy, (campaign as Record<string, unknown>).send_optout_footer !== false)
```

(`!== false` em vez de checagem direta de truthy — trata `null`/`undefined` como "enviar o aviso", nunca como "não enviar" por ausência de dado. Protege campanhas antigas cujo valor pode não ter sido populado por algum motivo, mesmo com `DEFAULT true` na migration.)

- [ ] **Step 3: Rodar o typecheck do projeto Deno das Edge Functions**

Run: `cd supabase/functions && deno check send-whatsapp/index.ts`
Expected: sem erros novos (o cast `as Record<string, unknown>` já é o padrão usado nas linhas vizinhas pro mesmo tipo de acesso).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(whatsapp): send-whatsapp respeita campaign.send_optout_footer nos dois fluxos de envio"
```

---

### Task 4: Tipo `DbCampaign` — adicionar `send_optout_footer`

**Files:**
- Modify: `src/types/database.ts:284-290`

- [ ] **Step 1: Adicionar o campo ao tipo**

Em `src/types/database.ts`, dentro do bloco `// Anti-ban settings` (linhas 284-290), substituir:

```ts
  // Anti-ban settings
  send_speed: SendSpeed
  daily_limit: number | null
  random_interval: boolean
  work_hours_start: string | null
  work_hours_end: string | null
  end_at: string | null
```

por:

```ts
  // Anti-ban settings
  send_speed: SendSpeed
  daily_limit: number | null
  random_interval: boolean
  work_hours_start: string | null
  work_hours_end: string | null
  end_at: string | null
  send_optout_footer: boolean
```

- [ ] **Step 2: Commit**

```bash
git add src/types/database.ts
git commit -m "feat(campaigns): adiciona send_optout_footer ao tipo DbCampaign"
```

---

### Task 5: `CampaignCreateModal.tsx` — estado, payload, UI e botão de recomendação

**Files:**
- Modify: `src/components/features/campaigns/CampaignCreateModal.tsx`

- [ ] **Step 1: Adicionar o campo à interface `CampaignPrefill`**

Em `src/components/features/campaigns/CampaignCreateModal.tsx`, logo após a linha `work_hours_end?: string | null` (linha 133) e antes de `end_at?: string | null` (linha 134):

```ts
  work_hours_start?: string | null
  work_hours_end?: string | null
  send_optout_footer?: boolean
  end_at?: string | null
```

- [ ] **Step 2: Adicionar o estado, junto aos outros de anti-ban**

Em `src/components/features/campaigns/CampaignCreateModal.tsx:304`, logo após a linha do `randomInterval`:

```ts
  const [randomInterval, setRandomInterval] = useState(prefill?.random_interval ?? true)
  const [sendOptOutFooter, setSendOptOutFooter] = useState(prefill?.send_optout_footer ?? true)
```

- [ ] **Step 3: Incluir no `antiBanPayload`**

Em `src/components/features/campaigns/CampaignCreateModal.tsx:1246-1253`, substituir:

```ts
      const antiBanPayload = {
        send_speed: sendSpeed,
        daily_limit: dailyLimitEnabled ? dailyLimit : null,
        random_interval: randomInterval,
        work_hours_start: workHoursEnabled ? workHoursStart : null,
        work_hours_end: workHoursEnabled ? workHoursEnd : null,
        end_at: endAtEnabled && endAt ? new Date(endAt).toISOString() : null,
      }
```

por:

```ts
      const antiBanPayload = {
        send_speed: sendSpeed,
        daily_limit: dailyLimitEnabled ? dailyLimit : null,
        random_interval: randomInterval,
        work_hours_start: workHoursEnabled ? workHoursStart : null,
        work_hours_end: workHoursEnabled ? workHoursEnd : null,
        end_at: endAtEnabled && endAt ? new Date(endAt).toISOString() : null,
        send_optout_footer: sendOptOutFooter,
      }
```

(Esse objeto já é espalhado com `...antiBanPayload` tanto no `updatePayload` de edição — linha 1270 — quanto no insert de campanha nova — linha 1435 — então um único ponto de mudança cobre os dois caminhos.)

- [ ] **Step 4: Fazer o botão "Aplicar recomendação" também ligar o toggle**

Em `src/components/features/campaigns/CampaignCreateModal.tsx:3588-3599`, substituir:

```ts
                          onClick={() => {
                            // Aplica a configuração mais conservadora para reduzir risco de ban
                            setSendSpeed('muito_lento')
                            setRandomInterval(true)
                            setDailyLimitEnabled(true)
                            setDailyLimit(warmup?.isWarmup ? warmup.maxPerDay : 50)
                            setWorkHoursEnabled(true)
                            setWorkHoursStart('08:00')
                            setWorkHoursEnd('18:00')
                            // Feedback visual temporário
                            setAntiBanApplied(true)
                            setTimeout(() => setAntiBanApplied(false), 2500)
                          }}
```

por:

```ts
                          onClick={() => {
                            // Aplica a configuração mais conservadora para reduzir risco de ban
                            setSendSpeed('muito_lento')
                            setRandomInterval(true)
                            setDailyLimitEnabled(true)
                            setDailyLimit(warmup?.isWarmup ? warmup.maxPerDay : 50)
                            setWorkHoursEnabled(true)
                            setWorkHoursStart('08:00')
                            setWorkHoursEnd('18:00')
                            setSendOptOutFooter(true)
                            // Feedback visual temporário
                            setAntiBanApplied(true)
                            setTimeout(() => setAntiBanApplied(false), 2500)
                          }}
```

- [ ] **Step 5: Adicionar o toggle e o banner de aviso na UI**

Em `src/components/features/campaigns/CampaignCreateModal.tsx`, logo depois do bloco "Intervalo aleatório" (que termina na linha 3760 com o `</div>` de fechamento) e antes do comentário `{/* Limite diário */}` (linha 3762):

```tsx
                        {/* Intervalo aleatório */}
                        <div className="flex items-center justify-between py-2 border-t">
                          <div className="flex items-center gap-2">
                            <Timer size={13} className="text-brand-blue" />
                            <div>
                              <p className="text-xs font-semibold">Variação extra no intervalo</p>
                              <p className="text-[10px] text-muted-foreground">Sempre há uma variação de humanização entre mensagens; ligar aumenta essa variação (mais imprevisível, ainda mais parecido com envio manual)</p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setRandomInterval(v => !v)}
                            className={`w-10 h-5.5 rounded-full transition-all flex items-center px-0.5 ${randomInterval ? 'bg-brand-blue' : 'bg-muted-foreground/20'}`}
                            style={{ height: 22 }}
                          >
                            <div className={`w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${randomInterval ? 'translate-x-4' : 'translate-x-0'}`} />
                          </button>
                        </div>

                        {/* Aviso de opt-out no rodapé */}
                        <div className="py-2 border-t">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <MegaphoneSimple size={13} className="text-brand-cyan" />
                              <div>
                                <p className="text-xs font-semibold">Aviso de opt-out no rodapé</p>
                                <p className="text-[10px] text-muted-foreground">Anexa "Para não receber mais mensagens, responda PARAR." em cada mensagem</p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setSendOptOutFooter(v => !v)}
                              className={`w-10 h-5.5 rounded-full transition-all flex items-center px-0.5 ${sendOptOutFooter ? 'bg-brand-cyan' : 'bg-muted-foreground/20'}`}
                              style={{ height: 22 }}
                            >
                              <div className={`w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${sendOptOutFooter ? 'translate-x-4' : 'translate-x-0'}`} />
                            </button>
                          </div>
                          {!sendOptOutFooter && (
                            <div className="mt-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-3 py-2.5">
                              <p className="text-[10px] text-amber-700 dark:text-amber-400">
                                Sem o aviso, o lead tem menos facilidade pra exercer o direito de oposição do LGPD. O risco pela ausência do aviso é seu.
                              </p>
                            </div>
                          )}
                        </div>
```

(`MegaphoneSimple` já está importado no topo do arquivo, linha 14 — nenhum import novo necessário.)

- [ ] **Step 6: Rodar o build local pra confirmar que compila**

Run: `pnpm build`
Expected: build limpo, sem erros de tipo (o mesmo comando que roda no deploy do Easypanel — ver `instrucoes/deploy-frontend-easypanel.md`).

- [ ] **Step 7: Commit**

```bash
git add src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "feat(campaigns): toggle de aviso de opt-out na secao Configuracoes anti-ban"
```

---

### Task 6: `Campaigns.tsx` — propagar o campo em editar e duplicar campanha

**Files:**
- Modify: `src/pages/Campaigns.tsx:342-367` (`handleDuplicate`)
- Modify: `src/pages/Campaigns.tsx:369-455` (`handleEdit`)

Nota: achado 16.4 (já corrigido antes) documentou exatamente este risco — duplicar/editar campanha esquecendo de copiar um campo de anti-ban faz a campanha nova/editada silenciosamente reverter pro default do zod schema. Sem este task, o toggle novo cairia nesse mesmo bug.

- [ ] **Step 1: Adicionar o campo em `handleDuplicate`**

Em `src/pages/Campaigns.tsx:353-362`, substituir:

```ts
      // Achado 16.4: faltavam aqui — sem eles, duplicar sempre resetava a
      // campanha nova pros defaults do zod schema, silenciosamente diferente
      // do anti-ban e da mídia configurados na campanha original.
      send_speed: c.send_speed,
      daily_limit: c.daily_limit,
      random_interval: c.random_interval,
      work_hours_start: c.work_hours_start,
      work_hours_end: c.work_hours_end,
      ab_test_sample_pct: c.ab_test_sample_pct,
      ab_test_eval_hours: c.ab_test_eval_hours,
      media_url: c.media_url ?? undefined,
      media_type: c.media_type ?? undefined,
    })
    setShowCreate(true)
  }
```

por:

```ts
      // Achado 16.4: faltavam aqui — sem eles, duplicar sempre resetava a
      // campanha nova pros defaults do zod schema, silenciosamente diferente
      // do anti-ban e da mídia configurados na campanha original.
      send_speed: c.send_speed,
      daily_limit: c.daily_limit,
      random_interval: c.random_interval,
      work_hours_start: c.work_hours_start,
      work_hours_end: c.work_hours_end,
      send_optout_footer: c.send_optout_footer,
      ab_test_sample_pct: c.ab_test_sample_pct,
      ab_test_eval_hours: c.ab_test_eval_hours,
      media_url: c.media_url ?? undefined,
      media_type: c.media_type ?? undefined,
    })
    setShowCreate(true)
  }
```

- [ ] **Step 2: Adicionar o campo em `handleEdit`**

Em `src/pages/Campaigns.tsx:442-446`, substituir:

```ts
      send_speed: c.send_speed,
      daily_limit: c.daily_limit,
      random_interval: c.random_interval,
      work_hours_start: c.work_hours_start,
      work_hours_end: c.work_hours_end,
      end_at: c.end_at ?? undefined,
```

por:

```ts
      send_speed: c.send_speed,
      daily_limit: c.daily_limit,
      random_interval: c.random_interval,
      work_hours_start: c.work_hours_start,
      work_hours_end: c.work_hours_end,
      send_optout_footer: c.send_optout_footer,
      end_at: c.end_at ?? undefined,
```

- [ ] **Step 3: Rodar o build local de novo (cobre `Campaigns.tsx` + `CampaignCreateModal.tsx` juntos)**

Run: `pnpm build`
Expected: build limpo.

- [ ] **Step 4: Commit**

```bash
git add src/pages/Campaigns.tsx
git commit -m "fix(campaigns): duplicar/editar campanha propaga send_optout_footer (mesmo padrao do achado 16.4)"
```

---

### Task 7: Deploy e verificação ao vivo

**Files:** nenhum arquivo novo — só deploy e testes manuais dos 6 tasks anteriores.

- [ ] **Step 1: Deploy do backend (Edge Functions)**

Seguir o padrão do repo (`instrucoes/deploy-backend-vps.md`): SFTP upload de `send-whatsapp/index.ts` e `_shared/message-vars.ts` pro servidor, depois:

```bash
docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions
```

- [ ] **Step 2: Deploy do frontend**

Seguir `instrucoes/deploy-frontend-easypanel.md`: `pnpm build` local (já validado nos Tasks 5/6) → `git push origin main` → disparar o webhook de deploy (`deploymentUrl` do serviço `dizpara-front`) → confirmar container novo via `docker ps`.

- [ ] **Step 3: Teste manual — toggle desligado não envia o rodapé**

Criar uma campanha de teste (WhatsApp, 1 lead de teste, "Buscar até 1 lead" ou lead já existente de teste) com "Aviso de opt-out no rodapé" DESLIGADO. Disparar. Confirmar na conversa real do WhatsApp que a mensagem NÃO tem o texto "Para não receber mais mensagens, responda PARAR." no final.

- [ ] **Step 4: Teste manual — bloqueio por "PARAR" continua funcionando mesmo com o toggle desligado**

Na mesma conversa de teste do Step 3 (toggle desligado, sem o aviso visível), responder exatamente "PARAR" pelo WhatsApp. Consultar o banco:

```sql
SELECT unsubscribed_whatsapp, unsubscribed_at, unsubscribed_reason FROM leads WHERE id = '<id-do-lead-de-teste>';
```

Esperado: `unsubscribed_whatsapp = true`, confirmando que o bloqueio funciona independente do aviso ter sido mostrado.

- [ ] **Step 5: Teste manual — toggle ligado (padrão) mantém o comportamento atual**

Criar uma segunda campanha de teste com o toggle LIGADO (ou não mexer nele — é o default). Confirmar que a mensagem enviada TEM o rodapé de aviso, igual ao comportamento anterior a esta feature.

- [ ] **Step 6: Confirmar que campanhas antigas (criadas antes da migration 435) continuam com o aviso ativo**

```sql
SELECT count(*), send_optout_footer FROM campaigns GROUP BY send_optout_footer;
```

Esperado: toda campanha pré-existente com `send_optout_footer = true` (via `DEFAULT true` da migration), nenhuma linha com `NULL`.
