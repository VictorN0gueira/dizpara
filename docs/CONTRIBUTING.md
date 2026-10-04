# Contribuindo

## Fluxo

1. Branch a partir de `main`: `tipo/descricao-curta` (`fix/`, `feat/`, `chore/`, `docs/`, `refactor/`, `test/`).
2. Commits em [Conventional Commits](https://www.conventionalcommits.org/), em português, sem acento no `type`: `fix(campaigns): corrige X`, `feat(billing): adiciona Y`. É a convenção já usada em 1494+ commits deste repo — sigam ela.
3. Abra PR pra `main` usando o template (`.github/PULL_REQUEST_TEMPLATE.md`, preenchido automaticamente).
4. CI precisa passar: `pnpm lint`, `pnpm build` e `pnpm test` (dentro de `frontend/`) e `deno test` das Edge Functions.
5. Merge por você mesmo (`CODEOWNERS` = `@VictorN0gueira`) depois de revisar o diff — não existe segundo revisor hoje, mas o PR ainda serve de rastro e ponto de checagem antes do deploy.

## Antes de abrir o PR

- `pnpm build` local (dentro de `frontend/`) — **não** `npx tsc --noEmit -p .` (é no-op silencioso neste repo, ver README).
- Se a mudança toca `supabase/migrations/`: numerar sequencialmente a partir da última existente, testar em transação `BEGIN;`/`ROLLBACK;` contra produção antes do merge (runbook: `docs/runbooks/deploy-backend-vps.md`).
- Se a mudança toca `supabase/functions/`: `deno test` local antes de subir.
- Se toca código que roda em produção: planeje o deploy manual (frontend via Easypanel, backend via SSH) e a verificação ao vivo depois do merge — CI verde não é o mesmo que "funciona em produção".

## Convenções de código

Seguidas de fato no projeto hoje, mesmo sem lint que force todas:

- Comentários em português, explicando **por quê**, não **o quê** — o nome já diz o quê. Cross-referencie por número de migration ou `arquivo.tsx:linha` quando relevante.
- Arquivo até ~800 linhas, função até ~50 — várias exceções pré-existentes ainda restam mesmo após a reorganização estrutural (Fase 5 do plano de qualidade técnica).
- Imutabilidade: nunca mutar objeto recebido, sempre retornar cópia.
- Toda tabela multi-tenant precisa de RLS escopada por `my_org_id()` — nunca confiar só no filtro do frontend.
- Todo limite de plano precisa de enforcement em **trigger de banco**, não só na UI (ver histórico de incidentes: migrations 230/417/455).

## Estrutura de pastas

Ver [ARQUITETURA.md](ARQUITETURA.md). Já reorganizada pra `frontend/src/app/` + `frontend/src/features/<dominio>/` + `frontend/src/shared/` — ao criar um arquivo novo, siga o padrão do domínio em que ele se encaixa.

## Dúvidas

Abra uma issue com o template de pergunta, ou — se for sobre uma decisão de arquitetura já tomada — confira primeiro [adr/](adr/).
