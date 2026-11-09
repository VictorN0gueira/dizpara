# 0002 — Deploy manual (sem pipeline automático)

**Status:** Aceito, vigente para o **backend**.

> **Atualização (2026-11-08):** o frontend passou a publicar automaticamente a cada push na `main` (o `autoDeploy` do Easypanel está ligado; o dono confirmou e um push publicou o front sozinho, em cerca de 3 a 4 minutos). A decisão abaixo segue valendo para migrations e Edge Functions. O bullet de frontend na seção "Decisão" é o que foi decidido na época, e está superado por esta nota.

## Contexto

Consequência direta do [ADR 0001](./0001-migracao-self-hosted.md): sem o pipeline nativo da Supabase Cloud, era preciso decidir como aplicar migrations/Edge Functions e publicar o frontend.

## Decisão

- **Frontend:** Easypanel builda a partir do GitHub, mas `autoDeploy` fica **desligado** — deploy é disparado manualmente (`curl` numa URL de deploy própria do serviço) depois de validar `pnpm build` localmente.
- **Backend:** cada migration nova é testada em transação `BEGIN;`/`ROLLBACK;` contra produção via SSH, depois aplicada de verdade. Edge Functions são copiadas por SFTP e o container reiniciado.

## Consequências

- **Positivo:** nenhum deploy acontece sem uma pessoa decidir que é hora — reduz risco de push acidental pra `main` virar incidente em produção sem ninguém olhando.
- **Negativo:** deploy mais lento e com mais passos manuais que um CD automático; erro humano na sequência de passos é possível (mitigado pelos runbooks em `docs/runbooks/`).
- Todo PR (ver `.github/PULL_REQUEST_TEMPLATE.md`) tem checklist explícito de deploy — o merge no GitHub **não** publica nada sozinho.
