# CLAUDE.md

Contexto do projeto pra assistência por IA — o que uma sessão nova precisa saber antes de mexer neste repo. Complementa, não substitui, [README.md](README.md) e [docs/](docs/).

## O que é

SaaS B2B de prospecção (DizPara, https://dizpara.com) — captura leads via Google Maps, dispara campanhas por e-mail/WhatsApp. React + Vite no frontend, **Supabase self-hosted** (não Cloud) no backend, rodando em Docker/Easypanel num VPS único atrás de Cloudflare. Pré-lançamento público, já em produção real.

Leia [docs/ARQUITETURA.md](docs/ARQUITETURA.md) antes de qualquer mudança que toque banco, RLS, ou os motores de disparo.

## Armadilhas que já causaram incidente real (não repetir)

- **`npx tsc --noEmit -p .` é no-op silencioso** — o `tsconfig.json` raiz é solution file. Só `pnpm build` / `tsc -b` checam de verdade. Já causou deploy quebrado.
- **`plan_resource_limit()` é um `CASE` único gigante** — `CREATE OR REPLACE` sem colar o `CASE` inteiro da versão anterior já apagou recursos de outros planos duas vezes (migrations 230, 417).
- **Todo limite de plano precisa de trigger de banco**, nunca só checagem no frontend — a UI é conveniência, não segurança. `seed_default_triggers` (4 automações de onboarding) não contar corretamente contra `enforce_triggers_limit` derrubou 100% dos cadastros novos por 18 dias (migration 455) até ser achado.
- **nginx atrás de Cloudflare vê a conexão como HTTP puro** — qualquer redirect automático do nginx sem `absolute_redirect off` gera `Location: http://...` mesmo quando o visitante usou https.
- **Bucket de Storage privado não é o mesmo que policy de RLS correta** — `public=false` só fecha a rota `/object/public/...`; a policy de `storage.objects` continua valendo pra `/object/authenticated/...` e pode vazar dado entre orgs se não escopar por `my_org_id()` (migrations 344, 355).
- **Deploy não é automático.** Merge no GitHub não publica nada — frontend precisa disparar o build no Easypanel manualmente, backend precisa SSH. Ver [docs/runbooks/](docs/runbooks/).
- **Não confundir `inicial` (nome interno do plano) com "Starter" (nome de exibição)** — mesmo plano, dois nomes; já causou confusão real na criação de org pelo superadmin.

## Convenções

- Comentários em português, explicando por quê (não o quê), cross-referenciando migration/linha quando relevante.
- Conventional Commits em português: `fix(escopo): ...`, `feat(escopo): ...`.
- Nunca colar segredo real (senha, token, IP de infra) em código ou documentação versionada — `Acessos/` (gitignored) é onde isso vive.
- Antes de aplicar uma migration em produção: dry-run em transação `BEGIN;`/`ROLLBACK;` via SSH (ver runbook).
- Antes de reportar uma feature/fix como "pronta": build local limpo + verificação ao vivo em produção real, não só CI verde.

## Onde procurar o quê

| Preciso de... | Vá em... |
|---|---|
| Arquitetura, motores de disparo, multi-tenant | [docs/ARQUITETURA.md](docs/ARQUITETURA.md) |
| Subir uma instância do zero | [docs/INSTALACAO.md](docs/INSTALACAO.md) |
| Uma variável de ambiente específica | [docs/ENV.md](docs/ENV.md) |
| Deploy, backup, diagnóstico de incidente | [docs/runbooks/](docs/runbooks/) |
| Por que uma decisão foi tomada assim | [docs/adr/](docs/adr/) |
| Credencial real (senha, token, IP) | `Acessos/` (local, gitignored — não está no repo) |
| Histórico de auditorias/planos anteriores | [docs/superpowers/](docs/superpowers/) — arquivos datados, registro histórico, não documentação viva |

## Estado da reorganização estrutural

Em andamento (ver plano de qualidade técnica): migrando `src/` pra `app/` + `features/<dominio>/` + `shared/`. Se uma área já foi migrada, siga o padrão novo; se não, siga a vizinhança — não misture os dois estilos no mesmo diretório sem terminar a migração dele.
