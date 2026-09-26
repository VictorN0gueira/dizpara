# Bloco 9 — CampaignDetail e métricas

> **Para quem for executar:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans pra executar este plano tarefa a tarefa. Passos usam checkbox (`- [ ]`) pra rastreamento.

**Objetivo:** Nono de 11 blocos do plano macro (WhatsApp Oficial Fase 3). Fecha a lacuna de visibilidade que sobrou depois do Bloco 8: `CampaignDetail.tsx` ainda mostra o "corpo cru" da mensagem (texto monoespaçado) em vez do preview rico do Bloco 3; não existe banner pros 3 `pause_reason` novos da Fase 3 (`template_pending`/`template_unavailable`/`meta_billing`); e o breakdown "quanto foi via template pago vs. via mensagem livre grátis" (`campaign_recipients.message_variant`, gravado desde o Bloco 6a) nunca é mostrado em lugar nenhum.

**Achado que este bloco também corrige (backend)**: `pause_reason='meta_billing'` é um valor válido no banco (migration 531) e `auto-resume-campaigns/index.ts:579-611` já sabe *lembrar* periodicamente campanhas nesse estado — mas **nada no código escreve esse valor**. Confirmado por grep em `send-whatsapp/index.ts` (0 ocorrências de `meta_billing`/`billing_not_configured` fora de comentário). Sem essa correção, o banner novo do Bloco 9 seria código morto — nunca apareceria.

**Escopo explicitamente FORA deste bloco** (gaps encontrados na pesquisa, registrados aqui pra decisão futura do controller, não corrigidos agora):
- KPI "Cliques em botão %" (`CampaignDetail.tsx`, `hasInteractiveData`/`clickThroughRate`) depende de `campaign_recipients.interactive_kind`, que **nunca é setado no branch Meta oficial** de `send-whatsapp/index.ts` — a lista "Cliques por botão" abaixo dele já funciona pra Meta (é channel-agnostic, lê `campaign_button_events` direto), só o card de KPI percentual fica incorreto/escondido pra campanhas 100% Meta. Corrigir isso exigiria decidir o que "enviado" significa pra fins desse KPI num canal onde toda mensagem pode ter botão (não só as com `interactive_kind` setado) — fora de escopo, fica pra um bloco de acerto de contas dedicado.
- `src/features/campaigns/Campaigns.tsx:242-248` (badge de `pause_reason` na LISTA de campanhas) também não cobre os 3 valores novos — cai no `default: 'Pausada'`. Não corrigido aqui (arquivo diferente, fora do escopo "CampaignDetail").
- Preview completo por passo de sequência (card de telefone por step) — fora de escopo; este bloco só adiciona uma etiqueta de modo (Template/Livre/Combinado) na timeline de sequência já existente.

**Tech stack:** Deno (Edge Function `send-whatsapp`) + React 18/TypeScript (`CampaignDetail.tsx`).

---

## Contexto herdado (confirmado nesta sessão por leitura direta do código real — não redescobrir)

- **`CampaignDetail.tsx`** (`src/features/campaigns/CampaignDetail.tsx`, ~2750 linhas, default export `CampaignDetailPage`).
- Query `['campaign', id]` (linha ~125): `campaigns.select('*')` — **já traz** `message_mode`, `template_bindings`, `pause_reason`, `whatsapp_template_id`, sem precisar de query nova.
- Query `['campaign-template', campaign?.whatsapp_template_id]` (linha ~180): `linkedTemplate`, `whatsapp_templates.select('*')` — só roda pra campanha simples (não-sequência). Já carregado quando a campanha tem template.
- Query `['campaign-recipients', id]` (linha ~235): `campaign_recipients.select('*, leads(name,email,phone,tags)')` — **já traz `message_variant`** (select `*`), nenhuma mudança de query necessária pro breakdown template/livre.
- Query `['campaign-steps', id]` = `sequenceSteps` (linha ~284): select `*` — já traz `message_mode`/`whatsapp_template_id` por passo (sem join em `whatsapp_templates` — não precisamos disso pra só uma etiqueta de modo).
- **Realtime já cobre a atualização automática do banner**: o canal `campaign-detail-${id}` (linha ~317) tem um `.on('UPDATE', 'campaigns', filter: id=eq.${id})` (linha ~343) SEM filtro de coluna que já faz `qc.setQueryData(['campaign', id], old => ({...old, ...payload.new}))` — qualquer troca de `pause_reason` (inclusive pelo cron/webhook de resume do Bloco 6a) já propaga sozinha. **Nenhuma subscrição nova é necessária.**
- **Padrão visual dos banners de `pause_reason`** (linhas ~1354-1477, 7 banners hoje: `daily_limit`, `rate_limit`, `error`, `no_engagement`, `quality_degraded`, `wa_disconnected`, `org_suspended`, mais um banner de `isWaitingForWorkHours` fora do padrão `pause_reason` mas com o mesmo componente visual, na linha ~1454): `<div className="rounded-xl border border-{cor}-200 dark:border-{cor}-800/50 bg-{cor}-50 dark:bg-{cor}-950/30 p-4 flex items-start gap-3">` com ícone Phosphor `weight="fill"` + título `text-sm font-semibold` + parágrafo `text-xs ... mt-1`.
- **Lista completa e definitiva de `pause_reason`** (CHECK constraint vivo, `supabase/migrations/531_campaign_message_mode_bindings.sql:29-36`, tipo TS em `src/shared/types/database.ts:373`): `'user' | 'daily_limit' | 'rate_limit' | 'error' | 'no_engagement' | 'org_suspended' | 'wa_disconnected' | 'quality_degraded' | 'template_pending' | 'template_unavailable' | 'meta_billing'`.
- **`TEMPLATE_STATUS_COLOR`/`TEMPLATE_STATUS_LABEL`** já existem no arquivo (linhas ~78-114) — reusáveis pro badge de status do template dentro do banner `template_unavailable`/`template_pending`.
- **Módulo de preview do Bloco 3** (`src/features/campaigns/components/preview/`): `MessagePreview.tsx` (switch por `message.kind`: bubble/carousel/list/location/contact), `previewAdapters.ts` (`fromTemplate(parsed, bindings, lead, media)`, `fromInteractive(msg)`, `fromPlainText(text, mediaUrl, mediaType)` — todos puros), `PhoneFrame.tsx`, `useSampleLead.ts` (hook de seleção de lead exemplo, aceita lead real opcional). **Referência de uso real já em produção**: `src/features/campaigns/components/CampaignCreateModal.tsx:2331-2356` (monta `freePreviewMessage`/`templatePreviewMessage` memoizados) e `:5114-5154` (abas "Mensagem livre"/"Template" quando `mode==='combined'`, `PhoneFrame`+`MessagePreview` condicionais) — **copiar esse padrão, não reinventar**.
- **Seção raw a substituir**: "Template vinculado" (linhas ~1608-1640, `extractTemplateBodyText(linkedTemplate.components)` em `<pre>`) e "Mensagem enviada" (linhas ~2640-2747, `campaign.media_url` cru + `campaign.body_text` em `<pre>` só quando `!campaign.whatsapp_template_id`).
- **`parseTemplateComponents`** (`@/shared/lib/whatsappTemplate/parse`) — já importado/usado em vários lugares do wizard, mesmo padrão pra extrair os componentes de `linkedTemplate.components`.
- **`send-whatsapp/index.ts`**: 2 branches vivos e independentes que tratam erro da Meta — "multi-instância" (`classifyMetaError` na linha ~2049, aborto de erro crítico nas linhas ~2085-2103) e "legacy" (linha ~3028, aborto nas linhas ~3061-3110). **Os dois precisam do mesmo fix** (mesma classe de armadilha "motor gêmeo" documentada no CLAUDE.md: uma correção num branch não se propaga pro outro sozinha). Padrão já existente a replicar (ex. `instance_disconnected`/`rate_limited`, linhas ~2085-2103 e ~3061-3110): ao classificar o erro, se for o kind alvo, reverte o recipient pra `pendente` (não `falhou` — não é culpa daquele destinatário específico), pausa a campanha (`status:'pausada', pause_reason:'...'`), insere notificação, sai do loop (`break` no branch multi, `return new Response(...)` no branch legacy).
- **`classifyMetaError`** (`_shared/whatsapp/meta-errors.ts:52`) já retorna `'billing_not_configured'` pro erro 131042 da Meta — só falta o código de `send-whatsapp` fazer algo especial com esse kind (hoje ele só cai no caminho genérico: `isRetryEligible('billing_not_configured', ...)` é `false` — confirmado em `retry-policy.ts:18` —, então o recipient é marcado `falhou` permanentemente e o loop CONTINUA tentando o próximo destinatário, que vai falhar do mesmo jeito, um por um, até o circuit-breaker genérico de falhas consecutivas eventualmente pausar por `pause_reason:'error'` — impreciso e tardio).

---

### Task 1: Backend — `billing_not_configured` pausa a campanha com `meta_billing`

**Arquivos:**
- Modificar: `supabase/functions/send-whatsapp/index.ts`

- [x] **Passo 1: no branch "multi-instância"**, logo depois do bloco `if (classified.kind === 'rate_limited') { ... break }` (por volta da linha 2103), adicionar:

```ts
      if (classified.kind === 'billing_not_configured') {
        // Bloco 9 (Fase 3): 131042 da Meta = WABA sem cartão configurado no
        // WhatsApp Manager -- não é culpa do destinatário, então o recipient
        // volta pra pendente (não falhou) e a campanha inteira pausa, porque
        // TODO próximo envio dessa instância vai falhar do mesmo jeito.
        await supabase.from('campaign_recipients').update({
          status: 'pendente', claimed_at: null, error_msg: null, error_kind: null,
        }).eq('id', recipient.id)
        await supabase.from('campaigns')
          .update({ status: 'pausada', pause_reason: 'meta_billing', next_batch_step_id: step_id ?? null })
          .eq('id', campaign_id)
        await logCampaignEvent(supabase, {
          campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_meta_billing', severity: 'error',
        })
        await supabase.from('notifications').insert({
          org_id: campaign.org_id,
          title: `Pagamento pendente na Meta — campanha "${campaign.name}" pausada`,
          body: `A WABA da instância "${instName}" não tem forma de pagamento configurada. Configure em business.facebook.com/wa/manage/home/ e retome a campanha.`,
          type: 'error',
          link: `/campaigns/${campaign_id}`,
        })
        break
      }
```

Nota: reverter o recipient pra `pendente` sem incrementar `retry_count` é intencional — este não é um retry no sentido de "tentar de novo esperando resultado diferente", é "a campanha vai continuar de onde parou depois que o humano resolver o pagamento", mesmo padrão conceitual do `template_pending` (que também não incrementa contador de erro).

- [x] **Passo 2: no branch "legacy"**, logo depois do bloco de `rate_limited` (por volta da linha 3110, seguir o mesmo formato de `return new Response(...)` que os outros aborts desse branch usam — ler as ~30 linhas seguintes ao bloco de `rate_limited` pra copiar o formato exato do `return`), adicionar o mesmo tratamento, adaptado ao vocabulário de variáveis do branch legacy (`instance.instance_name` em vez de `instName`, `failed`/`sent`/`totalDedupedLegacy` no corpo do `return`, igual aos aborts vizinhos):

```ts
      if (classified.kind === 'billing_not_configured') {
        await supabase.from('campaign_recipients').update({
          status: 'pendente', claimed_at: null, error_msg: null, error_kind: null,
        }).eq('id', recipient.id)
        await supabase.from('campaigns')
          .update({ status: 'pausada', pause_reason: 'meta_billing', next_batch_step_id: step_id ?? null })
          .eq('id', campaign_id)
        await logCampaignEvent(supabase, {
          campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_meta_billing', severity: 'error',
        })
        await supabase.from('notifications').insert({
          org_id: campaign.org_id,
          title: `Pagamento pendente na Meta — campanha "${campaign.name}" pausada`,
          body: `A WABA da instância "${instance.instance_name}" não tem forma de pagamento configurada. Configure em business.facebook.com/wa/manage/home/ e retome a campanha.`,
          type: 'error',
          link: `/campaigns/${campaign_id}`,
        })
        return new Response(JSON.stringify({
          sent, failed,
          deduped: totalDedupedLegacy,
          aborted: true,
          reason: classified.kind,
          message: classified.message,
        }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
      }
```

- [x] **Passo 3: procurar testes existentes** cobrindo os branches de abort deste arquivo (`grep -n "instance_disconnected\|rate_limited" supabase/functions/send-whatsapp/*.test.ts` se existir algum `.test.ts` pra este arquivo — se não existir NENHUM teste pro arquivo inteiro hoje, não é preciso criar um do zero só pra isso, mesma decisão já tomada nos Blocos 8a/8b/8c pra arquivos sem cobertura prévia).

- [x] **Passo 4: `deno check` comparado ao baseline** (`git stash push -u -m "<tag>" -- supabase/functions/send-whatsapp/index.ts`, escopado ao arquivo, nunca stash global).

- [x] **Passo 5: commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "fix(whatsapp-oficial): billing_not_configured pausa campanha com meta_billing"
```

---

### Task 2: Frontend — banners dos 3 `pause_reason` novos da Fase 3

**Arquivos:**
- Modificar: `src/features/campaigns/CampaignDetail.tsx`

- [x] **Passo 1: ler as linhas ~1340-1480 do arquivo** (os 7 banners existentes + o banner de `isWaitingForWorkHours`) pra confirmar o formato exato antes de replicar — ele pode ter mudado desde a pesquisa desta sessão.

- [x] **Passo 2: inserir os 3 banners novos** logo antes do banner de `isWaitingForWorkHours` (mesma ordem lógica dos existentes — motivos de pausa primeiro, aviso de horário comercial por último):

```tsx
      {campaign.status === 'pausada' && campaign.pause_reason === 'template_pending' && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-800/50 bg-blue-50 dark:bg-blue-950/30 p-4 flex items-start gap-3">
          <Hourglass size={20} weight="fill" className="text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-blue-900 dark:text-blue-100">Aguardando aprovação do template pela Meta</p>
            <p className="text-xs text-blue-700 dark:text-blue-300 mt-1">
              {linkedTemplate
                ? <>O template <strong>{linkedTemplate.name}</strong> está <span className={TEMPLATE_STATUS_COLOR[linkedTemplate.status] ?? ''}>{TEMPLATE_STATUS_LABEL[linkedTemplate.status] ?? linkedTemplate.status}</span>. </>
                : null}
              A campanha retoma sozinha assim que a Meta aprovar (pode levar de minutos a 24h) — nenhuma ação necessária.
            </p>
          </div>
        </div>
      )}

      {campaign.status === 'pausada' && campaign.pause_reason === 'template_unavailable' && (
        <div className="rounded-xl border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 p-4 flex items-start gap-3">
          <XCircle size={20} weight="fill" className="text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-red-900 dark:text-red-100">Template indisponível</p>
            <p className="text-xs text-red-700 dark:text-red-300 mt-1">
              {linkedTemplate
                ? <>O template <strong>{linkedTemplate.name}</strong> está <span className={TEMPLATE_STATUS_COLOR[linkedTemplate.status] ?? ''}>{TEMPLATE_STATUS_LABEL[linkedTemplate.status] ?? linkedTemplate.status}</span> pela Meta{linkedTemplate.rejection_reason ? ` (motivo: ${linkedTemplate.rejection_reason})` : ''}. </>
                : null}
              Corrija ou conteste o template em "Templates do WhatsApp" e depois retome a campanha manualmente.
            </p>
            <Link to="/whatsapp/templates" className="text-xs font-semibold text-red-800 dark:text-red-200 underline mt-2 inline-block">
              Ir para Templates do WhatsApp
            </Link>
          </div>
        </div>
      )}

      {campaign.status === 'pausada' && campaign.pause_reason === 'meta_billing' && (
        <div className="rounded-xl border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 p-4 flex items-start gap-3">
          <CreditCard size={20} weight="fill" className="text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-red-900 dark:text-red-100">Pagamento pendente na Meta</p>
            <p className="text-xs text-red-700 dark:text-red-300 mt-1">
              A WABA desta conexão não tem forma de pagamento configurada no WhatsApp Manager da Meta — os envios de template pago não funcionam até isso ser resolvido.
            </p>
            <a
              href="https://business.facebook.com/wa/manage/home/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-semibold text-red-800 dark:text-red-200 underline mt-2 inline-block"
            >
              Configurar pagamento no WhatsApp Manager
            </a>
          </div>
        </div>
      )}
```

Ajustar imports de ícone (`Hourglass`, `XCircle`, `CreditCard` — confirmar quais já estão importados do `@phosphor-icons/react` no topo do arquivo antes de adicionar; `Hourglass`/`XCircle` já devem existir, dado que já são usados noutros banners). Confirmar se `Link` do react-router já está importado no arquivo (é uma página de rota, deve estar) — se a rota real de templates não for `/whatsapp/templates`, ajustar pro path real (`grep -n "path=\"/whatsapp" src/app` ou onde as rotas estiverem declaradas).

- [x] **Passo 3: `pnpm build`**

- [x] **Passo 4: commit**

```bash
git add src/features/campaigns/CampaignDetail.tsx
git commit -m "feat(whatsapp-oficial): banners de template_pending/template_unavailable/meta_billing"
```

---

### Task 3: Frontend — preview real no lugar do texto cru

**Arquivos:**
- Modificar: `src/features/campaigns/CampaignDetail.tsx`

- [x] **Passo 1: ler `CampaignCreateModal.tsx:2331-2356` e `:5114-5154`** pra confirmar o padrão exato de montagem de `freePreviewMessage`/`templatePreviewMessage` e das abas do modo combinado antes de replicar (pode ter mudado desde a pesquisa desta sessão).

- [x] **Passo 2: montar o preview memoizado**, logo acima do `return` do componente (ou próximo de onde `linkedTemplate` já está disponível):

```tsx
  const previewLead = recipients[0]?.leads ?? null
  const templatePreviewMessage = useMemo(() => {
    if (!linkedTemplate) return null
    const parsed = parseTemplateComponents(linkedTemplate.components as unknown[])
    return fromTemplate(parsed, (campaign?.template_bindings as TemplateBindings) ?? {}, previewLead, linkedTemplate.media_assets)
  }, [linkedTemplate, campaign?.template_bindings, previewLead])

  const freePreviewMessage = useMemo(() => {
    if (!campaign) return null
    return fromPlainText(campaign.body_text ?? '', campaign.media_url, campaign.media_type)
  }, [campaign])
```

(Confirmar a assinatura real de `fromTemplate`/`fromPlainText` em `src/features/campaigns/components/preview/previewAdapters.ts` antes de escrever esta chamada — a pesquisa desta sessão já confirmou que ambas são funções puras, mas os nomes exatos de parâmetro podem diferir levemente do que está acima; ajustar pra bater com a assinatura real, não inventar uma nova.)

- [x] **Passo 3: substituir a seção "Template vinculado" (linhas ~1608-1640, hoje `extractTemplateBodyText` em `<pre>`)** por:

```tsx
{templatePreviewMessage && (
  <PhoneFrame>
    <MessagePreview message={templatePreviewMessage} />
  </PhoneFrame>
)}
```

Manter ao redor dela qualquer badge/selo de status/categoria do template que já existia (não remover informação, só o `<pre>` de texto cru vira o preview).

- [x] **Passo 4: substituir a seção "Mensagem enviada" (linhas ~2640-2747)** — quando `campaign.message_mode === 'combined'`, mostrar abas "Mensagem livre" / "Template" (mesmo padrão de `CampaignCreateModal.tsx:5114-5154`, estado local `useState<'free'|'template'>('free')`) alternando entre `freePreviewMessage`/`templatePreviewMessage` dentro do mesmo `PhoneFrame`; quando `message_mode==='template'`, só `templatePreviewMessage`; quando `'free'` ou legado sem template, só `freePreviewMessage`.

- [x] **Passo 5: passo de sequência — etiqueta de modo na timeline existente** (linhas ~2022-2200+, dentro do `.map` que já itera `sequenceSteps`): adicionar um pill pequeno (mesmo estilo visual dos badges de status de step já existentes no arquivo) mostrando "Template" / "Livre" / "Combinado" com base em `step.message_mode ?? (step.whatsapp_template_id ? 'template' : 'free')` — sem preview completo por passo (fora de escopo, ver cabeçalho do plano).

- [x] **Passo 6: `pnpm build`**

- [x] **Passo 7: commit**

```bash
git add src/features/campaigns/CampaignDetail.tsx
git commit -m "feat(whatsapp-oficial): preview real (Bloco 3) no lugar do texto cru em CampaignDetail"
```

---

### Task 4: Frontend — breakdown "Via template (pago) · Via livre (grátis)"

**Arquivos:**
- Modificar: `src/features/campaigns/CampaignDetail.tsx`

- [x] **Passo 1: derivar as contagens do array `recipients` já carregado** (sem query nova — `message_variant` já vem no select `*`):

```tsx
  const templateVariantCount = recipients.filter(r => r.message_variant === 'template').length
  const freeVariantCount = recipients.filter(r => r.message_variant === 'free').length
  const hasVariantData = templateVariantCount + freeVariantCount > 0
```

- [x] **Passo 2: renderizar um card no mesmo formato do "Custo do canal oficial da Meta"** (linhas ~1525-1606, `grid grid-cols-2` de 2 métricas lado a lado), só quando `hasVariantData`:

```tsx
{hasVariantData && (
  <div className="bg-card border rounded-xl p-4">
    <p className="text-sm font-semibold mb-3">Canal usado por destinatário</p>
    <div className="grid grid-cols-2 gap-4">
      <div>
        <p className="text-2xl font-bold">{templateVariantCount}</p>
        <p className="text-xs text-muted-foreground">Via template (pago)</p>
      </div>
      <div>
        <p className="text-2xl font-bold">{freeVariantCount}</p>
        <p className="text-xs text-muted-foreground">Via mensagem livre (grátis)</p>
      </div>
    </div>
  </div>
)}
```

Posicionar perto do card de custo Meta já existente (mesma vizinhança lógica — os dois falam de custo/canal).

- [x] **Passo 3: `pnpm build`**

- [x] **Passo 4: commit**

```bash
git add src/features/campaigns/CampaignDetail.tsx
git commit -m "feat(whatsapp-oficial): breakdown via-template vs via-livre em CampaignDetail"
```

---

### Task 5: verificação final

- [ ] **Passo 1: suíte completa do backend** (`deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`) — nenhuma falha nova além da pré-existente conhecida (`PRICE_TO_PLAN`, precisa de `--allow-read`, sem relação com este bloco).

- [ ] **Passo 2: `pnpm build` + `pnpm vitest run`** — nenhuma falha nova.

- [ ] **Passo 3: confirmar que nenhuma migration SQL nova foi criada** (`git diff --name-status <commit-antes>..HEAD -- supabase/migrations/` deve vir vazio).

- [ ] **Passo 4: registrar no relatório final os 3 gaps de escopo já listados no cabeçalho do plano** (KPI de clique %, badge de `Campaigns.tsx`, preview completo por passo) como pendências conhecidas, não corrigidas aqui.

- [ ] **Passo 5: teste manual/Playwright NÃO é esperado nesta task** (mesma limitação já aceita nos Blocos 8a/8b/8c — worktree isolada sem `.env`/credenciais reais). Cobertura fica em build limpo + testes automatizados.
