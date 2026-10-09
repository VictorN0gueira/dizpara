# Enriquecimento de leads pelo site do próprio lead

> O worker `enrich-lead-website` lê a **home** do site de cada lead (e, só se a home não trouxer um e-mail utilizável, até **2 páginas de contato ou "sobre"**), obedece ao `robots.txt` e grava
> **e-mail + Instagram + Facebook + LinkedIn (empresa) + WhatsApp** divulgados publicamente. Banco: migration `605_lead_site_enrichment.sql`. Código:
> `supabase/functions/enrich-lead-website/` (cola) e `supabase/functions/_shared/site-enrich/` (lógica, toda testada). Interruptor: **no banco**
> (`site_enrich_config`, migration 607 — sem variável de ambiente, sem recriar contêiner). **Nasce DESLIGADO.**

## Como funciona

1. **Entrada.** Dois caminhos, nenhum outro: (a) `collect-leads` (toda captura que passa por ele, **exceto Radar**: busca manual, buscas agendadas e `POST /leads/search` da API pública) chama `enqueue_lead_enrichment` com os leads novos, SEM conferir `can_enrich_leads` (roda como `service_role`); (b) o botão
   "Enriquecer pelo site" (modal do lead e barra em lote de `/leads`) chama a RPC `request_lead_enrichment` (migration 607). As duas passam pela MESMA checagem
   `site_enrich_enabled_for(org)` dentro do enqueue; o gancho de captura só continua chamando enquanto a resposta não for `not_enabled`. **Não existe releitura
   automática**: a janela de 30 dias de `enqueue_lead_enrichment` só vale para chamadas sem `p_force` e hoje ninguém as faz; o botão passa `p_force=true` e a
   releitura exige no mínimo **24 h** desde a última leitura do lead.
2. **Fila** `lead_enrichment_queue` (não guarda o site; o `claim` lê `leads.website` na hora). Um lead tem no máximo uma linha ativa. A cota mensal
   (`lead_enrichment_monthly`: 400 / 900 / 2.600 / 30.000 leituras por mês para Básico / Starter / Pro / Business) é cobrada na entrada.
3. **Worker** (cron `dizpara-lead-enrichment-heartbeat`, 1 min, só se há trabalho devido): `claim` justo entre organizações → lê o site → `settle`.
   Cada invocação termina sozinha em ~40 s (o runtime mata aos 60 s); 5 sites em paralelo; prazo de 20 s por lead; ritmo global de 10 pedidos/s e 1 pedido/s
   por site (`check_rate_limit`).
4. **`settle_lead_enrichment`** aplica o resultado, fecha a fila, ajusta a cota e grava o log **na mesma transação**. Nunca sobrescreve dado existente; não grava
   contato que já está em outro lead da organização (contato de plataforma / mesma caixa duas vezes); não enriquece quem pediu para parar, está em pausa ou foi
   descartado.

## Cota: quando a vaga volta

Só quando **nenhum pedido chegou ao site de terceiro** (URL inválida, rede social, plataforma/marketplace, DNS que não resolve, host bloqueado) ou o motivo é nosso
(worker, pagamento, lead apagado, organização fora do lançamento). Se o site foi consultado (robots, 4xx, TLS, timeout...), a vaga fica gasta — senão
"enfileira → lê robots → pula → estorna" custaria zero e abriria sondagem ilimitada de sites alheios.

## Pré-condições para abrir PARA CLIENTES

Nada disto é opcional. Enquanto faltar qualquer item, o interruptor fica só com a organização do dono (`early_org_ids`, seção abaixo).

- [x] Migrations 605, 606, 607 e 608 aplicadas em produção, com os 3 testes SQL (`supabase/tests/lead_site_enrichment_test.sql`, `site_enrich_blocklist_test.sql`,
      `site_enrich_phase3_test.sql`) passando AO VIVO.
- [ ] Edge Functions (`enrich-lead-website`, `collect-leads`, `_shared/site-enrich/*`, `_shared/permissions.ts` — importado por 11 funções — e `_shared/api/url-guard.ts`)
      no servidor, comparadas por `md5` (CRLF normalizado) e com boot-health contra baseline — ver [deploy-backend-vps.md](deploy-backend-vps.md).
- [ ] **Texto legal aprovado por advogado humano** (Política seções 2/4/5/8/9; Termos seções 2/8; LGPD; Ajuda; `/bot`) e a versão `2026-10e-accept` publicada
      como `relevante` pelo procedimento de [aviso-mudanca-termos.md](aviso-mudanca-termos.md): e-mail de aviso **30 dias antes** de `TERMS_RELEASE.effectiveAt`
      (`2026-11-12`). O rascunho para o advogado fica em `docs/compliance/` (não versionado).
- [ ] **Página pública `/bot` no ar** (`src/features/legal/Bot.tsx`, rota registrada em `src/app/App.tsx`). O User-Agent (`DizParaBot/1.0 (+https://dizpara.com/bot)`)
      aponta para ela. Depois do deploy do frontend, confirme o chunk por uma string literal (`DizParaBot`) como manda o CLAUDE.md. O texto da página e o do
      código têm de dizer a mesma coisa (1 página/s, até 2 páginas de contato, leitura só na captura ou a pedido, 24 h entre leituras).
- [ ] Avaliação de legítimo interesse (LIA) deste tratamento em `docs/compliance/`. A **lista de domínios que pediram para não ser lidos** já existe (migration 606,
      seção abaixo).
- [x] **Firewall de egress do container de Edge Functions (DOCKER-USER) bloqueando 169.254/16 e RFC1918 — FEITO e persistente em 08/10/2026** (unidade `dizpara-egress.service`): o `classifyWebhookHost`
      valida o DNS, mas o `fetch` resolve de novo (limite de DNS rebinding documentado em `fetch-site.ts`; o corpo nunca volta ao usuário, só e-mail/URLs canônicas são gravados). Desenho, exceção do DNAT,
      instalação com auto-rollback e armadilhas: [filtro-egress-vps.md](filtro-egress-vps.md).

## Ligar / desligar (interruptor no banco: sem env, sem recriar contêiner)

`site_enrich_config` tem UMA linha: `enabled`, `effective_at` (vigência do texto legal) e `early_org_ids` (organizações que usam ANTES da vigência).
`site_enrich_enabled_for(org)` = `enabled AND (org ∈ early_org_ids OR now() >= effective_at)`. O gancho de captura, o worker, o botão e a RPC do usuário leem
essa mesma função; erro na consulta = falha fechada (o worker devolve 503 / a linha vira `retry`). Só `site_enrich_set_config` muda o estado (nem o
`service_role` escreve na tabela) e cada chamada deixa um evento em `site_enrich_config_events` (só o estado, sem dado pessoal).

```sql
-- prova só com a organização do dono, ANTES da vigência (vigência futura não precisa de p_open_now)
SELECT public.site_enrich_set_config(true, '2026-11-12T00:00:00-03:00', ARRAY['<id-da-org-do-dono>']::uuid[]);
-- abrir para TODOS na hora (vigência já passada): exige p_open_now => true, trava contra erro de data (o texto legal tem aviso de 30 dias)
SELECT public.site_enrich_set_config(true, now(), '{}', true);
-- desligar: SÓ desliga; vigência e antecipadas continuam gravadas
SELECT public.site_enrich_set_config(false);
SELECT * FROM public.site_enrich_config;
SELECT * FROM public.site_enrich_config_events ORDER BY id DESC LIMIT 10;
```

- **A vigência abre sozinha**: quando `now() >= effective_at` e `enabled = true`, todas as organizações passam a poder usar — nenhum deploy nem comando nesse dia. No dia, publique
  nada: a entrada do Changelog (v1.13.0, `src/features/legal/Changelog.tsx`) já está escrita e **fica oculta até a meia-noite de Brasília de 12/11/2026**
  (`changelogDates.isReleasePublished`), aparecendo sozinha. Se a vigência mudar, mude também a `date` dessa release (seção "Onde o recurso aparece").
- **Desligar vale na hora para novas entradas e em até ~1 min para a fila**: a captura e o botão param no mesmo instante (o enqueue responde `not_enabled`). O worker lê o
  interruptor geral no início de cada invocação e o por organização uma vez por invocação (≤ ~45 s), então linhas já reivindicadas terminam. Com o geral desligado ele nem
  reivindica (as linhas esperam e são processadas ao religar); organização fora do lançamento tem a linha encerrada `skipped/org_not_enabled`, vaga devolvida e lead NÃO marcado.
- **Religar** grava de novo o que for passado: informe a vigência e as antecipadas outra vez (`site_enrich_set_config(true, '<vigência>', ARRAY[...])`).
- As variáveis `BUSINESS_SITE_ENRICH` e `BUSINESS_SITE_ENRICH_ORGS` (Fase 1) foram **aposentadas**: nada mais as lê. Se ainda estiverem no `docker-compose.dizpara-secrets.yml`
  / `.env` do servidor, podem sair (vazias, não fazem nada).
- Se o envio do e-mail de aviso atrasar além de **13/10/2026**, o servidor recusa a vigência de 12/11 (menos de 30 dias): remarque `TERMS_RELEASE.effectiveAt` em
  `src/shared/lib/termsVersion.ts`, republique o frontend e acerte `effective_at` aqui antes de enviar.
- **A data do banco e a do frontend são INDEPENDENTES**: `site_enrich_config.effective_at` (quando a funcionalidade abre) e `TERMS_RELEASE.effectiveAt` (quando o modal passa a
  bloquear) precisam ser a mesma data; nada as sincroniza. Mudou uma, mude a outra na mesma tarefa.

### Estado e provas de 08/10/2026 (noite)

- Interruptor: `enabled = true`, `effective_at = 2026-11-12T00:00:00-03:00`, `early_org_ids = [org do dono]` (1 evento na trilha). Só a org do dono usa hoje; as demais continuam `enabled: false`
  (conferido com `get_my_site_enrich_status()` de um usuário de outra organização, em transação somente-leitura).
- Prova ponta a ponta, em produção, pelo caminho do usuário: lead de teste (site `dizpara.com`, o NOSSO site — nenhum site de terceiro lido) → `request_lead_enrichment` como
  `authenticated` (`enqueued: 1`; o mesmo pedido de novo, `enqueued: 0` sem cobrar) → o worker real, acionado pelo cron de 1 min, leu o site e gravou Instagram, LinkedIn e link de
  WhatsApp (`result = found`; sem e-mail público no site) → fila `done`. O lead e a linha de fila de teste foram apagados; **1 unidade da cota do mês da org do dono ficou gasta**
  (cota de teste, 30.000/mês no plano dela).
- Backend: `enrich-lead-website`, `collect-leads`, `_shared/site-enrich/worker-run.ts` e `_shared/permissions.ts` deployados (md5 conferido; as 73 funções sem 5xx, sem diferença
  contra o baseline). Frontend: chunks com `2026-10e-accept`, `Enriquecer pelo site` e `DizParaBot` conferidos no site público.
- Aviso de 30 dias: `dry_run` e `test_recipient` (1 e-mail `[TESTE]` ao dono) feitos e, **em 08/10/2026, o envio real foi feito por ordem expressa do dono**, só para quem está com
  "Novidades e promoções" marcado (`only_marketing_opt_in: true`): 2 elegíveis, 2 `sent`, repetir a chamada dá 0 elegíveis. As três variáveis da trava
  (`TERMS_NOTICE_TEXT_APPROVED`, `TERMS_NOTICE_VERSION`, `TERMS_NOTICE_EFFECTIVE_AT`) ficaram LIGADAS no servidor para esta versão e esta vigência — detalhes em
  [aviso-mudanca-termos.md](aviso-mudanca-termos.md).
- **Firewall de egress (08/10/2026, noite):** 18/18 probes de dentro do container de funções (11 destinos legítimos abrem, inclusive Evolution e `dizpara.com` pelo hairpin; metadata, `10.x`, `192.168.x`, CGNAT e `172.16/12`
  fora do Docker são recusados em ≤ 0,4 s), health das 73 funções sem nenhuma diferença contra o baseline, e **prova pelo caminho real do produto com o filtro ligado**: lead de teste com o site do próprio DizPara →
  `request_lead_enrichment` como `authenticated` → o worker real leu o site e gravou Instagram, LinkedIn e WhatsApp (`result = found`, 1 tentativa, ~10 s) → lead e linha de fila de teste apagados
  (mais **1 unidade da cota do mês da org do dono gasta**: 4 de 30.000). O 1º `apply` do dia reverteu sozinho porque dois probes do meu teste eram inválidos (o Docker já descarta o acesso direto a IP de container no `raw/PREROUTING`);
  o 2º passou e foi finalizado.
- **Superfícies do cliente deployadas (08/10/2026, noite):** backend — `_shared/plan-limits.ts` e `_shared/transactional-templates.ts` (md5 conferido; os 8 `index.ts` que os importam já eram idênticos; 73 funções sem diferença
  e sem 5xx contra o baseline; compra e troca de plano enviados como teste à org de teste e aceitos pelo SMTP). Frontend — build do Easypanel em ~2 min, imagem/container novos, strings literais nos chunks públicos
  (`Landing`, `Billing`, `Bot`, `MemberPermissionsPanel`, `Changelog`) e conferência em Chromium nas páginas públicas: `/changelog` NÃO mostra a v1.13.0 (a mais recente é a v1.12.0; datas sem recuar um dia), a Landing diz
  "a partir de 12/11/2026" no chip e no bullet do Starter, `/bot` com "até 3 tentativas no total". Duas revisões independentes (código e fato-check de texto) acharam e eu corrigi: permissão visível sem data, Landing que
  manteria a data depois de 12/11, textos do Changelog/Bot imprecisos, testes de paridade que liam só a migration 605 e não prendiam a data aos Termos.
- O pacote N8N (`integrations/n8n-nodes-dizpara`) foi **removido** por decisão do dono (continua no histórico do git, commit `34af92d5`); só a skill do Claude Code
  (`integrations/`) permanece. A API pública não mudou.

## Onde o recurso aparece para o cliente (e as datas espelhadas)

Cota por plano: **400 / 900 / 2.600 / 30.000** leituras/mês (Básico / Starter / Pro / Business) = 2× o teto mensal de captura (200 / 450 / 1.300 / 15.000). Vem do `CASE` de
`plan_resource_limit` (migration 605, `lead_enrichment_monthly`) e tem **dois espelhos manuais**: `SITE_ENRICH_LIMITS` (`src/shared/lib/siteEnrichment.ts`) e
`LEAD_ENRICHMENT_LIMITS` (`supabase/functions/_shared/plan-limits.ts`). Dois testes leem a migration e quebram se qualquer um divergir
(`src/shared/lib/siteEnrichmentPlans.test.ts`, `supabase/functions/_shared/plan-limits-enrichment.test.ts`). Mudou a cota de um plano: migration + os 2 espelhos + o texto da Ajuda
no mesmo commit (e a pergunta "isso vale para quem já é cliente?" — o limite aplicado é o do banco).

Onde o cliente enxerga isso (todas leem as constantes acima, nenhuma tem número próprio):

| Superfície | Arquivo | O que mostra |
|---|---|---|
| Landing: chip de recursos e bullet dos cards Básico/Starter/Pro | `src/features/landing/Landing.tsx` | "Contatos direto do site do lead" e "Enriquecimento de leads pelo site: N leituras/mês" |
| Tela de planos (cards + tabela comparativa) | `src/features/billing/Billing.tsx`, `PLAN_FEATURE_MATRIX` em `src/shared/lib/planFeatures.ts` | bullet por plano e linha "Enriquecimento de leads pelo site (leituras/mês…)" |
| Upgrade (modal) e downgrade (card de confirmação) | `diffPlanFeatures` (usa a matriz) e `siteEnrichDowngradeNote` | a linha da matriz muda sozinha; no downgrade que **reduz** a cota um aviso âmbar diz que o já usado no mês continua contando e que pedidos novos pausam até virar o mês |
| E-mails de compra e de troca de plano | `supabase/functions/_shared/transactional-templates.ts` (`purchaseTemplate`, `planChangeTemplate`) | linha com a cota do plano; na troca, a frase de upgrade/downgrade |
| Changelog | `src/features/legal/Changelog.tsx` | release v1.13.0 (oculta até o dia) |
| Ajuda, Termos, Política, LGPD, `/bot` | `src/features/legal/*` | texto legal (versão `2026-10e-accept`) |

**Antes da vigência** todas essas superfícies dizem "a partir de 12/11/2026" (nunca prometem um botão que o cliente não vê) — **exceto as telas LOGADAS de uma organização que já tem o recurso liberado** pelo interruptor do banco
(`get_my_site_enrich_status().enabled`; hoje só a do dono): cards e tabela da Billing, nota de downgrade e aviso de upgrade/downgrade tiram a data (`stripSiteEnrichDate`), porque para ela o botão já funciona.
A Landing (pública) e os e-mails seguem com a data para todos; **depois**, passam a falar no presente sem deploy
(o corte é por relógio: `isSiteEnrichOpen` / `siteEnrichOpensLabel`). A data existe em **TRÊS camadas independentes que precisam ser a mesma**, e nada as sincroniza além de testes de paridade:

1. `SITE_ENRICH_OPENS_AT` em `src/shared/lib/siteEnrichment.ts` (frontend);
2. `SITE_ENRICH_OPENS_AT` em `supabase/functions/_shared/plan-limits.ts` (e-mails; `plan-limits-enrichment.test.ts` compara com o frontend);
3. `site_enrich_config.effective_at` (banco, quem de fato libera o uso) — `site_enrich_set_config`.

E ainda `TERMS_RELEASE.effectiveAt` (`src/shared/lib/termsVersion.ts`, quando o modal passa a bloquear) e a `date` da release v1.13.0 do Changelog. **Mudou a vigência: 6 pontos, na mesma tarefa**
(as três camadas, `TERMS_RELEASE`, o Changelog e o texto "12/11/2026" da Ajuda, que vem de `TERMS_RELEASE`).

## Botão, permissão e limites (migration 607)

- RPCs do usuário (`authenticated`; `anon` e `PUBLIC` sem EXECUTE): `get_my_site_enrich_status()` (alimenta a tela: `enabled`, `can_enrich`, cota) e
  `request_lead_enrichment(p_lead_ids)`. A **organização vem sempre de `my_org_id()`**, nunca do cliente; pagamento em dia (`assert_org_payment_ok`) e permissão
  `can_enrich_leads` (padrão **true** para membro, como as demais de uso diário) são checados antes de qualquer outra coisa.
- Limites: 200 leads por pedido, **10 pedidos/min por usuário** e **30/min por organização** (`check_rate_limit`), releitura do mesmo LEAD só depois de **24 h**; a cota
  mensal continua valendo (e o botão NÃO fura opt-out, descarte, lead apagado, domínio bloqueado nem organização sem pagamento).
- **As 24 h são conferidas na FILA (migration 608), não só em `leads.site_enriched_at`**: essa coluna qualquer membro grava (a RLS de `leads` libera UPDATE em tudo), e zerá-la
  furava o intervalo. A fila só o servidor escreve (retenção de 7 dias). Linha encerrada por motivo que não diz nada sobre o site (`c_untouched_reasons` = a lista de reembolso
  do `settle`: `worker_error`, `payment_required`, `domain_blocked`…) não segura o lead. As 24 h são por LEAD, não por site: dois leads (ou duas organizações) com o mesmo
  site geram duas leituras.
- **O `claim` não devolve o site de quem parou depois de enfileirado** (608): descadastro de e-mail/WhatsApp, pausa e descarte viram `no_website` (vaga devolvida, lead não marcado).
  Antes isso só era conferido no enqueue e DEPOIS da leitura.
- **Permissão nova tem espelhos manuais**: `has_permission` (SQL), `api_profile_has_permission` (SQL, 565 — a 607 já a atualizou), `_shared/permissions.ts`,
  `OrgContext.hasPermission`, `PermissionKey` em `src/shared/types/database.ts` e `MemberPermissionsPanel`. Esquecer um deles não dá erro: a UI e o banco passam a discordar.
- A UI está em `src/features/leads/components/LeadSiteEnrichment.tsx` (modal) e `BulkSiteEnrichButton.tsx` (lote); a lógica pura (textos, lotes, parse das respostas,
  `safeSocialHref`) em `src/shared/lib/siteEnrichment.ts`. Os links de rede social só viram `<a href>` se forem **https do domínio exato** da rede (nunca `javascript:`,
  `data:`, credenciais ou domínio de fachada); o valor vem de site de terceiro.

## Decisões e limites conhecidos (revisões de 08/10/2026)

- **`can_enrich_leads` nasce `true` para membro** (como as demais permissões de uso diário) e a cota é da organização: um membro consegue gastar a cota do mês com
  alguns pedidos, e a captura automática deixa de enriquecer até o mês virar. `false` só impede o BOTÃO — o gancho de `collect-leads` não olha a permissão de quem captou.
  Decisão: manter o padrão e revogar por membro se preciso (Configurações → permissões). Custo se estiver errado: cota consumida por um membro.
- **Firewall de egress era pré-requisito para abrir a clientes e está no ar** (ver [filtro-egress-vps.md](filtro-egress-vps.md)): o `classifyWebhookHost` valida o DNS, mas o `fetch` resolve de novo; com o botão, qualquer
  membro cadastra um `website` arbitrário e o desfecho (`found`/`empty`/`skipped`) vira um oráculo de alcance em 80/443. O filtro recusa 169.254/16 e as redes privadas **sem** cortar a comunicação interna
  da stack nem o tráfego redirecionado pelo Docker para portas publicadas (Evolution e o próprio site voltam pelo IP público do servidor). Resta o limite documentado lá: o container ainda alcança as portas do próprio host
  que já são públicas (`INPUT`).
- **Business = 30.000 leituras/mês fixo** (não existe override por organização para `lead_enrichment_monthly` em `get_org_resource_limit`, que cai no `ELSE NULL`); a Ajuda lista "Business 30.000" e o README diz "fixo".
- **Erro do site para na hora (regra de 09/10/2026, dono):** qualquer erro ao ler o site (HTTP 4xx/5xx/429, timeout, sem resposta, DNS, TLS) encerra a leitura na PRIMEIRA tentativa (`failureOutcome` em `enrich-run.ts`:
  `skipped` + motivo), o lead é marcado e a tela avisa "Não foi possível ler o site do lead… Paramos por aqui, sem insistir". Antes, 5xx/429/timeout/rede viravam `retry` (3 tentativas, 60 s e 120 s de espera, ~6 min).
  **A vaga conta** (o site foi contactado; nenhum desses motivos entra em `c_refund_reasons`) e vale a pausa de 24 h por lead. O que ainda repete (`retry`, até `max_attempts = 3`) é falha NOSSA (`worker_error`:
  banco/interruptor/pagamento fora do ar), que não toca o site e devolve a vaga. A `/bot` diz "o robô não insiste".
- **A página pré-renderizada de `/`, `/ajuda` e `/changelog` é gerada no BUILD** (`scripts/generate-seo.mjs`): o HTML estático (o que um crawler sem JavaScript vê) fica com a data do dia do build — "a partir de 12/11/2026" na Landing e sem a v1.13.0 no
  Changelog. Quem abre o site no navegador vê o certo na hora (o relógio é lido no cliente, sem hidratação). **Dispare um build do frontend no dia da vigência (ou logo depois)** para o HTML estático acompanhar; não é bloqueante.
- Um 4xx (403, desafio de CDN) ao buscar o `robots.txt` vale como "tudo permitido" (padrão RFC 9309; `enrich-run.ts`): só um `Disallow` lido de fato bloqueia. Um site que mostra `Disallow` só para humanos e devolve 403 ao robô seria lido se a home abrir.

## Pedido do dono de um site para NÃO ser lido (migration 606)

O pedido chega por e-mail (`contato@vnone.com.br`) ou pelo fluxo de titulares (`/meus-dados`). Registre o domínio — vale para o domínio e todos os subdomínios, em
todas as organizações, e não gasta cota de ninguém (o lead nem entra na fila; linha já enfileirada é encerrada como `no_website` e a vaga volta):

```sql
SELECT public.site_enrich_block_domain('https://www.exemplo.com.br/qualquer/coisa');   -- normaliza sozinho; motivo padrão 'owner_request'
-- devolve {"ok":true,"domain":"exemplo.com.br","added":true,"matching_leads":N,"matching_hosts":M}
SELECT * FROM public.site_enrich_blocked_domains ORDER BY created_at DESC;              -- lista (só domínio, motivo e data)
SELECT * FROM public.site_enrich_blocklist_events ORDER BY id DESC;                     -- trilha: quem foi bloqueado/desbloqueado e quando
SELECT public.site_enrich_unblock_domain('exemplo.com.br');                             -- desfaz (e deixa evento na trilha)
```

- Rode como `supabase_admin`/`service_role` (nenhuma role de usuário executa estas funções).
- Recusa sufixo público (`com.br`, `blog.br`, `sp.gov.br`, `co.uk`, `wixsite.com`, `blogspot.com`…), domínio inválido e motivo fora de `owner_request|legal|other`. **Rede de segurança:**
  um domínio que case com **mais de 20 hosts distintos** nos leads devolve `{"error":"too_many_hosts"}` e NÃO é gravado — confira se não é um sufixo público e, se for mesmo
  um cliente grande, repita com `site_enrich_block_domain('dominio.com.br', 'owner_request', true)`.
- Domínio em Unicode: use a forma `xn--` (o SQL não entende `café.com.br`; o **worker** sim — ver "Três barreiras").
- `matching_leads` é quantos leads (de todas as organizações) têm esse domínio no campo "site": se o titular **também** pediu apagamento dos dados lidos do site dele,
  trate pelo fluxo de titulares (`erase_lead_data` por lead). Bloquear **não apaga** o que já foi gravado.
- Não guarde nome nem contato do solicitante nas tabelas (só domínio, motivo e data); o e-mail do pedido fica na caixa de contato.
- A trilha de eventos é **append-only** (nem o `service_role` atualiza ou apaga; só o superusuário do banco).

**Três barreiras** (a 3ª é a que vale): (1) `enqueue_lead_enrichment` não enfileira o lead cujo site está na lista; (2) `claim_lead_enrichment_requests` devolve `website` NULL para linha
já enfileirada (o worker a encerra `no_website`, vaga devolvida); (3) o **worker consulta `_site_enrich_blocked` com o `origin` que de fato vai buscar** (já normalizado pelo `new URL`:
minúsculas, punycode, sem caminho/credenciais) antes de qualquer pedido — motivo `domain_blocked`, vaga devolvida, lead **não** marcado como tentado. As duas primeiras usam o texto cru de
`leads.website`, que o normalizador SQL pode não entender (IDN em Unicode, `%`-host); a terceira nunca depende disso. Se a consulta falhar, o worker **não lê o site** (`retry/worker_error`).

## Inspecionar (somente leitura; nada disto lê o conteúdo de nenhum site)

```sql
-- fila agora
SELECT status, count(*) FROM lead_enrichment_queue GROUP BY 1;
-- últimas 24 h: desfecho e motivo
SELECT outcome, coalesce(reason,'-') AS reason, count(*) FROM lead_enrichment_usage_log WHERE created_at > now() - interval '24 hours' GROUP BY 1,2 ORDER BY 3 DESC;
-- eficácia: quantos acharam e-mail / redes
SELECT count(*) AS leituras, count(*) FILTER (WHERE email_found) AS com_email, sum(socials_found) AS redes FROM lead_enrichment_usage_log WHERE outcome='done' AND created_at > now() - interval '7 days';
-- uso da cota do mês (Brasília)
SELECT org_id, count FROM lead_enrichment_usage_monthly WHERE month_start = (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo'))::date ORDER BY count DESC;
```

Sinais de problema: muitos `skipped` com `http_403`/`cdn_challenge` (o IP do VPS está sendo bloqueado), muitos `skipped` com `timeout`/`network`/`http_5xx` ao mesmo tempo em sites que abrem no navegador
(o problema pode ser NOSSO: rede/egress do VPS, já que o worker não repete mais), ou linhas `processing` paradas há mais de 2 min (o `claim` as reaproveita; `attempts > max_attempts` vira `worker_timeout`).

## "O botão Lendo o site… não volta" (diagnóstico de 09/10/2026)

Antes de achar que o worker morreu, leia a fila e o cron (só leitura). O caso real: o site do lead estava **fora do ar**, não o worker.

1. **Worker vivo?** `SELECT status, start_time FROM cron.job_run_details d JOIN cron.job j USING (jobid) WHERE j.jobname = 'dizpara-lead-enrichment-heartbeat' ORDER BY start_time DESC LIMIT 5;`
   (todo minuto, `succeeded`) e a resposta do `pg_net` (`net._http_response`: `{"claimed":1,"settled":1,...}` quando pegou uma linha).
2. **A linha do lead:** com a regra de 09/10/2026 ela fecha na primeira tentativa: `status = 'skipped'` e `result_reason = 'http_5xx'` / `'http_4xx'` / `'timeout'` / `'network'`, e o lead ganha
   `site_enriched_result = 'skipped'`. Uma linha `pending` com `attempts` 1/3 ou 2/3 agora só existe para falha NOSSA (`worker_error`).
3. **Prove com o próprio site**, do mesmo IP do worker: `curl -sS -o /dev/null -w '%{http_code}' -A 'DizParaBot/1.0 (+https://dizpara.com/bot)' https://<site>/` e o mesmo com um
   User-Agent de navegador. `503` com corpo `DEPLOYMENT_PAUSED` nos dois (e na sua máquina) = hospedagem do cliente pausada; nada a consertar do nosso lado.
4. **Tempo até o desfecho:** uma tentativa, no próximo ciclo do cron (o cron roda a cada minuto) + a execução do worker (até ~40 s). Histórico: com 3 tentativas, um site pausado levou 6 min
   (clique 09:46, lead marcado 09:52). A vaga **não** volta (o site foi contactado; nenhum motivo de erro do site está em `c_refund_reasons`).
5. A tela espera `SITE_ENRICH_WAIT_MAX_MS` (3 min, `src/shared/lib/siteEnrichment.ts`) = ciclo do cron + execução + folga. **Se o servidor voltar a repetir, some a espera aqui junto**: com a espera menor
   que o desfecho a tela desistia antes e o resultado real nunca aparecia.

## Armadilhas já pagas (resumo)

- **Contato de plataforma.** O Google Maps costuma devolver o "site" do negócio como uma página dentro de um marketplace (`ifood.com.br/...`). Só a origem é lida, então a
  "home" seria a da plataforma. Mitigações: lista de plataformas (`PLATFORM_SITES` em `enrich-run.ts`) e o descarte de contato repetido na organização
  (`_apply_lead_site_contacts`). Lista nova de plataforma → acrescente em `PLATFORM_SITES` (com teste).
- **Caixas que nunca são alvo:** privacidade/DPO/LGPD, jurídico, RH/vagas, ouvidoria (`JUNK_RE` em `extract.ts`) — e webmail só quando veio de um link `mailto:`.
- **`erase_lead_data`** trava o lead logo no início (senão um `settle` simultâneo deixaria o e-mail numa entrega de webhook reenviável por 30 dias). A fila não é
  apagada nesse caminho; o worker encerra a linha e a vaga volta.
- **Estorno não é gratuito** (ver "Cota"): qualquer motivo novo em `settle_lead_enrichment` precisa decidir se entra em `c_refund_reasons`.
- **Não regravar `plan_resource_limit` / `erase_lead_data` a partir de migration antiga:** cole a definição **viva** (`pg_get_functiondef`). A 605 colou as duas.
