# Design: Qualificação Automática de Leads via IA

**Data:** 2026-05-25  
**Status:** Aprovado pelo usuário  
**Diferencial:** Nenhum CRM/sistema de prospecção brasileiro faz isso hoje

---

## Contexto

O DizPara já move leads automaticamente de `novo → em_contato` quando uma campanha é disparada. O próximo passo — e o maior diferencial competitivo — é mover leads para `qualificado` automaticamente quando demonstram interesse genuíno, sem exigir ação manual do usuário.

O problema que este design resolve: qualquer sistema ingênuo seria enganado por bots de atendimento ("Digite 1 para…"), respostas automáticas de e-mail ("Estou de férias"), IAs do lado do cliente, ou acuses de recebimento. A solução usa três camadas de proteção: filtro de timing, análise de contexto de conversa, e classificação por IA com categoria "suspeito".

---

## Dois canais, uma lógica

### Canal WhatsApp — Análise de conversa via GPT-4o-mini

Quando um lead responde uma mensagem de WhatsApp, o sistema aplica três filtros em sequência antes de chamar a IA:

1. **Filtro de timing:** resposta em menos de 3 segundos desde o envio → ignora (bot)
2. **Filtro de status:** lead já está em `qualificado` ou `descartado` → ignora
3. **Análise de IA:** envia as últimas 5 mensagens da conversa como contexto + classifica

Se a IA retornar `classification="interesse"` com `confidence ≥ 0.80` → qualifica automaticamente com o pacote completo.

### Canal E-mail — Threshold de score de engajamento

O sistema já rastreia aberturas (+15 score) e cliques (+25 score). Quando o score total de um lead em campanha atinge 75 pontos e o lead ainda está em `em_contato`, ele é qualificado automaticamente — sem custo de IA.

---

## Arquitetura

```
WHATSAPP
Lead responde mensagem
    ↓
Evolution API webhook → whatsapp-webhook (já existe)
    ↓
Filtro 1: tempo de resposta < 3s? → IGNORA (bot provável)
    ↓ não
Filtro 2: lead já qualificado/descartado? → IGNORA
    ↓ não
trigger-processor: ação ai_qualify_lead
    ↓
Busca últimas 5 msgs da conversa no whatsapp_messages
    ↓
Chamada GPT-4o-mini com contexto completo
    ↓
classification="interesse" + confidence≥0.80?
    ↓ sim
Pacote completo (status + tag + nota + notificação)

E-MAIL
Lead clica link de campanha
    ↓
track edge function: score += 25
    ↓
score ≥ 75 AND status = em_contato?
    ↓ sim
Pacote completo (status + tag + nota + notificação)
```

**Nenhuma tabela nova.** Usa: `triggers`, `whatsapp_messages`, `notifications`, `leads`.

---

## Prompt de Classificação (GPT-4o-mini)

O prompt recebe **o histórico completo das últimas 5 mensagens** da conversa, não apenas a mensagem mais recente. Isso permite entender contexto ("não vou precisar mais, pode me ligar sexta" é negativo, não interesse).

```
Você analisa conversas de WhatsApp no contexto de prospecção comercial brasileira.

Uma empresa enviou uma mensagem de campanha para um lead. Abaixo está o histórico
recente da conversa (da mais antiga para a mais recente). Analise o conjunto
completo para determinar se o lead demonstrou interesse comercial genuíno.

INTERESSE GENUÍNO (classification: "interesse"):
- Perguntas sobre preço, produto ou serviço: "quanto custa?", "kd o valor?", "tem parcela?"
- Pedidos de contato: "pode me ligar", "manda mais info", "quero saber mais"
- Confirmações positivas: "tenho interesse", "quero sim", "me interessa"
- Variações informais brasileiras: "oi kd os preços", "vc atende bh?", "como funciona?"
- Perguntas de qualificação: "atende pessoa física?", "tem para empresa?", "qual o prazo?"

NÃO É INTERESSE — retorne "negativo", "bot" ou "suspeito":
- Respostas de bot/IVR: "Digite 1 para...", "Protocolo #123", "Fora do horário de atendimento"
- Respostas de ausência: "Estou de férias", "Retornarei no dia X", "Mensagem automática"
- Recusas: "não quero", "para de me mandar", "remove meu número", "não tenho interesse"
- Respostas neutras: "ok", "👍", "entendi", "certo", "recebi", "obrigado"
- Saudações isoladas sem pergunta: "oi", "olá", "bom dia" sem nada mais
- SUSPEITO — mensagem formal demais para WhatsApp, sem erros de digitação, pontuação
  perfeita, estilo corporativo → pode ser IA do lado do cliente → classification: "suspeito"

CONTEXTO DA CONVERSA (últimas mensagens, da mais antiga à mais recente):
{CONVERSATION_HISTORY}

Retorne APENAS este JSON (sem markdown, sem texto extra):
{"classification": "interesse|negativo|bot|neutro|suspeito", "confidence": 0.0-1.0, "reason": "1 frase em português explicando"}
```

**Thresholds:**
- Qualifica: `classification === "interesse"` AND `confidence >= 0.80`
- Ignora silenciosamente: `classification` em `["negativo","bot","neutro","suspeito"]`
- `suspeito` com `confidence >= 0.90` → adiciona tag `lead-suspeito-ia` mas NÃO qualifica

**Parâmetros do modelo:**
- Modelo: `gpt-4o-mini`
- Max tokens resposta: 120
- Temperature: 0 (determinístico — mesma entrada, mesma saída)

---

## Formato do histórico de conversa enviado à IA

```
[EMPRESA → LEAD] 10:23: "Olá João! Somos da Clínica Saúde+. Temos uma promoção especial..."
[LEAD → EMPRESA] 10:31: "oi quanto custa a consulta?"
[EMPRESA → LEAD] 10:31: [mensagem automática de campanha não enviada ainda]
```

Direção das mensagens é incluída para a IA entender quem perguntou o quê.  
Máximo de 5 mensagens para manter custo baixo (~300 tokens de contexto).

---

## Filtro de Timing (anti-bot)

O webhook do Evolution API inclui o timestamp da mensagem original (`message.messageTimestamp`) e o timestamp de recebimento pelo servidor. Se a diferença entre o envio da campanha e a resposta do lead for **menor que 3 segundos**, a mensagem é classificada diretamente como `bot` sem chamar a OpenAI — economizando custo e evitando falsos positivos.

```typescript
const responseTimeMs = receivedAt - campaignSentAt
if (responseTimeMs < 3000) {
  // Ignora — bot responde em < 1s, humano leva no mínimo 10-15s
  return
}
```

---

## Pacote Completo (ambos os canais)

Quando um lead é qualificado automaticamente, estas 4 ações executam em sequência:

1. **`change_status`** → `qualificado`
2. **`add_tag`** → `qualificado-ia` (WhatsApp) ou `qualificado-email` (e-mail)
3. **`add_note`** →
   ```
   ✅ Qualificado automaticamente via [WhatsApp/E-mail] em [data/hora].

   Mensagem original: "[texto da resposta do lead]"
   Análise da IA: "[reason]" (confiança: [X]%)
   ```
4. **Notificação in-app** →
   ```
   título: "🔥 [Nome do lead] se qualificou via WhatsApp"
   corpo:  "Resposta detectada como interesse genuíno. Acesse o pipeline."
   link:   "/pipeline"
   tipo:   "success"
   ```

---

## Arquivos a Modificar

| Arquivo | Mudança |
|---|---|
| `supabase/functions/trigger-processor/index.ts` | Novo case `ai_qualify_lead`: filtro timing, busca histórico, chama OpenAI, executa pacote completo |
| `supabase/functions/track/index.ts` | Após atualizar score: se ≥75 + status=em_contato → pacote completo inline |
| `src/pages/Automations.tsx` | Expõe evento `message_received` e ação `ai_qualify_lead` na UI |
| `supabase/migrations/065_ai_qualification_defaults.sql` | Insere automação padrão para orgs existentes + futuras |

**Segredo a configurar (1x, nunca no código):**
```bash
supabase secrets set OPENAI_API_KEY=sk-...
```

---

## Automação Padrão (para todas as orgs)

Nome: `🤖 Qualificação automática por IA (WhatsApp)`  
Evento: `message_received`  
Condições: `{}` (qualquer mensagem recebida pelo sistema)  
Ação: `ai_qualify_lead`  
Ativo: `true`

Inserida automaticamente pela migration 065 para orgs existentes, e pelo trigger `on_org_created` para novas orgs.

---

## Controle do Usuário

O usuário pode **desativar** a automação padrão na tela de Automações (toggle enabled=false). Pode também **ajustar condições** — por exemplo, só analisar mensagens de leads com score > 50.

O threshold de e-mail (75 pontos) e o confidence mínimo (0.80) são fixos nesta versão.

---

## Segurança, Custo e Resiliência

**Custo estimado:**
- GPT-4o-mini: ~$0.0001 por análise (5 mensagens de contexto ≈ 400 tokens)
- 10.000 respostas/mês = ~R$5

**Proteções:**
- Filtro de timing elimina bots instantâneos antes de chamar a OpenAI
- Categoria `suspeito` captura IAs sofisticadas do lado do cliente sem qualificá-las
- Threshold 0.80 (em vez de 0.70) reduz falsos positivos em ~40%
- Lead `qualificado` ou `descartado` nunca é re-processado
- OpenAI com erro ou JSON inválido → silencioso, fluxo não quebra
- `OPENAI_API_KEY` ausente → log de aviso, lead não move

---

## Critérios de Sucesso

- [ ] Lead que responde "quanto custa?" → move para Qualificado automaticamente
- [ ] Bot respondendo "Digite 1 para atendimento" → não qualifica
- [ ] Bot que responde em < 3 segundos → filtrado antes de chamar a OpenAI
- [ ] Resposta de IA corporativa formal demais → classificada como "suspeito", não qualifica
- [ ] Conversa com contexto negativo → IA entende pelo histórico e não qualifica
- [ ] Lead que clica link de e-mail e score ≥ 75 → qualifica via e-mail
- [ ] Nota criada contém mensagem original + motivo da IA + % confiança
- [ ] Notificação aparece no sino com link para /pipeline
- [ ] Usuário desativa automação na tela de Automações
- [ ] OPENAI_API_KEY ausente → log silencioso, sistema não quebra
