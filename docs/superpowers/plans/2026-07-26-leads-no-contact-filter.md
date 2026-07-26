# Filtro "Sem contato" na tela de Leads — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adicionar um filtro "Sem contato" (e-mail ausente E telefone ausente) à tela `/leads`, reaproveitando 100% a exclusão individual/em massa e a query já existentes.

**Architecture:** Um novo estado `noContactFilter` (boolean) segue exatamente o padrão dos filtros `hasEmailFilter`/`hasPhoneFilter` já existentes (persistência na URL, `activeFilterCount`, `clearAllFilters`). Um valor derivado `emailPhoneFilterValues`, computado uma vez por render, substitui a expressão `hasEmail: hasEmailFilter ? true : null, hasPhone: hasPhoneFilter ? true : null` nos 3 pontos onde ela hoje se repete (query principal, seleção de todos, export CSV) — quando `noContactFilter` está ativo, os dois valores viram `false` em vez de depender de `hasEmailFilter`/`hasPhoneFilter`. Nenhuma mudança em `src/lib/leadFilters.ts` (já suporta `hasEmail === false`/`hasPhone === false`) nem em `SmartLists.tsx` (já suporta `value === 'false'` para `has_email`/`has_phone`).

**Tech Stack:** React + TypeScript (Vite), TanStack Query, Supabase JS client. Sem mudança de backend/schema.

**Global Constraints:**
- "Sem contato" = `email IS NULL AND phone IS NULL` (E, não OU). Nunca implementar como "falta pelo menos um".
- "Telefone" = coluna `phone` (mesma semântica do filtro "Tem telefone" já existente). Não introduzir nenhuma lógica de `whatsapp_valid` nesta mudança.
- O novo chip é mutuamente exclusivo com "Tem e-mail" e "Tem telefone": ativar um desliga os outros dois.
- Nenhuma tela, modal ou confirmação nova de exclusão — a exclusão individual (lixeira por linha) e em massa (botão "Excluir" na barra de seleção) já existem e não devem ser tocadas.
- Nenhuma mudança em `src/lib/leadFilters.ts` ou `src/pages/SmartLists.tsx` — ambos já suportam os valores `false`/`'false'` necessários.

---

### Task 1: Estado `noContactFilter` + persistência na URL

**Files:**
- Modify: `src/pages/Leads.tsx:264` (novo estado), `:284-292` (URL sync + deps), `:306-312` (activeFilterCount), `:324-328` (clearAllFilters)

- [ ] **Step 1: Adicionar o estado, logo após `hasPhoneFilter` (linha 264)**

Localizar:

```tsx
  const [hasEmailFilter, setHasEmailFilter] = useState(() => urlParams.get('hasEmail') === 'true')
  const [hasPhoneFilter, setHasPhoneFilter] = useState(() => urlParams.get('hasPhone') === 'true')
  const [unsubEmailFilter, setUnsubEmailFilter] = useState(() => urlParams.get('unsubEmail') === 'true')
```

Substituir por:

```tsx
  const [hasEmailFilter, setHasEmailFilter] = useState(() => urlParams.get('hasEmail') === 'true')
  const [hasPhoneFilter, setHasPhoneFilter] = useState(() => urlParams.get('hasPhone') === 'true')
  // Leads sem NENHUM canal de contato (email E phone ausentes) — mutuamente
  // exclusivo com hasEmailFilter/hasPhoneFilter, ver emailPhoneFilterValues abaixo.
  const [noContactFilter, setNoContactFilter] = useState(() => urlParams.get('noContact') === 'true')
  const [unsubEmailFilter, setUnsubEmailFilter] = useState(() => urlParams.get('unsubEmail') === 'true')
```

- [ ] **Step 2: Escrever o valor na URL (dentro do `useEffect` que já sincroniza os outros filtros)**

Localizar (linhas 284-285):

```tsx
    if (hasEmailFilter) np.set('hasEmail', 'true'); else np.delete('hasEmail')
    if (hasPhoneFilter) np.set('hasPhone', 'true'); else np.delete('hasPhone')
```

Substituir por:

```tsx
    if (hasEmailFilter) np.set('hasEmail', 'true'); else np.delete('hasEmail')
    if (hasPhoneFilter) np.set('hasPhone', 'true'); else np.delete('hasPhone')
    if (noContactFilter) np.set('noContact', 'true'); else np.delete('noContact')
```

- [ ] **Step 3: Adicionar `noContactFilter` ao array de dependências do mesmo `useEffect` (linha 292)**

Localizar:

```tsx
  }, [search, statusFilter, tagFilter, formFilter, categoryFilter, stateFilter, minScore, sortBy, myLeadsFilter, hasEmailFilter, hasPhoneFilter, unsubEmailFilter, unsubWaFilter, sourceFilter, appliedSmartListId])
```

Substituir por:

```tsx
  }, [search, statusFilter, tagFilter, formFilter, categoryFilter, stateFilter, minScore, sortBy, myLeadsFilter, hasEmailFilter, hasPhoneFilter, noContactFilter, unsubEmailFilter, unsubWaFilter, sourceFilter, appliedSmartListId])
```

- [ ] **Step 4: Adicionar ao `activeFilterCount` (linhas 306-307)**

Localizar:

```tsx
    hasEmailFilter,
    hasPhoneFilter,
    unsubEmailFilter,
```

Substituir por:

```tsx
    hasEmailFilter,
    hasPhoneFilter,
    noContactFilter,
    unsubEmailFilter,
```

- [ ] **Step 5: Adicionar a `clearAllFilters` (linhas 324-325)**

Localizar:

```tsx
    setHasEmailFilter(false)
    setHasPhoneFilter(false)
    setUnsubEmailFilter(false)
```

Substituir por:

```tsx
    setHasEmailFilter(false)
    setHasPhoneFilter(false)
    setNoContactFilter(false)
    setUnsubEmailFilter(false)
```

- [ ] **Step 6: Verificar que o TypeScript compila**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx tsc --noEmit -p . 2>&1 | grep -i "Leads.tsx" | head -20`
Expected: nenhuma linha referenciando `noContactFilter` (as únicas referências até aqui são consistentes — declaração e uso já corretos). Erros pré-existentes de outras partes do arquivo, se houver, não são desta task.

- [ ] **Step 7: Commit**

```bash
git add src/pages/Leads.tsx
git commit -m "feat(leads): adiciona estado noContactFilter com persistencia na URL"
```

---

### Task 2: Valor derivado `emailPhoneFilterValues` + wiring nos 3 consumidores

**Files:**
- Modify: `src/pages/Leads.tsx` (novo `const` após a declaração dos filtros, e os 3 pontos que hoje calculam `hasEmail`/`hasPhone` inline: linhas ~489-490, ~1398-1399, ~1447-1448)

- [ ] **Step 1: Adicionar o valor derivado, logo após a declaração de `sourceFilter` (linha 267)**

Localizar:

```tsx
  const [sourceFilter, setSourceFilter] = useState<string | null>(() => urlParams.get('source'))
```

Adicionar logo depois (nova linha, mesma indentação):

```tsx
  const [sourceFilter, setSourceFilter] = useState<string | null>(() => urlParams.get('source'))

  // Deriva os valores de hasEmail/hasPhone a passar pra applyLeadFilters.
  // Quando "Sem contato" está ativo, força os dois para false (email E phone
  // ausentes) — os toggles individuais hasEmailFilter/hasPhoneFilter são
  // ignorados nesse caso (são mutuamente exclusivos na UI, ver o chip abaixo).
  // Reaproveitado nos 3 lugares que hoje montam esse par: query principal,
  // selectAllMatchingFilter e exportCSV — antes desta extração cada um
  // repetia a mesma expressão ternária.
  const emailPhoneFilterValues: { hasEmail: boolean | null; hasPhone: boolean | null } = noContactFilter
    ? { hasEmail: false, hasPhone: false }
    : { hasEmail: hasEmailFilter ? true : null, hasPhone: hasPhoneFilter ? true : null }
```

- [ ] **Step 2: Substituir no objeto de filtros da query principal (linhas 489-490)**

Localizar:

```tsx
        myLeadsUserId: (isAdmin && myLeadsFilter && user?.id) ? user.id : null,
        hasEmail: hasEmailFilter ? true : null,
        hasPhone: hasPhoneFilter ? true : null,
        unsubscribedEmail: unsubEmailFilter ? true : null,
```

Substituir por:

```tsx
        myLeadsUserId: (isAdmin && myLeadsFilter && user?.id) ? user.id : null,
        ...emailPhoneFilterValues,
        unsubscribedEmail: unsubEmailFilter ? true : null,
```

- [ ] **Step 3: Substituir em `selectAllMatchingFilter` (linhas 1398-1399)**

Localizar:

```tsx
        myLeadsUserId: (isAdmin && myLeadsFilter && user?.id) ? user.id : null,
        hasEmail: hasEmailFilter ? true : null,
        hasPhone: hasPhoneFilter ? true : null,
        unsubscribedEmail: unsubEmailFilter ? true : null,
        unsubscribedWhatsapp: unsubWaFilter ? true : null,
        source: sourceFilter,
        smartListIds: appliedSmartListId ? (smartListIds ?? []) : null,
      }) as typeof q
      const { data, error } = await q
```

Substituir por:

```tsx
        myLeadsUserId: (isAdmin && myLeadsFilter && user?.id) ? user.id : null,
        ...emailPhoneFilterValues,
        unsubscribedEmail: unsubEmailFilter ? true : null,
        unsubscribedWhatsapp: unsubWaFilter ? true : null,
        source: sourceFilter,
        smartListIds: appliedSmartListId ? (smartListIds ?? []) : null,
      }) as typeof q
      const { data, error } = await q
```

- [ ] **Step 4: Substituir em `exportCSV` (linhas 1447-1448)**

Localizar:

```tsx
          stateFilter,
          hasEmail: hasEmailFilter ? true : null,
          hasPhone: hasPhoneFilter ? true : null,
          unsubscribedEmail: unsubEmailFilter ? true : null,
```

Substituir por:

```tsx
          stateFilter,
          ...emailPhoneFilterValues,
          unsubscribedEmail: unsubEmailFilter ? true : null,
```

- [ ] **Step 5: Verificar que o TypeScript compila**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx tsc --noEmit -p . 2>&1 | grep -i "Leads.tsx"`
Expected: nenhum erro novo relacionado a `emailPhoneFilterValues` (tipo compatível com o campo `hasEmail?: boolean | null` / `hasPhone?: boolean | null` de `LeadFilters`).

- [ ] **Step 6: Commit**

```bash
git add src/pages/Leads.tsx
git commit -m "feat(leads): deriva hasEmail/hasPhone de noContactFilter nos 3 consumidores"
```

---

### Task 3: Regras da Smart List (`has_email`/`has_phone` com `value: 'false'`)

**Files:**
- Modify: `src/pages/Leads.tsx:994-995`

- [ ] **Step 1: Substituir o push condicional de regras**

Localizar:

```tsx
      if (hasEmailFilter) rules.push({ field: 'has_email', op: 'eq', value: 'true' })
      if (hasPhoneFilter) rules.push({ field: 'has_phone', op: 'eq', value: 'true' })
```

Substituir por:

```tsx
      if (noContactFilter) {
        // resolveSmartList (SmartLists.tsx:91-98) já trata value !== 'true'
        // como o caso "ausente" (email/phone IS NULL) — nenhuma mudança
        // necessária em SmartLists.tsx.
        rules.push({ field: 'has_email', op: 'eq', value: 'false' })
        rules.push({ field: 'has_phone', op: 'eq', value: 'false' })
      } else {
        if (hasEmailFilter) rules.push({ field: 'has_email', op: 'eq', value: 'true' })
        if (hasPhoneFilter) rules.push({ field: 'has_phone', op: 'eq', value: 'true' })
      }
```

- [ ] **Step 2: Verificar que o TypeScript compila**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx tsc --noEmit -p . 2>&1 | grep -i "Leads.tsx"`
Expected: sem erro novo.

- [ ] **Step 3: Commit**

```bash
git add src/pages/Leads.tsx
git commit -m "feat(leads): smart list salva has_email/has_phone=false quando noContactFilter ativo"
```

---

### Task 4: Chip "Sem contato" + exclusividade mútua com os outros dois

**Files:**
- Modify: `src/pages/Leads.tsx:1748-1769`

- [ ] **Step 1: Substituir os dois chips existentes + adicionar o novo, mantendo exclusividade mútua**

Localizar (bloco completo dos dois chips "Tem e-mail"/"Tem telefone"):

```tsx
            {/* Fase 3 — filtros que o Smart Lists já tinha e o Leads não */}
            <button
              onClick={() => { setHasEmailFilter(v => !v); resetPagination(); clearSelection() }}
              className={`px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                hasEmailFilter
                  ? 'bg-brand-navy/10 border-brand-navy/40 text-brand-navy'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title="Só leads com e-mail"
            >
              Tem e-mail
            </button>
            <button
              onClick={() => { setHasPhoneFilter(v => !v); resetPagination(); clearSelection() }}
              className={`px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                hasPhoneFilter
                  ? 'bg-brand-navy/10 border-brand-navy/40 text-brand-navy'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title="Só leads com telefone"
            >
              Tem telefone
            </button>
```

Substituir por:

```tsx
            {/* Fase 3 — filtros que o Smart Lists já tinha e o Leads não */}
            <button
              onClick={() => {
                setHasEmailFilter(v => !v)
                setNoContactFilter(false)
                resetPagination(); clearSelection()
              }}
              className={`px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                hasEmailFilter
                  ? 'bg-brand-navy/10 border-brand-navy/40 text-brand-navy'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title="Só leads com e-mail"
            >
              Tem e-mail
            </button>
            <button
              onClick={() => {
                setHasPhoneFilter(v => !v)
                setNoContactFilter(false)
                resetPagination(); clearSelection()
              }}
              className={`px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                hasPhoneFilter
                  ? 'bg-brand-navy/10 border-brand-navy/40 text-brand-navy'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title="Só leads com telefone"
            >
              Tem telefone
            </button>
            <button
              onClick={() => {
                setNoContactFilter(v => !v)
                setHasEmailFilter(false)
                setHasPhoneFilter(false)
                resetPagination(); clearSelection()
              }}
              className={`px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                noContactFilter
                  ? 'bg-destructive/10 border-destructive/40 text-destructive'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title="Leads sem e-mail e sem telefone cadastrados"
            >
              Sem contato
            </button>
```

Nota de estilo: o chip usa a mesma classe `destructive` que "Opt-out e-mail"/"Opt-out WhatsApp" já usam (linhas seguintes no mesmo arquivo) — mesma linguagem visual de "sinal de alerta/candidato a limpeza", consistente com o restante da tela.

- [ ] **Step 2: Verificar que o TypeScript compila**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npx tsc --noEmit -p . 2>&1 | grep -i "Leads.tsx"`
Expected: sem erro novo.

- [ ] **Step 3: Commit**

```bash
git add src/pages/Leads.tsx
git commit -m "feat(leads): chip Sem contato, mutuamente exclusivo com Tem e-mail/Tem telefone"
```

---

### Task 5: Verificação ao vivo (dev server + navegador)

**Files:** nenhum novo — só verificação manual das Tasks 1-4.

- [ ] **Step 1: Subir o dev server**

Run: `cd c:/Users/santo/Documents/Github/diz-para && npm run dev`
Expected: servidor sobe em `http://localhost:5173` (ou porta configurada) sem erro de compilação.

- [ ] **Step 2: Login e navegação até `/leads`**

Abrir `http://localhost:5173/leads` logado numa conta de teste (não uma org de cliente real).

- [ ] **Step 3: Confirmar que o chip "Sem contato" aparece**

Ao lado de "Tem e-mail"/"Tem telefone", com o mesmo estilo visual de "Opt-out e-mail"/"Opt-out WhatsApp" (fundo/borda vermelho quando ativo).

- [ ] **Step 4: Ativar "Sem contato" e conferir o resultado**

Clicar no chip. Esperado: a lista atualiza mostrando só leads sem `email` E sem `phone` (conferir manualmente 2-3 linhas da tabela — colunas de contato devem estar vazias/traço). Em seguida, desativar "Sem contato" e ativar "Tem e-mail": localizar um lead que tenha e-mail mas não tenha telefone — esse mesmo lead NÃO deve aparecer quando "Sem contato" está ativo (confirma que o filtro é "E", não "OU").

- [ ] **Step 5: Conferir exclusividade mútua**

Com "Sem contato" ativo, clicar em "Tem e-mail". Esperado: "Sem contato" desliga sozinho, "Tem e-mail" liga. Repetir o teste inverso (ativar "Tem e-mail", depois clicar "Sem contato" — "Tem e-mail" deve desligar).

- [ ] **Step 6: Conferir persistência na URL**

Com "Sem contato" ativo, recarregar a página (F5). Esperado: a URL contém `?noContact=true` (ou similar, junto de outros parâmetros) e o chip continua ativo após o reload, com a lista já filtrada.

- [ ] **Step 7: Conferir seleção + exclusão em massa**

Com "Sem contato" ativo, clicar no checkbox do cabeçalho para selecionar todos os leads da página (ou usar "Selecionar todos os N do filtro", se houver mais de uma página). Clicar em "Excluir" na barra de ações. Esperado: modal/confirmação de exclusão já existente aparece normalmente, e a exclusão funciona sem erro no console.

- [ ] **Step 8: Conferir exclusão individual**

Com "Sem contato" ainda ativo (ou desativado, tanto faz), clicar no ícone de lixeira de uma linha específica. Esperado: comportamento idêntico ao que já existia antes desta mudança (sem regressão).

- [ ] **Step 9: Conferir "Salvar como Smart List"**

Com "Sem contato" ativo, clicar em "Salvar como Smart List", dar um nome de teste e salvar. Depois, abrir `/smart-lists`, localizar a lista salva e aplicá-la de volta em `/leads` (via "Aplicar" ou o fluxo equivalente já existente). Esperado: o mesmo conjunto de leads (sem e-mail e sem telefone) volta a aparecer.

- [ ] **Step 10: Conferir console do navegador**

Abrir o DevTools (F12) durante os passos 4-9. Esperado: nenhum erro novo no console relacionado a `noContactFilter`, `emailPhoneFilterValues` ou às queries de leads.
