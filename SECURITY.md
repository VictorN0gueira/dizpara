# Segurança

## Reportar uma vulnerabilidade

Repositório privado, mantenedor único hoje. Abra uma issue com o template de bug marcando severidade, ou contate diretamente `@VictorN0gueira`. Não há programa de bug bounty.

## Segredos

- **Nunca** commitar senha, token, chave de API, ou IP real de infraestrutura em qualquer arquivo versionado — nem em código, nem em documentação, nem em plano/spec.
- Credenciais reais vivem em `Acessos/` (gitignored, nunca sai da máquina local) — verificado limpo em todo o histórico do repositório.
- Documentação (`docs/`, `docs/runbooks/`) guarda o **processo**, referenciando `Acessos/<arquivo>.md` pro valor real.
- CI roda [gitleaks](.github/workflows/security.yml) em todo push/PR — ele teria pego o incidente abaixo se já estivesse configurado na época.

## Incidente registrado: token vazado (resolvido)

Em `scripts/test_blog.mjs`, um Personal Access Token da Supabase Management API (nível de conta) ficou hardcoded e commitado desde `914e7e6`. Achado numa auditoria de higiene do repositório, verificado que era usado só por esse script obsoleto (projeto Cloud já desativado, sem relação com produção atual) — removido. Repositório é privado, e a decisão foi **revogar o token, não reescrever o histórico** (reescrever 1494+ commits pra apagar uma string já revogada tem custo real e ganho marginal).

Se você encontrar outro segredo commitado: revogue o valor primeiro, remova do código depois, e avalie reescrita de histórico só se o repositório for público ou o segredo continuar válido e sensível o bastante pra justificar o custo.

## Modelo de segurança da aplicação

- Isolamento multi-tenant via RLS em toda tabela sensível (`my_org_id()`/`my_org_role()`) — ver [docs/ARQUITETURA.md](docs/ARQUITETURA.md).
- Limite de plano sempre reforçado em trigger de banco, nunca só no frontend.
- Webhooks externos (Stripe, Evolution API) validam assinatura/segredo próprio antes de processar.
- Anti-lateral-movement: ações administrativas sensíveis (reset de senha, mudança de role) bloqueiam mexer em outro platform admin sem revogar o acesso dele primeiro.
- Buckets de Storage com dado pessoal são privados com policy escopada por org — histórico de dois incidentes reais de exposição corrigidos (migrations 344, 355), ver [docs/ARQUITETURA.md#storage--buckets](docs/ARQUITETURA.md#storage--buckets).

## Dependências

`pnpm audit` roda semanalmente e a cada PR (informativo por enquanto — 39 vulnerabilidades pré-existentes hoje, majoritariamente em devDependencies transitivas de build). Dependabot mantém patch/minor atualizados automaticamente.
