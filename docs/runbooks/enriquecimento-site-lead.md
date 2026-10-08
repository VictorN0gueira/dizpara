# Enriquecimento de leads pelo site do próprio lead

> O worker `enrich-lead-website` lê a **home** do site de cada lead (e, só se faltar e-mail, até **2 páginas de contato**), obedece ao `robots.txt` e grava
> **e-mail + Instagram + Facebook + LinkedIn (empresa) + WhatsApp** divulgados publicamente. Banco: migration `605_lead_site_enrichment.sql`. Código:
> `supabase/functions/enrich-lead-website/` (cola) e `supabase/functions/_shared/site-enrich/` (lógica, toda testada). Interruptor: `BUSINESS_SITE_ENRICH`
> (ver [docs/ENV.md](../ENV.md)). **Nasce DESLIGADO.**

## Como funciona

1. **Entrada.** `collect-leads` (busca manual) chama `enqueue_lead_enrichment` com os leads novos quando o flag está ligado para a organização. Tudo em
   `service_role`: nenhum usuário chama nada daqui (o botão "Enriquecer agora" é a Fase 3, migration 606).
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

## Pré-condições para ligar PARA CLIENTES

Nada disto é opcional. Enquanto faltar qualquer item, use a lista `BUSINESS_SITE_ENRICH_ORGS` (só a organização do dono).

- [ ] Migration 605 aplicada em produção e Edge Functions (`enrich-lead-website`, `collect-leads` e os `_shared/site-enrich/*` + `_shared/api/url-guard.ts`) no servidor,
      comparados por `md5` (CRLF normalizado) — ver [deploy-backend-vps.md](deploy-backend-vps.md).
- [ ] **Texto legal aprovado por advogado humano** (Política seções 2/4; Termos seções 2/8) e `TERMS_VERSION` subida pelo procedimento de
      [aviso-mudanca-termos.md](aviso-mudanca-termos.md). O rascunho fica em `docs/compliance/` (não versionado).
- [ ] **Página pública `/bot` no ar** explicando o `DizParaBot`, o respeito ao `robots.txt` e um e-mail de contato/opt-out do dono do site. O User-Agent
      (`DizParaBot/1.0 (+https://dizpara.com/bot)`) aponta para ela; hoje o nginx devolveria o shell da SPA. **O componente está pronto e testado**
      (`src/features/legal/Bot.tsx`) mas a rota NÃO está registrada de propósito (texto sujeito ao OK do advogado): depois do OK, acrescente
      `const BotPage = lazy(() => import('@/features/legal/Bot'))` e `<Route path="/bot" element={<BotPage />} />` em `src/app/App.tsx` (junto de `/lgpd`),
      faça o deploy do frontend e confirme o chunk por uma string literal nova (`DizParaBot`), como manda o CLAUDE.md.
- [ ] Avaliação de legítimo interesse (LIA) deste tratamento em `docs/compliance/`. A **lista de domínios que pediram para não ser lidos** já existe (migration 606,
      seção abaixo).
- [ ] Firewall de egress do container de Edge Functions (DOCKER-USER) bloqueando 169.254/16 e RFC1918: o `classifyWebhookHost` valida o DNS, mas o `fetch`
      resolve de novo (limite de DNS rebinding documentado em `fetch-site.ts`; o corpo nunca volta ao usuário, só e-mail/URLs canônicas são gravados).

## Ligar / desligar (qualquer mudança de env exige RECRIAR o container)

`docker compose restart functions` **não relê** variável nova. Adicione `BUSINESS_SITE_ENRICH: ${BUSINESS_SITE_ENRICH:-}` e
`BUSINESS_SITE_ENRICH_ORGS: ${BUSINESS_SITE_ENRICH_ORGS:-}` ao `docker-compose.dizpara-secrets.yml`, grave os valores no `.env` do compose e rode
`up -d --no-deps functions`. Confirme com `docker exec dizpara_supabase-functions-1 printenv BUSINESS_SITE_ENRICH` (só o valor; não é segredo).

- **Prova só com a organização do dono:** `BUSINESS_SITE_ENRICH=on` e `BUSINESS_SITE_ENRICH_ORGS=<id da org do dono>`.
- **Desligar:** esvazie `BUSINESS_SITE_ENRICH` e recrie. As linhas pendentes ficam na fila (o cron chama o worker, que responde `enabled:false`); se for desligar de
  vez, encerre-as: `UPDATE lead_enrichment_queue SET status='skipped', completed_at=now(), result_reason='org_not_enabled' WHERE status='pending'` e devolva as
  vagas (`UPDATE lead_enrichment_usage_monthly SET count = greatest(count - <n>, 0) ...`) — ou simplesmente deixe: ao religar o worker as processa.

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

Sinais de problema: muitos `skipped` com `http_403`/`cdn_challenge` (o IP do VPS está sendo bloqueado), `retry`/`failed` com `timeout` (sites lentos) ou linhas
`processing` paradas há mais de 2 min (o `claim` as reaproveita; `attempts > max_attempts` vira `worker_timeout`).

## Armadilhas já pagas (resumo)

- **Contato de plataforma.** O Google Maps costuma devolver o "site" do negócio como uma página dentro de um marketplace (`ifood.com.br/...`). Só a origem é lida, então a
  "home" seria a da plataforma. Mitigações: lista de plataformas (`PLATFORM_SITES` em `enrich-run.ts`) e o descarte de contato repetido na organização
  (`_apply_lead_site_contacts`). Lista nova de plataforma → acrescente em `PLATFORM_SITES` (com teste).
- **Caixas que nunca são alvo:** privacidade/DPO/LGPD, jurídico, RH/vagas, ouvidoria (`JUNK_RE` em `extract.ts`) — e webmail só quando veio de um link `mailto:`.
- **`erase_lead_data`** trava o lead logo no início (senão um `settle` simultâneo deixaria o e-mail numa entrega de webhook reenviável por 30 dias). A fila não é
  apagada nesse caminho; o worker encerra a linha e a vaga volta.
- **Estorno não é gratuito** (ver "Cota"): qualquer motivo novo em `settle_lead_enrichment` precisa decidir se entra em `c_refund_reasons`.
- **Não regravar `plan_resource_limit` / `erase_lead_data` a partir de migration antiga:** cole a definição **viva** (`pg_get_functiondef`). A 605 colou as duas.
