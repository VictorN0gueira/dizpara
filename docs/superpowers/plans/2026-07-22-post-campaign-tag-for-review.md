# Resumo Pós-Campanha — Fase 7: Insight que Vira Ação — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No callout de "Falhas por tipo de erro" já existente em `CampaignDetail.tsx`, adicionar um botão que marca os leads daquele grupo de erro com a tag "Revisar contato" — só para tipos de erro que indicam dado de cadastro ruim (não falha transitória).

**Architecture:** Reaproveita a RPC já existente `bulk_add_tags(p_lead_ids uuid[], p_tags text[])` (migration 023, `SECURITY DEFINER`, org-scoped, `GRANT ... TO authenticated`). Nenhuma RPC nova, nenhuma migration nova. Um `useMutation` novo em `CampaignDetail.tsx` + um botão condicional dentro do `.map` do callout de falhas já existente (`failedKindsSorted`).

**Tech Stack:** React, TanStack Query, Supabase RPC.

## Global Constraints

- **Só para erros de dado de cadastro ruim.** O conjunto `PERMANENT_ERRORS` já existe no arquivo (linha 58-61: `invalid_number, invalid_format, missing_phone, recipient_invalid, recipient_inexistent, recipient_blocked, missing_email`) — usar exatamente esse conjunto pra decidir se o botão aparece, não redefinir uma lista nova.
- **Tag fixa**: `"Revisar contato"` — nunca deixar o usuário digitar a tag, sempre esse valor fixo.
- **Nenhuma RPC/migration nova** — só a chamada via `supabase.rpc('bulk_add_tags', {...})` já existente.
- **Nunca disparar campanha real para leads reais para testar** — usar dados de teste no org `1ebf2337-4e4e-4180-839b-3da2a7218f77` via SSH/psql, removidos ao final (Task 2).

---

### Task 1: Botão "Marcar para revisão" no callout de falhas

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`

**Interfaces:**
- Consumes: RPC `bulk_add_tags(p_lead_ids uuid[], p_tags text[])` (já existente, migration 023); `PERMANENT_ERRORS` (já existente, linha 58); `failedRecipients` (já existente, linha 588).

- [ ] **Step 1: Adicionar o `useMutation`**

Encontre outro `useMutation` já existente no componente (ex.: procure por `useMutation({` — há pelo menos um usado para outras ações da página) para confirmar o padrão de import/uso de `useMutation`/`useQueryClient`/`toast` já estabelecido no arquivo. Adicione, próximo aos outros hooks de mutation do componente:

```typescript
  const tagForReviewMutation = useMutation({
    mutationFn: async (leadIds: string[]) => {
      const { data, error } = await supabase.rpc('bulk_add_tags', {
        p_lead_ids: leadIds,
        p_tags: ['Revisar contato'],
      })
      if (error) throw error
      return data as number
    },
    onSuccess: (count) => {
      toast.success(`${count} lead${count !== 1 ? 's' : ''} marcado${count !== 1 ? 's' : ''} para revisão`)
    },
    onError: () => {
      toast.error('Não foi possível marcar os leads para revisão')
    },
  })
```

- [ ] **Step 2: Adicionar o botão dentro do `.map` do callout de falhas**

Encontre o bloco (procure `{/* Failed errors callout — agrupado por motivo */}` e dentro dele `{failedKindsSorted.map(([kind, count]) => {`). O conteúdo atual de cada item é:

```typescript
              return (
                <div key={kind} className="flex items-start gap-3 px-4 py-3">
                  <div className={`w-8 h-8 rounded-lg ${tone.bg} ${tone.text} border ${tone.border} flex items-center justify-center flex-shrink-0`}>
                    <meta.Icon size={15} weight="fill" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className={`text-sm font-semibold ${tone.text}`}>{meta.fullLabel}</p>
                      <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded-md ${tone.bg} ${tone.text} border ${tone.border}`}>
                        {count}×
                      </span>
                    </div>
                    {meta.actionHint && (
                      <p className="text-xs text-muted-foreground mt-0.5">{meta.actionHint}</p>
                    )}
                  </div>
                </div>
              )
```

Troque por (adiciona `leadIds` + botão condicional a `PERMANENT_ERRORS.has(kind)`):

```typescript
              const leadIds = failedRecipients.filter(r => r.error_kind === kind).map(r => r.lead_id)
              return (
                <div key={kind} className="flex items-start gap-3 px-4 py-3">
                  <div className={`w-8 h-8 rounded-lg ${tone.bg} ${tone.text} border ${tone.border} flex items-center justify-center flex-shrink-0`}>
                    <meta.Icon size={15} weight="fill" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className={`text-sm font-semibold ${tone.text}`}>{meta.fullLabel}</p>
                      <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded-md ${tone.bg} ${tone.text} border ${tone.border}`}>
                        {count}×
                      </span>
                    </div>
                    {meta.actionHint && (
                      <p className="text-xs text-muted-foreground mt-0.5">{meta.actionHint}</p>
                    )}
                  </div>
                  {PERMANENT_ERRORS.has(kind) && (
                    <button
                      type="button"
                      onClick={() => tagForReviewMutation.mutate(leadIds)}
                      disabled={tagForReviewMutation.isPending}
                      className="text-xs font-medium text-brand-blue hover:underline disabled:opacity-50 flex-shrink-0 whitespace-nowrap"
                    >
                      Marcar {count} lead{count !== 1 ? 's' : ''} para revisão
                    </button>
                  )}
                </div>
              )
```

**IMPORTANTE**: só essas duas inserções pontuais (o `useMutation` + a mudança dentro do `.map`, incluindo a nova linha `const leadIds = ...` e o botão condicional). Não altere mais nada no arquivo.

- [ ] **Step 3: `npx tsc --noEmit && npm run build`**

Run: `npx tsc --noEmit && npm run build`
Expected: ambos limpos.

- [ ] **Step 4: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaign-summary): botao para marcar leads com erro de cadastro para revisao"
```

---

### Task 2: Revisão + deploy + verificação funcional

**Files:**
- Nenhum arquivo novo.

- [ ] **Step 1: Dispatch de revisor react-reviewer (sonnet)**

Confirmar: (a) o botão só aparece para tipos de erro em `PERMANENT_ERRORS`; (b) `leadIds` é calculado corretamente por grupo de erro (filtro por `error_kind === kind`, não por todos os `failedRecipients`); (c) a tag usada é sempre `"Revisar contato"` fixa; (d) nenhuma regressão no resto do callout de falhas.

- [ ] **Step 2: Confirmar com o usuário antes de aplicar no frontend de produção**

Deploy real do frontend (`git push` + deploy do `dizpara-front` via API tRPC do Easypanel).

- [ ] **Step 3: Verificação funcional real via Playwright**

Usar dados de teste no org `1ebf2337-4e4e-4180-839b-3da2a7218f77`: criar uma campanha concluída com pelo menos 2 destinatários falhados com `error_kind = 'invalid_number'` (erro de cadastro, deve mostrar o botão) e 1 com `error_kind` de erro transitório (ex. `instance_disconnected`, não deve mostrar botão). Clicar no botão "Marcar N leads para revisão", confirmar toast de sucesso, e confirmar via SQL (`SELECT tags FROM leads WHERE id IN (...)`) que a tag `"Revisar contato"` foi de fato adicionada aos leads certos (e só a eles). Login via credenciais em `Acessos/DizPara.md` se a sessão do browser tiver expirado. Remover os dados de teste ao final.

- [ ] **Step 4: Registrar no ledger**

```
## Resumo Pós-Campanha — Fase 7 (Insight-que-vira-ação)
Task 1: complete (commit <hash>) - botao de marcar leads para revisao via bulk_add_tags
Task 2: complete - deploy real, verificado via Playwright + SQL (tag aplicada corretamente)
FASE 7: 2/2 tasks completas.
```

## Self-Review

**Cobertura:** o item 9 do plano mestre ("insight que vira ação — marcar leads para revisão") é totalmente coberto pela Task 1 (implementação) + Task 2 (verificação end-to-end, incluindo confirmação via SQL de que a tag foi realmente persistida — não só que o toast apareceu).

**Placeholders:** nenhum — mutation e JSX completos.

**Consistência:** usa `PERMANENT_ERRORS` e `failedRecipients`, ambos já existentes e usados em outros pontos do mesmo arquivo (linhas 58, 588) — sem redefinir listas paralelas que poderiam divergir.
