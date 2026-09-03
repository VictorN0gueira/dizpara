# Especialidade Múltipla + Segmento de Tecnologia — Design

## Contexto

Depois da Frente A (IA mais honesta + selo no Kanban, já em produção), o usuário testou a tela de Configurações e apontou 2 lacunas reais na taxonomia de segmento de negócio (Frente B, já prevista desde o brainstorming anterior):

> "2 - Na parte de segmentos e especialidades voce nao adicionou desenvolvedor (front, back, automacao e IA e etc) e nem nada de tecnologia
> 3 - Nao esta sendo possivel selecionar mais de uma especialidade"

Hoje `organizations.business_segment`/`business_subsegment` (migration 457) são colunas `text` **singulares** — só dá pra marcar um segmento e uma especialidade por vez — e a taxonomia (`src/shared/data/businessSegments.ts`, mirrorada em `supabase/functions/_shared/business-segments.ts`) não tem nenhum segmento de tecnologia/desenvolvimento.

## Mudança 1 — Novo segmento "Desenvolvedor/Tecnologia"

Adicionado à taxonomia (19º segmento fixo, antes do "Outro"):

| Segmento (chave) | Especialidades |
|---|---|
| `desenvolvedor` — Desenvolvedor/Tecnologia | `frontend` Frontend · `backend` Backend · `mobile` Mobile · `devops_infraestrutura` DevOps/Infraestrutura · `automacao_ia` Automação/IA · `outro` Outro |

Ícone: `Code` (Phosphor), adicionado ao mapa `BUSINESS_SEGMENT_ICONS` em `src/shared/data/businessSegmentIcons.ts`. Segmento adicionado igualmente aos dois arquivos mirrorados (frontend e Deno), mesma convenção já usada pelos outros 18.

## Mudança 2 — Especialidade múltipla (modelo de dados)

**Segmento continua single-select** (uma pill ativa por vez, 19 + Outro) — só a especialidade vira múltipla escolha.

`organizations.business_subsegment` (`text`) vira `business_subsegments` (`text[]`). Migration (próximo número livre, 458):
1. Adiciona `business_subsegments text[]`.
2. Backfill: `UPDATE organizations SET business_subsegments = ARRAY[business_subsegment] WHERE business_subsegment IS NOT NULL`.
3. Remove `business_subsegment`.

`business_subsegment_custom` (texto único) permanece sem mudança de tipo — usado quando `'outro'` está **presente no array** `business_subsegments`, já que só existe um campo de texto livre por vez mesmo marcando "Outro" junto de especialidades fixas (decisão do usuário: "Outro" convive com as demais, não é exclusivo).

RPC `update_org_business_context` muda a assinatura: `p_subsegment text` → `p_subsegments text[]`. Validação server-side: se `'outro'` estiver em `p_subsegments`, `p_subsegment_custom` não pode ser vazio (mesma regra de hoje, só que checando presença no array em vez de igualdade). RPC `update_org_business_segment` (parcial, usada pelo `OnboardingChecklist`) **não muda** — nunca tocou em sub-segmento.

`buildBusinessContext` (`supabase/functions/_shared/business-context.ts`) ganha `resolveSubsegmentLabels` (plural) — resolve cada chave do array pro rótulo correspondente (ou pro texto customizado, se for `'outro'`), retornando a lista já formatada. A linha do prompt vira:
```
Segmento: Desenvolvedor/Tecnologia > Frontend, Backend, Automação/IA
```
Instrução explícita adicionada ao prompt das 3 Edge Functions: "o negócio atua em TODAS as especialidades listadas acima, não apenas na primeira — considere cada uma delas na análise."

**Sem limite de quantidade de especialidades marcadas** (decisão do usuário) — a responsabilidade de a IA lidar bem com várias fica inteiramente na instrução do prompt acima, não numa restrição de UI.

## Mudança 3 — UI em Configurações

Pills de "Especialidade" (`src/features/settings/Settings.tsx`) deixam de ser exclusivas (uma ativa por vez) e passam a alternar independentemente ao clicar — várias podem ficar ativas ao mesmo tempo, incluindo `"Outro"` junto com fixas. Marcar `"Outro"` revela o campo de texto de 60 caracteres (sem desmarcar as demais); desmarcar `"Outro"` esconde o campo e limpa o texto customizado. Label do bloco ganha o texto: "Especialidade (opcional, pode marcar mais de uma)".

`handleSelectSegment`/`handleSelectSubsegment` (atualmente troca de único valor) viram `handleToggleSubsegment(key)`: adiciona/remove `key` do array `businessSubsegments`; ao trocar de **segmento**, o array de especialidades é zerado (comportamento já existente, só adaptado de valor único pra array vazio).

`OnboardingChecklist.tsx` não muda — nunca teve seletor de especialidade, só de segmento; o novo segmento "Desenvolvedor/Tecnologia" já aparece lá automaticamente por vir da mesma lista `BUSINESS_SEGMENTS` compartilhada.

## Testes

- Testes unitários (Deno) para `resolveSubsegmentLabels`: array vazio, 1 item, múltiplos itens fixos, item `'outro'` misturado com fixos, chave desconhecida ignorada.
- Teste de `buildBusinessContext` com múltiplas especialidades — confirma a formatação `"X, Y, Z"` na linha do prompt.
- Verificação manual pós-deploy: marcar 3+ especialidades (incluindo "Outro") num segmento, salvar, recarregar, confirmar persistência; rodar "Qualificar por IA" e confirmar que a nota gerada referencia mais de uma especialidade quando fizer sentido pro lead.

## Fora de escopo

- Segmento continua single-select — só especialidade vira múltipla.
- Não adiciona limite de quantidade de especialidades marcadas.
- Não muda `OnboardingChecklist.tsx` nem a RPC parcial `update_org_business_segment`.
- Não adiciona outros segmentos além de "Desenvolvedor/Tecnologia" nesta rodada.
