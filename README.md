# DizPara — SaaS de Prospecção e Disparo de Leads

> Capture leads via Google Maps e dispare campanhas de e-mail e WhatsApp (Evolution API e **API oficial da Meta**) com controle anti-ban, agendamento, automações, IA e analytics — multi-tenant, self-hosted.

[![Licença: proprietária](https://img.shields.io/badge/licen%C3%A7a-propriet%C3%A1ria-lightgrey)](LICENSE)
[![React 18](https://img.shields.io/badge/React-18.3-61dafb?logo=react&logoColor=white)](package.json)
[![TypeScript 5.7](https://img.shields.io/badge/TypeScript-5.7-3178c6?logo=typescript&logoColor=white)](package.json)
[![Vite 6](https://img.shields.io/badge/Vite-6-646cff?logo=vite&logoColor=white)](package.json)
[![Supabase self-hosted](https://img.shields.io/badge/Supabase-self--hosted-3ecf8e?logo=supabase&logoColor=white)](docs/ARQUITETURA.md)
[![Node 22](https://img.shields.io/badge/Node-22-339933?logo=nodedotjs&logoColor=white)](Dockerfile)

**Produção:** https://dizpara.com · **API pública:** [documentação](docs/api/README.md) (base `https://api.dizpara.com/v1`) · **Servidor MCP:** [documentação](docs/mcp/README.md) (`https://mcp.dizpara.com`, em acesso antecipado) · **Changelog:** [CHANGELOG.md](CHANGELOG.md)

---

## Sumário

- [Visão geral](#visão-geral)
- [Funcionalidades](#funcionalidades)
- [WhatsApp: dois canais](#whatsapp-dois-canais)
- [API pública](#api-pública)
- [Servidor MCP](#servidor-mcp)
- [Planos e preços](#planos-e-preços)
- [Stack](#stack)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Rodando localmente](#rodando-localmente)
- [Scripts](#scripts)
- [Documentação completa](#documentação-completa)
- [Deploy](#deploy)
- [Segurança](#segurança)
- [Contribuindo](#contribuindo)
- [Licença](#licença)

---

## Visão geral

O DizPara é um SaaS B2B de prospecção. O usuário captura leads via Google Maps (Places API), organiza em grupos e Smart Lists, trabalha o funil num Kanban e dispara campanhas por e-mail (SMTP) ou WhatsApp, com automações e IA ajudando a qualificar e a dar seguimento.

- **Multi-tenant de verdade:** o isolamento entre organizações é feito no banco, via Row Level Security (RLS) — cada tabela sensível é filtrada por `my_org_id()`/`my_org_role()`. Os limites de plano são aplicados no backend, nunca só na interface: triggers de banco (`enforce_*_limit`) para limites de quantidade e RPCs atômicas para cotas de consumo (leads, campanhas WhatsApp, créditos de IA).
- **Self-hosted:** o backend é um **Supabase self-hosted** (não é o Supabase Cloud), rodando em Docker/Easypanel num VPS único atrás do Cloudflare. Detalhes em [docs/ARQUITETURA.md](docs/ARQUITETURA.md).
- **Em produção, em fase de pré-lançamento público.**

---

## Funcionalidades

**Captura e organização de leads**
- Busca de leads no Google Maps (Places API New), com dedup automática por `place_id` e cache semântico das buscas
- Importação por CSV e Google Sheets, enriquecimento por CNPJ, score e sinais de qualidade por lead
- **Enriquecimento pelo site do lead** *(abre para os clientes em **12/11/2026**, a vigência do texto legal `2026-10e-accept`; até lá só a organização do dono usa, e o interruptor vive no banco, `site_enrich_config`)*: um worker lê a home e, se ela não trouxer um e-mail utilizável, até 2 páginas de contato ou "sobre" do site do próprio lead (obedecendo ao `robots.txt`, no ritmo de cortesia por site) e grava e-mail, Instagram, Facebook, LinkedIn da empresa e WhatsApp divulgados publicamente. Dispara na captura pela busca (manual, agendada ou pela API; exceto Radar) ou pelo botão "Enriquecer pelo site" (permissão `can_enrich_leads`). **Cota mensal por plano: 400 / 900 / 2.600 / 30.000 leituras** (Básico / Starter / Pro / Business); a vaga volta se o site nem chegou a ser acessado. Se o site responder com erro (404, 503, sem resposta), a leitura para na primeira tentativa, a tela avisa o usuário e a vaga conta. Nunca sobrescreve dado existente e respeita quem pediu para parar. O robô se identifica como `DizParaBot` e a página pública `/bot` explica como o dono de um site pede para não ser lido. Ver [docs/runbooks/enriquecimento-site-lead.md](docs/runbooks/enriquecimento-site-lead.md)
- Grupos, Smart Lists (segmentos dinâmicos: os filtros são reavaliados a cada ocorrência de uma campanha recorrente; em campanha avulsa ou agendada o público é resolvido na criação e fica congelado) e tags
- **Radar de oportunidades:** monitores que varrem o Maps periodicamente e levam os negócios novos do seu nicho para uma Caixa de Oportunidades, onde você aceita ou recusa (com aceite automático opcional por critérios como sem site, com telefone ou nota mínima). Os achados já consomem a cota mensal de leads
- Formulários de captura com página pública hospedada e métricas de conversão

**Campanhas**
- E-mail (SMTP da própria organização) e WhatsApp, avulsas, agendadas, **recorrentes** (diária/semanal/mensal) e sequências multicanal
- Controle anti-ban: velocidade de envio, horário de funcionamento, limite diário e distribuição entre vários chips; aquecimento de número nas conexões Evolution (na API oficial da Meta não há aquecimento: o teto diário vem do nível de mensagens da própria Meta)
- Mensagens interativas (botões, listas, carrossel, enquete e outros), disparo para grupos de WhatsApp, gerador de mensagem por IA e modelos por segmento
- Resumo pós-campanha e linha do tempo de envios

**Pipeline e automação**
- Pipeline Kanban com estágios configuráveis
- Automações por gatilho (novo lead, mudança de status, agendado, formulário enviado, tag adicionada, mensagem recebida), com ações como enviar WhatsApp ou e-mail, aplicar tag, mudar status, anotar, chamar webhook, adicionar a grupo, ajustar score e qualificar por IA (plano Pro, só no gatilho "mensagem recebida")
- **Fluxos PLUS:** editor visual de fluxos com nós de condição, ação, atraso, IA (AI Agent), HTTP, MCP e base de conhecimento
- **Follow-up automático por estágio** do pipeline (e-mail ou WhatsApp, imediato ou por inatividade, com recorrência configurável)

**Inteligência artificial**
- Qualificação de leads a partir das respostas do WhatsApp, com modo opcional em que a IA organiza o funil sozinha por ferramentas (move estágio, aplica tag, anota, corrige dados) seguindo regras por estágio
- Geração de mensagem, transcrição de áudio e qualificação usam a IA da plataforma e consomem os créditos de IA semanais do plano (com pacotes avulsos). O AI Agent dos Fluxos PLUS e a base de conhecimento usam credenciais de IA da própria organização, guardadas no Vault
- **Servidor MCP:** assistentes de IA (Claude Code, Cursor, Claude.ai, ChatGPT, n8n) operam a conta pelo mesmo motor da API, por ferramentas, com a mesma cota e o mesmo limite de plano (em acesso antecipado, ver [Servidor MCP](#servidor-mcp))

**Equipe, administração e conformidade**
- Equipe com papéis e permissões granulares, um dono por organização
- Painel de superadmin (organizações, financeiro/MRR, auditoria, saúde do sistema) e CMS do blog
- LGPD: portal do titular, descadastro, exportação e anonimização de dados
- Cobrança via Stripe: planos, cobrança anual, pacotes avulsos e limites de uso por plano

---

## WhatsApp: dois canais

Cada organização pode conectar números dos dois tipos, **ao mesmo tempo**. A cota de campanhas WhatsApp é compartilhada entre eles.

| | **Evolution API** (não oficial) | **API oficial da Meta** (WhatsApp Cloud API) |
|---|---|---|
| Conexão | Instância própria do usuário (QR code) | **Embedded Signup** da Meta, com suporte a coexistência com o app do celular |
| Histórico | — | Sincronização do histórico de conversas ao conectar por coexistência |
| Mensagens | Texto, mídia e interativas livres | Templates com header de mídia, rodapé, até 10 botões (resposta rápida, link, telefone, copiar cupom) e carrossel, mais texto, mídia e interativas livres dentro da janela de 24h |
| Estúdio de templates | — | Criação, envio para aprovação, edição e sincronização com a Meta, direto no DizPara |
| Modos de envio | — | `template`, `free` (grátis, dentro da janela de 24h) e `combined` (livre dentro da janela, template fora dela) |
| Contato sem telefone visível (BSUID) | — | Contatos que adotaram *username* e ocultaram o telefone são reconhecidos pelo BSUID da Meta: a conversa continua ligada ao lead e o envio sai pelo BSUID quando não há telefone. O telefone válido sempre tem prioridade. Controlado por `BSUID_SUPPORT` e `BSUID_CAPTURE_STATUSES` (ver [docs/ENV.md](docs/ENV.md)) |
| Status | Em produção | **Em produção desde 2026-09-23**; templates ricos e modos de envio desde 2026-09-26 |

O canal oficial segue o modelo de cobrança por mensagem da Meta: categoria `MARKETING` é sempre paga, e texto livre dentro da janela de atendimento de 24h não gera cobrança. Um único módulo (`_shared/whatsapp/meta-dispatch.ts`) concentra essa decisão para campanhas, automações e Fluxos PLUS. Detalhes de arquitetura em [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

---

## API pública

API REST para integrar o DizPara a Postman, N8N, Make, Zapier ou scripts próprios: ler e criar leads, buscar no Google Maps, criar e disparar campanhas, gerir formulários, grupos e tags, consultar o funil e mover leads de etapa, e receber **webhooks**.

- **Base URL:** `https://api.dizpara.com/v1` · JSON (UTF-8). A base não é uma página: abri-la no navegador não mostra nada. Teste com o `curl` abaixo, que envia o token
- **Autenticação:** token Bearer por usuário (`dzp_live_…`), criado em **API e Integrações → Tokens** e mostrado uma única vez. No banco ficam só o prefixo e o hash SHA-256
- **Disponível em todos os planos.** A diferença está nos limites, cotas e no número de tokens
- **Princípio de projeto:** toda ação pela API consome a **mesma cota e passa pelo mesmo limite** da tela equivalente. Não existe atalho que contorne o plano
- **Contrato:** OpenAPI 3.1 em [docs/api/openapi.json](docs/api/openapi.json). No app, a referência interativa fica em **API e Integrações → Referência**

```bash
curl https://api.dizpara.com/v1/me \
  -H "Authorization: Bearer dzp_live_SEU_TOKEN"
```

**Escopos** (menor privilégio, reavaliados a cada requisição contra as permissões atuais do dono do token): `leads:read` · `leads:write` · `leads:delete` · `leads:capture` · `campaigns:read` · `campaigns:write` · `campaigns:send` · `forms:read` · `forms:write` · `forms:submit` · `pipeline:read` · `pipeline:write` · `automations:read` · `automations:write` · `groups:read` · `groups:write` · `smartlists:read` · `smartlists:write` · `tags:read` · `tags:write` · `whatsapp:read` · `email:read` · `templates:read` · `org:read` · `analytics:read` · `webhooks:manage`.

**Recursos:** leads (CRUD, notas, score, tags, etapa), busca no Google Maps, campanhas (listar, criar, disparar, pausar, retomar, reiniciar), formulários e respostas, funil, automações clássicas (CRUD), grupos, Smart Lists (CRUD), tags, conexões WhatsApp e templates, conexões de e-mail, métricas agregadas (`/analytics/summary`), webhooks.

**Limites de uso** (janela de 1 minuto, por token e com teto agregado por organização):

| Classe de rota | Básico | Starter | Pro | Business |
|---|---|---|---|---|
| Leitura (`GET`) | 30/min | 60/min | 300/min | 1000/min |
| Escrita (`POST/PUT/PATCH/DELETE`) | 15/min | 30/min | 120/min | 400/min |
| Envio/custo (disparar campanha, buscar leads) | 5/min | 10/min | 30/min | 100/min |
| Teto da organização | 60/min | 120/min | 600/min | 2000/min |
| Tokens ativos | 1 | 2 | 5 | 20 |
| Endpoints de webhook | 1 | 3 | 10 | 25 |

Respostas seguem o envelope `{ "data", "error", "meta": { "request_id" } }`. As listagens de volume (leads, campanhas, destinatários, formulários, respostas, grupos, membros, Smart Lists, templates WhatsApp e entregas de webhook) usam paginação por cursor (`limit` de 1 a 200, `meta.has_more` e `meta.next_cursor`); listas pequenas (tags, etapas e resumo do funil, conexões WhatsApp e endpoints de webhook) voltam inteiras, sem cursor. O header `Idempotency-Key` é obrigatório em `POST /leads/search`, `POST /campaigns/:id/dispatch` e em `POST /campaigns` quando usa `dispatch: true`, e opcional nas demais criações.

**Webhooks de saída:** `lead.created`, `lead.updated`, `lead.status_changed`, `message.received` (Evolution e Meta), `campaign.completed` e `form.submitted`. Entregues por HTTPS, assinados com HMAC-SHA256 (`X-DizPara-Signature`), com reenvio automático e backoff.

> Atenção: as rotas que devolvem leads em massa exigem a permissão "Exportar leads" do dono do token, além do escopo `leads:read`. As regras completas estão no guia.

Guia completo (autenticação por ferramenta, cotas, idempotência, códigos de erro, todas as rotas): **[docs/api/README.md](docs/api/README.md)** · Webhooks: [docs/api/webhooks.md](docs/api/webhooks.md) · Publicação no Cloudflare: [docs/api/cloudflare-setup.md](docs/api/cloudflare-setup.md).

---

## Servidor MCP

Além da API REST, o DizPara expõe um [servidor MCP](https://modelcontextprotocol.io) (Model Context Protocol) remoto. Ele deixa um assistente de IA operar a conta por **ferramentas** (*tools*): ler e criar leads, buscar no Google Maps, criar e disparar campanhas, mover leads no funil, gerir formulários, grupos, tags e webhooks.

> **Status: acesso antecipado.** O servidor está no ar e provado ponta a ponta, mas liberado só para a organização do dono. O interruptor global (`mcp_config`) está ligado sem data de vigência e com 1 organização antecipada; abrir para todos é uma decisão do dono, feita por `mcp_set_config` (só ela muda esse estado). Quando abrir, ele fica disponível nos planos Starter, Pro e Business. O Básico não inclui MCP.

| | |
|---|---|
| **Endereço** | `https://mcp.dizpara.com` |
| **Transporte** | Streamable HTTP, JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`) |
| **Autenticação** | Token Bearer `dzp_mcp_…` (criado em **API e Integrações → MCP**, mostrado uma única vez) ou **OAuth 2.1** (descoberta por `.well-known`, registro dinâmico RFC 7591, PKCE e tela de consentimento em `/mcp/autorizar`) |
| **Ferramentas** | 68, uma por rota da API pública, com o prefixo `dizpara_` (por exemplo `dizpara_leads_list`, `dizpara_campaigns_dispatch`). O manifesto [`docs/mcp/tools.json`](docs/mcp/tools.json) é gerado da mesma referência tipada da API REST, então os dois nunca divergem |
| **Escopos** | Os da API pública: as ferramentas usam 25 dos 26 (`org:read` não tem ferramenta própria, e `dizpara_me_get` devolve as cotas sem exigir escopo). Cada conexão escolhe os seus (menor privilégio), reavaliados a cada chamada contra as permissões atuais do dono |
| **Conexões por plano** | Básico —, Starter 1, Pro 3, Business 10. É um recurso próprio, separado dos tokens de API |

**Não existe um motor paralelo.** Cada ferramenta é a mesma rota da API chamada pelo mesmo handler: a mesma cota, o mesmo limite de plano, a mesma auditoria e o mesmo isolamento por organização. Criar um lead pelo MCP gasta a cota de leads, e disparar campanha gasta a cota de campanhas WhatsApp, exatamente como nas telas. O limite de uso de cada ferramenta é o da classe da rota (leitura, escrita ou envio), por conexão e por organização, com um teto agregado comum à API e ao MCP.

**Como conectar** (detalhes por cliente em [docs/mcp/README.md](docs/mcp/README.md)):

```bash
# Claude Code (token direto)
claude mcp add --transport http dizpara https://mcp.dizpara.com \
  --header "Authorization: Bearer dzp_mcp_SEU_TOKEN"
```

Cursor e n8n usam o mesmo token no cabeçalho `Authorization`. Claude.ai e ChatGPT usam OAuth: descobrem o servidor sozinhos, levam o usuário para a tela de consentimento e não precisam de token copiado. Fluxo completo em [docs/mcp/oauth.md](docs/mcp/oauth.md).

**Segurança:**
- Só o hash do token fica no banco. Revogar vale na hora e entra no histórico de atividades da organização.
- Qualquer admin liga ou desliga o MCP da própria organização sem revogar as conexões.
- Listar leads em massa exige o escopo `leads:read` **e** a permissão "Exportar leads" do dono da conexão, igual à API.
- A tela de consentimento OAuth mostra para onde o código será entregue (o host do `redirect_uri`), porque o cadastro de cliente OAuth é público e o `client_id` sozinho não permite reconhecer um golpe.
- Conectar um assistente de IA de terceiro significa que os dados devolvidos pelas ferramentas passam por esse provedor. Escolha os escopos com essa consciência.

**O caminho inverso também existe:** o AI Agent dos Fluxos PLUS pode usar servidores MCP **externos** cadastrados pela organização (as credenciais ficam no Vault e a URL precisa resolver para um IP público). É um recurso independente do servidor descrito aqui.

Guia completo: **[docs/mcp/README.md](docs/mcp/README.md)** · OAuth: [docs/mcp/oauth.md](docs/mcp/oauth.md) · Variáveis de ambiente (`MCP_EDGE_SECRET`, `MCP_BASE_URL`): [docs/ENV.md](docs/ENV.md) · Publicação no Cloudflare: [docs/api/cloudflare-setup.md](docs/api/cloudflare-setup.md).

---

## Planos e preços

4 planos. Os nomes de exibição diferem dos identificadores internos usados no banco e no admin (`inicial` é o plano **Starter**).

| Interno | Exibição | Mensal | Anual (equivalente/mês) | Total anual |
|---|---|---|---|---|
| `basico` | Básico | R$87 | R$78 | R$936 |
| `inicial` | **Starter** | R$187 | R$168 | R$2.016 |
| `pro` | Pro | R$547 | R$492 | R$5.904 |
| `business` | Business | sob consulta | sob consulta | sob consulta |

Limites principais por plano (o Business é definido sob medida por organização):

| Recurso | Básico | Starter | Pro | Business |
|---|---|---|---|---|
| Leads capturados por mês | 200 | 450 | 1.300 | sob medida |
| Enriquecimento pelo site (leituras/mês, a partir de 12/11/2026) | 400 | 900 | 2.600 | 30.000 (fixo) |
| Conexões WhatsApp | — | 2 | 5 | sob medida |
| Campanhas WhatsApp por mês | — | 50 | 150 | sob medida |
| Templates da API oficial | — | 10 | 30 | sob medida |
| Fluxos PLUS | 1 | 5 | 10 | sob medida |
| Recorrências de campanha ativas | 1 | 3 | 10 | sob medida |
| Tokens de API / endpoints de webhook | 1 / 1 | 2 / 3 | 5 / 10 | 20 / 25 |
| Conexões MCP (assistentes de IA, em acesso antecipado) | — | 1 | 3 | 10 |

E-mail não tem cota por disparo. Os demais limites (Radar, formulários, membros da equipe, contas SMTP, créditos de IA) estão definidos em `src/features/billing/Billing.tsx`.

**Pacotes avulsos:**

| Leads extras | Qualificações de IA | Campanhas WhatsApp |
|---|---|---|
| 150 por R$65 | 100 por R$35 | 10 por R$18 |
| 350 por R$145 | 500 por R$119 | 25 por R$40 |
| 700 por R$290 | 2.000 por R$329 | 60 por R$90 |

Assinantes anteriores à última reprecificação mantêm o valor que contrataram. Preços e limites podem mudar. Na cobrança valem os Price IDs do Stripe (`supabase/functions/_shared/stripe-prices.ts`). Os limites aplicados pelo banco ficam em `plan_resource_limit()` e `get_org_resource_limit()`, com overrides por organização em `organizations.*_limit`; o frontend espelha esses limites em `src/app/providers/OrgContext.tsx` e `src/shared/lib/planFeatures.ts`, e o backend em `supabase/functions/_shared/plan-limits.ts`. A cota do enriquecimento pelo site tem espelhos próprios (`SITE_ENRICH_LIMITS` em `src/shared/lib/siteEnrichment.ts` e `LEAD_ENRICHMENT_LIMITS` no `plan-limits.ts`), guardados por testes que leem a migration 605. Os preços de exibição estão duplicados em `src/features/billing/Billing.tsx`, `src/features/landing/Landing.tsx`, `supabase/functions/_shared/transactional-templates.ts`, nos dados estruturados de `index.html` (Offer e FAQ, o que aparece em resultado de busca) e em `public/llms.txt` (lido por buscadores de IA): ao reprecificar, atualize os cinco e procure o valor antigo com `grep` em `src/`, `supabase/functions/`, `index.html` e `public/`.

---

## Stack

| Camada | Tecnologia |
|---|---|
| Frontend | React 18.3 + TypeScript 5.7 + Vite 6 (SPA client-side, sem SSR; páginas públicas pré-renderizadas no build para SEO) |
| Roteamento | React Router **v7** (lazy + Suspense) |
| Estilização | Tailwind CSS 3 + Radix UI (componentes ao estilo shadcn) + Framer Motion |
| Ícones | Phosphor Icons |
| Estado / cache | TanStack React Query + Context API (`AuthContext`, `OrgContext`, `ThemeContext`) |
| Formulários | React Hook Form + Zod |
| Editor de fluxos | `@xyflow/react` (React Flow) |
| Drag & drop | `@dnd-kit` (Pipeline Kanban) |
| Editor de texto | TipTap (blog e conteúdo rico) |
| Gráficos | Recharts |
| Notificações / segurança de UI | Sonner (toasts) · DOMPurify (sanitização de HTML) |
| Observabilidade | Sentry (`@sentry/react`; dormente até setar `VITE_SENTRY_DSN`, ver [docs/ENV.md](docs/ENV.md)) |
| Backend | **Supabase self-hosted**: PostgreSQL + RLS, `pg_cron`, `pg_net`, Realtime, Storage e 74 Edge Functions em Deno (`supabase/functions/`), rodando em Docker/Easypanel |
| Banco | Mais de 600 migrations SQL numeradas em `supabase/migrations/` (a numeração vai até 633) |
| Autenticação | Supabase Auth (GoTrue), com proxy próprio (`auth-login`/`auth-signup`/`auth-forgot`) para rate limit e anti-bot |
| Pagamentos | Stripe (assinaturas e pacotes avulsos) |
| E-mail | SMTP da organização + SMTP transacional próprio da plataforma |
| WhatsApp | Evolution API e API oficial da Meta (Cloud API + Embedded Signup), ver [WhatsApp: dois canais](#whatsapp-dois-canais) |
| Leads | Google Places API (New) |
| IA | Qualificação, geração de mensagem e transcrição de áudio usam as chaves da plataforma e consomem os créditos de IA semanais do plano. O AI Agent dos Fluxos PLUS e a base de conhecimento usam credenciais próprias da organização (multi-provider, guardadas no Vault) |
| Integração com assistentes de IA | Servidor MCP próprio (Streamable HTTP + JSON-RPC 2.0, token Bearer ou OAuth 2.1), ver [Servidor MCP](#servidor-mcp) |
| Borda | Cloudflare (proxy, WAF, CDN e roteamento da API e do MCP) → nginx (SPA) e Kong (API) |
| Testes | Vitest (unitários), Playwright (E2E) e `deno test` (Edge Functions) |

Detalhe da arquitetura, dos 4 motores de disparo e do modelo multi-tenant: **[docs/ARQUITETURA.md](docs/ARQUITETURA.md)**.

---

## Estrutura do repositório

```
.
├── src/                    # Frontend (React + Vite)
│   ├── app/                # Providers (Auth/Org/Theme) e shell da aplicação
│   ├── features/<domínio>/ # leads, campaigns, pipeline, automations, whatsapp, billing, api, admin…
│   └── shared/             # components, data, hooks, lib, types e ui compartilhados
├── supabase/
│   ├── functions/          # Edge Functions (Deno) e _shared/ (módulos compartilhados, incl. _shared/api/)
│   └── migrations/         # Migrations SQL numeradas
├── docs/                   # Arquitetura, instalação, variáveis, API, runbooks e ADRs
├── e2e/                    # Playwright: auth local e suíte contra produção (e2e/prod/)
├── integrations/           # Conectores sobre a API pública (skill do Claude Code)
├── public/                 # Assets estáticos
├── scripts/                # build-ibge-municipios.mjs (pré-build), generate-seo.mjs (pós-build) e screenshot-og.py
├── .github/                # CI, varredura de segurança, Dependabot, templates e CODEOWNERS
├── Dockerfile · nginx.conf # Build e serving do frontend no Easypanel
└── instrucoes/             # Apenas um ponteiro para docs/runbooks/
```

---

## Rodando localmente

Pré-requisitos: Node 22, [pnpm](https://pnpm.io) 9.15 e acesso a uma instância Supabase **própria** (local via Docker Compose, ver [docs/INSTALACAO.md](docs/INSTALACAO.md), ou de teste). Não aponte o `.env` local para a produção: o app não tem modo somente leitura e, com um login real, grava nos dados de produção (a RLS isola por organização, não impede escrita).

```bash
pnpm install
cp .env.example .env   # preencha com suas credenciais (ver docs/ENV.md)
pnpm dev
```

Subir um Supabase local do zero (containers, migrations, buckets, Edge Functions) está documentado em **[docs/INSTALACAO.md](docs/INSTALACAO.md)**.

---

## Scripts

| Comando | O que faz |
|---|---|
| `pnpm dev` | Servidor de desenvolvimento (Vite) |
| `pnpm build` | `prebuild` (gera o índice de municípios do IBGE), depois `tsc -b && vite build` e `postbuild` (snapshots de SEO por rota + `sitemap.xml`) |
| `pnpm preview` | Serve localmente o build gerado |
| `pnpm lint` | ESLint no projeto |
| `pnpm test` | Testes unitários (Vitest) |
| `pnpm test:watch` | Vitest em modo watch |
| `pnpm test:coverage` | Testes com relatório de cobertura |
| `pnpm test:e2e` | Playwright contra `localhost` |
| `pnpm test:e2e:prod` | Playwright contra produção (dizpara.com), com login real: exige `E2E_ADMIN_EMAIL` e `E2E_ADMIN_PASSWORD`. Não é só smoke test: alguns specs executam ações reais (por exemplo criar e revogar token de API). Três deles só rodam com uma variável e **disparam de verdade**: `API_E2E_TOKEN` (token efêmero com os escopos do spec) habilita o que cria leads, grupos e formulários pela API; `E2E_DISPATCH_DRAFT_ID` (um rascunho controlado, com destinatário só o seu número) habilita o que dispara uma campanha; e `E2E_WHATSAPP_REAL_SEND=confirm` habilita o envio real pela API oficial da Meta (gera custo). Como montar cada um: [runbook](docs/runbooks/teste-ao-vivo-motores-whatsapp.md). Rode só com a conta de teste |
| `deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read=supabase,src,docs --permit-no-files supabase/functions` | Testes das Edge Functions (o mesmo comando da CI). `--no-check` não enxerga erro de tipo: para isso rode `deno check <função>/index.ts` |

> ⚠️ **Armadilha conhecida:** `npx tsc --noEmit -p .` é um **no-op silencioso** neste repo. O `tsconfig.json` raiz é um "solution file" (`files: []` + `references`), então essa checagem passa "limpa" mesmo com erro de tipo real. Só `pnpm build` (que roda `tsc -b`) ou `tsc -b` diretamente checam de verdade.

---

## Documentação completa

| Documento | Conteúdo |
|---|---|
| [docs/ARQUITETURA.md](docs/ARQUITETURA.md) | Diagrama real, modelo multi-tenant/RLS, os motores de disparo, canal Meta oficial, IA por ferramentas, follow-up por estágio e fluxo de dados de uma campanha ponta a ponta |
| [docs/INSTALACAO.md](docs/INSTALACAO.md) | Supabase self-hosted do zero: containers, JWT keys, migrations, buckets de Storage e deploy de Edge Functions |
| [docs/ENV.md](docs/ENV.md) | Variáveis de ambiente do frontend e das Edge Functions: quem consome cada uma e se é obrigatória |
| [docs/api/README.md](docs/api/README.md) | API pública REST: autenticação, escopos, rate limit por plano, cotas, idempotência, códigos de erro e todas as rotas |
| [docs/api/webhooks.md](docs/api/webhooks.md) | Webhooks de saída: eventos, assinatura HMAC, reenvio e política de falhas |
| [docs/api/openapi.json](docs/api/openapi.json) | Contrato OpenAPI 3.1, importável no Postman, Insomnia e N8N |
| [docs/api/cloudflare-setup.md](docs/api/cloudflare-setup.md) | Publicação de `api.dizpara.com/v1` no Cloudflare |
| [docs/mcp/README.md](docs/mcp/README.md) | Servidor MCP: como conectar (Bearer/OAuth), tools/escopos, rate limit, cotas de conexão |
| [docs/mcp/oauth.md](docs/mcp/oauth.md) | Servidor MCP: fluxo OAuth 2.1 completo (DCR, PKCE, authorize/token/revoke) |
| [integrations/README.md](integrations/README.md) | Conectores que consomem a API pública (hoje, a skill do Claude Code `dizpara-leads`) |
| [docs/runbooks/](docs/runbooks/) | Operação em produção: deploy de frontend/backend, backup, Stripe, Google Places, WhatsApp oficial, enriquecimento pelo site do lead, filtro de saída (egress) do VPS, teste ao vivo dos motores de envio, canário da Evolution, aviso de mudança dos Termos e diagnóstico de incidentes |
| [supabase/migrations/README.md](supabase/migrations/README.md) | Convenção de numeração e como aplicar uma migration nova |
| [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) | Fluxo de branch/PR, Conventional Commits e checklist antes de abrir PR |
| [docs/TESTES_E2E.md](docs/TESTES_E2E.md) | Guia da suíte de testes ponta a ponta (E2E Playwright) e relatório de homologação de produção |
| [docs/SECURITY.md](docs/SECURITY.md) | Política de segredos e como reportar uma vulnerabilidade |
| [docs/adr/](docs/adr/) | Decisões de arquitetura registradas (por que self-hosted, por que deploy manual etc.) |
| [docs/BRAND.md](docs/BRAND.md) | Identidade da marca |
| [CHANGELOG.md](CHANGELOG.md) | Histórico de mudanças relevantes |
| [CLAUDE.md](CLAUDE.md) | Contexto do projeto para assistência por IA: convenções, armadilhas conhecidas e onde procurar o quê |

> `docs/superpowers/` guarda planos e specs datados de implementações passadas. É registro histórico, não documentação viva.

---

## Deploy

O frontend publica sozinho; o backend continua manual, por decisão deliberada (ver [ADR 0002](docs/adr/0002-deploy-manual.md)):

- **Frontend (automático):** o Easypanel builda a branch `main` a cada push, e o container novo sobe em cerca de 3 a 4 minutos. Não dispare o webhook do Easypanel à mão. O push só prova que o build começou: para saber se uma mudança está no ar, confira o **conteúdo do chunk publicado** (uma string nova do código), e não o hash do `index-*.js`, que muda a cada build. Runbook: [docs/runbooks/deploy-frontend-easypanel.md](docs/runbooks/deploy-frontend-easypanel.md). Toda variável `VITE_*` nova precisa de `ARG` + `ENV` no `Dockerfile`, senão o build a ignora em silêncio.
- **Backend (manual):** migrations e Edge Functions são aplicadas via SSH direto no servidor, com dry-run em transação para migration e auditoria de hash para Edge Function. Runbook: [docs/runbooks/deploy-backend-vps.md](docs/runbooks/deploy-backend-vps.md).

**Tudo que entra na `main` vai ao ar no frontend**, inclusive o que o Dependabot mescla. Como a CI está desativada (ver [Segurança](#segurança)), rode `pnpm lint`, `pnpm build` e `pnpm test` antes de mergear. Para uma mudança que mexe em backend e frontend ao mesmo tempo, publique o backend antes: o front novo pode depender de uma função ou migration que ainda não está no servidor.

---

## Segurança

- Isolamento entre organizações por RLS, e limites de plano aplicados no backend (triggers de banco `enforce_*_limit` e RPCs de cota), nunca só na interface.
- Regra do projeto: nenhum segredo (senha, token, chave de API, IP de infraestrutura) em código ou documentação versionada; credenciais reais ficam fora do repositório. Mesmo ativa, a varredura de segredos da CI é só uma rede de proteção, não uma garantia.
- Dado que um membro, lead ou visitante grava (site do lead, URL de mídia, link de template, link de notificação, destino de redirecionamento) só vira link ou redirecionamento depois de passar por um helper de esquema (`src/shared/lib/safeUrl.ts`), porque o React 18 não bloqueia `javascript:` em `href` e o CSP do site permite script inline. O banco também recusa o que não for `http(s)` (`CHECK` nas migrations 632 e 633), e o teste `safeHrefRegistry.test.ts` quebra se um novo `href` ler um desses campos sem helper.
- URL de mídia informada pelo usuário passa por guard de SSRF e é baixada pelo servidor (teto de 10 MB, só `https` público) antes de ir à Evolution; o container das Edge Functions só alcança `kong` e `db` dentro da rede da stack. Detalhes em [docs/runbooks/canario-evolution-egress.md](docs/runbooks/canario-evolution-egress.md) e [docs/runbooks/filtro-egress-vps.md](docs/runbooks/filtro-egress-vps.md).
- Para reportar uma vulnerabilidade, veja [docs/SECURITY.md](docs/SECURITY.md).
- Os workflows de CI estão em [.github/workflows/](.github/workflows/) (`ci.yml`: lint, build, testes e `deno test`; `security.yml`: gitleaks e `pnpm audit`), mas **estão desativados manualmente no GitHub** hoje. Enquanto estiverem assim, nada roda sozinho: rode `pnpm lint`, `pnpm build` e `pnpm test` localmente antes de mergear.

---

## Contribuindo

Ver [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md). Commits seguem [Conventional Commits](https://www.conventionalcommits.org/), em português.

---

## Licença

Software **proprietário**. Copyright © 2026 DizPara / Victor Nogueira. Todos os direitos reservados. Este repositório é privado e destinado exclusivamente ao desenvolvimento e à operação da plataforma DizPara. Veja [LICENSE](LICENSE).
