# Movido para docs/runbooks/

Os runbooks operacionais (deploy de frontend/backend, Stripe, Google Places API, backup, diagnóstico de CPU) foram movidos pra **[`docs/runbooks/`](../docs/runbooks/)**, junto do resto da documentação do projeto (`docs/ARQUITETURA.md`, `docs/INSTALACAO.md`, `docs/ENV.md`).

Esta pasta continua existindo só como ponteiro — não adicione arquivo novo aqui.

**Regra de ouro que vale nos dois lugares:** nunca colar senha, token, chave de API ou IP real em documentação versionada. Segredos reais ficam em `Acessos/` (gitignored). Documentação guarda o processo, não o valor.
