# integrations/

Conectores que consomem a **API pública** do DizPara (`https://api.dizpara.com/v1`, ver [docs/api/](../docs/api/README.md)). Nenhum deles toca no banco nem nas Edge Functions: tudo passa pela API, com token e escopos.

| Pasta | O que é | Estado |
|---|---|---|
| [`claude-skill-dizpara-leads/`](claude-skill-dizpara-leads/SKILL.md) | Skill do Claude Code que opera a API com as salvaguardas de cota, idempotência e LGPD | Copiar para `~/.claude/skills/` |

> Havia também um pacote de nós do N8N (`n8n-nodes-dizpara`). Foi **removido em 08/10/2026** por decisão do dono: quem usa o N8N continua integrando pelo nó **HTTP Request** (ver [docs/api/README.md](../docs/api/README.md#n8n)). O código segue no histórico do git (`git checkout 34af92d5 -- integrations/n8n-nodes-dizpara`).

## Regras

- **Nunca** colar token real (`dzp_live_…`), segredo de webhook (`whsec_…`) ou IP de infraestrutura aqui: a pasta é versionada.
- Mudou uma rota ou um escopo da API? Regenere a tabela da skill: `python integrations/claude-skill-dizpara-leads/scripts/gen_reference.py` (lê `docs/api/openapi.json`).
- A pasta fica fora do build do frontend (`.dockerignore`).
