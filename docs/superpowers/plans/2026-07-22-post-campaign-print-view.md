# Resumo Pós-Campanha — Fase 9: Visão de Impressão — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permitir imprimir/salvar como PDF um relatório limpo da campanha — sem sidebar/header/nav do app, sem botões de ação, com um cabeçalho só-de-impressão.

**Architecture:** Tudo via a variante `print:` já nativa do Tailwind (nenhum plugin novo, compila `@media print` automaticamente a partir das classes usadas) + um pequeno bloco `@media print` em `src/index.css` para o que a variante do Tailwind não cobre (margem de página, cores seguras para impressão). "Compartilhar" = "Salvar como PDF" nativo do navegador via `window.print()` — zero superfície de autenticação nova, nenhuma rota pública.

**Tech Stack:** Tailwind CSS (variante `print:`), CSS `@media print`/`@page`.

## Global Constraints

- **Nenhuma rota pública/sem autenticação criada** — a impressão usa a página já autenticada, só oculta chrome/controles.
- **`print:hidden` em todo elemento interativo** que não faz sentido no papel (botões de ação, busca, filtros, toggle de detalhes, botão de marcar para revisão, botão de salvar anotação).
- **Cabeçalho só-de-impressão**: nome da campanha, org, e "Gerado em {data/hora}" — visível SÓ na impressão (`hidden print:block`), nunca na tela.
- **Nunca disparar campanha real para leads reais para testar** — usar dados de teste no org `1ebf2337-4e4e-4180-839b-3da2a7218f77` via SSH/psql, removidos ao final (Task 3).

---

### Task 1: Chrome do app oculto na impressão

**Files:**
- Modify: `src/index.css`
- Modify: `src/components/layout/AppLayout.tsx`

**Interfaces:**
- Nenhuma nova — só classes CSS/Tailwind.

- [ ] **Step 1: `src/index.css` — bloco `@media print`**

Adicione ao final do arquivo (depois da linha 282, `.dz-cookie-in { ... }` e seu media query de `prefers-reduced-motion`):

```css

/* ── Impressão de relatórios (Resumo Pós-Campanha) ──────────────────────────── */
@media print {
  @page {
    margin: 1.5cm;
  }
  body {
    background: white;
    color: black;
  }
}
```

- [ ] **Step 2: `src/components/layout/AppLayout.tsx` — ocultar chrome e liberar altura/scroll na impressão**

Encontre o JSX de retorno (linhas 47-107). Troque:

```typescript
    <div className="flex h-screen bg-white dark:bg-zinc-950 overflow-hidden">
```

por:

```typescript
    <div className="flex h-screen print:h-auto bg-white dark:bg-zinc-950 overflow-hidden print:overflow-visible">
```

Troque:

```typescript
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0">
        <Header />
```

por:

```typescript
      <div className="print:hidden">
        <Sidebar />
      </div>
      <div className="flex-1 flex flex-col min-w-0">
        <div className="print:hidden">
          <Header />
        </div>
```

(Isso muda o número de `</div>` de fechamento — adicione um `</div>` extra logo depois do `<Header />` e outro depois do `<Sidebar />`, exatamente onde os wrappers novos abrem.)

Troque:

```typescript
        <main className={[
          'flex-1 bg-zinc-50 dark:bg-zinc-900 pb-16 md:pb-0',
          location.pathname === '/pipeline' ? 'overflow-hidden' : 'overflow-y-auto scrollbar-thin',
        ].join(' ')}>
```

por:

```typescript
        <main className={[
          'flex-1 bg-zinc-50 dark:bg-zinc-900 pb-16 md:pb-0 print:pb-0 print:bg-white print:overflow-visible',
          location.pathname === '/pipeline' ? 'overflow-hidden' : 'overflow-y-auto scrollbar-thin',
        ].join(' ')}>
```

Troque:

```typescript
      <BottomNav onMoreClick={() => setDrawerOpen(true)} />
      <MobileDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
```

por:

```typescript
      <div className="print:hidden">
        <BottomNav onMoreClick={() => setDrawerOpen(true)} />
        <MobileDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
      </div>
```

**IMPORTANTE**: só essas 4 substituições pontuais neste arquivo. Não altere `TermsGate`, `MouseGlow`, os banners de admin/grace, nem a lógica de `isAdminRoute`/`needsPlan`/etc.

- [ ] **Step 3: `npx tsc --noEmit && npm run build`**

Run: `npx tsc --noEmit && npm run build`
Expected: ambos limpos.

- [ ] **Step 4: Commit**

```bash
git add src/index.css src/components/layout/AppLayout.tsx
git commit -m "feat(print): oculta chrome do app (sidebar/header/bottomnav) na impressao"
```

---

### Task 2: Cabeçalho de impressão + botão "Imprimir relatório" + `print:hidden` nos controles de `CampaignDetail.tsx`

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`
- Modify: `src/components/campaigns/CampaignSummaryCard.tsx`

**Interfaces:**
- Nenhuma nova — só JSX/classes.

- [ ] **Step 1: Cabeçalho só-de-impressão + botão "Imprimir relatório"**

Encontre o início do JSX de retorno do componente (linha 788-790):

```typescript
  return (
    <div className="space-y-6">
      {/* Back + header */}
```

Troque por (adiciona o cabeçalho de impressão e um botão "Imprimir relatório" — ambos logo no topo):

```typescript
  return (
    <div className="space-y-6">
      {/* Cabeçalho só-de-impressão — nunca aparece na tela */}
      <div className="hidden print:block mb-4">
        <h1 className="text-xl font-bold">Relatório da campanha: {campaign.name}</h1>
        <p className="text-sm text-muted-foreground">
          {org?.name ? `${org.name} · ` : ''}Gerado em {new Date().toLocaleString('pt-BR')}
        </p>
      </div>

      <div className="print:hidden flex justify-end">
        <button
          type="button"
          onClick={() => window.print()}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-input rounded-xl bg-background hover:bg-muted transition-colors"
        >
          <Printer size={14} />
          Imprimir relatório
        </button>
      </div>

      {/* Back + header */}
```

`org` já vem de `useOrg()` no topo do componente (`const { org, isAdmin } = useOrg()`, linha 85) — confirme lendo o arquivo antes de aplicar. Adicione `Printer` ao bloco de import já existente do `@phosphor-icons/react` (não crie um segundo `import`).

- [ ] **Step 2: `print:hidden` no botão de voltar**

Encontre (linha 792-796):

```typescript
        <Link to="/campaigns">
          <Button variant="ghost" size="sm" className="h-8 px-2 mt-0.5">
            <ArrowLeft size={15} />
          </Button>
        </Link>
```

Troque por:

```typescript
        <Link to="/campaigns" className="print:hidden">
          <Button variant="ghost" size="sm" className="h-8 px-2 mt-0.5">
            <ArrowLeft size={15} />
          </Button>
        </Link>
```

- [ ] **Step 3: `print:hidden` no bloco de botões de ação (Reenviar falhas/Pausar/Retomar/Reiniciar/Disparar)**

Encontre (linha 808):

```typescript
        <div className="flex flex-col gap-3 flex-shrink-0 w-full">
```

Troque por:

```typescript
        <div className="flex flex-col gap-3 flex-shrink-0 w-full print:hidden">
```

- [ ] **Step 4: `print:hidden` na busca + botão Exportar CSV + filtros**

Encontre (linha 1727, o wrapper da busca + botão de export, adicionado na Fase 8):

```typescript
            <div className="flex items-center gap-2">
              {/* Search */}
```

Troque por:

```typescript
            <div className="flex items-center gap-2 print:hidden">
              {/* Search */}
```

Encontre (linha 1752-1753, o comentário e div dos filter tabs):

```typescript
          {/* Filter tabs */}
          <div className="flex gap-1 mt-3">
```

Troque por:

```typescript
          {/* Filter tabs */}
          <div className="flex gap-1 mt-3 print:hidden">
```

- [ ] **Step 5: `print:hidden` no botão "Marcar N leads para revisão"**

Encontre (linha 1671-1676, dentro do callout de falhas):

```typescript
                    <button
                      type="button"
                      onClick={() => tagForReviewMutation.mutate(leadIds)}
                      disabled={tagForReviewMutation.isPending}
                      className="text-xs font-medium text-brand-blue hover:underline disabled:opacity-50 flex-shrink-0 whitespace-nowrap"
                    >
```

Troque por (só adiciona `print:hidden` ao className):

```typescript
                    <button
                      type="button"
                      onClick={() => tagForReviewMutation.mutate(leadIds)}
                      disabled={tagForReviewMutation.isPending}
                      className="text-xs font-medium text-brand-blue hover:underline disabled:opacity-50 flex-shrink-0 whitespace-nowrap print:hidden"
                    >
```

- [ ] **Step 6: `print:hidden` no botão "Detalhes" de cada destinatário**

Encontre (linha 1863-1868, dentro do `.map` de destinatários):

```typescript
                        type="button"
                        onClick={() => setExpandedRecipientId(isExpanded ? null : r.id)}
                        aria-expanded={isExpanded}
                        aria-controls={`recipient-details-${r.id}`}
                        className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors flex-shrink-0 px-1.5 py-1 rounded-md hover:bg-muted"
                      >
```

Troque por (só adiciona `print:hidden` ao className):

```typescript
                        type="button"
                        onClick={() => setExpandedRecipientId(isExpanded ? null : r.id)}
                        aria-expanded={isExpanded}
                        aria-controls={`recipient-details-${r.id}`}
                        className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors flex-shrink-0 px-1.5 py-1 rounded-md hover:bg-muted print:hidden"
                      >
```

- [ ] **Step 7: `print:hidden` no botão "Salvar" de anotações (`CampaignSummaryCard.tsx`)**

No arquivo `src/components/campaigns/CampaignSummaryCard.tsx`, encontre (linha 194-199):

```typescript
            <button
              type="button"
              onClick={() => saveNotesMutation.mutate(notesDraft)}
              disabled={saveNotesMutation.isPending}
              className="text-xs font-medium text-brand-blue hover:underline disabled:opacity-50"
            >
```

Troque por (só adiciona `print:hidden` ao className):

```typescript
            <button
              type="button"
              onClick={() => saveNotesMutation.mutate(notesDraft)}
              disabled={saveNotesMutation.isPending}
              className="text-xs font-medium text-brand-blue hover:underline disabled:opacity-50 print:hidden"
            >
```

**IMPORTANTE**: só as 7 inserções pontuais acima (Steps 1-7). Não altere mais nada em nenhum dos dois arquivos, não reformate código vizinho, não toque em outra lógica.

- [ ] **Step 8: `npx tsc --noEmit && npm run build`**

Run: `npx tsc --noEmit && npm run build`
Expected: ambos limpos.

- [ ] **Step 9: Commit**

```bash
git add src/pages/CampaignDetail.tsx src/components/campaigns/CampaignSummaryCard.tsx
git commit -m "feat(print): cabecalho de impressao, botao Imprimir relatorio, print:hidden nos controles interativos"
```

---

### Task 3: Revisão + deploy + verificação funcional

**Files:**
- Nenhum arquivo novo.

- [ ] **Step 1: Dispatch de revisor react-reviewer (sonnet)**

Confirmar: (a) `AppLayout.tsx` não quebrou nenhuma lógica de roteamento/gate (`needsPlan`/`isOverdue`/`isAdminRoute`) — só adicionou wrappers de classe; (b) todos os 7 pontos do Step 1-7 da Task 2 foram aplicados e nada além disso; (c) o cabeçalho de impressão usa `hidden print:block` (nunca aparece fora da impressão) e o botão "Imprimir relatório" usa `print:hidden` (nunca aparece NA impressão) — checar que não estão trocados.

- [ ] **Step 2: Confirmar com o usuário antes de aplicar no frontend de produção**

Deploy real do frontend (`git push` + deploy do `dizpara-front` via API tRPC do Easypanel).

- [ ] **Step 3: Verificação funcional real via Playwright**

Usar uma campanha de teste concluída já existente no org `1ebf2337-4e4e-4180-839b-3da2a7218f77` (criar uma rapidamente se necessário, removida ao final). Usar `browser_emulate` ou equivalente para `media: print` (ou o parâmetro de emulação de mídia do Playwright MCP disponível) e tirar um screenshot — confirmar visualmente: sidebar/header/bottomnav ausentes, cabeçalho "Relatório da campanha: ..." presente, botões de ação/busca/filtros/Detalhes/Marcar-para-revisão/Salvar anotação ausentes, botão "Imprimir relatório" ausente (correto, pois ele mesmo é `print:hidden`). Confirmar nenhum erro de console. Login via credenciais em `Acessos/DizPara.md` se a sessão do browser tiver expirado.

- [ ] **Step 4: Registrar no ledger**

```
## Resumo Pós-Campanha — Fase 9 (Visão de impressão)
Task 1: complete (commit <hash>) - chrome do app oculto na impressao (index.css + AppLayout.tsx)
Task 2: complete (commit <hash>) - cabecalho de impressao, botao Imprimir relatorio, print:hidden nos controles
Task 3: complete - deploy real, verificado via Playwright (emulacao de midia print + screenshot)
FASE 9: 3/3 tasks completas.
```

## Self-Review

**Cobertura:** a segunda metade do item 10 do plano mestre ("visão de impressão") é cobrida pelas 3 tasks: chrome global (Task 1), conteúdo/controles da página de campanha (Task 2), verificação visual real (Task 3).

**Placeholders:** nenhum — cada substituição de Step tem o antes/depois exato, extraído por leitura direta do arquivo real nesta sessão de planejamento.

**Consistência:** usa exclusivamente a variante `print:` já nativa do Tailwind (sem plugin novo, sem configuração adicional em `tailwind.config`) — mesma convenção de responsividade (`md:`, `dark:`) já usada em todo o projeto.

**Risco de duplicação de import verificado:** `Printer` (ícone novo) deve ser adicionado ao bloco de import já existente do `@phosphor-icons/react` em `CampaignDetail.tsx`, nunca um segundo `import` — mesma disciplina já seguida nas Fases 3, 5 e 6 deste projeto.
