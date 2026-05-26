# Design: Qualificação Automática de Leads via IA

**Data:** 2026-05-25  
**Status:** Aprovado pelo usuário  
**Diferencial:** Nenhum CRM/sistema de prospecção brasileiro faz isso hoje

---

## Contexto

O DizPara já move leads automaticamente de `novo → em_contato` quando uma campanha é disparada. O próximo passo — e o maior diferencial competitivo — é mover leads para `qualificado` automaticamente quando demonstram interesse genuíno, sem exigir ação manual do usuário.

O problema que este design resolve: qualquer sistema ingênuo seria enganado por bots de atendimento ("Digite 1 para…"), respostas automáticas de e-mail ("Estou de férias") ou acuses de recebimento. A solução usa IA para distinguir interesse humano genuíno de ruído automatizado.

---

## Dois canais, uma lógica

### Canal WhatsApp — Análise de resposta via GPT-4o-mini

Quando um lead responde uma mensagem de WhatsApp, o texto é enviado ao GPT-4o-mini para classificação. Se a IA identificar interesse genuíno com confiança ≥ 70%, o lead é qualificado automaticamente.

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
trigger-processor recebe evento message_received
    ↓
Nova ação: ai_qualify_lead
    ↓
Chamada GPT-4o-mini (OPENAI_API_KEY via Supabase Secret)
    ↓
classification="interesse" + confidence≥0.7?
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

```
Você analisa respostas de WhatsApp no contexto de prospecção comercial brasileira.

O lead recebeu uma mensagem de campanha de uma empresa e respondeu.
Sua tarefa: classificar se a resposta indica interesse comercial genuíno.

INTERESSE GENUÍNO (classification: "interesse"):
- Perguntas sobre preço, produto ou serviço: "quanto custa?", "kd o valor?", "tem parcela?"
- Pedidos de contato: "pode me ligar", "manda mais info", "quero saber mais"
- Confirmações positivas: "tenho interesse", "quero sim", "me interessa"
- Qualquer variação informal brasileira: "oi kd os preços", "vc atende bh?", "como funciona?"
- Perguntas de qualificação: "atende pessoa física?", "tem para empresa?", "qual o prazo?"

NÃO É INTERESSE:
- Respostas automáticas de bot/IVR: "Digite 1 para...", "Protocolo #123", "Fora do horário"
- Respostas de ausência: "Estou de férias", "Voltarei no dia X"
- Recusas explícitas: "não quero", "para de me mandar", "remove meu número", "não tenho interesse"
- Respostas neutras sem sinal: "ok", "👍", "entendi", "certo", "recebi"
- Saudações sem contexto: "oi", "olá", "bom dia" (sem pergunta ou pedido junto)

Contexto da mensagem recebida do lead: "{MESSAGE}"

Retorne APENAS este JSON (sem markdown, sem explicação):
{"classification": "interesse|negativo|bot|neutro", "confidence": 0.0-1.0, "reason": "1 frase em português explicando a classificação"}
```

**Threshold:** `classification === "interesse"` AND `confidence >= 0.7`  
**Modelo:** `gpt-4o-mini`  
**Max tokens resposta:** 100  
**Temperature:** 0 (determinístico)

---

## Pacote Completo (ambos os canais)

Quando um lead é qualificado automaticamente, estas 4 ações executam em sequência:

1. **`change_status`** → `qualificado`
2. **`add_tag`** → `qualificado-ia` (WhatsApp) ou `qualificado-email` (e-mail)
3. **`add_note`** →
   ```
   ✅ Qualificado automaticamente via [WhatsApp/E-mail] em [data/hora].
   
   Mensagem original: "[texto da resposta]"
   Análise da IA: "[reason]" (confiança: [X]%)
   ```
4. **Notificação** →
   ```
   título: "🔥 Lead [Nome] se qualificou via WhatsApp"
   corpo:  "Resposta detectada como interesse. Acesse o pipeline para agir."
   link:   "/pipeline"
   ```

---

## Arquivos a Modificar

| Arquivo | Mudança |
|---|---|
| `supabase/functions/trigger-processor/index.ts` | Novo case `ai_qualify_lead`: chama OpenAI, avalia, executa pacote completo |
| `supabase/functions/track/index.ts` | Após atualizar score: se ≥75 + status=em_contato → pacote completo |
| `src/pages/Automations.tsx` | Expõe evento `message_received` e ação `ai_qualify_lead` na UI |
| `supabase/migrations/065_ai_qualification_defaults.sql` | Insere automação padrão para orgs existentes + futuras |

**Segredo a configurar:**
```bash
supabase secrets set OPENAI_API_KEY=sk-...
```

---

## Automação Padrão (para todas as orgs)

Nome: `🤖 Qualificação automática por IA (WhatsApp)`  
Evento: `message_received`  
Condições: `{}` (qualquer mensagem recebida)  
Ação: `ai_qualify_lead`  
Ativo: `true`

Esta automação é inserida automaticamente para todas as orgs existentes pela migration 065, e para novas orgs pelo trigger `on_org_created`.

---

## Controle do Usuário

O usuário pode **desativar** a automação padrão na tela de Automações (toggle enabled=false). Pode também **ajustar condições** — por exemplo, só analisar mensagens de leads com score > 50, ou só de uma campanha específica.

O threshold de e-mail (75 pontos) é fixo nesta versão. Configurabilidade por org pode ser adicionada numa versão futura.

---

## Segurança e Custo

**Custo estimado:** ~R$0,001 por mensagem analisada (GPT-4o-mini). Com 10.000 respostas/mês = ~R$10.

**Proteções contra abuso:**
- Análise só ocorre se lead está em `em_contato` ou `novo` — leads já `qualificados` ou `descartados` são ignorados
- Mesmo lead não pode ser re-qualificado pela mesma mensagem (idempotência via `whatsapp_messages.id`)
- Se OpenAI retornar erro ou JSON inválido → ação silenciosa (não qualifica, não quebra o fluxo)

---

## Critérios de Sucesso

- [ ] Lead que responde "quanto custa?" → move para Qualificado automaticamente
- [ ] Bot respondendo "Digite 1 para atendimento" → não qualifica
- [ ] Lead que clica link de campanha duas vezes (score ≥75) → qualifica via e-mail
- [ ] Nota criada contém a mensagem original e o motivo da IA
- [ ] Notificação aparece no sino do app com link para o pipeline
- [ ] Usuário consegue desativar a automação na tela de Automações
- [ ] Se OPENAI_API_KEY não estiver configurada → log de erro silencioso, lead não move
