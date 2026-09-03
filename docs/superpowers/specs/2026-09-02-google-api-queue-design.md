# Fila/Trabalhador para Chamadas à API do Google (Places + Geocoding) — Fase 1

## Contexto

No mesmo dia (2026-09-02), uma busca real de leads ("Contabilidade" em "Vitória de Santo Antão") retornou 0 leads novos apesar de existirem leads reais disponíveis. Diagnóstico ao vivo (ver commit `4d56b45`): a Places API (New) do Google devolve, de forma intermitente (~5% das chamadas em rajada, medido repetindo a mesma chamada 20x sem pausa), um `403 PERMISSION_DENIED` genérico que não é bloqueio real — a mesma chamada, minutos depois, funciona normalmente. Confirmado que **não é** API antiga, **não é** billing, **não é** chave inválida, **não é** cota diária/por-minuto esgotada (uso real: 1,17% de 600/min, 0,14% de 50.000/dia — bem longe de qualquer teto visível no Console do Google Cloud).

Cada busca de usuário dispara até ~15-30 chamadas em sequência rápida ao Google (expansão automática de região + paginação), o que aumenta a chance de pegar essa janela de instabilidade. `collect-leads/index.ts` já recebeu hoje um retry com backoff (3 tentativas, 400ms/800ms) como mitigação imediata — funcionou na verificação ao vivo, mas é uma correção pontual, sem controle de ritmo global entre orgs.

**Pedido do usuário** (verbatim, mid-turn): o DizPara é um SaaS multi-tenant — várias orgs e usuários vão buscar leads (tela de Leads e Radar de Oportunidades) e disparar campanhas ao mesmo tempo. O sistema não pode travar, engasgar nem se perder sob essa carga concorrente, e a correção deve ser pensada como infraestrutura de verdade ("revolucionar"), não um remendo — mas **sem quebrar nada do que já funciona**.

Esta spec cobre **só a Fase 1** (decisão do usuário: sequenciar em fases): a fila/trabalhador que centraliza e ritma toda chamada à API do Google, mantendo o contrato externo de `collect-leads` idêntico ao de hoje. A Fase 2 (busca assíncrona com progresso ao vivo via Realtime na tela de Leads) será brainstormada separadamente depois que a Fase 1 estiver no ar e verificada.

**Escopo explícito**: só o pipeline de captura de leads (Leads + Radar). O pipeline de disparo de campanhas (WhatsApp/Evolution API) é um sub-projeto independente, já mapeado (ver achados da exploração de código desta mesma sessão), a ser brainstormado em seguida.

## Por que este design se encaixa no DizPara

Não é uma técnica nova para o projeto — é a mesma arquitetura de "captura atômica + auto-reagendamento" que `send-whatsapp`/`auto-resume-campaigns` e `flow-processor` já usam em produção para o disparo de WhatsApp, aplicada a um domínio diferente (chamadas ao Google) em vez de mensagens. Isso reduz o risco de uma abordagem nova e não testada: os dois blocos centrais (`FOR UPDATE SKIP LOCKED` para captura sem duplicar trabalho, e a cadeia de auto-reagendamento via HTTP para processar a fila em ritmo controlado) já existem, comprovados, em `claim_pending_flow_runs` (migration 391) e no padrão `scheduleNextBatch` de `send-whatsapp/index.ts`.

## Arquitetura

```
collect-leads / run-radar-scans (contrato HTTP externo INALTERADO)
        │
        │  enfileira (INSERT — nunca falha, mesmo se o Google estiver instável)
        ▼
google_api_request_queue  (tabela nova, Postgres)
        ▲
        │  captura atômica (claim_google_api_requests, SKIP LOCKED)
        │
process-google-api-queue  (Edge Function nova — o único lugar que fala com o Google)
        │
        │  ritmo controlado (intervalo mínimo fixo entre chamadas reais),
        │  timeout + retry centralizados
        ▼
Google Places API (New) / Geocoding API
        │
        │  grava resultado/erro de volta na linha da fila
        ▼
collect-leads lê o resultado (poll com timeout) e responde exatamente como hoje
```

`run-radar-scans` nunca fala com o Google diretamente — sempre chama `collect-leads` por HTTP (achado confirmado na exploração de código desta sessão). Corrigir dentro de `collect-leads` protege automaticamente os dois pontos de entrada (busca manual na tela de Leads e varredura automática do Radar) sem precisar mexer em `run-radar-scans`.

## Componentes

### 1. Tabela `google_api_request_queue` (migration nova)

| Coluna | Tipo | Observação |
|---|---|---|
| `id` | uuid pk | `gen_random_uuid()` |
| `request_type` | text | `check in ('search_text','geocode')` — ver nota sobre `photo` abaixo |
| `payload` | jsonb | dados da chamada (searchQuery/pageToken para search_text; location para geocode) |
| `status` | text | `check in ('pending','processing','done','failed')`, default `'pending'` |
| `priority` | smallint | default `0` — reservado para priorização por plano numa fase futura, sem precisar de migração nova quando chegar a hora |
| `attempts` | int | default `0` |
| `max_attempts` | int | default `3` |
| `result` | jsonb | preenchido pelo trabalhador quando `status='done'` |
| `error` | text | preenchido quando `status='failed'` |
| `org_id` | uuid | nullable (mantém rastreabilidade por org sem tornar obrigatório) |
| `created_at` | timestamptz | default `now()` |
| `claimed_at` | timestamptz | nullable |
| `completed_at` | timestamptz | nullable |

Índice em `(status, priority desc, created_at)` para a captura eficiente. RLS: só `service_role` acessa (mesmo padrão de `rate_limit_counters`/`radar_monitors`) — nenhuma org acessa a tabela diretamente.

**Retenção**: linhas `done`/`failed` mais velhas que 7 dias são apagadas por um job de limpeza (mesmo padrão de retenção já usado em `368_cleanup_old_data_per_org_retention.sql`), evitando crescimento ilimitado da tabela.

### 2. Função SQL `claim_google_api_requests(p_batch_size int)`

Cópia do padrão já comprovado em `claim_pending_flow_runs` (migration 391): `UPDATE ... SET status='processing', claimed_at=now() WHERE id IN (SELECT id FROM google_api_request_queue WHERE status='pending' ORDER BY priority DESC, created_at ASC LIMIT p_batch_size FOR UPDATE SKIP LOCKED) RETURNING *`. Garante que múltiplas execuções concorrentes do trabalhador nunca processem a mesma linha duas vezes.

### 3. Edge Function `process-google-api-queue` (nova)

- Captura um lote (ex: 10 linhas) via `claim_google_api_requests`.
- Processa **uma de cada vez**, respeitando um intervalo mínimo fixo entre chamadas reais ao Google (ex: 200ms) — **este é o mecanismo que resolve o problema real**: garante que o Google nunca veja duas chamadas nossas coladas uma na outra, não importa quantas orgs peçam ao mesmo tempo.
- Aplica timeout (10s, mesmo padrão já usado em outras chamadas do projeto) e retry (até `max_attempts`, com backoff) — lógica de resiliência centralizada aqui, não mais espalhada em cada função chamadora.
- Grava `result`/`error` e `status` de volta na linha.
- Ao terminar o lote, verifica se ainda há linhas `pending`: se sim, reagenda a si mesma via chamada HTTP após uma pausa curta (mesmo padrão de auto-encadeamento já usado em `send-whatsapp`); se não, encerra.
- Um heartbeat via `pg_cron` a cada 1 minuto invoca o trabalhador como rede de segurança, cobrindo o caso de um pedido ser enfileirado quando nenhuma cadeia estiver ativa no momento.

### 4. Mudanças em `collect-leads/index.ts`

- Novo helper `enqueueAndWait(requestType, payload, orgId)` (em `_shared/google-api-queue-client.ts`): insere a linha, espera (poll a cada 200ms) até `status` virar `done`/`failed`, com teto de espera generoso mas limitado (ex: 45s) — nunca trava pra sempre, respeitando "nunca travar".
- `textSearch()` e `geocodeLocation()` (ambos em `collect-leads/index.ts`) passam a enfileirar e esperar em vez de chamar `fetch` diretamente.
- **O retry manual adicionado hoje de manhã em `textSearch()` é removido** — o trabalhador passa a ser o dono único dessa lógica. Isso é uma substituição deliberada pela infraestrutura melhor, registrada aqui para não parecer uma regressão silenciosa.
- `run-radar-scans/index.ts`: **zero mudanças** — continua chamando `collect-leads` por HTTP exatamente como hoje.

**Nota sobre fotos (`resolvePhotoUrl` em `_shared/place-photo.ts`) — FORA do escopo da Fase 1**: diferente de busca e geocoding (JSON de ida e volta), resolver uma foto baixa bytes de imagem do Google e faz upload pro Supabase Storage — não cabe no formato genérico `payload/result jsonb` sem meter bytes binários numa coluna jsonb (caro, arriscado pra fotos maiores) ou reestruturar o worker pra também saber fazer upload de Storage. Além disso, foto já é resolvida sob demanda hoje (uma de cada vez, no momento em que o usuário aceita um lead — não em rajada durante a busca), então não é onde o 403 intermitente de hoje aconteceu. Mantido fora da fila por enquanto; pode entrar numa fase futura se rajadas de foto se mostrarem um problema real.

## Tratamento de erro

- Enfileirar nunca falha (é só um INSERT) — o sistema nunca fica sem conseguir nem tentar.
- Se uma linha esgota `max_attempts`, o trabalhador marca `status='failed'`; `collect-leads` trata isso exatamente como o caso "erro persistente" de hoje, alimentando a flag `google_api_degraded` já enviada ao frontend (sem duplicar trabalho com o que já foi entregue hoje).
- Se `collect-leads` estourar o próprio teto de espera (trabalhador anormalmente lento/parado), também marca como degradado em vez de travar a requisição HTTP do usuário indefinidamente.

## Testes

- Teste SQL de `claim_google_api_requests` sob concorrência (duas capturas simultâneas nunca pegam a mesma linha) — mesmo estilo de `test_10_3_claim.sql`.
- Testes Deno (unitários) da lógica pura de ritmo/retry do trabalhador, extraída como função testável — mesmo padrão de `warmup.test.ts`.
- Verificação de concorrência ao vivo: disparar várias buscas simultâneas de orgs diferentes (Playwright/curl, mesma técnica usada na verificação de hoje) e confirmar zero `google_api_degraded` sob essa carga.
- Regressão: os cenários de busca únicos de hoje (já verificados ao vivo) continuam funcionando de forma idêntica do ponto de vista do frontend — nenhuma mudança de contrato.

## Fora de escopo (fica para depois, por decisão do usuário)

- Fase 2: busca assíncrona com progresso ao vivo via Realtime na tela de Leads (`collect-leads` responde imediatamente com um job, frontend acompanha ao vivo) — muda o contrato externo e a UI, será brainstormada separadamente depois da Fase 1 estar no ar.
- Priorização por plano (Básico/Starter/Pro/Business) na ordem de captura da fila — coluna `priority` já existe no schema pra isso, mas a Fase 1 usa `0` pra todo mundo (FIFO puro).
- Pipeline de disparo de campanhas (WhatsApp) — sub-projeto independente, a ser brainstormado em seguida.
