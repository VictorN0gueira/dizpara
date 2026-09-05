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
- **`REVOKE ... FROM PUBLIC` sozinho é um no-op silencioso neste projeto** — `ALTER DEFAULT PRIVILEGES` no schema `public` concede EXECUTE direto pra `anon`/`authenticated` (não via o pseudo-role `PUBLIC`), então qualquer `REVOKE` que não nomeie `anon, authenticated` explicitamente não revoga nada de verdade. Achado sistêmico em 2026-09-04 (3 rodadas na mesma sessão — leads/Radar migration 470, campanhas migration 474, varredura geral migration 476): pelo menos 36 funções sensíveis ficaram executáveis por qualquer usuário — algumas até por `anon` sem login — apesar do texto da migration dizer "revogado", incluindo fraude de cota de IA e uma função que deletava QUALQUER segredo do Vault do sistema inteiro sem checagem nenhuma. **Prova de que nem uma correção anterior dedicada é garantia**: `leads_in_purge_bucket` tinha sido "corrigida" por uma auditoria de 2026-07-28 (migration 312), que revogou `authenticated` mas esqueceu `anon` — ficou parcialmente aberta por mais de 2 meses. **Sempre confirmar com `has_function_privilege('anon'/'authenticated', 'schema.funcao(tipos)', 'EXECUTE')` ao vivo**, nunca confiar no texto da migration nem em auditorias anteriores. Query eficiente pra varrer o schema todo: filtrar `pg_proc` por `prosecdef` (SECURITY DEFINER) e `prorettype <> 'trigger'::regtype` (funções de trigger nunca são expostas via PostgREST mesmo com GRANT aberto) antes de checar `has_function_privilege`. Um grep amplo por `revoke all on function.*from public;` (sem `anon`/`authenticated` nomeados) achou 137 ocorrências no total — ~70 funções ainda não auditadas individualmente (ver `project_rpc_grant_audit_round2_2026_09_04` na memória). **A mesma armadilha tem uma face espelhada**: `REVOKE ... FROM anon` sozinho (sem nomear `PUBLIC`) também pode ser um no-op, se o grant que `anon` está "usando" na prática for do próprio `PUBLIC` (todo role é membro implícito de `PUBLIC`, incluindo `anon`/`authenticated`) — não veio de `ALTER DEFAULT PRIVILEGES` nomeando a role diretamente. Achado ao vivo em 2026-09-05 (migration 480, Fase 6): `REVOKE ALL ON FUNCTION public.record_terms_acceptance(...) FROM anon` não fechou nada — `has_function_privilege('anon', ...)` continuou `t` depois — porque o `PUBLIC` em si tinha `EXECUTE` (confirmado com `has_function_privilege('public', ...)`). Só fechou de verdade depois de `REVOKE ... FROM PUBLIC, anon` juntos. **Lição**: todo `REVOKE` de função sensível deve nomear as três — `PUBLIC, anon, authenticated` — e ser confirmado com `has_function_privilege` pras três roles (não só duas), nunca assumir que revogar de uma role remove o que ela herda de outra.
- **"Lógica perdida em `CREATE OR REPLACE FUNCTION`" não é exclusivo do `plan_resource_limit()`** — o mesmo padrão (uma reescrita posterior esquece de colar um trecho de lógica de segurança/negócio da versão anterior) já se repetiu em `get_ready_sequence_steps()`: o filtro de plano Pro/Business adicionado na migration 126 foi perdido silenciosamente na reescrita da 135 e nunca restaurado nas reescritas seguintes (164, 241), até ser achado e corrigido na migration 474 (2026-09-04). Antes de reescrever qualquer função com `CREATE OR REPLACE`, ler a definição **viva** no banco (`pg_get_functiondef`), não só a última migration que a menciona no git.
- **Verificar o hash do bundle `index-*.js` NÃO prova que uma mudança em componente lazy-loaded foi publicada.** O projeto faz code-splitting por rota (`lazy(() => import(...))`), então cada página vive num chunk próprio (`AdminOrgDetail-<hash>.js`, etc.) — o hash do `index-*.js` principal muda a cada build por motivos triviais (manifesto de import) mesmo se o chunk relevante não foi reconstruído/publicado de verdade. Incidente real (2026-09-04, Fase 2 da mega-auditoria): um deploy "confirmado" pelo hash do `index-*.js` na verdade serviu o build antigo por mais de 20 minutos — o campo novo só apareceu depois de um segundo trigger do webhook do Easypanel. **Verificação de deploy de frontend correta**: navegar pra página afetada de verdade → achar o chunk real via `performance.getEntriesByType('resource')` filtrado pelo nome do componente → `fetch()` o conteúdo desse chunk específico e confirmar uma **string literal** nova do código (nunca um identificador de variável — minificação renomeia identificadores locais mas preserva strings) → só então validar visualmente.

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
