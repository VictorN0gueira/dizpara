# Qualificação por IA — bloqueio por dado insuficiente

## Contexto

O `qualify-leads-manual` (Fase 4.3 do plano de melhorias de Leads) chama a IA
pra classificar o perfil de um lead em `promissor`/`fraco`/`neutro`, mesmo
quando o lead não tem nenhum dado real pra basear a análise. Um teste real com
16 leads voltou "0 promissor, 0 fraco" — investigação confirmou que a função
funciona corretamente (testada isoladamente com um lead de dado forte, tagueou
certo), mas boa parte dos leads desta org (categoria Restaurante, capturados
antes da migration 281) não têm `review_count`/`business_status` preenchidos,
então a IA responde `neutro` — corretamente, mas sem nenhuma explicação visível
pro usuário, o que lê como "recurso quebrado".

## Decisão

Abordagem híbrida, decidida com o usuário via brainstorming:

1. **Limiar de dado suficiente:** ao menos UM sinal real precisa existir:
   `(rating E review_count)` OU `business_status` OU `notes` não-vazio OU
   histórico de WhatsApp (`whatsapp_messages` com pelo menos 1 mensagem).
2. **Bloqueio antes da chamada de IA:** se nenhum desses sinais existir, a
   função pula o lead — nunca chama a OpenAI, nunca reserva cota
   (`increment_ai_quota`). Resultado marcado com `error: 'dados_insuficientes'`.
3. **Aviso antes do clique:** o diálogo de confirmação em `Leads.tsx` calcula,
   sobre a seleção atual, quantos leads têm pelo menos um sinal vs. quantos
   não têm nenhum, e mostra: *"X de Y leads selecionados não têm dado
   suficiente pra classificar — não vão consumir cota."*
4. **Relatório em 4 categorias no resultado:** promissor / fraco / neutro
   (avaliado pela IA, sem sinal forte o bastante pra confiança ≥ 0.75) / sem
   dado suficiente (pulado, cota preservada) — em vez das 2 categorias atuais
   (promissor/fraco), que faziam "0 e 0" parecer um bug.

## Escopo

- `supabase/functions/qualify-leads-manual/index.ts`: adicionar checagem de
  suficiência de dado ANTES do `increment_ai_quota`; distinguir
  `skipped_insufficient_data` de `ai_call_failed` no retorno.
- `src/pages/Leads.tsx`: no `openQualifyConfirm`, calcular a contagem de
  "sem dado suficiente" sobre `selected` e mostrar no diálogo de confirmação;
  no diálogo de resultado, mostrar as 4 categorias.

Fora de escopo: mudar o limiar de confiança (0.75, já validado), mudar o
prompt de classificação, ou tocar no classificador reativo
(`ai_qualify_lead`/`trigger-processor`).

## Verificação

- Rodar contra "Planeta's Restaurante" (sem review_count/business_status,
  sem notas, sem WhatsApp) → deve pular sem chamar IA, sem gastar cota.
- Rodar contra "Agência Iv. - Marketing com Ousadia" (rating 5.0, 27
  avaliações, OPERATIONAL) → deve continuar classificando normalmente
  (comportamento já confirmado ao vivo antes desta mudança).
- Selecionar uma mistura dos dois tipos e conferir que o diálogo de
  confirmação avisa a contagem certa antes do clique, e que o resultado final
  reflete as 4 categorias corretamente.
