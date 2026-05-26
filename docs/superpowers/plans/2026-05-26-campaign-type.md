# Campaign Type (Prospecção vs Marketing) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **QA/Security gates obrigatórios:** Em cada Task que toca backend ou lógica de negócio, rodar /qa-specialist, /bug-hunter, /saas-security-auditor e /security-review antes de commitar.

**Goal:** Distinguir campanhas de Prospecção (disparam automações + Kanban) de campanhas de Marketing/Broadcast (só enviam, sem automações), evitando ruído no Kanban quando clientes existentes respondem promoções sazonais.

**Architecture:** Adicionar coluna `campaign_type` na tabela `campaigns` (DEFAULT `prospecting`). No `CampaignCreateModal`, expor selector no Passo 0 (Canal). No `whatsapp-webhook`, antes de chamar o `trigger-processor`, verificar se a campanha mais recente enviada para o lead naquela instância é `marketing` — se sim, bloquear automações (mensagem já salva no histórico).

**Tech Stack:** Supabase (PostgreSQL migration + Edge Function Deno/TypeScript), React + TypeScript (CampaignCreateModal), Zod (validação de schema do form).

---

## Mapa de Arquivos

| Arquivo | Ação | Responsabilidade |
|---|---|---|
| `supabase/migrations/075_campaign_type.sql` | Criar | ALTER TABLE campaigns + constraint |
| `src/types/database.ts` | Modificar | Adicionar `campaign_type` ao `DbCampaign` |
| `src/components/features/campaigns/CampaignCreateModal.tsx` | Modificar | Estado + UI selector + payload de submit |
| `supabase/functions/whatsapp-webhook/index.ts` | Modificar | Checagem de marketing antes do trigger-processor |

---

## Task 1: Migration SQL

**Files:**
- Create: `supabase/migrations/075_campaign_type.sql`

- [ ] **Step 1: Criar o arquivo de migration**

```sql
-- supabase/migrations/075_campaign_type.sql
ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS campaign_type text NOT NULL DEFAULT 'prospecting'
  CHECK (campaign_type IN ('prospecting', 'marketing'));

COMMENT ON COLUMN campaigns.campaign_type IS
  'prospecting = dispara automações e move Kanban | marketing = só envia e rastreia entrega';
```

- [ ] **Step 2: Aplicar a migration no Supabase**

```bash
npx supabase db push --project-ref ekexwfgkvimblauzuybn
```

Esperado: `Applied 1 migration` sem erros.

- [ ] **Step 3: Verificar no banco**

```bash
npx supabase db query "SELECT column_name, data_type, column_default FROM information_schema.columns WHERE table_name = 'campaigns' AND column_name = 'campaign_type';" --project-ref ekexwfgkvimblauzuybn
```

Esperado: linha com `campaign_type | text | 'prospecting'`.

- [ ] **Step 4: Verificar que campanhas existentes têm o DEFAULT**

```bash
npx supabase db query "SELECT COUNT(*) FROM campaigns WHERE campaign_type = 'prospecting';" --project-ref ekexwfgkvimblauzuybn
```

Esperado: total igual ao número total de campanhas (todas herdaram o DEFAULT).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/075_campaign_type.sql
git commit -m "feat: migration campaign_type (prospecting|marketing) DEFAULT prospecting"
```

---

## Task 2: Tipo TypeScript

**Files:**
- Modify: `src/types/database.ts:182-217`

- [ ] **Step 1: Adicionar tipo CampaignType**

Em `src/types/database.ts`, logo antes de `export interface DbCampaign`, adicionar:

```typescript
export type CampaignType = 'prospecting' | 'marketing'
```

- [ ] **Step 2: Adicionar campo em DbCampaign**

Dentro de `export interface DbCampaign { ... }`, após a linha `click_count: number`, adicionar:

```typescript
  campaign_type: CampaignType
```

O bloco final da interface ficará:

```typescript
  open_count: number
  click_count: number
  campaign_type: CampaignType
  created_at: string
  updated_at: string
```

- [ ] **Step 3: Verificar que o build não quebra**

```bash
cd c:/Users/santo/Documents/Github/diz-para && npx tsc --noEmit
```

Esperado: sem erros de tipo.

- [ ] **Step 4: Commit**

```bash
git add src/types/database.ts
git commit -m "feat: adiciona CampaignType e campo campaign_type em DbCampaign"
```

---

## Task 3: UI — Selector no CampaignCreateModal

**Files:**
- Modify: `src/components/features/campaigns/CampaignCreateModal.tsx`

O selector aparece no **Passo 0** (Canal), abaixo dos botões de Email/WhatsApp. O componente já usa `useState` para `channel`; seguiremos o mesmo padrão.

- [ ] **Step 1: Adicionar import do ícone**

No bloco de imports do `@phosphor-icons/react` (linha ~7), adicionar `Megaphone` e `Gift` após a lista existente:

```typescript
import {
  // ... ícones existentes ...
  Megaphone,
  Gift,
} from '@phosphor-icons/react'
```

- [ ] **Step 2: Adicionar estado campaignType**

Após a linha 428 (`const [channel, setChannel] = useState...`), adicionar:

```typescript
const [campaignType, setCampaignType] = useState<CampaignType>(
  (prefill as { campaign_type?: CampaignType })?.campaign_type ?? 'prospecting'
)
```

- [ ] **Step 3: Adicionar import de CampaignType**

Na linha 48, adicionar `CampaignType` ao import existente:

```typescript
import type { DbEmailConfig, DbWhatsAppInstance, DbLead, CampaignChannel, SendSpeed, CampaignType } from '@/types/database'
```

- [ ] **Step 4: Adicionar selector no JSX do Passo 0**

Após o fechamento do `</div>` do grid de botões Email/WhatsApp (linha ~1016, após `</div>` do `grid grid-cols-2`), inserir:

```tsx
                  {/* Objetivo da campanha */}
                  <div className="mt-5">
                    <p className="text-sm font-semibold text-foreground mb-3">Objetivo da campanha</p>
                    <div className="grid grid-cols-2 gap-3">
                      {([
                        {
                          value: 'prospecting' as CampaignType,
                          icon: Megaphone,
                          label: 'Prospecção',
                          desc: 'Qualifica leads e move o Kanban',
                          activeClass: 'border-brand-navy bg-brand-navy/5 shadow-lg shadow-brand-navy/10',
                          iconActiveClass: 'bg-brand-navy',
                        },
                        {
                          value: 'marketing' as CampaignType,
                          icon: Gift,
                          label: 'Marketing',
                          desc: 'Só envia — sem automações',
                          activeClass: 'border-amber-500 bg-amber-50 dark:bg-amber-950/20 shadow-lg shadow-amber-500/10',
                          iconActiveClass: 'bg-amber-500',
                        },
                      ] as const).map(opt => {
                        const selected = campaignType === opt.value
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setCampaignType(opt.value)}
                            className={[
                              'p-4 rounded-2xl border-2 text-left transition-all flex flex-col gap-2 group relative',
                              selected ? opt.activeClass : 'border-border hover:border-muted-foreground/30 hover:bg-muted/20',
                            ].join(' ')}
                          >
                            {selected && (
                              <div className={`absolute top-2.5 right-2.5 w-5 h-5 rounded-full flex items-center justify-center ${opt.iconActiveClass}`}>
                                <Check size={11} className="text-white" weight="bold" />
                              </div>
                            )}
                            <div className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${selected ? opt.iconActiveClass : 'bg-muted'}`}>
                              <opt.icon size={20} className={selected ? 'text-white' : 'text-muted-foreground'} weight="fill" />
                            </div>
                            <div>
                              <p className="font-bold text-sm">{opt.label}</p>
                              <p className="text-xs text-muted-foreground mt-0.5">{opt.desc}</p>
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </div>
```

- [ ] **Step 5: Incluir campaign_type no payload de INSERT**

Na função `onSubmit`, dentro do bloco de INSERT (linha ~782), adicionar `campaign_type: campaignType` ao objeto:

```typescript
        const { data: campaign, error: campErr } = await db
          .from('campaigns')
          .insert({
            org_id: org!.id,
            name: data.name,
            channel: data.channel,
            campaign_type: campaignType,       // ← NOVO
            subject: data.subject || null,
            body_text: variantBodies[0],
            // ... resto igual ...
          })
```

- [ ] **Step 6: Incluir campaign_type no payload de UPDATE**

Na função `onSubmit`, dentro do bloco de UPDATE (linha ~759), adicionar `campaign_type: campaignType` ao `updatePayload`:

```typescript
        const updatePayload: Record<string, unknown> = {
          name: data.name,
          campaign_type: campaignType,         // ← NOVO
          subject: data.subject || null,
          // ... resto igual ...
        }
```

- [ ] **Step 7: Verificar que o build não quebra**

```bash
npx tsc --noEmit
```

Esperado: sem erros.

- [ ] **Step 8: Rodar o servidor de dev e testar visualmente**

```bash
npm run dev
```

Abrir `http://localhost:5173`, ir em Campanhas → Nova Campanha → Passo 0.
Verificar: selector aparece com os dois botões, Prospecção selecionado por padrão, check mark aparece ao selecionar.

- [ ] **Step 9: 🔍 Bug Hunter — revisar a Task 3**

Verificar:
- `campaignType` estado inicializa corretamente quando `prefill` tem `campaign_type` (modo edição)
- O valor é enviado tanto no INSERT quanto no UPDATE
- O estado não vaza entre aberturas do modal (useState com prefill reseta corretamente)

- [ ] **Step 10: Commit**

```bash
git add src/types/database.ts src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "feat: selector Prospecção/Marketing no CampaignCreateModal"
```

---

## Task 4: Backend — Checagem no whatsapp-webhook

**Files:**
- Modify: `supabase/functions/whatsapp-webhook/index.ts`

A checagem deve ocorrer **após** salvar a mensagem inbound (para auditoria) e **antes** de buscar `recentMsgs` e chamar o `trigger-processor`.

- [ ] **Step 1: Localizar ponto de inserção**

No arquivo `supabase/functions/whatsapp-webhook/index.ts`, encontrar o bloco que começa com:

```typescript
    // Salva mensagem inbound ANTES de chamar trigger-processor para que
```

A checagem será inserida logo após o `if (inErr) console.error(...)` que segue o INSERT.

- [ ] **Step 2: Inserir a checagem de campaign_type**

Após a linha `if (inErr) console.error('[whatsapp-webhook] falha ao salvar mensagem inbound:', inErr.message)`, inserir:

```typescript
    // Verifica se o lead está no contexto de uma campanha de Marketing.
    // Se a campanha mais recente enviada para este lead nesta instância for 'marketing',
    // a mensagem já foi salva acima (auditoria/histórico), mas não disparamos automações.
    const { data: lastRecipient } = await (supabase
      .from('campaign_recipients')
      .select('campaigns!inner(campaign_type, whatsapp_instance_id)')
      .eq('lead_id', leadId)
      .eq('campaigns.whatsapp_instance_id', instanceId)
      .in('status', ['enviado', 'abriu', 'clicou'])
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle() as ReturnType<typeof supabase.from>)

    const isMarketing =
      (lastRecipient as { campaigns?: { campaign_type?: string } } | null)
        ?.campaigns?.campaign_type === 'marketing'

    if (isMarketing) {
      console.log(`[whatsapp-webhook] campanha marketing — automações bloqueadas lead=${leadId} instance=${instanceId}`)
      continue
    }
```

- [ ] **Step 3: Verificar tipos no Deno**

Como esta é uma Edge Function Deno, não há `tsc --noEmit` local. Verificar manualmente:
- O cast `as ReturnType<typeof supabase.from>` permite encadear `.select()` sem erro de tipo
- O cast do resultado é seguro: `maybeSingle()` retorna `null` ou o objeto, e o optional chaining `?.campaigns?.campaign_type` é null-safe

- [ ] **Step 4: 🔒 Security Review — checagem de marketing**

Verificar com /saas-security-auditor e /security-review:
- A query filtra por `lead_id`, `instanceId` e status — não há risco de retornar dados de outra org (RLS está ativo na tabela `campaign_recipients`)
- O `continue` apenas pula o trigger-processor; a mensagem já foi salva — não há perda de dados
- Não há vetor de injeção: `leadId` e `instanceId` são UUIDs resolvidos internamente (não vêm do payload externo da Evolution API diretamente)
- O fallback quando `lastRecipient` é `null` (nenhuma campanha encontrada) é seguro: `isMarketing` fica `false` → automações disparam normalmente

- [ ] **Step 5: 🔍 Bug Hunter — edge cases**

Verificar:
- Lead nunca recebeu campanha → `lastRecipient = null` → `isMarketing = false` → automações disparam ✓
- Campanha mais recente era Prospecção → `campaign_type = 'prospecting'` → `isMarketing = false` ✓
- Campanha mais recente era Marketing → `isMarketing = true` → `continue` pula trigger-processor ✓
- Lead recebeu campanha de email (sem `whatsapp_instance_id` para essa instância) → query retorna null → automações disparam ✓
- A query usa `campaigns!inner(...)` — se não houver campaign correspondente ao filtro, `maybeSingle()` retorna `null` (não lança exceção) ✓

- [ ] **Step 6: Deploy das Edge Functions**

```bash
npx supabase functions deploy whatsapp-webhook --project-ref ekexwfgkvimblauzuybn
```

Esperado: `Deployed Functions on project ekexwfgkvimblauzuybn: whatsapp-webhook`

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/whatsapp-webhook/index.ts
git commit -m "feat: bloqueia automações para campanhas de marketing no whatsapp-webhook"
```

---

## Task 5: QA End-to-End

- [ ] **Step 1: 🧪 QA Specialist — plano de teste**

Executar /qa-specialist com os cenários abaixo. Verificar cada um no ambiente de produção/staging:

**Happy Path — Prospecção:**
- Criar campanha tipo Prospecção → enviar para lead → lead responde → confirmar que trigger-processor foi chamado (logs do Supabase Edge Function)
- Verificar que o lead se move no Kanban conforme automações configuradas

**Happy Path — Marketing:**
- Criar campanha tipo Marketing → enviar para lead → lead responde → confirmar nos logs que `[whatsapp-webhook] campanha marketing — automações bloqueadas` aparece
- Verificar que o lead NÃO se moveu no Kanban

**Edição de campanha existente:**
- Abrir campanha existente em edição → verificar que selector exibe `Prospecção` (DEFAULT)
- Alterar para `Marketing` → salvar → verificar no banco: `SELECT campaign_type FROM campaigns WHERE id = '<id>'`

**Campanha de email tipo Marketing:**
- Criar campanha de email tipo Marketing → disparar → verificar que o campo `campaign_type = 'marketing'` foi salvo
- (Automações de email não são afetadas hoje — o bloqueio é só no webhook WhatsApp)

**Sem campanha prévia:**
- Lead sem nenhuma campanha associada responde no WhatsApp → automações devem disparar normalmente

- [ ] **Step 2: Verificar RLS não expõe dados cross-org**

```bash
npx supabase db query "SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_name = 'campaigns' AND grantee = 'anon';" --project-ref ekexwfgkvimblauzuybn
```

Esperado: `anon` não tem SELECT em `campaigns` — acesso só via service_role (Edge Function).

- [ ] **Step 3: Commit final**

```bash
git add .
git commit -m "test: QA end-to-end campaign_type validado"
git push origin main
```

---

## Verificação Final

| Requisito do Spec | Coberto em |
|---|---|
| `campaign_type` coluna com DEFAULT `prospecting` | Task 1 |
| Campanhas existentes não quebram | Task 1 (DEFAULT) |
| Tipo TypeScript `CampaignType` | Task 2 |
| Selector UI no Passo 0 do modal | Task 3 |
| INSERT e UPDATE incluem `campaign_type` | Task 3 |
| Webhook bloqueia automações para marketing | Task 4 |
| Mensagem ainda salva no histórico (auditoria) | Task 4 (continue após INSERT) |
| Fallback sem campanha → automações disparam | Task 4 + Task 5 |
| Security review | Task 4 Step 4 |
| QA end-to-end | Task 5 |
