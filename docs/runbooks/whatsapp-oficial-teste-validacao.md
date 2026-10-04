# WhatsApp Oficial (Meta) — roteiro de teste e validação

> Cobre os Blocos A/B (webhook + envio), C (templates), D (coexistência), E (qualidade + custo) e F (painel dedicado) do macro plano em `~/.claude/plans/eventual-toasting-diffie.md`. Todo código está em produção — este documento é só o roteiro pra você validar cada parte com as mãos.
>
> Teste sempre na org **"DizPara Admin"** (`1ebf2337-4e4e-4180-839b-3da2a7218f77`), nunca em org de cliente real. Login em `Acessos/DizPara.md`.

## 0. Pré-requisitos antes de começar

- **Plano da org**: o canal oficial só aparece pra planos **Pro/Business** (`canUseOfficialWhatsApp`, `frontend/src/shared/lib/planFeatures.ts:57`). "DizPara Admin" já está em Business — nada a fazer aqui.
- **Uma instância Meta já conectada**: hoje existe `meta-1333247149872650` (+55 81 8445-1243) conectada via Cloud API pura (não coexistência). Se quiser testar conexão do zero, use **Configurações → Conexões → aba WhatsApp → "Conectar WhatsApp Oficial (beta)"**.
- **Número dedicado pra testar coexistência de verdade**: você precisa de um número de celular com WhatsApp Business App (o app normal) já ativo, que você tope usar exclusivamente pra esse teste — é o único pré-requisito que falta pra fechar o Bloco D de ponta a ponta. Sem isso, dá pra testar tudo do Bloco D **exceto** a experiência real "app do celular + plataforma ao mesmo tempo".
- **Um template pago aprovado**: pra ver uma linha de custo real em `whatsapp_official_usage_log` (Bloco E), precisa de um template categoria MARKETING, UTILITY ou AUTHENTICATION aprovado pela Meta e disparado fora da janela de 24h. Texto livre **nunca** gera custo (ver seção 4).

---

## 1. Blocos A+B — mensagens básicas (paridade com a Evolution)

Isso já foi validado ao vivo durante a implementação, mas o teste é rápido de repetir:

1. Envie uma mensagem de WhatsApp normal (do seu celular) pro número `+55 81 8445-1243`.
2. Confira no Kanban/Pipeline da org que o lead aparece com a mensagem recebida.
3. Se o lead tiver uma automação/gatilho de IA qualificadora configurado, confirme que ela rodou normalmente (mesmo comportamento da Evolution).
4. Dispare uma resposta pela plataforma (conversa do lead) e confirme que chega no seu celular, e que o status muda pra "entregue"/"lido" (recibos) na tela da plataforma.
5. Mande "PARAR" de um número de teste e confirme que o opt-out é registrado (mesma lógica da Evolution).

Se tudo isso funcionar igual à Evolution, os Blocos A e B estão validados na prática — não tem UI dedicada pra eles, é o motor por trás de tudo.

---

## 2. Bloco C — Templates (criar, aprovar, usar)

### 2.1 Criar e submeter um template

1. Vá em **Configurações → Conexões → aba WhatsApp**, clique em **"Gerenciar templates"** no card da instância Meta (ou acesse `/connections/templates` direto).
2. Clique em **"+ Novo template"**.
3. Preencha:
   - **Nome**: minúsculo, sem espaço (ex. `teste_validacao_01`).
   - **Idioma**: `pt_BR` (único disponível hoje).
   - **Categoria**: `Marketing`, `Utilidade` ou `Autenticação` — a categoria decide o preço e o rigor da aprovação da Meta (Autenticação é o mais rígido, geralmente só código OTP).
   - **Corpo (BODY)**: use variáveis com `{nome}`, `{empresa}`, etc. (mesmo vocabulário do resto do sistema) — o preview ao vivo mostra como fica renderizado.
   - Opcional: cabeçalho (texto ou mídia), rodapé, botões.
4. Clique em **"Salvar rascunho"** primeiro se quiser revisar antes, ou direto em **"Enviar pra aprovação"**.
5. Ao submeter, o status vira **`pending`** — a Meta pode levar de minutos a 24h pra decidir.

### 2.2 Acompanhar a aprovação

- **Não precisa ficar atualizando a página**: o webhook (`message_template_status_update`, Bloco A) recebe a decisão da Meta em tempo real e atualiza o status sozinho — diferente de ferramentas concorrentes que só fazem polling de hora em hora.
- Para forçar uma conferência manual, use o botão **"Sincronizar com a Meta"** no topo da lista — isso chama `GET /{waba_id}/message_templates` e traz o estado real, incluindo o **motivo da rejeição** se for o caso (`rejection_reason` aparece inline na linha do template, não fica escondido).
- Status possíveis: `draft` (rascunho, não enviado), `pending` (aguardando Meta), `approved`, `rejected`, `paused` (Meta pausou por qualidade), `disabled`.

### 2.3 Usar um template aprovado

- Um template `approved` fica disponível pra enviar fora da janela de 24h (é o único jeito de reabrir uma conversa depois desse prazo — texto livre é rejeitado pela Meta com erro 131047, mapeado aqui como `outside_24h_window`).
- **Hoje não existe vínculo direto campanha↔template no schema** (decisão de escopo documentada no próprio plano) — a campanha usa a instância Meta e o motor de envio decide o formato; o estúdio de templates serve pra manter seu catálogo aprovado, não pra "escolher template X na campanha Y" ainda.

### 2.4 Testar a janela de 24h na prática

1. Pegue um lead que **nunca** te mandou mensagem (ou faz mais de 24h desde a última).
2. Tente mandar uma campanha de **texto livre** (sem template) pra esse lead usando a instância Meta.
3. Esperado: o envio falha com `error_kind = 'outside_24h_window'`, badge "Fora da janela de 24h" no destinatário, sem tentar de novo automaticamente (é erro permanente, não transitório).
4. Agora peça pro lead responder qualquer coisa, e repita o envio de texto livre — dessa vez deve passar (a checagem olha a última mensagem `inbound` daquele número).

---

## 3. Bloco D — Coexistência

### 3.1 O que dá pra testar sem número dedicado

- **Conexão nova via Cloud API pura** (sem coexistência): `/connections` → aba WhatsApp → "Conectar WhatsApp Oficial (beta)" → popup da Meta → escolher/criar WABA → verificar número novo (que **nunca teve** WhatsApp Business App) → confirma normal. Isso já está validado.
- **Card enriquecido**: depois de conectado, o card mostra qualidade, tier de limite, custo do ciclo e atalho de templates — já confirmado visualmente em produção.

### 3.2 O teste que define o Bloco D (precisa do número dedicado)

1. No popup de conexão da Meta, ao digitar um número que **já está ativo no WhatsApp Business App do celular**, a Meta deve oferecer a opção de coexistência (em vez do fluxo normal que pede pra "excluir a conta" nesse número).
2. Complete o fluxo — o evento que a plataforma trata é `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` (`frontend/src/features/settings/Connections.tsx:1335`).
3. **Confirme que NÃO houve o erro "número já registrado"** — esse é o problema original que motivou o Bloco D.
4. **Confirme que o WhatsApp continua funcionando normalmente no celular** depois de conectar — abra o app, mande e receba mensagem normal por lá.
5. Dentro de 24h, a plataforma dispara automaticamente a sincronização de contatos e histórico (`smb_app_state_sync` + `history`) — acompanhe o progresso no componente `CoexistenceSyncStatus` (aparece no card da instância).
6. **Teste de echo**: mande uma mensagem PELO CELULAR (não pela plataforma) pra um lead que já existe no CRM. Confirme que ela aparece no histórico da conversa na plataforma, gravada como enviada pela empresa — e que **não criou um lead/contato duplicado**.
7. **Teste de mensagem nova**: peça pra alguém que NUNCA conversou com esse número mandar uma mensagem. Se não bater com nenhum lead existente, o sistema descarta silenciosamente (por design — DizPara é CRM de prospecção, não inbox pessoal).

### 3.3 Limitações que devem aparecer avisadas na tela

Ao conectar em modo coexistência, o banner azul na aba WhatsApp já avisa: limite de 20 mensagens/segundo, grupos não sincronizam, mensagens temporárias/"ver uma vez" desativadas nas conversas 1:1, e WhatsApp Web/Windows desconecta desse número. Confirme que esse aviso aparece **antes** de você confirmar a conexão.

---

## 4. Bloco E — Qualidade e custo

### 4.1 Qualidade (quality_rating)

- **Não dá pra forçar GREEN/YELLOW/RED manualmente** — é a Meta quem calcula com base em volume/taxa de bloqueio real ao longo do tempo. Com pouco uso, o valor fica `UNKNOWN` ("Qualidade ainda não avaliada") — é exatamente o que você já vê hoje no card, e é o comportamento correto pra uma instância nova.
- O que dá pra confirmar sem esperar a Meta: se a instância algum dia vier com `RED`, o sistema já reage sozinho — pausa campanhas automaticamente (inclusive multi-instância) e mostra o banner vermelho "Qualidade crítica na Meta — campanhas pausadas automaticamente" no card (`Connections.tsx:2111-2119`). Isso foi coberto por teste automatizado, não por simulação ao vivo (não dá pra forçar a Meta a mandar RED sob demanda).

### 4.2 Kill-switch administrativo

1. Vá em **Modo Admin → Leads/Organizações → abra a org de teste → Zona de risco**.
2. Clique em **"Bloquear WhatsApp Oficial"**, confirme o motivo.
3. Tente disparar uma campanha ou automação usando a instância Meta dessa org — deve falhar com `meta_org_blocked` ("Canal oficial bloqueado administrativamente").
4. Volte no admin e clique em **"Desbloquear WhatsApp Oficial"** — confirme que o envio volta a funcionar.

### 4.3 Custo real por mensagem (metering)

- **Texto livre NUNCA gera custo** — sob o modelo de cobrança atual da Meta (PMP, desde jul/2025), só é faturável: template MARKETING (sempre), template UTILITY/AUTHENTICATION fora da janela de atendimento aberta, e qualquer mensagem SERVICE/texto livre dentro da janela é sempre grátis. Se você mandar um "oi" de teste e não aparecer custo, **está certo**, não é bug.
- **Pra ver uma linha de custo de verdade**: use um template `approved` categoria MARKETING ou UTILITY, mande fora da janela de 24h pra um lead. O recibo de status que a Meta manda de volta traz `pricing.billable=true` — o webhook grava em `whatsapp_official_usage_log` automaticamente.
- **Onde conferir**: card da instância em Conexões (linha "≈ R$ X,XX este ciclo"), bloco de custo real no detalhe da campanha (se o envio foi por campanha), e o painel consolidado em `/admin/sistema` → seção "Custo WhatsApp Oficial".
- **Os valores em R$ são estimativa**, não cotação oficial da Meta — ver seção 5 abaixo.

---

## 5. Conferindo e atualizando os valores de preço

Os preços usados pra estimar custo (`whatsapp_conversation_prices`, migration 522) foram cadastrados como **estimativa de mercado em 2026-09-20**, marcados explicitamente `source = 'estimativa_mercado_2026_09_20_pendente_confirmacao_oficial'` — ainda não confirmados contra a tabela oficial da Meta:

| Categoria | Preço estimado (USD, Brasil) |
|---|---|
| MARKETING | 0,0625 |
| UTILITY | 0,008 |
| AUTHENTICATION | 0,032 |
| SERVICE | 0,00 (sempre grátis) |

**Como confirmar o valor real**: no WhatsApp Manager da Meta (business.facebook.com → WhatsApp Manager → conta conectada → Faturamento/Preços), a Meta mostra a tabela de preços por país/categoria vigente. Compare com os 3 valores acima.

**Como atualizar se divergir**: é uma migration nova inserindo uma linha com `effective_from` mais recente em `whatsapp_conversation_prices` (a tabela suporta histórico por vigência — nunca dar `UPDATE` na linha antiga, sempre inserir uma nova com data). Avise se quiser que eu prepare essa migration quando tiver o valor real confirmado.

O câmbio USD→BRL usado em toda a UI é uma constante fixa (`USD_TO_BRL = 5,75`, `frontend/src/shared/lib/currency.ts`) — não é cotação em tempo real, é aproximação deliberada (mesmo padrão já usado no painel de custo de IA).

---

## 6. Bloco F — conferência visual rápida (checklist)

Já validado ao vivo nesta sessão, mas pra você repetir quando quiser:

- [ ] `/connections/templates` — lista carrega, filtro de status funciona, editor abre e fecha sem erro.
- [ ] `/connections` → aba WhatsApp → card da instância Meta mostra: badge de qualidade, tier de limite (se já atribuído pela Meta), custo do ciclo, atalho "Gerenciar templates".
- [ ] Criar uma campanha nova escolhendo a instância Meta → passo de revisão mostra o aviso "Custo estimado (API oficial da Meta): N destinatários × US$ X × R$ Y = R$ Z", rotulado como estimativa conservadora (assume MARKETING).
- [ ] Abrir o detalhe de uma campanha que usou a instância Meta → bloco de custo real (soma de `whatsapp_official_usage_log` no período de envio) + breakdown de erro com os rótulos corretos (não "Erro desconhecido" genérico).
- [ ] `/admin/sistema` → seção "Custo WhatsApp Oficial" → aparece mesmo com dado zerado, com aviso de "canal pré-lançamento" quando há poucos eventos.

---

## 7. O que continua não-testável sem infraestrutura externa

- **Coexistência ponta a ponta** (seção 3.2) — precisa do número dedicado.
- **Metering de custo com template pago real** (seção 4.3) — precisa de um template aprovado categoria paga disparado de verdade.
- **Confirmação da tabela de preços oficial** (seção 5) — precisa de acesso ao WhatsApp Manager da Meta pra comparar contra a estimativa.

Esses três itens são os únicos pendentes do macro plano inteiro — tudo o mais já está implementado, deployado e com pelo menos um teste ao vivo registrado nas memórias/planos desta sessão.
