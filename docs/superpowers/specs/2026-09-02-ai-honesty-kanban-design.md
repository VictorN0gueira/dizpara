# IA Mais Honesta + Selo de Avaliação no Kanban — Design

## Contexto

Depois do redesenho das Anotações da IA e do contexto de negócio (specs anteriores desta mesma data), o usuário testou "Qualificar por IA" ao vivo em produção e notou um padrão: a IA tende a encontrar algo positivo em praticamente todo lead testado, mesmo quando o perfil é só mediano. Pedido do usuário, verbatim:

> "Deixar a IA mais realista, ela deve ser sincera, nao pode ficar passando a mao na cabeca do uusario... nao precisa sempre dar pontos positivos, ela deve e pode ser realista na sua avaliação, se vale ou nao apena investir naquele lead, porem deixando por conta do usuario ser quer qualificar ou nao, mas deixando claro (por tag ou nao, igual ja temos quando eh qualificado) que nao vale a pena falar com aquele lead."

Junto, um segundo problema real: a avaliação da IA (badge, cor, recomendação) só aparece na tela de Leads (`AiNoteCard` dentro de `LeadDetailModal`) — no Kanban (Pipeline), o único indício é um selo roxo genérico (`AiQualifierBadge`) que só aparece quando existe uma tag específica nas tags do lead, e essa tag só é gravada quando a confiança da IA é ≥ 75%. Abaixo disso — ou quando a classificação é "neutro" — nenhum selo aparece, deixando um lead avaliado (mas mediano) visualmente idêntico a um lead nunca avaliado.

**Decisão de escopo** (via brainstorming): o pedido original do usuário incluía também especialidade multi-select e novos segmentos de negócio — decompostos numa frente separada (Frente B), fora deste documento.

## Mudança 1 — Prompt mais honesto (as 3 Edge Functions)

Cada uma das 3 funções de qualificação por IA (`qualify-leads-manual`, `classify-lead-responses`, `trigger-processor`/`ai_qualify_lead`) ganha um novo parágrafo de instrução, inserido logo após a primeira linha do prompt (antes de qualquer outra regra, antes do bloco `${businessContext}` já existente). Ataca a causa raiz — o viés de "sempre encontrar algo bom pra dizer" — em vez de mexer no corte de confiança de 75% já usado pra decidir se uma tag é gravada, que **permanece inalterado**.

Texto adaptado ao vocabulário de cada função:

**`qualify-leads-manual`** (vocabulário `promissor|fraco|neutro`), inserido entre a linha de abertura e `${businessContext}Dados do lead:`:
```
Você é cético por padrão — não existe pressão pra encontrar algo positivo em todo perfil. Muitos leads são genuinamente medianos ou fracos, e dizer isso claramente (classificação "fraco", com confiança alta se a evidência apoiar) é tão valioso quanto identificar um bom lead. Só classifique como "promissor" se houver evidência REAL e forte nos dados objetivos abaixo. Não arredonde pra cima: avaliação mediana, poucos dados ou nenhum sinal de encaixe não vira "promissor" só por existir.
```

**`classify-lead-responses`** (vocabulário `interessado|sem_interesse|duvida|neutro`), inserido entre a linha de abertura e `${businessContext}Histórico da conversa (mais antiga primeiro):`:
```
Você é cético por padrão — não existe pressão pra encontrar interesse em toda resposta. Muitas respostas são genuinamente evasivas ou desinteressadas, e dizer isso claramente (classificação "sem_interesse", com confiança alta se a evidência apoiar) é tão valioso quanto identificar interesse real. Só classifique como "interessado" se houver evidência REAL e clara na mensagem. Não arredonde pra cima: uma resposta educada mas vaga não vira "interessado" só por ser educada.
```

**`trigger-processor`** (vocabulário `interesse|negativo|bot|neutro|suspeito`), inserido entre a linha de abertura e o bloco "PRINCÍPIO ABSOLUTO" já existente (que trata de dúvida genuína → "neutro" — não conflita, é complementar):
```
Você é cético por padrão — não existe pressão pra encontrar interesse em toda conversa. Muitas conversas são genuinamente mornas ou negativas, e dizer isso claramente (classificação "negativo", com confiança alta se a evidência apoiar) é tão valioso quanto identificar interesse real. Só classifique como "interesse" se houver evidência REAL e clara na conversa. Não arredonde pra cima: silêncio, respostas monossilábicas ou educação genérica não viram "interesse" só por não serem hostis.
```

**Fora de escopo desta mudança**: nenhuma das 3 funções ganha novo poder de mover o status do pipeline. `qualify-leads-manual` e `classify-lead-responses` continuam nunca alterando status (decisão humana, regra já estabelecida). `trigger-processor` continua sendo o único que pode mover pra `descartado`/`qualificado`, com o mesmo critério de hoje — a honestidade afeta a qualidade do texto/tag gerado, não o comportamento de mudança de status.

## Mudança 2 — Selo de avaliação no Kanban

`AiQualifierBadge` (em `src/features/pipeline/components/LeadCardParts.tsx`) muda de fonte de dados e de aparência:

**Hoje:**
```tsx
export function AiQualifierBadge({ tags }: { tags: string[] }) {
  const aiTag = tags.find(t => t in AI_TAG_META)
  if (!aiTag) return null
  return (
    <span title={AI_TAG_META[aiTag]} className="... bg-violet-100 dark:bg-violet-950/50 ...">
      <Robot size={10} weight="fill" className="text-violet-600 dark:text-violet-400" />
    </span>
  )
}
```

**Depois:**
- Recebe `aiNotes: AiNoteEntry[] | null` (de `lead.ai_notes`, já existe no tipo `DbLead`) além de `tags`.
- Usa a entrada **mais recente** de `aiNotes` (`aiNotes[aiNotes.length - 1]`) como fonte — aparece sempre que existe pelo menos uma entrada, independente de ter virado tag ou não. Isso resolve diretamente a lacuna: um lead avaliado como mediano (sem tag, hoje invisível) passa a mostrar o selo cinza.
- Cor do ícone e do fundo seguem o `sentimento` da entrada (🟢 positivo / ⚪ neutro / 🔴 negativo) — reaproveitando exatamente a paleta `SENTIMENT_META` já definida em `AiNoteCard.tsx` (será exportada de lá e importada aqui, mesmo padrão cross-feature já usado por `LeadScoreBadge`/`LeadQualitySignals` neste mesmo arquivo).
- Tooltip (`title`) mostra a `recomendacao` da entrada mais recente, em vez do rótulo genérico fixo (`AI_TAG_META[tag]`) — conteúdo real e específico do lead, não um texto estático repetido em todo card.
- Entrada com `origem: 'legado'` (sem `sentimento`/`recomendacao`): trata como neutro (cinza) e mostra o `texto_legado` truncado no tooltip — mesmo tratamento simplificado que `AiNoteCard` já dá a esse caso.
- Sem nenhuma mudança de layout, tamanho ou posição — mesmo espaço de 4x4 já ocupado no cabeçalho do card.

`AI_TAG_META` continua existindo (ainda usado por `LeadTagsFooter` pra filtrar tags de IA do rodapé de tags do card) — só `AiQualifierBadge` deixa de depender dele como fonte primária.

## Testes

- Teste unitário (vitest) da lógica de resolução do badge: entrada mais recente com sentimento positivo/neutro/negativo → cor e ícone corretos; entrada `legado` → tratado como neutro; `ai_notes` vazio ou nulo → não renderiza nada; múltiplas entradas → usa sempre a última, não a primeira.
- Verificação manual pós-deploy: comparar o mesmo lead nas telas de Leads (`AiNoteCard`) e Pipeline (Kanban) e confirmar que a cor do selo bate com o sentimento mostrado no card de Leads; testar em pelo menos 2 leads reais (um que teria ficado sem tag hoje por confiança < 75%, pra confirmar que agora aparece).

## Fora de escopo

- Não implementa a Frente B (especialidade multi-select, novos segmentos como Desenvolvedor) — spec/plano separados.
- Não adiciona nenhuma tag ou vocabulário de classificação novo — reaproveita promissor/fraco/neutro (e equivalentes das outras 2 funções) com mais honestidade, não um rótulo novo tipo "não recomendado".
- Não muda o corte de confiança de 75% usado pra decidir se uma tag é gravada.
- Não muda o comportamento de `trigger-processor` mover ou não o status do pipeline.
