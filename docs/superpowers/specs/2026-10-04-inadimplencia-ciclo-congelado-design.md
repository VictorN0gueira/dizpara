# Inadimplência: avisos por tentativa, bloqueio, ciclo congelado e liberação imediata

Data: 2026-10-04 · Origem: a 1ª renovação real (Josiane) falhou e o dono definiu como o fluxo de cobrança recusada deve funcionar.
Status: **aguardando aprovação do dono** (decisões 1 e 3 já aprovadas no chat; ver "Decisões").

## Regras do dono (verbatim resumido)

1. Cada falha de cobrança gera um e-mail personalizado (até 3).
2. Se seguir sem pagar, o 4º e-mail informa o **bloqueio** até o pagamento.
3. Pagou e o sistema identificou: **libera na hora**.
4. Comprou outro plano (upgrade ou downgrade): o novo plano vale **imediatamente**.
5. **Mesmo com carência, nada do ciclo novo é renovado**: tudo fica como está e só renova/zera depois do pagamento.

## O que existe hoje (fatos verificados)

- Falha: `past_due` + carência de 3 dias (`GRACE_PERIOD_DAYS`, `stripe-webhook`). Dentro da carência `check_subscription_active` devolve `ok`; fora dela `payment_overdue` (front redireciona para `/billing?overdue=true`; backend recusa). Aos 14 dias do fim da carência, `auto_suspend_overdue_orgs` (migration 253) suspende (`suspended_at`, tela sem acesso).
- E-mail: só o `payment_failed` da 1ª falha (dedup por fatura). Cron `grace-period-warnings` (032) manda "suspensa amanhã" 24 h antes. Não há e-mail no instante do bloqueio.
- Bug de renovação já corrigido hoje: o webhook lia `invoice.subscription`, inexistente na API `2025-12-15.clover` (`_shared/stripe-invoice.ts`).
- **Os contadores renovam por TEMPO, sem olhar pagamento**: `reserve_leads` / `reset_lead_cycle_if_due` zeram `leads_used` quando `leads_cycle_start + 30 dias <= now()` (469); `try_count_whatsapp_campaign_dispatch` e `peek_whatsapp_campaign_quota` fazem o mesmo com `whatsapp_campaign_cycle_start` (581). Na Josiane, ambos já venceram (04/10 17:45 e 16:29 UTC): qualquer uso na carência zeraria a cota de graça.
- `claim_automation_send_volume_slot`, `claim_flow_send_volume_slot`, `claim_pipeline_followup_volume_slot`: tetos mensais anti-abuso por janela de tempo (fora do escopo desta spec, ver Decisões).
- Um usuário **bloqueado não consegue comprar plano**: `change-plan` e `create-checkout-session` recusam `past_due`; a tela chama `changePlan` e recebe 400.
- Não existe "pagar agora"; a retentativa do Stripe é a única forma de cobrar de novo. A configuração de retentativas só existe no painel (Billing → Revenue recovery → Retries); a API não a expõe (verificado: `settings.billing` nulo, `/v1/billing/settings` 404).

## Design

### A. E-mails por tentativa (Fase A)
`invoice.payment_failed` (renovação, `billing_reason = subscription_cycle`) envia **um e-mail por tentativa**, com `attempt_count` do Stripe:

| Tentativa | Conteúdo |
|---|---|
| 1 | Não conseguimos cobrar; nova tentativa em `{next_payment_attempt}`; acesso garantido até `{fim da carência}`; seus contadores ficam como estão até o pagamento |
| 2 | Segunda tentativa não funcionou; próxima em `{data}`; acesso até `{fim}` |
| última (`next_payment_attempt` nulo) | Última tentativa falhou; **a conta será bloqueada em `{data e hora}`** |

- Não hardcodar "3": "última" = o Stripe não tem mais tentativa agendada. O número exibido é o `attempt_count` real.
- Dedup por `(invoice.id, attempt_count)`; não enviar o "não aprovado" quando o banco pede 3DS (já tratado).
- Template `payment_failed` ganha `attemptNumber`, `nextAttemptDate`, `isLastAttempt`, `graceEndDate`.

### B. Bloqueio (Fase A)
- **E-mail 4 `payment_blocked`**: cron novo envia UMA vez quando `status = 'past_due'` e `grace_period_end <= now()`; flag `blocked_email_sent_at`, zerada por trigger quando `grace_period_end` muda ou o status volta a `active` (mesmo padrão de `trg_reset_grace_warning`).
- **Aposentar o e-mail "suspensa amanhã"** (decisão 1): `unschedule` do job `grace-period-warnings` **por `jobid`** (nunca por nome, ver armadilha do pg_cron no CLAUDE.md); o e-mail "última tentativa" já carrega a data.
- O bloqueio em si não muda: `payment_overdue` ("só acessa Cobrança"); a suspensão total aos 14 dias continua (decisão 3).

### C. Ciclo congelado até o pagamento (Fase A)
- Função SQL `org_cycle_frozen(org_id)`: verdadeira quando a assinatura mais recente da org está `past_due`, `unpaid` ou `incomplete`.
- As funções com reset por tempo (`reserve_leads`, `reset_lead_cycle_if_due`, `try_count_whatsapp_campaign_dispatch`, `peek_whatsapp_campaign_quota`) **não resetam** enquanto `org_cycle_frozen`. Reescrever colando a definição VIVA (`pg_get_functiondef`), nunca a da migration (armadilha `CREATE OR REPLACE`).
- RPC `reset_org_cycle_after_payment(org_id)`, chamada pelo webhook **depois do pagamento identificado** (`invoice.payment_succeeded` e `checkout.session.completed` de assinatura): `leads_used = 0`, `leads_cycle_start = now()`, cota de campanhas WhatsApp zerada com `cycle_start = now()` e flags 80%/100% limpas. É o "zerar tudo" (hoje o webhook só zera as campanhas WhatsApp).
- Extras comprados (`extra_leads`, `extra_whatsapp_campaigns`, `extra_ai_qualifications`) não mudam.
- Os limites do plano não mudam durante a inadimplência. O `current_period_end` AVANÇA no Stripe assim que a fatura da renovação é criada (o `customer.subscription.updated` o grava), mesmo sem pagamento; por isso a tela de Cobrança não mostra "Renova em N dias" enquanto `past_due` (só "Pagamento pendente").
- A cópia diz só o que é verdade: os limites de **leads e de campanhas de WhatsApp** não são renovados. A cota semanal de IA e os tetos anti-abuso de automação/fluxos/follow-up têm janela própria e não congelam (decisão 4).

### D. Liberação imediata (Fase B)
- O webhook corrigido já devolve `active` e zera a carência; o trigger `trg_auto_unsuspend_on_payment_recovered` já tira a suspensão. Verificar no front que a tela atualiza sem recarregar.
- **Botão "Pagar agora"** na Cobrança para `past_due`: Edge Function nova `retry-invoice-payment` (auth, dono/admin da org) que faz `stripe.invoices.pay` na fatura aberta mais recente; devolve o motivo da recusa em português. Sem ele, quem troca o cartão espera a próxima tentativa agendada.

### E. Comprar outro plano durante a inadimplência (Fase B)
- Permitir `create-checkout-session` para `past_due` quando a carência venceu ou a org está bloqueada (hoje recusa). O Checkout coleta cartão novo e cobra na hora.
- Ao concluir, o webhook cancela a assinatura antiga que falhou (`invoice_now: false`, `prorate: false`), cria/atualiza a linha em `subscriptions` e chama `reset_org_cycle_after_payment`. Upgrade ou downgrade valem imediatamente.
- `subscriptions` tem `UNIQUE(org_id)` e `UNIQUE(stripe_customer_id)` (verificado ao vivo): o upsert por `org_id` troca a linha para a assinatura nova, então o `customer.subscription.deleted` da antiga não acha linha e não derruba a nova. Toda OUTRA assinatura viva do mesmo customer é duplicata e é tratada pelo que existe no Stripe (idempotente): em atraso/nunca paga é cancelada na hora (sem cobrar), já paga (`active`) encerra ao fim do período pago e gera um aviso `warning` no painel `/admin/sistema` (sem reembolso automático). O Checkout expira as sessões de assinatura abertas antes de criar uma nova.
- `SuspendedScreen` ganha link para a Cobrança.

### F. Retentativas do Stripe
- Dono configura no painel (30 s): Billing → Revenue recovery → Retries → **personalizado**, 2 retentativas de 1 dia cada; ação final "deixar a assinatura em atraso (past_due)" (não cancelar, não `unpaid`: `unpaid` bloqueia sem carência).
- O sistema funciona sem isso (bloqueio é por relógio, número da tentativa vem do Stripe), mas os avisos ficam mais certos com a configuração.
- Alternativa só por API, se o dono não quiser mexer no painel: `invoices.update(auto_advance: false)` na 1ª falha e tentativas nossas via cron + `invoices.pay`. Mais código, menos recuperação que as Smart Retries. Não recomendada.

### G. Acesso só com pagamento, imposto no servidor (regra "sem exceção" do dono)

Princípio: **nenhuma decisão de acesso confiável vem do cliente**. O redirecionamento de `AppLayout.tsx` (`isOverdue`) é só conveniência de tela.

Estado verificado em 2026-10-04 (banco ao vivo + auditoria de código):
- Sólido: usuário comum e anônimo **não** alteram `organizations`/`subscriptions` (teste como `authenticated`/`anon` em transação desfeita: 0 linhas; `anon` leva `permission denied`). As funções de cota (`reserve_leads`, `try_count_whatsapp_campaign_dispatch`, `claim_*_volume_slot`...) só o `service_role` executa. As RPCs que usuário alcança e escrevem em `organizations` são escopadas por `my_org_id()` e por papel.
- **Furo 1**: contadores renovam por tempo (seção C).
- **Furo 2**: das 47 tabelas com policy de escrita de usuário logado, **0** checam pagamento; nenhum trigger `enforce_*_limit` olha o status da assinatura. Um inadimplente chamando o PostgREST direto cria/edita campanhas, leads, fluxos, instâncias.
- **Furo 3** (Edge Functions de usuário sem guarda de assinatura): `create-org-member`, `invite-member` (e `accept-invite`), `knowledge-base-ingest`, `save-mcp-server`, `mcp-discover-tools`, `save-ai-credential`, `save-http-tool-credential`, `fetch-sheet`, `test-smtp`; e `submit-capture-form` cria o lead mesmo sem assinatura (de propósito, hoje).
- **Furo 4** (ação cobrável sem guarda, caminho interno): `run-scheduled-searches` chama `collect-leads` como interno e `collect-leads:828` só aplica a guarda quando a chamada não é interna: busca agendada roda no Google Places pago para org cancelada/inadimplente. `weekly-report` envia e-mail a TODAS as orgs, inclusive canceladas. Transcrição de áudio inbound (`whatsapp-webhook`, `meta-whatsapp-webhook`) usa a chave OpenAI da plataforma limitada só pela cota de IA, não pela assinatura.
- **Lacunas na regra** (`check_subscription_active`, migration 473): `past_due` dentro da carência = `ok` (mantido: é a carência que o dono definiu, com ciclo congelado); `active` nunca confere `current_period_end` (se o webhook falhar, o acesso fica liberado indefinidamente).
- Guarda `_shared/subscription-guard.ts`: fail-closed (503 em erro da RPC, só libera com `=== 'ok'`). Nenhuma função de usuário aceita `org_id` do corpo sem validar; `body.org_id` só com `INTERNAL_FUNCTION_TOKEN`.

Design (defesa em profundidade, a verdade é o banco):
1. **Portão no banco**: função `org_payment_ok()` (STABLE, deriva a org de `my_org_id()`, devolve `check_subscription_active(my_org_id()) = 'ok'`) e uma policy **RESTRICTIVE** de escrita (INSERT/UPDATE/DELETE) em toda tabela com `org_id` que tem policy de escrita de usuário, avaliada como `(SELECT public.org_payment_ok())` (initplan: 1 avaliação por comando, não por linha). `service_role` ignora RLS, então webhooks, crons e Edge Functions internas não são afetados. Exceções mínimas e justificadas (acesso a si mesmo/legal/cobrança): `profiles` (editar o próprio perfil, aceite de termos), `notifications` (marcar como lida), tabelas de cobrança/conta. Gerado por migration a partir de `pg_policies`, com lista de exceção explícita.
2. **Edge Functions**: `requireActiveSubscription` (o guard existente) em todas as funções do Furo 3 e 4; `collect-leads` passa a checar a org também na chamada interna; `weekly-report` filtra orgs sem assinatura em dia; transcrição de áudio só se a org está `ok`.
3. **Leitura**: o dono pediu "acesso a tudo, sem exceção". Mantidos abertos, por obrigação legal ou necessidade: login/cadastro/recuperação, tela e API de Cobrança, aceite de termos, **exportar e apagar os próprios dados (LGPD)** e leitura dos próprios dados. Escrita e toda ação cobrável ficam bloqueadas.
4. **Formulário público (`submit-capture-form`)**: passa a recusar quando a org não está em dia (hoje cria o lead e só bloqueia as automações).
5. **Reconciliação** (Fase C): detectar `active` com `current_period_end` vencido há mais de 72 h (webhook perdido) e re-sincronizar do Stripe; só então tratar como `payment_overdue`.

Verificação: matriz de estados (`active`, carência, `payment_overdue`, `suspended`, `canceled`, `trialing`, admin grant) × (INSERT/UPDATE/DELETE) × (`authenticated`/`anon`) com `SET LOCAL ROLE` em transação desfeita; `EXPLAIN` provando 1 avaliação por comando; conferir que `check_subscription_active` devolve `ok` para todas as orgs reais antes de ligar o portão (hoje: 3 orgs, 3 `ok`); testes de cada Edge Function de "negar com assinatura vencida".

**Status da seção G (2026-10-04): ENTREGUE e provado ao vivo (Fase A3).**
- Portão no banco: migration 592 (`org_payment_ok()` + 3 policies RESTRICTIVE em 41 tabelas; exceções `profiles`, `notifications`, `blog_posts`, `platform_campaign_templates`, `platform_error_log`). Matriz de estados × comandos × roles e tentativas reais pelo PostgREST (insert na própria org em dia, na org de outra pessoa, delete em massa, token lixo) passaram.
- Edge Functions com guarda nova: `knowledge-base-ingest`, `save-mcp-server`, `mcp-discover-tools`, `save-ai-credential`, `save-http-tool-credential`, `test-smtp`, `invite-member`, `create-org-member`, `fetch-sheet`, `collect-leads` (inclusive chamada interna), `accept-invite` (só a criação de conta; o preview segue livre), `submit-capture-form` (503 em vez de criar o lead), `weekly-report` (pula org fora de `ok`) e transcrição de áudio nos dois webhooks de WhatsApp. A API pública já tinha a guarda no gateway.
- Prova ao vivo (2 rodadas + prova dedicada do `collect-leads` por usuário e por chamada interna): assinatura de cortesia da org de teste virada pra `canceled` por ~1 min com restauração garantida; mesmas requisições com a org cancelada × em dia deram 403/503 × 400 em todas as funções e 403 (`payment_gate_insert`) × 201 no PostgREST; leitura segue 200. Não coberto ao vivo: `weekly-report` (dispararia e-mail real pra clientes pagantes — coberto por leitura de código e `deno check`) e a transcrição de áudio (precisa de webhook real com áudio).
- **2ª camada (migration 593, mesma noite, a partir de duas revisões independentes — security-reviewer e database-reviewer):** RPCs `SECURITY DEFINER` e `storage.objects` também ignoravam o portão da 592. A 593 injeta `assert_org_payment_ok()` (só para `role = authenticated`) na definição viva de 30 RPCs que escrevem dado/configuração da org, cria a policy RESTRICTIVE `payment_gate_storage_insert` (buckets `campaign-media`, `knowledge-base-files`, `whatsapp-template-media`) e revoga de `PUBLIC/anon/authenticated` três funções de sistema que estavam abertas (`_diag_recount_wrapper`, `enqueue_orphan_campaign_media`, `process_storage_deletion_queue`). Provada em dry-run com `SET LOCAL ROLE authenticated` (30/30 bloqueadas cancelada, 0 em dia, `service_role` passa) e ao vivo pela API real (8 RPCs + upload de PNG ao Storage: 403 cancelada × sucesso em dia; `pause_campaign` aberta de propósito). Regressão: e2e de produção 28 ok, 0 falhas. Lacunas conhecidas que NÃO foram fechadas: `UPDATE`/`DELETE` barrados pelo portão devolvem 0 linhas sem erro (a tela pode mostrar "salvo"); trial de admin expirado não é tratado como bloqueado pelo `OrgContext`; o inadimplente não alcança Configurações pela UI (exportar/apagar dados continua possível pelo endpoint público `data-subject-request`); `auto-resume-campaigns` reagenda campanha de org sem pagamento (o envio é barrado).
- **Fase A3c (mesma noite; plano em `docs/superpowers/plans/2026-10-04-inadimplencia-fase-a3c.md`): ENTREGUE e provada em produção.** Gate da tela soma o veredito do banco à regra local (`paymentGate.ts`); rota `/conta` (exportar/apagar os próprios dados, LGPD) isenta do gate de plano e da tela de suspensão; e-mail de bloqueio e faixa de Cobrança dizem que API e formulários públicos também param; guarda de pagamento no cron `run-whatsapp-groups-sync`. Duas revisões independentes (código e segurança) acharam e foram corrigidos: `delete-account` cancelava o Stripe da org para QUALQUER papel, `delete-account` sem rate limit de senha e laço de redirecionamento do membro sem `can_access_billing`. Prova: simulação no navegador em produção (7 cenários: em dia, atraso, carência vencida só no banco, trial de admin expirado, RPC do veredito falhando, conta suspensa — `/conta` sempre aberta, demais rotas bloqueadas), rate limit do `delete-account` ao vivo (5 × 400 e depois 429, só com senha errada) e e-mail novo enviado à org de teste. Decididos como NÃO fazer (com os números no CLAUDE.md): `auto-resume-campaigns` e congelar a cota de IA/volume. Em aberto, decisão do dono: exclusão por conta suspensa manualmente por abuso apaga a evidência em cascata.
- **Fase C (2026-10-05; plano `docs/superpowers/plans/2026-10-05-fase-c-snapshot-e-reconciliacao.md`): ENTREGUE e provada em produção.** (1) Migration 594: a exclusão de conta do dono único estava QUEBRADA desde 2026-10-01 (trigger de proteção de etapas de sistema barrava o cascade) — corrigida e provada. (2) Migration 595: resumo mínimo da org suspensa manualmente por abuso antes da exclusão (`org_deletion_snapshots`, leitura só por admin de plataforma, retenção de 5 anos sugerida + purga mensal, falha não bloqueia a exclusão). (3) Reconciliação com o Stripe (`reconcile-subscriptions` + migration 596, a cada 30 min): só no sentido seguro; banco bloqueado × Stripe ativo e assinatura inexistente só alertam; divergência que BLOQUEIA é corrigida reenviando ao webhook um evento sintético assinado. `check_subscription_active` não mudou (a seção G item 5 dizia "tratar `active` vencido como `payment_overdue`": decidido NÃO fazer, pois bloquearia pagante com o Stripe fora do ar). Limiar de 24 h (a spec dizia 72 h) porque o reenvio é idempotente. **Pós-revisão independente (migration 597 + `_shared/subscription-reconcile-run.ts`)**: depois do reenvio a linha é relida e só vira "corrigida" se convergiu (o webhook responde 200 mesmo sem efeito); falha com dedup de 24 h evita loop e e-mail repetido; pagas vencidas têm prioridade sobre as bloqueadas (que só entram em 1 de cada 12 execuções ou com `include_blocked`); orçamento de 50 s com pior caso por linha (30 s); rate limit 6/h falha fechada; reenvio de `updated` com Stripe `past_due` devolve a carência (período antigo + 3 dias); o resumo da org e o aviso ficam em blocos separados, a falha do resumo deixa linha de erro persistente e o aviso guarda só ids. **Decisões que continuam com o dono**: texto da Política de Privacidade (a seção de exclusão diz "imediata e definitiva", mas o resumo retém o e-mail do dono por até 5 anos na suspensão manual — exige nova `TERMS_VERSION`, re-aceite e revisão jurídica; a base legal provável é LGPD art. 7º VI/IX + 10) e o prazo de retenção. **2ª revisão independente (migration 598)**: a linha é relida logo antes do reenvio (reembolso/disputa no intervalo não são desfeitos), trava de falha por ação com kind `transient` de 2 h para 5xx/429, disjuntor de 3 erros seguidos e watchdog do cron (heartbeat em `cron_job_heartbeats` + alerta em 2 h sem sucesso). **Aberto**: e-mail de cancelamento em dobro quando o `deleted` real chega depois do sintético; linhas não acionáveis ocupando o teto de 50 da fila.
- Fora do escopo, de propósito: cota semanal de IA e `claim_*_volume_slot` não congelam; `export-user-data` segue aberto (LGPD); a reconciliação de `active` com `current_period_end` vencido (Fase C) e o link de Cobrança na `SuspendedScreen` continuam pendentes.

## Fases e prazo
- **Fase A1** (ciclo congelado + zerar só após o pagamento): **primeiro**, porque a Josiane tem 450/450 leads e o reset por tempo já está vencido.
- **Fase A2** (e-mails por tentativa, e-mail de bloqueio, aposentar o aviso de 24 h): **antes de 05/10 15:55 UTC**, quando a 2ª tentativa real da Josiane valida o e-mail 2.
- **Fase A3** (portão no banco + guardas das Edge Functions, seção G): em seguida, ainda hoje.
- **Fase B** ("Pagar agora", compra de plano em inadimplência, link na suspensão) e **Fase C** (reconciliação): depois.

## Verificação (sem Stripe de teste)
Testes unitários com payloads reais `clover`; dry-run `BEGIN/ROLLBACK` de toda migration com `has_function_privilege` nas 4 roles (`PUBLIC, anon, authenticated, service_role`) das funções novas; reprocessar eventos reais assinados pelo Kong interno (como em 2026-10-04); e as tentativas reais da Josiane.

## Ordem de deploy
`send-transactional-email` + `_shared` → migrations → `stripe-webhook`. Confirmar com `md5` (CRLF normalizado) cada arquivo `_shared` importado.

## Decisões
1. Aposentar "suspensa amanhã": **aprovado**.
2. Retentativas: o dono configura no painel (a API não permite) ou adota a alternativa por API.
3. Manter suspensão total aos 14 dias: **aprovado**.
4. **Em aberto:** os tetos mensais de volume de automação/fluxos/follow-up também congelam durante a inadimplência? Recomendação: não nesta rodada (são anti-abuso, janela de tempo própria); revisar depois.
