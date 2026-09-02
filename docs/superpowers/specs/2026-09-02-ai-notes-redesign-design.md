# Redesenho das Anotações da IA — Design

## Contexto

O DizPara grava um histórico de qualificações automáticas por IA em `leads.ai_notes` (`text` plano, até 10 entradas, uma por linha — `_shared/ai-notes.ts`). Três Edge Functions escrevem nesse campo:

- `qualify-leads-manual` — qualificação de PERFIL sob demanda (botão "Qualificar por IA" na tela de Leads). Vocabulário: `promissor|fraco|neutro`. Nunca altera o status do pipeline.
- `classify-lead-responses` — reage a uma RESPOSTA de WhatsApp recebida. Vocabulário: `interessado|sem_interesse|duvida|neutro`. Nunca altera o status do pipeline.
- `trigger-processor` (função `ai_qualify_lead`) — reage a um evento/gatilho de automação. Vocabulário: `interesse|negativo|bot|neutro|suspeito`. É a única que **pode** alterar o status do pipeline.

**Problema real**: as 3 funções pedem à IA (`gpt-4o-mini`) um JSON com `"reason":"1 frase em português"`. Isso converge pra frases quase idênticas entre leads com perfil parecido (ex.: nota alta + muitas avaliações sempre produz "Avaliação alta com muitas avaliações indica bom potencial..."). Além disso, `noteText` faz `result.reason.replace(/\n/g, ' ')` — remove ativamente qualquer quebra de linha antes de gravar — e `appendAiNote` trata cada linha do texto como uma entrada separada do histórico (`trimmed.split('\n')`), então não dá pra ter uma anotação multi-linha sem quebrar a lógica de limite de 10 entradas.

**Objetivo** (pedido explícito do usuário): anotações mais elaboradas, específicas por lead (citando dados reais, não generalizando), bem formatadas visualmente — com qualidade de apresentação alta ("bonito, completo, bem completinho, pra trazer credibilidade pro cliente").

## Modelo de dados

`leads.ai_notes` muda de `text` para `jsonb` (array de objetos, mais recente por último, teto de 10 entradas — mesma lógica de corte de `appendAiNote`, adaptada pra operar sobre array).

Schema de cada entrada:

```ts
interface AiNoteEntry {
  data: string           // ISO 8601, ex: "2026-09-02T15:03:00-03:00"
  origem: 'perfil' | 'resposta_whatsapp' | 'gatilho' | 'legado'
  classificacao: string | null   // valor cru da IA (vocabulário varia por origem); null pra entradas legadas
  sentimento: 'positivo' | 'neutro' | 'negativo' | null  // normalizado — define a cor do badge
  confianca: number | null       // 0.0–1.0; null pra entradas legadas
  pontos_fortes: string[]        // até 4 itens; [] se vazio
  pontos_atencao: string[]       // até 3 itens; [] se vazio
  recomendacao: string | null    // 1 frase; null pra entradas legadas
  altera_pipeline: boolean       // true só quando a origem é "gatilho" E moveu o status
  texto_legado: string | null    // preenchido SÓ pra origem "legado" — a linha original do texto antigo
}
```

### Migração

Nova migration (próximo número livre em `supabase/migrations/`):

1. Adiciona coluna `ai_notes_v2 jsonb` (nome temporário durante a transição — ver Fase de implementação).
2. Backfill: para cada lead com `ai_notes` não nulo, faz `split('\n')` do texto antigo (mesma lógica de fronteira de entrada que `appendAiNote` já usa hoje) e grava cada linha como um objeto `{origem: 'legado', texto_legado: <linha>, classificacao: null, sentimento: null, confianca: null, pontos_fortes: [], pontos_atencao: [], recomendacao: null, altera_pipeline: false, data: <updated_at do lead, como aproximação>}`.
3. Depois que as 3 Edge Functions estiverem publicadas escrevendo em `ai_notes_v2`, uma migration de limpeza renomeia `ai_notes_v2` → `ai_notes` (dropando a coluna `text` antiga). Isso evita janela de indisponibilidade: as duas colunas coexistem durante o deploy.

## Backend — as 3 Edge Functions

Todas passam a pedir o mesmo formato de campos da IA (facilita o parser e o componente único do frontend), variando só o vocabulário de `classification` e o **contexto** da instrução:

```json
{
  "classification": "<vocabulário específico da função>",
  "confidence": 0.0,
  "pontos_fortes": ["até 4 itens — cada um DEVE citar um dado concreto fornecido (número exato, categoria, cidade, idade da empresa, trecho da mensagem etc.)"],
  "pontos_atencao": ["0 a 3 itens, mesma exigência de citar dado concreto"],
  "recomendacao": "1 frase prática de próximo passo"
}
```

**Instrução nova, comum às 3**: proibir generalização — "nunca escreva uma frase que poderia se aplicar a qualquer lead; cada ponto forte ou de atenção precisa referenciar um dado específico dos fornecidos acima". É essa instrução que quebra a mesmice, mais do que a estrutura em si.

Mudanças por função:

| Função | Vocabulário `classification` | Contexto da análise |
|---|---|---|
| `qualify-leads-manual` | `promissor\|fraco\|neutro` | Perfil capturado (Google Maps, CNPJ, notas do vendedor) — igual hoje |
| `classify-lead-responses` | `interessado\|sem_interesse\|duvida\|neutro` | Sinais de interesse/objeção/resposta automática NA MENSAGEM recebida |
| `trigger-processor` (`ai_qualify_lead`) | `interesse\|negativo\|bot\|neutro\|suspeito` | Evento de gatilho; grava `altera_pipeline: true` quando o código efetivamente move o status |

**Tabela de mapeamento `classification` → `sentimento`** (aplicada em código, não pela IA):

```ts
const SENTIMENT_MAP: Record<string, 'positivo' | 'neutro' | 'negativo'> = {
  promissor: 'positivo', interessado: 'positivo', interesse: 'positivo',
  fraco: 'negativo', sem_interesse: 'negativo', negativo: 'negativo', bot: 'negativo', suspeito: 'negativo',
  neutro: 'neutro', duvida: 'neutro',
}
```

**Validação defensiva** (a IA pode não seguir o formato à risca): `pontos_fortes`/`pontos_atencao` que não vierem como array de strings viram `[]`; corta em 4 e 3 itens respectivamente mesmo se a IA mandar mais; `recomendacao` ausente vira `null` (card não mostra a seção).

`max_tokens` sobe de 150–200 pra 500 nas 3 (resposta bem mais rica). `temperature` continua 0 — a variedade vem da exigência de citar dados específicos, não de aleatoriedade.

## Frontend — componente do card

Novo componente `src/features/leads/components/AiNoteCard.tsx`, substituindo o bloco de texto plano em `LeadDetailModal.tsx:1089-1107`.

**Layout** (reaproveitando o padrão de badge já usado em `LeadScoreBadge.tsx` — pill `rounded-full` com `bg`/`text`/`border` por tier, e o gradiente de marca já usado no badge "IA" existente, `linear-gradient(135deg, #0A0A93 0%, #008BFE 50%, #09C0E0 100%)`):

```
┌─────────────────────────────────────────────────┐
│  🟢 Promissor · 90%          02/09/2026, 15:03  │
│                                                    │
│  Pontos fortes                                    │
│  ✓ Avaliação 4.8 com 156 avaliações               │
│  ✓ Categoria "Restaurante" condiz com a busca     │
│  ✓ Empresa ativa há 8 anos, capital R$ 50.000     │
│                                                    │
│  Pontos de atenção                                │
│  ⚠ Sem histórico de WhatsApp ainda                │
│                                                    │
│  ▎Recomendação: Alta prioridade de contato        │
│                                                    │
│  Não altera o status do pipeline — decisão humana │
└─────────────────────────────────────────────────┘
```

- Badge de sentimento: 🟢 verde / ⚪ cinza / 🔴 vermelho — cores herdadas da paleta semântica já usada no app (mesmo espírito de `TIER_META` em `leadScoring.ts`), não uma paleta nova.
- "Pontos de atenção" some inteiro quando `pontos_atencao.length === 0`.
- "Recomendação" é um destaque leve — borda colorida à esquerda + fundo levemente tintado (`border-l-2` + `bg-muted/20`), não uma caixa fechada — evita efeito "caixa dentro de caixa".
- `altera_pipeline: true` troca a linha final por "🔀 Moveu o lead no funil".
- Entrada `origem: 'legado'`: card simplificado — sem badge colorido (cinza neutro), sem seções de pontos fortes/atenção, só o `texto_legado` com uma etiqueta discreta "Anotação anterior ao redesenho".

**Robustez de layout** (pedido explícito): todo item de lista com `break-words`; cabeçalho (badge + confiança + data) com `flex-wrap` pra não estourar em tela estreita; `pontos_fortes`/`pontos_atencao` já vêm cortados em 4/3 itens pelo backend, então o card nunca cresce sem limite.

**Histórico (até 10 entradas)**: a mais recente vem sempre expandida; as demais ficam recolhidas numa linha compacta (badge + data) que expande ao clicar — evita a seção virar uma parede de cards.

## Testes

- Testes unitários (vitest) pra `SENTIMENT_MAP` e para a função de validação defensiva (array inválido → `[]`, mais de 4 itens → corta em 4).
- Teste da migração de backfill: texto antigo multi-linha vira array de entradas `legado` na ordem certa.
- Verificação manual pós-deploy: rodar "Qualificar por IA" em 2-3 leads reais de perfis diferentes e confirmar que as frases citam dados distintos (não a mesma frase genérica).

## Fora de escopo

- Não muda o comportamento de `trigger-processor` mover ou não o status do pipeline — só melhora a qualidade/formato da anotação que ele já grava.
- Não adiciona nova UI de filtro/busca por sentimento na lista de leads — só o card dentro do modal de detalhe.
