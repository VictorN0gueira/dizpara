# IA qualificadora por tools (function-calling) — Design

**Plano 2 de 3** do pedido original de evolução do pipeline de leads (Plano 1, colunas de pipeline dinâmicas, já concluído e deployado em 2026-10-01). Plano 3 (follow-up por coluna) é escopo separado, não coberto aqui.

## Contexto

Hoje a IA qualificadora reativa (`trigger-processor/index.ts`, `actionAiQualifyLead`) chama a OpenAI (`gpt-4o`, fetch cru, sem SDK, sem function-calling) com uma única mensagem de texto, recebe um JSON de classificação de **intenção** (`interesse|negativo|bot|neutro|suspeito`) e executa uma ação **fixa** no código a partir desse rótulo: `interesse`→`qualificado`+tag, `negativo`→`descartado`+tag, `bot`/`suspeito`→só tag, `neutro`→nada. O prompt nunca lista os estágios do pipeline.

O Plano 1 tornou o pipeline dinâmico: `leads.status` aceita os 5 estágios de sistema (`novo/em_contato/qualificado/descartado/vendido`, significado fixo) ou qualquer estágio **customizado** ativo da org (tabela `pipeline_stages`, validado por trigger). A IA, do jeito que está hoje, não tem como mover um lead pra um estágio customizado — só conhece os 2 destinos fixos do seu código.

O usuário quer que a IA passe a **decidir** a ação via function-calling (tools), com regras configuráveis por estágio (inspirado nos prints de um sistema de referência: toggle mestre "Permitir manipular pipelines" + modal de regras por estágio com checkboxes de capacidade + instrução livre).

## Decisões de escopo (confirmadas com o usuário nesta sessão)

1. **Só organizar o CRM, nunca enviar mensagem.** A IA continua 100% "operadora" — classifica e usa tools pra mover estágio/tag/nota/editar campo. Enviar mensagem continua sendo decisão humana ou de automação configurada à parte. Isso elimina toda a camada de risco de janela-de-24h/template/LGPD-por-envio — essas regras continuam só nos motores de disparo, inalteradas.
2. **Regras por estágio**, não por "pipeline" (o DizPara só tem 1 conjunto de estágios por org, não múltiplos pipelines nomeados — o seletor de pipeline dos prints de referência não se aplica aqui).
3. **Mesmo provedor/modelo**: OpenAI `gpt-4o`, mesma chamada `fetch` cru já existente — só adiciona o array `tools` e troca o parse de `content` (JSON texto) pra `tool_calls`. Sem SDK, sem trocar de provedor.
4. **Rollout**: o código vai pra todo mundo que já tem a automação de IA habilitada (pro/business) — mas o comportamento só muda pra quem **ligar** o novo toggle (default `false`). Não é um "gate de staging" extra — é a própria feature (o toggle já é a UI pedida), só que desligado por padrão protege quem já usa a IA hoje de qualquer mudança de comportamento não-intencional.
5. **"Cliente" nos requisitos de erro = o dono da conta DizPara** (o lead no WhatsApp nunca vê nada disso, já que a IA não manda mensagem).

## Arquitetura

### Fluxo: uma chamada, múltiplas tools, sem loop conversacional

Quando `organizations.ai_pipeline_tools_enabled = true` pra uma org, `actionAiQualifyLead` monta o array `tools` dinamicamente a partir da regra do **estágio atual do lead** (tabela `ai_pipeline_stage_rules`, ver schema abaixo) e inclui esse array na MESMA chamada `fetch` que já existe. O modelo decide, numa única resposta, zero ou mais `tool_calls` — não há round-trip de volta pro modelo com o resultado das tools (não precisa: nenhuma resposta textual precisa ser gerada depois, já que a IA nunca fala com o lead). Executamos cada `tool_call` retornada (até um teto de segurança) e terminamos.

Quando o toggle está `false` (default, inclusive pra quem já usa a IA hoje), `actionAiQualifyLead` roda **exatamente como hoje** — zero `tools` no array, mesmo parse de JSON texto, zero mudança de comportamento ou de custo.

### As 5 tools

Cada uma é um wrapper fino em cima de uma RPC/padrão que já existe — a IA nunca escreve direto no banco:

| Tool | Parâmetros | Implementação por trás |
|---|---|---|
| `mover_estagio_pipeline` | `status` (enum montado na hora com os estágios ativos da org), `motivo` (texto curto) | Mesma lógica de `actionChangeStatus` — `isAllowedLeadStatus` + `UPDATE ... .neq('status', novo)` anti-recorrência |
| `aplicar_tag` | `tag` | `add_lead_tag_atomic(p_lead_id, p_org_id, p_tag)` |
| `remover_tag` | `tag` | `remove_lead_tag_atomic(p_lead_id, p_org_id, p_tag)` |
| `registrar_nota` | `nota` | `append_lead_ai_note_atomic(p_lead_id, p_org_id, p_entry)` (mesmo formato estruturado de `_shared/ai-notes.ts`) |
| `editar_lead` | `campo` (enum fixo), `valor` | `UPDATE leads SET <campo> WHERE ...` com allowlist — **novo** em `trigger-processor` (hoje só `flow-processor` tem `ALLOWED_LEAD_WRITE_FIELDS`; replicar o mesmo padrão lá, mesma lista de campos: `name, email, phone, city, category, notes`) |

Nome de cada tool é definitivo a partir da primeira publicação — nunca renomear depois (contrato de fio com o modelo e com qualquer log histórico).

**A IA sempre sabe o que pode fazer, por dois mecanismos:**
1. O `enum` de `mover_estagio_pipeline.status` é montado na hora da chamada com os slugs **realmente ativos** daquela org (via a mesma fonte que `isAllowedLeadStatus` consulta) — o modelo não consegue "inventar" um estágio que não existe, a ferramenta em si já restringe. A `description` da tool lista o nome amigável (`label`) de cada slug.
2. O prompt ganha uma seção nova: nome do estágio atual do lead, a instrução específica configurada pra esse estágio (se houver) e quais das 4 capacidades estão ligadas ali — reforça em texto livre o que o schema já restringe estruturalmente.

### Dados: toggle + regras por estágio

```sql
-- organizations: toggle mestre, default false (comportamento atual não
-- muda pra ninguém até a própria org ligar explicitamente).
ALTER TABLE organizations ADD COLUMN ai_pipeline_tools_enabled boolean NOT NULL DEFAULT false;

-- Regras por (org, estágio) -- um estágio sem linha aqui cai no default
-- sensato descrito abaixo, não quebra nem fica "sem regra".
CREATE TABLE ai_pipeline_stage_rules (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  status text NOT NULL, -- slug do estágio (sistema ou customizado), não FK física (estágio de sistema pode não ter linha em pipeline_stages)
  instructions text, -- livre, até 500 chars (mesmo limite dos prints de referência)
  can_move_stage boolean NOT NULL DEFAULT true,
  can_tag boolean NOT NULL DEFAULT true,
  can_edit_lead boolean NOT NULL DEFAULT true,
  can_add_note boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, status)
);
```

**Default pra estágio sem regra configurada** (comum logo que a org liga o toggle, antes de configurar tudo): todas as 4 capacidades ligadas + instrução genérica equivalente ao comportamento atual (interesse claro → mover pra um estágio `kind='ganho'`; negativo claro → `kind='perda'`) — preserva continuidade comportamental até o usuário customizar.

As tools oferecidas na chamada da OpenAI são filtradas pelas 4 flags da regra do estágio **atual** do lead — se `can_edit_lead=false` ali, `editar_lead` nem entra no array `tools`, o modelo não tem como chamá-la (restrição estrutural, não só checagem pós-facto).

### Tratamento de erro e resiliência

Falha de tool nunca aparece pro usuário do painel (o lead nunca vê nada de qualquer forma, já que a IA não manda mensagem) — fica registrada só em log de servidor (mesmo padrão de `logError`/`console.error` já usado em todo o `trigger-processor`, visível em `/admin/sistema`), sem interromper nem alarmar o dono da conta. Isso é distinto da tool `registrar_nota` (que é o próprio MODELO quem decide chamar, vira uma nota visível no lead) — uma falha de tool nunca gera uma "nota sobre a falha" visível no lead, só o log técnico.

Duas classes de falha, tratamento diferente:
- **Transitória** (erro de rede/timeout no banco, não uma rejeição de regra de negócio): retry com backoff curto — até 3 tentativas (ex.: 300ms, 800ms, 1,5s), no máximo ~2-3s a mais no total. Cabe folgado no tempo da Edge Function.
- **Lógica** (ex.: tentou mover pra um estágio excluído entre o prompt ser montado e a tool rodar, ou campo fora da allowlist): **não retry** — o resultado seria o mesmo sempre; retry aqui só desperdiçaria o teto de tentativas à toa. Registra uma vez e segue.

Distinção técnica entre as duas: erro vindo de exceção Postgres com um `ERRCODE` de regra de negócio conhecido (`invalid_parameter_value`, `check_violation`, `insufficient_privilege`) é lógico; qualquer outro erro (timeout, conexão) é transitório.

**Tetos de segurança** (sem rate-limit dedicado novo — os limites já existentes já cobrem o cenário):
- Máx. 5 `tool_calls` executadas por mensagem (trava resposta patológica do modelo).
- Tools rodam no nosso banco, não são chamada paga — não consomem cota de IA adicional; só a própria chamada à OpenAI consome `ai_weekly_quota` (já existente, inalterado).
- O backoff curto entre retries já auto-limita a taxa de tentativas dentro de uma única execução.

### Custo e visibilidade no superadmin

Custo em si já é automático — mais tokens (schema das tools + resposta maior) = mais custo, capturado pelo mesmo `calculateAiCost`/`ai-pricing.ts` de sempre, sem lógica nova.

Extensão pra rastrear **se** uma chamada usou tools:
```sql
ALTER TABLE ai_usage_log ADD COLUMN tools_called text[];
```
`logAiUsage()` ganha parâmetro opcional `toolsCalled?: string[]`; `actionAiQualifyLead` passa o array de nomes das tools realmente invocadas (vazio/null se nenhuma). `AiUsagePanel.tsx` (painel `/admin/sistema`) ganha uma métrica nova: quantas chamadas de "Qualificação automática" usaram tools e o custo agregado delas, separado do que já existe hoje.

## Fora de escopo (decidido explicitamente)

- IA enviar mensagem pro lead (`send_message`-like tool) — risco e escopo muito maiores, fica de fora.
- Múltiplos pipelines nomeados por org — hoje só existe 1 conjunto de estágios por org.
- Plataforma de agente completa (versionamento de prompt, worker separado, `ai_runs`, teto de custo configurável por admin) — fora de escopo, é "incremental" sobre o motor reativo existente.
- Loop conversacional multi-turno com o modelo — uma chamada, múltiplas tools na mesma resposta, sem round-trip.
- Rate-limit dedicado novo — os limites já existentes (cota semanal de IA + teto de 5 tools/mensagem) já cobrem o cenário.

## Testes

- Unitários: `buildToolsForStage(rule, activeStages)` (monta o array `tools` certo a partir da regra + enum dinâmico), parse de `tool_calls` da resposta da OpenAI (fixture mockada), classificação de erro transitório vs. lógico.
- Integração: `editar_lead` novo em `trigger-processor` com a mesma allowlist de campos do `flow-processor` — mesmo teste de "campo fora da lista rejeitado" já usado lá.
- Verificação ao vivo (org de teste "DizPara Admin"): ligar o toggle, configurar uma regra num estágio customizado, mandar mensagem de teste com intenção clara, confirmar que o modelo chama `mover_estagio_pipeline` com o estágio certo e o lead realmente muda de coluna no Kanban; testar um estágio com `can_edit_lead=false` e confirmar que a tool não aparece/não é chamável; confirmar no `AiUsagePanel` que a chamada aparece com `tools_called` preenchido.
