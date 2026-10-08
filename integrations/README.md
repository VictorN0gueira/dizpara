# integrations/

Conectores que consomem a **API pública** do DizPara (`https://api.dizpara.com/v1`, ver [docs/api/](../docs/api/README.md)). Nenhum deles toca no banco nem nas Edge Functions: tudo passa pela API, com token e escopos.

| Pasta | O que é | Estado |
|---|---|---|
| [`n8n-nodes-dizpara/`](n8n-nodes-dizpara/README.md) | Nó **DizPara** (leads, busca no Google Maps, campanhas) e gatilho **DizPara Trigger** (webhooks assinados) para o N8N | Pacote privado, **não publicado** |
| [`claude-skill-dizpara-leads/`](claude-skill-dizpara-leads/SKILL.md) | Skill do Claude Code que opera a API com as salvaguardas de cota, idempotência e LGPD | Copiar para `~/.claude/skills/` |

## Testes

A lógica pura do pacote N8N (`lib/api.ts`, `lib/signature.ts`) tem testes Vitest (`*.test.ts`) que rodam com a suíte da raiz: `pnpm test`. O `tsc` do pacote é separado: `cd n8n-nodes-dizpara && npm install && npm run typecheck`.

## Regras

- **Nunca** colar token real (`dzp_live_…`), segredo de webhook (`whsec_…`) ou IP de infraestrutura aqui: a pasta é versionada.
- Mudou uma rota ou um escopo da API? Regenere a tabela da skill: `python integrations/claude-skill-dizpara-leads/scripts/gen_reference.py` (lê `docs/api/openapi.json`) e confira o nó N8N (`lib/api.ts`, `buildRequest`).
- Publicar o pacote no npm ou abrir um repositório público é decisão do dono do produto; `package.json` está `private: true` e `UNLICENSED` de propósito.
- A pasta fica fora do build do frontend (`.dockerignore`).
