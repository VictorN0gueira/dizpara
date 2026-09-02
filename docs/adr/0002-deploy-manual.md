# 0002 — Deploy manual (sem pipeline automático)

**Status:** Aceito, vigente.

## Contexto

Consequência direta do [ADR 0001](./0001-migracao-self-hosted.md): sem o pipeline nativo da Supabase Cloud, era preciso decidir como aplicar migrations/Edge Functions e publicar o frontend.

## Decisão

- **Frontend:** Easypanel builda a partir do GitHub, mas `autoDeploy` fica **desligado** — deploy é disparado manualmente (`curl` numa URL de deploy própria do serviço) depois de validar `pnpm build` localmente.
- **Backend:** cada migration nova é testada em transação `BEGIN;`/`ROLLBACK;` contra produção via SSH, depois aplicada de verdade. Edge Functions são copiadas por SFTP e o container reiniciado.

## Consequências

- **Positivo:** nenhum deploy acontece sem uma pessoa decidir que é hora — reduz risco de push acidental pra `main` virar incidente em produção sem ninguém olhando.
- **Negativo:** deploy mais lento e com mais passos manuais que um CD automático; erro humano na sequência de passos é possível (mitigado pelos runbooks em `docs/runbooks/`).
- Todo PR (ver `.github/PULL_REQUEST_TEMPLATE.md`) tem checklist explícito de deploy — o merge no GitHub **não** publica nada sozinho.
