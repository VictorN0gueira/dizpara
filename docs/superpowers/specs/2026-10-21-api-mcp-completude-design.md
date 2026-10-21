# Completar a API pública + MCP da DizPara — Roteiro Mestre

## Intent e por quê

Hoje o servidor MCP (e a API pública REST que ele espelha, `api.dizpara.com/v1`) cobre bem **leads, formulários, grupos, tags e webhooks**, mas deixa de fora quase tudo que exige "montar algo complexo com muitas opções". O dono pediu para tornar o sistema **completo**: que um agente de IA consiga, via MCP, operar praticamente qualquer funcionalidade da DizPara — criar campanha inteira (com anti-ban, agendamento), buscar leads, gerenciar Radar, ler métricas do Dashboard, mexer em pipeline/smart-lists/templates, automações clássicas, calendário, notificações e configurações da org — **respeitando as mesmas regras do sistema** (cota, limite de plano, opt-out, pagamento em dia, isolamento por org).

Motivação concreta citada pelo dono: hoje, se um cliente pede pra IA "crie uma campanha", ela não tem nenhuma ferramenta pra isso — só pode operar (disparar/pausar/retomar) uma campanha já criada pela tela. O mesmo vale, em menor grau, para buscar leads com raio geográfico, gerenciar o Radar, e consultar métricas agregadas do Dashboard.

## Goals

- Cada funcionalidade relevante do app ganha uma rota REST pública + referência de documentação + tool MCP (gerada automaticamente da referência), reaproveitando sempre os MESMOS handlers/RPCs/Edge Functions que a tela usa.
- A maioria dos campos de cada nova rota é **opcional**, com default sensato (igual à tela) — só o mínimo estrutural é obrigatório.
- Cada fase entregue é testável e utilizável sozinha, com QA ao vivo em produção antes de avançar para a próxima.

## Non-goals (fora deste roteiro, por decisão explícita do dono)

- **Fluxos PLUS** (`flow-processor`, editor visual de fluxos) — a feature ainda será redesenhada; expor via API agora seria construir sobre algo que muda em breve. Revisitar depois.
- **Admin/superadmin**, **Auth** (login/cadastro), **Billing self-service** (trocar plano/cartão) e **LGPD destrutivo** (exportar/apagar a própria conta) — risco de uma IA de terceiro disparar ação financeira ou irreversível sem um passo humano explícito. Ficam só na tela.
- Automações clássicas (`trigger-processor`) continuam no escopo (Fase 7), só Fluxos PLUS fica de fora.

## Constraints (valem para toda fase)

- **Princípio inegociável do projeto:** a API pública e o MCP reaproveitam os MESMOS handlers/RPCs/Edge Functions que a tela usa — nunca um motor paralelo.
- O manifesto de tools do MCP (`supabase/functions/_shared/mcp/tools.generated.ts`) é gerado automaticamente das referências em `src/features/api/lib/reference/*` (`buildMcpToolManifest`, `src/features/api/lib/mcpTools.ts`). Toda fase entrega rota REST + referência de uma vez; a tool MCP some de graça.
- O gateway roda como `service_role`, sem JWT de usuário: `my_org_id()`/`auth.uid()` resolvem `NULL`. Toda RPC que a tela chama resolvendo org pela sessão precisa de uma variante `api_*(p_org_id, ...)` explícita (armadilha já documentada no CLAUDE.md) OU de um `GRANT EXECUTE ... TO service_role` quando a função já é `SECURITY INVOKER` sem dependência de sessão.
- Migrations com dry-run `BEGIN;`/`ROLLBACK;` via SSH; `REVOKE ALL ... FROM PUBLIC, anon, authenticated` + `GRANT ... TO service_role` explícito; confirmado com `has_function_privilege` nas 4 roles; `CREATE OR REPLACE FUNCTION` sempre colando a definição VIVA (`pg_get_functiondef`), nunca a última migration que menciona a função.
- Toda rota de escrita filtra `.eq('org_id', ctx.orgId)` em toda query; toda rota que devolve lead/PII em massa chama `assertCanExportLeads(ctx)`.
- Revisões obrigatórias (`security-reviewer`, `database-reviewer`, `code-reviewer`) antes do deploy: MAJOR/MINOR fecha sem exceção.
- Deploy backend por SSH: `_shared/*` antes do `index.ts`, md5 conferido repo×servidor; QA ao vivo em produção real via chamada MCP de verdade.

## Fases (visão geral — cada uma ganha seu próprio plano de implementação)

1. **Criar campanha** (`POST /v1/campaigns`) — ver `docs/superpowers/plans/2026-10-21-campaigns-create-api-mcp.md`.
2. **Raio na busca + Radar** (monitores CRUD + triagem) — pré-requisito de segurança: corrigir o gap de ritmo em `collect-leads` (`radar_monitor_id` sem checar `next_scan_at`/lock) antes de expor qualquer coisa de Radar.
3. **Dashboard/Analytics agregados** — toda RPC envolvida precisa de variante `api_*(p_org_id, ...)` (nenhuma delas aceita org explícita hoje).
4. **Pipeline-write + Smart-Lists-write + Templates-write** — fecha as 3 áreas hoje só-leitura.
5. **Notificações + Calendário**.
6. **Configurações da organização** (membros/permissões, e-mail/SMTP) — revisão de segurança reforçada (toca controle de acesso).
7. **Automações clássicas** (`trigger-processor` só; Fluxos PLUS fica fora).

## O que fica a cargo de quem implementa cada fase

- A pesquisa detalhada de schema/RPC de cada fase 2-7 (ainda não feita em profundidade, exceto Fases 1-3 já pesquisadas) — ver os achados já registrados no plano mestre anterior (memória `project_mcp_quota_completeness_followup_2026_10_21` e a conversa que originou este documento).
- Os detalhes exatos de validação/campos de cada rota nova, seguindo o padrão já estabelecido (ver `supabase/functions/_shared/api/routes/groups.ts` como modelo de referência de rota de escrita completa).
