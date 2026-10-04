# Verificação E2E do WhatsApp API Oficial (Meta)

> Complementa [whatsapp-oficial-teste-validacao.md](whatsapp-oficial-teste-validacao.md) (roteiro manual completo dos Blocos A-F). Este runbook cobre só o ciclo "template novo → aprovação → teste automatizado", e documenta o que `e2e/prod/whatsapp-meta.spec.ts` cobre de verdade.

## Por que existe essa separação

O fluxo "conectar → criar template → aprovar → enviar" da API oficial do WhatsApp (Meta) tem uma etapa que **nunca** vai ser automatizável: a aprovação de um template é uma revisão **humana** feita pela Meta, que pode levar de minutos a 24h+ (já levou mais de isso em casos reais). Não dá — e não deve — pra escrever um teste de CI que fica esperando essa aprovação.

Por isso o trabalho é dividido em duas partes:

1. **Checklist manual** (este documento) — cobre criar um template de teste, submeter, e aguardar a decisão real da Meta. Só precisa ser feito quando você quer validar o pipeline de principio a fim (ex.: depois de mexer no código de criação/edição de templates).
2. **Teste automatizado** (`frontend/e2e/prod/whatsapp-meta.spec.ts`) — cobre tudo que é determinístico e rápido: conexão saudável, lista de templates aprovados, e o wizard de campanha selecionando um template já aprovado com preview correto. Roda em segundos, sem esperar nada da Meta.

## Checklist manual (criar template → aguardar aprovação)

Pré-requisito: login em `Acessos/DizPara.md`, org de teste **"DizPara Admin"** (`1ebf2337-4e4e-4180-839b-3da2a7218f77`), instância `meta-1303584199506876` (+55 81 8445-1243) já conectada — nunca refazer o fluxo de conexão/embedded-signup só pra este teste (ver seção "O que fazer" abaixo sobre por quê).

1. Acesse **Configurações → Conexões → aba WhatsApp → card da instância Meta → "Gerenciar templates"** (ou `/connections/templates` direto).
2. Clique em **"+ Novo template"**.
3. Preencha com um nome claramente identificável como teste (ex. `teste_e2e_<data>`), idioma `pt_BR`, categoria `Marketing` (a mais barata de validar o fluxo completo) ou `Utilidade`.
4. Escreva um corpo (BODY) simples, com pelo menos 1 variável (ex. `Olá {nome}, mensagem de teste do pipeline E2E.`) — quanto mais simples, mais fácil de conferir visualmente depois.
5. Clique em **"Enviar pra aprovação"**. O status vira `pending`.
6. **Aguarde a decisão real da Meta** — não precisa ficar atualizando a página: o webhook (`message_template_status_update`) atualiza o status sozinho quando a Meta decidir. Para forçar uma conferência manual, use o botão **"Sincronizar com a Meta"** na lista de templates.
7. Quando o status virar `approved` (ou `rejected` — nesse caso, leia o `rejection_reason` exibido inline e ajuste o template, repetindo o ciclo), o template novo está pronto pra ser usado pelo teste automatizado.
8. **Opcional, mas recomendado**: depois de confirmar a aprovação, apague ou desative o template de teste se ele não for reaproveitado — evita acumular lixo na lista de 100 templates permitidos pelo plano (`4/100` hoje). Templates de teste já existentes (`dzp_spike_*`) foram deixados de propósito como fixtures reaproveitáveis pelo teste automatizado — não apagar esses.

## Rodando o teste automatizado (fecha o ciclo)

Depois de confirmar que existe pelo menos 1 template `approved` (o seu novo, ou os fixtures já existentes `dzp_spike_named`/`dzp_spike_carrossel`/`dzp_spike_rico_img`/`teste_estudio_salvar`):

```bash
cd frontend
pnpm test:e2e:prod e2e/prod/whatsapp-meta.spec.ts
```

Isso roda, contra produção real (`https://dizpara.com`), sem custo e sem efeito colateral:

- Conexão da instância Meta aparece saudável (qualidade, limite, webhook ativo).
- A tela de Templates lista o template aprovado.
- O wizard de campanha permite selecionar um template aprovado e o preview mostra o texto correto do template (não cria nem dispara nenhuma campanha).

Se o seu template novo tiver um nome diferente de `dzp_spike_named` (a âncora usada pelo teste hoje), ajuste a constante `APPROVED_TEMPLATE_NAME`/`APPROVED_TEMPLATE_BODY` no topo do spec antes de rodar, ou aceite que o teste continua validando via os fixtures já existentes (eles não mudam, continuam servindo de ancora estável).

### Fechando o ciclo de verdade: confirmando entrega real

O spec tem um 4º bloco (`Envio real com template aprovado`), **desligado por padrão**, que cria e dispara uma campanha de verdade usando o template aprovado, para o lead de teste dedicado "Victor - Teste" (telefone pessoal do dono do projeto, já usado anteriormente para esse propósito — nunca um lead de cliente real). Isso:

- Manda uma mensagem de WhatsApp real.
- Gera custo real se o template for categoria MARKETING/UTILITY/AUTHENTICATION (pequeno, ~US$0,06/mensagem pelo modelo de cobrança atual da Meta — ver seção 5 de [whatsapp-oficial-teste-validacao.md](whatsapp-oficial-teste-validacao.md)).
- Consome 1 unidade da cota mensal de campanhas WhatsApp do plano.

Por isso fica opt-in — rode só quando quiser confirmar entrega ponta a ponta de verdade (ex.: depois de aprovar um template novo, ou depois de mexer no pipeline de envio de template-em-campanha):

```bash
cd frontend
E2E_WHATSAPP_REAL_SEND=confirm pnpm test:e2e:prod e2e/prod/whatsapp-meta.spec.ts
```

**Importante**: este bloco foi escrito a partir da leitura do código-fonte (`CampaignDetail.tsx`) e da navegação real do wizard até a etapa de confirmação — mas a parte que efetivamente cria/dispara a campanha e aguarda a confirmação de entrega não foi executada durante a sessão que criou este teste (o ambiente de sandbox bloqueou a ação como "transação do mundo real", que é exatamente o motivo de ela ser opt-in). **Acompanhe a primeira execução manualmente** (olhando a tela, não só o resultado do teste) antes de confiar nele sem supervisão. Depois de rodar, a campanha de teste fica na lista de Campanhas marcada com o nome `(apagar)` — limpeza é manual, igual já é feito com outras campanhas de teste da mesma org.

## Cadência sugerida

- **Teste automatizado (3 primeiros blocos)**: pode rodar sempre que houver dúvida sobre a saúde da conexão/templates, não tem custo. Não está em nenhum pipeline de CI automático hoje (confirmado: não há workflow do GitHub Actions rodando `e2e/prod/` — é sempre disparo manual).
- **Checklist manual de template novo**: só quando for criar/editar um template de verdade (não precisa rodar "pra ficar em dia" — não há prazo de expiração).
- **Bloco de envio real**: mensal, ou a cada mudança relevante no pipeline de template-em-campanha (seleção de template no wizard, `dispatchMetaMessage`, `computeMetaCostEstimate`, etc.) — ver o CLAUDE.md da raiz do repo pra histórico de bugs reais já achados nesse pipeline (ex. `officialTemplate` nunca resolvia o template certo em campanhas de sequência, corrigido em 2026-09-30).

## Achado durante a criação deste runbook (bug real, não corrigido — fora de escopo)

Ao escrever o teste de "conexão saudável", foi confirmado ao vivo que, no viewport `1280×720` (o mesmo usado por `devices['Desktop Chrome']` em `frontend/playwright.config.ts`), o texto de nome+telefone do card da instância Meta em `/connections` fica **completamente invisível** (colapsa para `width: 0px`, `overflow: hidden`) — os badges específicos da Meta (qualidade, tier de limite, coexistência, webhook — 5 ao todo) são numerosos/longos o bastante para espremer o bloco de nome a zero antes de quebrar linha. Em `1600×900` ou `1920×1080` o texto aparece normalmente. Isso não impede o uso da tela (os badges continuam visíveis e a instância continua identificável pelo ícone/posição), mas é uma regressão de layout responsivo real em `src/features/settings/Connections.tsx` que vale a pena corrigir (ex.: permitir `flex-wrap` na linha do card, ou dar `min-width` mínimo ao bloco de nome). O teste automatizado contorna isso deliberadamente usando badges como âncora em vez do texto de nome/telefone — ver comentário no teste 1 de `e2e/prod/whatsapp-meta.spec.ts`.
