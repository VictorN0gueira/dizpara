# DizPara — SaaS de Prospecção e Disparo de Leads

> Capture leads via Google Maps e dispare campanhas de E-mail e WhatsApp com controle anti-ban, agendamento, automações e analytics — multi-tenant, self-hosted.

**Produção:** https://dizpara.com

---

## Sumário

- [Visão geral](#visão-geral)
- [Stack](#stack)
- [Rodando localmente](#rodando-localmente)
- [Scripts](#scripts)
- [Documentação completa](#documentação-completa)
- [Planos](#planos)
- [Deploy](#deploy)
- [Contribuindo](#contribuindo)

---

## Visão geral

O DizPara é um SaaS B2B de prospecção. O usuário captura leads via Google Maps (Places API), organiza em grupos e Smart Lists, e dispara campanhas por e-mail (SMTP) ou WhatsApp (Evolution API) com:

- Dedup automática por `place_id` do Google
- Controle anti-ban: velocidade de envio, horário de funcionamento, limite diário, aquecimento de número
- Campanhas avulsas, sequências multicanal e **campanhas recorrentes**
- Automações por gatilho (novo lead, mudança de status, agendado) e um editor visual de fluxos (Fluxos PLUS)
- Qualificação de leads por IA a partir das respostas do WhatsApp — com modo opcional em que a IA organiza o funil sozinha (move estágio, aplica tag, anota, corrige dados) seguindo regras por estágio configuradas em Configurações
- Follow-up automático por estágio do pipeline (e-mail ou WhatsApp oficial/não-oficial), imediato ou por inatividade com recorrência configurável
- Pipeline Kanban, formulários de captura, Radar de oportunidades
- Isolamento total entre organizações via Row Level Security (RLS) — cada tabela sensível é filtrada por `my_org_id()`/`my_org_role()`
- Cobrança via Stripe, com planos, add-ons e limites de uso por tier

O projeto é **pré-lançamento público** — em produção, funcional, mas ainda sem base de clientes paga em volume.

---

## Stack

| Camada | Tecnologia |
|---|---|
| Frontend | React 19 + TypeScript + Vite (SPA client-side, sem SSR) |
| Roteamento | React Router **v7** (lazy + Suspense) |
| Estilização | Tailwind CSS + shadcn/ui (Radix UI) |
| Ícones | Phosphor Icons |
| Estado / cache | TanStack React Query + Context API (`AuthContext`, `OrgContext`, `ThemeContext`) |
| Formulários | React Hook Form + Zod |
| Editor de fluxos | `@xyflow/react` (React Flow) |
| Drag & drop | `@dnd-kit` (Pipeline Kanban) |
| Gráficos | Recharts |
| Observabilidade | Sentry (`@sentry/react` — ver [docs/ENV.md](docs/ENV.md), hoje dormente até setar `VITE_SENTRY_DSN`) |
| Backend | **Supabase self-hosted** (PostgreSQL + Edge Functions em Deno + RLS + Realtime + Storage), rodando em Docker/Easypanel — **não é Supabase Cloud** |
| Autenticação | Supabase Auth (GoTrue), com proxy próprio (`auth-login`/`auth-signup`/`auth-forgot`) pra rate-limit e anti-bot |
| Pagamentos | Stripe (assinaturas + add-ons avulsos) |
| E-mail | SMTP (config do usuário) + SMTP transacional próprio da plataforma |
| WhatsApp | Evolution API (padrão, instância do usuário) + API oficial do WhatsApp/Meta Cloud API via Embedded Signup (em rollout — ver [docs/ARQUITETURA.md](docs/ARQUITETURA.md)) |
| Leads | Google Places API (New) |
| IA | Multi-provider via credenciais próprias por org (qualificação de lead, geração de mensagem, transcrição de áudio, base de conhecimento) |

Detalhe completo da arquitetura, dos 4 motores de disparo e do modelo multi-tenant: **[docs/ARQUITETURA.md](docs/ARQUITETURA.md)**.

---

## Rodando localmente

Pré-requisitos: Node 22, [pnpm](https://pnpm.io) 9.15, acesso a uma instância Supabase (local via CLI ou apontando pra produção em modo leitura).

```bash
pnpm install
cp .env.example .env   # preencha com suas credenciais — ver docs/ENV.md
pnpm dev
```

Subir um Supabase local do zero (containers, migrations, buckets, Edge Functions) está documentado em **[docs/INSTALACAO.md](docs/INSTALACAO.md)**.

---

## Scripts

| Comando | O que faz |
|---|---|
| `pnpm dev` | Servidor de desenvolvimento (Vite) |
| `pnpm build` | `tsc -b && vite build`, seguido de `postbuild` (gera snapshots de SEO por rota + `sitemap.xml`) |
| `pnpm lint` | ESLint sobre `src/` |
| `pnpm test` | Testes unitários (Vitest) |
| `pnpm test:coverage` | Testes com relatório de cobertura |
| `pnpm test:e2e` | Playwright contra `localhost` |
| `pnpm test:e2e:prod` | Playwright contra produção (smoke test) |

> ⚠️ **Armadilha conhecida:** `npx tsc --noEmit -p .` é um **no-op silencioso** neste repo — o `tsconfig.json` raiz é um "solution file" (`files: []` + `references`), então essa checagem passa "limpa" mesmo com erro de tipo real. Só `pnpm build` (que roda `tsc -b`) ou `tsc -b` diretamente checam de verdade.

---

## Documentação completa

| Documento | Conteúdo |
|---|---|
| [docs/ARQUITETURA.md](docs/ARQUITETURA.md) | Diagrama real, modelo multi-tenant/RLS, os motores de disparo, fluxo de dados de uma campanha ponta a ponta |
| [docs/INSTALACAO.md](docs/INSTALACAO.md) | Supabase self-hosted do zero: containers, JWT keys, as migrations, os buckets de Storage, deploy de Edge Functions |
| [docs/ENV.md](docs/ENV.md) | As variáveis de ambiente do frontend e das Edge Functions — quem consome cada uma e se é obrigatória |
| [docs/api/](docs/api/README.md) | API pública REST (`https://api.dizpara.com/v1`): autenticação por token Bearer, escopos, rate limit por plano, como cada chamada consome a cota do plano, webhooks de saída (HMAC) e publicação no Cloudflare |
| [docs/runbooks/](docs/runbooks/) | Operação do dia a dia em produção: deploy de frontend/backend, backup, rotação de chaves, diagnóstico de incidentes |
| [supabase/migrations/README.md](supabase/migrations/README.md) | Convenção de numeração e como aplicar uma migration nova |
| [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) | Fluxo de branch/PR, Conventional Commits, checklist antes de abrir PR |
| [docs/SECURITY.md](docs/SECURITY.md) | Política de segredo, como reportar uma vulnerabilidade |
| [docs/adr/](docs/adr/) | Decisões de arquitetura registradas (por que self-hosted, por que deploy manual, etc.) |
| [CLAUDE.md](CLAUDE.md) | Contexto do projeto pra assistência por IA — convenções, armadilhas conhecidas, onde procurar o quê |

---

## Planos

4 planos — nomes de exibição diferem dos identificadores internos usados no banco/admin:

| Interno | Exibição | Preço/mês | Leads/mês | WhatsApp |
|---|---|---|---|---|
| `basico` | Básico | R$67 | 200 | — |
| `inicial` | **Starter** | R$147 | 450 | 1 conexão |
| `pro` | Pro | R$347 | 1.300 | 3 conexões |
| `business` | Business | sob consulta | +10.000 | múltiplas instâncias |

Existem também pacotes avulsos (leads extra, créditos de IA extra) e cobrança anual com desconto. Definição completa, com todos os limites por recurso (Fluxos PLUS, gatilhos, Smart Lists, formulários, Radar, etc.): `src/features/billing/Billing.tsx` e `src/app/providers/OrgContext.tsx`.

---

## Deploy

Não há pipeline automático — todo deploy é manual, por decisão deliberada (ver [ADR 0002](docs/adr/0002-deploy-manual.md)):

- **Frontend:** Easypanel builda a partir do GitHub (`autoDeploy` desligado — precisa disparar manualmente). Runbook: [docs/runbooks/deploy-frontend-easypanel.md](docs/runbooks/deploy-frontend-easypanel.md).
- **Backend:** migrations e Edge Functions são aplicadas via SSH direto no servidor. Runbook: [docs/runbooks/deploy-backend-vps.md](docs/runbooks/deploy-backend-vps.md).

## Contribuindo

Ver [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md).
