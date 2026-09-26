# Bloco 10 — Deploy final, verificação E2E e documentação

> Este é o ÚLTIMO dos 11 blocos numerados (0-10) do plano macro `~/.claude/plans/eventual-toasting-diffie.md`. Executado PELO CONTROLLER diretamente (não delegado a subagente) — envolve credenciais reais de SSH/Easypanel e ações em produção real, que exigem confirmação explícita a cada passo destrutivo/irreversível, conforme a disciplina já estabelecida no projeto (ver `docs/runbooks/deploy-backend-vps.md` e `docs/runbooks/deploy-frontend-easypanel.md`).

**Objetivo:** publicar em produção TODO o código acumulado dos Blocos 5 a 9 (o backend do Bloco 4a já está em produção desde 2026-09-25; nada mais foi deployado desde então). Nenhuma migration nova é necessária (as migrations 530-534 do Bloco 1 já estão aplicadas em produção; todo bloco de 2 a 9 confirmou explicitamente "nenhuma migration nova" no próprio relatório).

**Estado confirmado por `git diff` real antes de escrever este plano** (baseline = commit `aa87992`, o último efetivamente deployado no backend, conforme registrado na memória do projeto).

---

## Fileset exato do backend (9 Edge Functions + 7 módulos `_shared` novos)

Confirmado via `git diff --name-status aa87992..HEAD -- supabase/functions/` — nenhum arquivo `.test.ts` precisa subir pro servidor (só rodam localmente via `deno test`).

**Funções com `index.ts` modificado (M):**
1. `auto-resume-campaigns/index.ts`
2. `check-whatsapp-status/index.ts`
3. `flow-processor/index.ts`
4. `meta-embedded-signup-callback/index.ts`
5. `meta-token-refresh/index.ts`
6. `send-whatsapp/index.ts`
7. `trigger-processor/index.ts`

**Função com múltiplos arquivos modificados/novos:**
8. `meta-whatsapp-webhook/`: `index.ts` (M), `extract-meta.ts` (M), `handle-contact-sync.ts` (M), `handle-history-sync.ts` (M), `template-status-update.ts` (M), `resolve-click-intent.ts` (A, novo).
9. `whatsapp-webhook/`: `index.ts` (M), `extract.ts` (M).

**Módulos `_shared` novos (A), consumidos pelas funções acima:**
- `_shared/campaign-template-resume.ts`
- `_shared/interactive-intent.ts`
- `_shared/whatsapp/message-mode.ts`
- `_shared/whatsapp/meta-dispatch.ts`
- `_shared/whatsapp/record-outbound.ts`
- `_shared/whatsapp/template-send-media.ts`
- `_shared/whatsapp/waba-health.ts`

**Confirmado que nenhum outro `_shared` já deployado precisa de re-verificação**: os módulos do Bloco 2a/2b (`template-parse.ts`, `meta-interactive-build.ts`, etc.) já foram deployados junto com o Bloco 4a (ver memória do projeto) — não aparecem no diff desde `aa87992`, logo já estão no servidor.

**Regra de ouro (achado real do CLAUDE.md deste projeto, Fase 2)**: subir só os `index.ts` sem os `_shared` novos/modificados derruba a função inteira (`SyntaxError: does not provide an export`). Todos os 16 arquivos acima (9 index.ts + 7 shared, ignorando os `.test.ts`) sobem **juntos, no mesmo lote**, antes de qualquer restart do container.

---

### Task 1: Backend — dry-run local + upload + restart + boot-health-check ✅ CONCLUÍDO 2026-09-26

- [x] **Passo 1: `deno check`** — rodado no HEAD atual; retornou ruído de baseline pré-existente (tipos `never` por falta de codegen do Supabase, já documentado como aceito neste projeto). Não é o gate correto pra deploy (não bloqueia boot em runtime) — o gate real é o Passo 2.

- [x] **Passo 2: suíte completa de testes** — **824 passed / 1 failed** (a falha pré-existente conhecida, `stripe-prices.test.ts`), confirmado no HEAD atual antes e depois do deploy.

- [x] **Passo 3: credenciais lidas** de `Acessos/Servidor VPS.md`.

- [x] **Passo 4: script escrito** (`deploy_bloco10.py` no scratchpad, adaptado do padrão já usado em `deploy_bloco4a.py`).

**Confirmação do usuário obtida via AskUserQuestion** ("Sim, executar agora") antes do Passo 5.

- [x] **Passo 5: script executado** — 16 arquivos subidos, backup `.bak_<timestamp>` dos 9 já existentes.

- [x] **Passo 6: container reiniciado** (`docker restart dizpara_supabase-functions-1` — usado em vez do `docker compose restart` do runbook, mesmo comando já usado com sucesso no `deploy_bloco4a.py`).

- [x] **Passo 7: saúde confirmada** — `running`.

- [x] **Passo 8: boot-health-check** — **na PRIMEIRA rodada, 3 funções vieram 500** (`send-whatsapp`, `trigger-processor`, `flow-processor`).

- [x] **Passo 9: causa raiz achada e corrigida — ACHADO REAL, não previsto no plano.** Os logs mostraram `Module not found: _shared/whatsapp/template-bindings.ts` e `_shared/whatsapp/template-send.ts`. Investigação (comparação de diretório completo `ls _shared/whatsapp/` local vs servidor, não só o diff `aa87992..HEAD`) revelou que **7 módulos do Bloco 2a/2b nunca tinham sido deployados**, não só esses 2: `meta-interactive-build.ts`, `meta-interactive-limits.ts`, `meta-interactive-providers.ts`, `meta-interactive-validate.ts`, `template-bindings.ts`, `template-send.ts`, `template-summary.ts`. **Causa raiz**: o deploy do Bloco 4a (`deploy_bloco4a.py`) só subiu o SUBCONJUNTO de módulos do 2a/2b que `manage-whatsapp-templates/index.ts` importava na época — os módulos usados só mais tarde por `send-whatsapp`/`meta-dispatch.ts` (a partir do Bloco 6a) ficaram pra trás, e como já existiam no `git log` ANTES do commit `aa87992` (baseline deste plano), o `git diff aa87992..HEAD` não os capturou — o diff só vê o que MUDOU depois do baseline, não o que nunca chegou a ser deployado antes dele. **Lição pro CLAUDE.md**: ao reconstruir "o que falta deployar" a partir de um commit-baseline, `git diff` só é confiável se esse baseline realmente corresponde 1:1 ao que está no servidor — a comparação de diretório real (`ls` local vs servidor) é a única fonte de verdade, principalmente quando módulos `_shared` são compartilhados entre features deployadas em momentos diferentes. Corrigido subindo os 7 arquivos faltantes + reiniciando o container de novo — 2ª rodada do boot-health-check veio 401/400/200 em todas, confirmado limpo via `docker logs` (sem `worker boot error` nas últimas linhas, `flow-processor`/`send-whatsapp`/`trigger-processor` servindo requisições normalmente).

---

### Task 2: Frontend — build, push, deploy, verificação por conteúdo real ✅ CONCLUÍDO 2026-09-26

- [x] **Passo 1: `pnpm build` local** — limpo (`tsc -b && vite build`), confirmado no HEAD atual antes do push.

- [x] **Passo 2: confirmado 108 commits à frente do `origin/main`** — confirmação explícita obtida via AskUserQuestion ("Sim, fazer push e disparar o build agora").

- [x] **Passo 3: `git push origin main`** — `669ec6b..175d065`.

- [x] **Passo 4: build disparado** — resposta `"Deploying..."` HTTP 200.

- [x] **Passo 5: container novo confirmado** — `dizpara_dizpara-front.1.ddctohe3zf1sidxx49kvim4mp`, criado 2026-09-26 16:20:41 UTC (substituiu o de 2026-09-25 11:41:37), `healthy` ~27s depois de aparecer.

- [x] **Passo 6: verificação por conteúdo real — DIVERGÊNCIA DO PLANO**: o domínio real de produção é `https://dizpara.com` (confirmado em `README.md:5`), **não** `https://app.dizpara.com` como o plano assumia (esse subdomínio nem resolve por DNS — nem do sandbox local, nem de dentro do próprio servidor via SSH, `curl: Could not resolve host`; só um resquício do texto do runbook, que lista as duas opções). Usando `dizpara.com`: achado o bundle principal (`/assets/index-CPEPnni3.js`), dele extraído o chunk real `CampaignDetail-DNhNUBME.js`, confirmadas as 3 strings literais (1 ocorrência cada): `"Aguardando aprovação do template pela Meta"`, `"Configurar pagamento no WhatsApp Manager"`, `"Canal usado por destinatário"`. Verificação extra (não pedida no plano, feita por tranquilidade): chunk `Automations-CTJk2ixM.js` também confirmado com a UI de template do Bloco 8b (`"whatsapp_template_id"` etc., 4 ocorrências).

- [x] **503 transitório observado e confirmado benigno**: a primeira navegação Playwright (minutos após o deploy) registrou uma rajada de erros 503 em `/assets/*.js` — reverificado com `curl` direto nos mesmos chunks ~1min depois, todos voltaram 200 de forma estável, e uma segunda rodada de Playwright confirmou zero erro de console. Exatamente o padrão já documentado no CLAUDE.md.

- [x] **Passo 7: smoke test visual** — login real feito via Playwright, redirecionou pra `/dashboard` sem erro, org "DizPara Admin" confirmada pelos dados reais que aparecem (templates `dzp_spike_*`, campanha "teste payment confirm 5").

---

### Task 3: Verificação E2E ao vivo (org "DizPara Admin" — NUNCA orgs de cliente) ✅ CONCLUÍDO PARCIALMENTE 2026-09-26

Feita via Playwright headless (script `bloco10_e2e.py`/`bloco10_e2e_detail.py` no scratchpad), não manualmente. **Escopo cumprido, não-destrutivo**: nenhum envio real disparado, nenhuma campanha nova criada/concluída.

- [x] **Passo 1: Conexões** — página carrega sem erro (aba "Email SMTP" aberta por padrão no screenshot; não cliquei explicitamente na aba "WhatsApp" pra ver o card Meta em si — pequena lacuna, ver abaixo).

- [x] **Passo 2: WhatsApp Templates** — lista carrega com os 4 templates reais da org de teste (`teste_estudio_salvar`, `dzp_spike_named`, `dzp_spike_carrossel`, `dzp_spike_rico_img`), status/categoria/idioma visíveis.

- [ ] **Passo 3: Criar campanha (wizard)** — **NÃO feito nesta rodada** (não cliquei em "Nova campanha"). Cobertura indireta: o chunk `CampaignCreateModal` já foi confirmado publicado (mesmo bundle que gerou os outros chunks verificados), e a suíte automatizada (470/470 vitest) já cobre a lógica do wizard extensivamente.

- [x] **Passo 4: CampaignDetail com template real — CONFIRMAÇÃO MAIS FORTE DESTA TASK.** Abri "teste payment confirm 5 (apagar)" (a mesma campanha de teste do Bloco 6b-3, com template `dzp_spike_rico_img` vinculado). Preview real renderizou perfeitamente: header de imagem (gradiente) carregado, corpo de texto interpolado ("Ola Maria, este e um teste de template rico do DizPara." — não mais `{{1}}`/raw), rodapé, 4 botões colapsados em 3 + "Ver todas as opções", dentro do `PhoneFrame` com relógio/check de entrega — exatamente o design do Bloco 3/9. Nenhum banner de `pause_reason` (esperado, campanha está `Rascunho`, não `Pausada`). Card "Canal usado por destinatário" não apareceu (esperado, `message_variant` é `null` pra todos os 64 destinatários — campanha nunca foi disparada de verdade, 0 enviados).

- [ ] **Passo 5: Automações/Fluxos PLUS — parcial.** Página de Automações carregou sem erro (screenshot confirma UI normal), mas não abri a ação "Enviar WhatsApp" nem selecionei a instância Meta pra ver `MetaModeSelector`/`TemplateBindingsForm` ao vivo — coberto só indiretamente (grep no chunk `Automations-CTJk2ixM.js` confirmando as strings relacionadas + suíte automatizada). Fluxos PLUS não foi aberto nesta rodada.

- [x] **Passo 6: divergências registradas honestamente** — ver Passos 3 e 5 acima (não totalmente verificados ao vivo, só indiretamente via chunk+testes automatizados). Nenhum erro de console em nenhuma navegação feita.

---

### Task 4: Documentação final ✅ CONCLUÍDO 2026-09-26

- [x] **Passo 1: `~/.claude/plans/eventual-toasting-diffie.md`** — Bloco 10 e Fase 3 inteira marcados ✅ CONCLUÍDO.

- [x] **Passo 2: memória do projeto atualizada** (`project_whatsapp_fase3_status_2026_09_25.md` + `MEMORY.md`).

- [x] **Passo 3: `docs/ARQUITETURA.md` atualizado** — novo parágrafo sobre templates ricos/3 modos de mensagem/`dispatchMetaMessage` logo após o parágrafo de concorrência Evolution×Meta.

- [x] **Passo 4: confirmado, nenhuma mudança necessária** — `git diff --name-only aa87992..HEAD -- '.env.example' 'Dockerfile'` veio vazio.

- [x] **Passo 5: gaps conhecidos, registrados nesta task, como lista única de pendências pós-lançamento (para não se perderem espalhados pelos 11 blocos):**
  - Migration pendente: `create_campaign_schedule_occurrence` (migration 451) não copia `whatsapp_template_id`/`message_mode`/`template_bindings` pra ocorrências materializadas de recorrência (nível campanha E nível passo de sequência).
  - Inconsistência de UX entre Bloco 8b (`Automations.tsx`) e 8c (`FlowConfigPanel.tsx`): mídia escondida em modo template só no Fluxo PLUS.
  - KPI "Cliques em botão %" em `CampaignDetail.tsx` incorreto/escondido pra campanhas 100% Meta (`interactive_kind` nunca setado nesse branch).
  - Badge de `pause_reason` em `Campaigns.tsx` (lista) não cobre os 3 valores novos da Fase 3.
  - Preview completo por passo de sequência (card de telefone por step) não implementado, só etiqueta de modo.
  - `location`/`contact` no builder de interativa da Meta nunca testados ao vivo contra a Graph API real (só documentação oficial).
