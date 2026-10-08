# Enriquecimento de leads pelo site — superfícies, firewall e limpeza do N8N (plano de execução)

> Ledger de execução (inline, sem aprovação por tarefa: o dono pediu "TUDO ENTREGUE, COMPLETO e FUNCIONAL" e já havia delegado as decisões). Cada decisão tomada em nome dele está em **Rulings**.

**Spec/base:** `docs/runbooks/enriquecimento-site-lead.md` · cota por plano: migration 605 (`plan_resource_limit`, `lead_enrichment_monthly`) · abertura: `site_enrich_config` (migration 607), vigência **12/11/2026 00:00 (Brasília)**.

## Global Constraints

- A funcionalidade só abre aos clientes na vigência do texto legal (12/11/2026); tudo que a anuncia ao cliente diz "a partir de 12/11/2026" até a data passar.
- Cota mensal por plano (fonte: migration 605): Básico 400 · Starter (`inicial`) 900 · Pro 2.600 · Business 30.000.
- `git commit` sempre com pathspec; nunca commitar `deno.lock` nem `docs/compliance/`; `eslint.config.js` é protegido por hook (não editar).
- Deploy de backend: grep dos imports de `_shared/`, md5 CRLF-normalizado contra o servidor, baseline de saúde antes e depois. Frontend: confirmar string literal no chunk publicado.

## Rulings

1. **Business mostra "30.000"** nas telas e e-mails (não "Sob consulta"): é o valor real e não existe override por organização para esta cota. Custo se errado: dar mais/menos cota a um Business exige migration e revisar as superfícies.
2. **Uma constante de data por camada, com teste de paridade**: `SITE_ENRICH_OPENS_AT` no frontend (`siteEnrichment.ts`) e no backend (`plan-limits.ts`), e a mesma data no banco (`site_enrich_config.effective_at`). Mudar a data = 3 lugares (documentado no runbook).
3. **Changelog**: releases com data futura ficam ocultas até a data (filtro por `Date.now()`); a entrada do enriquecimento (v1.13.0, 12/11/2026) nasce pronta. O changelog estava parado em 23/09, então entra também a v1.12.0 (API pública) — só com o que `docs/api/` prova.
4. **N8N**: remover o pacote (`integrations/n8n-nodes-dizpara`) e revogar o token de QA, depois de conferir o nome do token. A skill do Claude Code (`dizpara-leads`) fica. Recuperável pelo commit `34af92d5`.
5. **Fora desta entrega**: expor `instagram_url`/`facebook_url`/`linkedin_url`/`whatsapp_link` na API pública e nos webhooks (muda contrato; versão própria).
6. **Firewall de egress**: inspeção só-leitura primeiro; regra aplicada só com reversão automática agendada e checagem de saúde depois.

## Tarefas

- [x] T1 N8N: conferir e revogar o token de QA; remover o pacote e as referências (README de `integrations/`, `docs/api/README.md`, CLAUDE.md, `.dockerignore`).
- [x] T2 Constantes e paridade: `SITE_ENRICH_OPENS_AT`, `SITE_ENRICH_LIMITS` (front + `plan-limits.ts`), testes lendo a migration 605.
- [x] T3 `PLAN_FEATURE_MATRIX`: linha nova (alimenta Landing, Billing e os diffs de upgrade/downgrade).
- [x] T4 Cards de plano (Landing e Billing) e destaque na Landing.
- [x] T5 Diálogo de downgrade do Billing: nota da cota nova.
- [x] T6 E-mails: compra e troca de plano.
- [x] T7 Changelog com filtro por data.
- [x] T8 Docs: README, `docs/ARQUITETURA.md`, runbooks.
- [x] T9 Firewall de egress: inspeção, regra com reversão, verificação, runbook.
- [x] T10 Revisão independente, build + testes, deploy (front e back), conferência ao vivo, commit/push, memória.
