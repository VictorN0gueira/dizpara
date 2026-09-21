# Bloco F — Painel Dedicado (WhatsApp Oficial) — Plano de Implementação

> **Para quem for executar:** USE o skill `superpowers:subagent-driven-development` para implementar este plano tarefa por tarefa. Passos usam `- [ ]` para rastreamento.

**Goal:** Dar ao canal oficial (Meta) a superfície própria que ele merece — hoje fica escondido dentro de telas desenhadas pra Evolution, sem custo, sem templates, sem qualidade visível. Consome dados que os Blocos C (templates), D (coexistência) e E (qualidade/custo/kill-switch) já produzem.

**Arquitetura:** 100% frontend — pesquisa desta sessão confirmou que NENHUM backend novo é necessário: `manage-whatsapp-templates` (Bloco C) já cobre CRUD+sync de templates, `whatsapp_official_usage_log`/`whatsapp_conversation_prices` (Bloco E) já têm RLS liberada pra própria org, `CoexistenceSyncStatus` (Bloco D) já existe. Reaproveita o padrão de UI já maduro de `AiUsagePanel`/`SectionCard` (`src/features/admin/AdminSystem.tsx`) pro painel de custo consolidado, e `PaginationControls`/`CustomSelect`/pills de status (`Campaigns.tsx:47-54`) em todo o resto.

**Tech Stack:** React/Vite, TypeScript, TanStack Query, Supabase client.

**Decisão de arquitetura necessária antes de codar — conversão USD→BRL**: `fx_rates_daily` (câmbio oficial PTAX) tem RLS travada em `is_platform_admin()` — nenhuma query client-side de usuário comum consegue ler. O próprio precedente que este plano copia (`AiUsagePanel`) já resolve isso evitando `fx_rates_daily` por completo: usa uma constante fixa client-side, `USD_TO_BRL = 5.75` em `src/shared/lib/currency.ts`, documentada como "estimativa aproximada, não cotação em tempo real". Este plano segue o MESMO padrão (reusar `USD_TO_BRL`/`formatBRL` de `src/shared/lib/currency.ts`) em vez de criar uma RPC nova — é o caminho já validado neste projeto pra exibir custo aproximado fora do pipeline de billing administrativo, e criar uma RPC `SECURITY DEFINER` só pra isso seria over-engineering (YAGNI) dado que a precisão de câmbio não é crítica aqui (mesma lógica já aplicada ao seed de preços do Bloco E, marcado "pendente confirmação oficial").

**Decisão de escopo — agregação de custo**: sem RPC nova. `whatsapp_official_usage_log` já libera SELECT pra própria org via RLS, e o volume é baixíssimo (canal pré-lançamento, zero cliente pagando de verdade ainda — comentário da migration 522). Agregação (soma por categoria/período) feita client-side em JS sobre as linhas retornadas. Se o volume crescer a ponto de isso pesar, revisar pra RPC depois — não construir a infraestrutura antes de precisar dela.

---

### Task 1: Estúdio de templates (tela nova)

**Files:**
- Create: `src/features/whatsapp/WhatsAppTemplates.tsx`
- Create: `src/features/whatsapp/components/TemplateEditorModal.tsx`
- Modify: `src/app/App.tsx` (rota nova)
- Modify: `src/shared/types/database.ts` (adicionar `DbWhatsAppTemplate` se ainda não existir — confirmar)

**Contexto:** o backend (`manage-whatsapp-templates`, Bloco C) já existe com 4 ações (create/submit/sync/delete) e está órfão — zero consumidor no frontend hoje (confirmado por pesquisa desta sessão, grep vazio em todo `src/`).

- [x] **Step 1: Ler o contrato real de `manage-whatsapp-templates/index.ts` inteiro** — request/response shape de cada ação (create/submit/sync/delete), como `components`/`parameter_format` são estruturados, quais campos são obrigatórios. NÃO adivinhar o shape — este plano não tem certeza do formato exato de request esperado pelo backend, e é ele quem manda.

- [x] **Step 2: Confirmar/adicionar `DbWhatsAppTemplate` em `src/shared/types/database.ts`**

Ler o schema de `whatsapp_templates` (migrations 516 + 521 + 522, já citadas em pesquisa desta sessão) e confirmar se o tipo já existe no arquivo de tipos compartilhado; se não existir, adicionar espelhando as colunas reais da tabela.

- [x] **Step 3: Criar a rota** em `src/app/App.tsx`, logo depois da rota `/connections` (linha ~295), reusando a mesma permissão:

```typescript
const WhatsAppTemplatesPage = lazy(() => import('@/features/whatsapp/WhatsAppTemplates'))
```

```tsx
<Route path="/connections/templates" element={<Suspense fallback={<PageLoadingFallback />}><PermissionRoute permissionKey="can_access_connections"><WhatsAppTemplatesPage /></PermissionRoute></Suspense>} />
```

- [x] **Step 4: Criar `WhatsAppTemplates.tsx` — lista/acompanhamento**

Seguir o layout de lista já usado em `AdminBlog.tsx:119-239` (busca + filtro por status via `CustomSelect` + paginação via `PaginationControls`). Cada linha mostra: nome, idioma, categoria (cor própria — reusar o padrão de pills de `Campaigns.tsx:47-54`, mapeando `MARKETING`/`UTILITY`/`AUTHENTICATION` pra cores distintas), pill de status (`draft`/`pending`/`approved`/`rejected`/`paused`/`disabled` — confirmar os valores reais do CHECK constraint de `whatsapp_templates.status` antes de mapear), data de submissão. Template rejeitado mostra `rejection_reason` inline (coluna já existe na tabela, sincronizada pela ação `sync`). Botão "Sincronizar com a Meta" no topo, chamando a ação `sync` do backend.

Ações por linha: preview (abre o modal em modo leitura), editar (chama `TemplateEditorModal` — editar um template aprovado cria um novo e aposenta o antigo, per decisão do macro plano; um rascunho pode ser editado in-place), excluir (chama ação `delete`), ressincronizar status individual.

- [x] **Step 5: Criar `TemplateEditorModal.tsx`**

Campos: nome (validado como slug — minúsculo, sem espaço, seguindo a regra da Meta confirmada no Bloco C), idioma (`pt_BR` padrão), categoria (com nota curta explicando impacto no preço — reusar os valores de `whatsapp_conversation_prices` pra mostrar "≈ US$ 0,0625/mensagem" ao lado de MARKETING, etc., já que a tabela tem RLS aberta pra `authenticated`), corpo do template com inserção de variáveis pelo MESMO vocabulário já usado no resto do sistema (`{nome}`, `{email}`, `{cidade}`, `{empresa}`, `{data}`, `{hora}` — de `_shared/message-vars.ts`, já citado em pesquisa anterior desta sessão), com fallback obrigatório por variável (a Meta rejeita parâmetro vazio — validação já existe no backend via `template-params.ts`, o modal só precisa não deixar o campo de fallback em branco antes de submeter). Preview simples renderizando o texto com os fallbacks substituídos, em formato de bolha de WhatsApp (reusar o estilo de `WhatsAppPhonePreview.tsx`, já usado em `CampaignCreateModal.tsx`, se der pra reaproveitar o componente diretamente).

Ao submeter: chama a ação `create` seguida de `submit` do backend (ou uma única chamada, se o contrato real do Step 1 permitir criar-e-submeter junto — confirmar), mostra toast explicando que a Meta leva de minutos a 24h pra aprovar.

- [x] **Step 6: `pnpm build`, teste visual via Playwright (login com `Acessos/DizPara.md`, navegar até `/connections/templates`, screenshot), commit**

```bash
git add src/features/whatsapp/WhatsAppTemplates.tsx src/features/whatsapp/components/TemplateEditorModal.tsx src/app/App.tsx src/shared/types/database.ts
git commit -m "feat(whatsapp): estudio de templates -- lista, criar, submeter, sincronizar (Bloco F)"
```

---

### Task 2: Card de conexão oficial enriquecido

**Files:**
- Modify: `src/features/settings/Connections.tsx`

**Contexto:** o card da instância `provider='meta_official'` já mostra número formatado e (Bloco D) selo de coexistência + progresso de sync. Falta: `quality_rating` (badge), `messaging_limit_tier` (barra de uso), custo acumulado do ciclo, status de pagamento (erro `billing_not_configured`), atalho pra templates (Task 1) — nenhum desses 5 existe hoje (confirmado por pesquisa: grep vazio pra todos).

- [x] **Step 1: Ler a região do card da instância (linhas ~1712-1936) inteira antes de editar**

- [x] **Step 2: Badge de qualidade** — semáforo visual pra `inst.quality_rating` (`GREEN`/`YELLOW`/`RED`/`UNKNOWN`), com texto explicando o que significa (reusar o padrão de badge já usado no card, ex. `InstanceHealthBadge`, ou um pill simples inline se não fizer sentido reusar o componente Evolution-specific). RED deve ter destaque visual forte (já existe reação automática no backend, Bloco E — pausa campanhas — o frontend só precisa deixar isso visível, não implementar a lógica).

- [x] **Step 3: Barra de uso do tier de limite** — `inst.messaging_limit_tier` (valores esperados: `TIER_250`/`TIER_1K`/`TIER_10K`/`TIER_100K` ou equivalente — CONFIRMAR os valores reais que a Meta envia, já vistos no payload de `account_update` do Bloco A, antes de mapear pra um número). Sem uma contagem real de "conversas iniciadas este mês" disponível ainda (não fazia parte de nenhum bloco anterior), mostrar só o tier atual como texto/badge por ora — não inventar uma barra de progresso sem o numerador real.

- [x] **Step 4: Custo acumulado no ciclo** — query client-side em `whatsapp_official_usage_log` filtrada por `instance_id` + `created_at >= início do mês corrente`, somando `cost_usd` em JS (ver decisão de arquitetura no cabeçalho do plano — sem RPC nova). Converter pra BRL com `USD_TO_BRL`/`formatBRL` de `src/shared/lib/currency.ts` (mesmo padrão de `AiUsagePanel`). Mostrar "≈ R$ X,XX este ciclo" com tooltip/nota "estimativa, câmbio aproximado".

- [x] **Step 5: Status de pagamento** — detectar se há algum destinatário recente com `error_kind = 'billing_not_configured'` (query em `campaign_recipients` ou `whatsapp_messages`, o que for mais direto — confirmar qual tabela grava esse erro pra mensagens fora de campanha também, ou se só campanhas têm esse campo) associado a essa instância nos últimos dias; se sim, mostrar aviso acionável com link pro WhatsApp Manager da Meta explicando "configure um método de pagamento".

- [x] **Step 6: Atalho pros templates** — link/botão simples pra `/connections/templates` (Task 1) no card da instância Meta.

- [x] **Step 7: `pnpm build`, teste visual, commit**

```bash
git add src/features/settings/Connections.tsx
git commit -m "feat(whatsapp): card de conexao oficial com qualidade, custo e atalho de templates (Bloco F)"
```

---

### Task 3: Aviso de custo estimado no `CampaignCreateModal`

**Files:**
- Modify: `src/features/campaigns/components/CampaignCreateModal.tsx`

**Contexto:** hoje o único tratamento diferenciado pra `meta_official` nesse modal é bloquear grupos (confirmado por pesquisa) — nenhum cálculo/aviso de custo existe.

- [x] **Step 1: Ler a região do passo de revisão do modal** (onde o bloqueio de grupos já acontece, linhas ~1205-1241, e a região de "Estimativa de envio" ~linha 3574-3619, pra entender o padrão de exibição de estimativa já usado)

- [x] **Step 2: Adicionar cálculo de custo estimado quando a campanha usa alguma instância `meta_official`**

Resolver a categoria do template usado (se a campanha usa template — depende de como o Bloco C armazenou a associação campanha↔template, CONFIRMAR isso no código real antes de assumir um campo) ou assumir `MARKETING` como default conservador se não houver associação explícita ainda (decisão de produto explícita do macro plano: "sem vínculo campanha↔template" foi decisão do Bloco C — então esse campo pode não existir, e a estimativa vira aproximada por categoria mais cara, com nota explicando a limitação). Multiplicar `destinatários × preço da categoria (whatsapp_conversation_prices) × USD_TO_BRL`, mostrar a conta por extenso (mesmo estilo do macro plano: "250 destinatários × US$ 0,0625 × R$ 5,75 = R$ 82,66"), rotulado como estimativa.

- [x] **Step 3: `pnpm build`, teste visual, commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp): aviso de custo estimado ao criar campanha via canal oficial (Bloco F)"
```

---

### Task 4: Bloco de custo real + template no `CampaignDetail`

**Files:**
- Modify: `src/features/campaigns/CampaignDetail.tsx`

**Contexto:** já existe breakdown de falhas por `error_kind` (genérico) — falta custo real (`whatsapp_official_usage_log`), qual template foi usado, e tratamento visual específico pros `error_kind` do canal oficial.

- [x] **Step 1: Ler a região do breakdown de erro existente (linhas ~769-795 e arredores) e da seção de métricas (~1213-1308) antes de editar**

- [x] **Step 2: Bloco de custo real** — só renderizar se a campanha usa alguma instância `meta_official` (confirmar via join com `campaign_instance_configs`/`whatsapp_instance_id`, mesmo padrão já usado em blocos anteriores pra lidar com campanha multi-instância). Somar `whatsapp_official_usage_log.cost_usd` filtrado por período/instância da campanha (aproximação por `created_at` dentro da janela de envio da campanha, já que não há vínculo direto `campaign_id` na tabela de uso — CONFIRMAR se isso é aceitável ou se precisa de um relacionamento mais preciso antes de implementar; se não for possível uma correlação confiável, reportar isso como limitação e mostrar o custo agregado da INSTÂNCIA no período em vez de afirmar que é exclusivo desta campanha).

- [x] **Step 3: Bloco de template** — se houver associação campanha↔template (confirmar existência real do campo antes de assumir), mostrar nome/idioma/categoria/preview.

- [x] **Step 4: Melhorar o breakdown de erro existente** pra usar os labels em pt-BR já definidos em `_shared/send-errors.ts:ERROR_KIND_LABEL` (ou onde estiver hoje o mapeamento client-side equivalente — confirmar se o frontend já tem sua própria cópia desses labels ou se precisa criar uma) pros `error_kind` específicos do canal oficial (`billing_not_configured`, `outside_24h_window`, `meta_quality_red`, `meta_org_blocked`, `meta_plan_ineligible` — todos já classificados no backend desde os Blocos B/C/E).

- [x] **Step 5: `pnpm build`, teste visual, commit**

```bash
git add src/features/campaigns/CampaignDetail.tsx
git commit -m "feat(whatsapp): bloco de custo real e template usado no detalhe da campanha (Bloco F)"
```

---

### Task 5: Painel de custos consolidado (`/admin/sistema`)

**Files:**
- Modify: `src/features/admin/AdminSystem.tsx`
- Create: `src/features/admin/components/WhatsAppOfficialCostPanel.tsx`

**Contexto:** copia quase 1:1 o padrão já maduro de `AiUsagePanel.tsx` (confirmado por pesquisa: `SectionCard` + 1 query agregadora + grid de KPIs + gráfico de barras + tabelas de breakdown, tudo TanStack Query com `refetchInterval`).

- [x] **Step 1: Ler `AiUsagePanel.tsx` inteiro** (padrão de referência exato a copiar — grid de KPIs, `DailyCostChart`, tabelas de breakdown, `formatBRL`/`formatUsdSmall`)

- [x] **Step 2: Criar `WhatsAppOfficialCostPanel.tsx`**

Sem RPC nova (decisão do cabeçalho do plano) — query direta em `whatsapp_official_usage_log` (o platform admin lê via RLS `is_platform_admin()` já presente na policy, confirmada em pesquisa) agregando client-side por: total geral (BRL+USD), total por org (tabela, top N), total por categoria (MARKETING/UTILITY/AUTHENTICATION/SERVICE), gráfico de barras diário (mesmo componente `DailyCostChart` se for genérico o suficiente pra reusar, senão copiar o padrão). Card de aviso se o volume de dados for muito baixo pra ser significativo (canal pré-lançamento — evitar dar a impressão de que os números são maduros/confiáveis).

- [x] **Step 3: Plugar no `AdminSystem.tsx`**, mesmo padrão de `AiUsagePanel`:

```tsx
<SectionCard icon={<WhatsappLogo size={16} className="text-green-500" />} title="Custo WhatsApp Oficial">
  <WhatsAppOfficialCostPanel />
</SectionCard>
```

- [x] **Step 4: `pnpm build`, teste visual (login admin, `/admin/sistema`, screenshot), commit**

```bash
git add src/features/admin/AdminSystem.tsx src/features/admin/components/WhatsAppOfficialCostPanel.tsx
git commit -m "feat(whatsapp): painel de custo consolidado do canal oficial em /admin/sistema (Bloco F)"
```

---

### Task 6: Deploy em produção e verificação

> **STATUS: CONCLUÍDO em 2026-09-21.** Deploy do `dizpara-front` disparado e confirmado (commit `b43363b`) via `services.app.inspectService`. Verificado por STRING LITERAL real nos 3 chunks publicados (`WhatsAppTemplates-CgMx_Zdz.js`, `Connections-CmXLBw9K.js`, `AdminSystem-uRGrscHT.js`). Um alarme falso (rate-limit `nginx limit_req` disparado pelo próprio script de verificação com navegação rápida demais) foi investigado via SSH/`docker logs` e descartado — container saudável, todo 503 foi reentregue com sucesso. Teste visual completo confirmado nos 3 surfaces na org "DizPara Admin": `/connections/templates` (estúdio funcionando, lista o template real `teste_bloco_c_final`), `/connections` aba WhatsApp (card enriquecido com qualidade "Qualidade ainda não avaliada", custo "≈ R$ 0,00 este ciclo", atalho "Gerenciar templates", banner de limitações de coexistência), `/admin/sistema` (painel "Custo WhatsApp Oficial" com aviso de pré-lançamento, custo estimado R$ 0,00, 0 eventos faturáveis, gráfico diário).

**Files:** nenhum arquivo novo — só deploy do frontend (Bloco F é 100% frontend, sem migration nem Edge Function).

- [x] **Step 1: Aguardar confirmação explícita do usuário**

- [x] **Step 2: Confirmar `git push` feito** (Easypanel builda do GitHub, não do working tree local)

- [x] **Step 3: Disparar o build do `dizpara-front`** via `deploymentUrl` (`Acessos/Easypanel.md`), aguardar confirmação do commit via `services.app.inspectService`

- [x] **Step 4: Verificar por STRING LITERAL real nos chunks publicados** (não só hash do `index-*.js`) — confirmar pelo menos: chunk de `WhatsAppTemplates` existe e responde 200, texto novo do card de conexão aparece no chunk `Connections-*.js`, texto novo do painel de custo aparece no chunk `AdminSystem-*.js` (ou onde ele for lazy-loaded)

- [x] **Step 5: Teste visual completo na org "DizPara Admin"** — navegar em `/connections` (confirmar card enriquecido), `/connections/templates` (confirmar lista + tentar abrir o editor), `/admin/sistema` (confirmar painel de custo consolidado aparece, mesmo que com dado zerado/quase-zerado)

- [x] **Step 6: Atualizar `~/.claude/plans/eventual-toasting-diffie.md` (Bloco F) e este plano com STATUS: CONCLUÍDO**, e marcar que o MACRO PLANO INTEIRO (Blocos 0/A/B/C/D/E/F) está concluído — só o teste E2E real de coexistência (Bloco D) e a confirmação de metering de custo com template real (Bloco E) seguem pendentes de infraestrutura externa (número dedicado / template aprovado real).

- [x] **Step 7: Atualizar CLAUDE.md/README.md se algum comportamento novo precisar ficar registrado** — avaliado: nenhuma armadilha sistêmica nova (as decisões de arquitetura do Bloco F — sem RPC nova, agregação client-side — já estão documentadas no cabeçalho deste plano). README.md já não precisa de menção separada da rota `/connections/templates`, pois o README não lista rotas individuais de features.

- [x] **Step 8: Commit final**

```bash
git add -A
git commit -m "docs: marca Bloco F (painel dedicado) e o macro plano da API oficial do WhatsApp como concluidos"
```

---

## Notas para quem for executar

- Mesmo padrão de disciplina das tasks anteriores: `pnpm build` limpo (não `npx tsc --noEmit -p .`, que é no-op), teste visual via Playwright quando possível, revisão de spec-compliance + qualidade (`react-reviewer`/`typescript-reviewer` pras Tasks 1-5, já que é tudo frontend sem superfície de segurança nova).
- **Vários "CONFIRMAR" espalhados pelo plano** (valores reais de `messaging_limit_tier`, existência de vínculo campanha↔template, formato exato do contrato de `manage-whatsapp-templates`) são incertezas reais — não adivinhar, ler o código/schema real antes de implementar cada um.
- Idioma: português brasileiro em código, comentários e commits. Atribuição: `Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`.
- Task 6 é a única com deploy real e exige confirmação explícita — não pular essa pausa.
