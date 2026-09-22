# Fase 2 do WhatsApp Oficial — Bloco 2: Vínculo Campanha↔Template e Custo Rastreável — Plano de Implementação

> **Para quem for executar:** USE o skill `superpowers:subagent-driven-development`. Passos usam `- [ ]` para rastreamento.

> **STATUS: CONCLUÍDO em 2026-09-21.** As 6 tasks entregues e verificadas em produção. Migration 525 aplicada (`campaigns.whatsapp_template_id`, `campaign_steps.whatsapp_template_id`, `whatsapp_official_usage_log.campaign_id` + índice), `usage-log.ts`/`send-whatsapp/index.ts`/`meta-whatsapp-webhook/index.ts` deployados com backup e boot-health-check limpo (nenhum 500). **2 achados reais corrigidos durante a revisão de qualidade** (antes do deploy): HIGH — o lookup de `officialTemplate` não comparava `instance_id`, então em modo multi-instância o template podia ser aplicado a um chip diferente do dono real (`whatsapp_templates.instance_id` é `NOT NULL`, 1 template = 1 instância) — corrigido comparando `officialTemplate.instance_id` contra a instância que está de fato enviando em cada um dos 2 modos, com fallback gracioso pra texto livre quando não bate; LOW — `lead!` (non-null assertion) trocado por guard explícito (`if (!lead) throw ...`) porque a garantia de non-null dependia da ORDEM do código (grupo sempre dá `continue` antes), não de um tipo — mesma classe de bug documentada no CLAUDE.md ("lógica assumida por distância"). **Teste funcional real na org "DizPara Admin"**: reaproveitado um recipient histórico que já tinha falhado com `outside_24h_window` (nunca respondeu, telefone confirmado com zero mensagens trocadas) — depois de vincular o template aprovado `teste_bloco_c_final` e reabrir o recipient, o reenvio real via `send-whatsapp` retornou `wamid` de verdade da Graph API (prova de que o template foi aceito, contornando a checagem de 24h) e só falhou depois, de forma assíncrona via webhook, com `billing_not_configured` (erro Meta 131042, "Business eligibility payment issue") — **limitação de ambiente** (a WABA de teste não tem forma de pagamento configurada no Meta Business Manager), não um defeito do código; a campanha voltou sozinha pra `concluida` ao final do lote. Por causa dessa limitação, a etapa "`whatsapp_official_usage_log` ganha `campaign_id`" não pôde ser provada ao vivo com uma mensagem realmente cobrada — ficou validada por revisão de código + os 8 testes unitários de `usage-log.test.ts` (Task 2) e pela leitura funcional confirmada de `handleStatuses` (Task 3, revisão dedicada). `deno check` sem nenhum erro novo (16 baseline, idênticos antes/depois) e `deno test` completo em 602 passed/0 failed em todas as rodadas. Sem UI de seleção de template na campanha ainda (isso é o Bloco 4) — a vinculação usada no teste foi feita via SQL direto, exatamente como o plano previa.

**Goal:** Permitir que uma campanha via canal oficial use um template aprovado (em vez de só texto livre), eliminando a falha `outside_24h_window` em todo lead que nunca respondeu, e rastrear o custo real por campanha (`whatsapp_official_usage_log.campaign_id`).

**Arquitetura:** Schema novo (3 colunas), wiring nos 2 loops de `send-whatsapp/index.ts` (multi/legado) reusando helpers já prontos (`buildNamedParameters`/`buildPositionalParameters`/`sendViaMetaOfficial` já aceitam template — só nunca foram conectados), e um lookup de `campaign_id` em `meta-whatsapp-webhook/index.ts` no momento do metering de custo.

**Tech Stack:** PostgreSQL, Deno Edge Functions.

**Contexto que o implementador PRECISA saber (confirmado por leitura de código real nesta sessão, não suposição):**

- `_shared/whatsapp/provider.ts:32-47` já define `MetaSendParams.template?: MetaTemplateParams` e `sendViaMetaOfficial` (linha 50+) já processa esse campo (valida via `validateTemplateParameters` antes de qualquer chamada de rede) — **não precisa mexer neste arquivo**.
- `_shared/whatsapp/template-params.ts` já tem `buildNamedParameters(variableMap, lead)` e `buildPositionalParameters(variableMap, lead)`, prontos e testados, mas **hoje são código morto** — nenhum dos 3 motores de envio os chama (confirmado por grep). Este bloco é a primeira vez que eles são usados de verdade.
- `send-whatsapp/index.ts:349-350` já faz `select('*, whatsapp_instances(*)')` em `campaigns` — um `*` — então assim que a coluna `whatsapp_template_id` existir na tabela, ela **já vem automaticamente** no objeto `campaign`, sem precisar mudar essa query.
- A checagem de janela de 24h está em EXATAMENTE 2 lugares em `send-whatsapp/index.ts`, ambos com o comentário `"Nenhuma campanha ainda especifica 'usar template'"` (que fica desatualizado depois deste bloco — atualizar os 2 comentários):
  - Modo multi-instância: linha **1586** (`isMetaOfficialInst`, bloco começa na 1568)
  - Modo legado: linha **2539** (`isMetaOfficialLegacy`, bloco começa na 2533)
  - Os 2 blocos são **quase idênticos** (mesmo padrão de duplicação do arquivo inteiro — 2 loops, um por modo). Qualquer mudança precisa ser feita nos 2.
- `meta-whatsapp-webhook/index.ts:277-295` (`handleStatuses`) já chama `logOfficialWhatsAppUsage` quando `st.pricing` vem preenchido, e **já correlaciona `st.id` (wamid) com `campaign_recipients.wa_message_id`** logo abaixo (linhas 306-320, pros campos `delivered_at`/`read_at`/`failed`) — mas ainda não faz esse lookup ANTES de chamar `logOfficialWhatsAppUsage`, então não tem como passar `campaign_id`.
- `_shared/whatsapp/usage-log.ts:23-28` (`LogUsageParams`) não tem campo `campaignId` ainda.
- **CLAUDE.md armadilha (não redescobrir):** correção num motor de envio não se propaga sozinha pro motor irmão — `trigger-processor`/`flow-processor` também chamam `sendViaMetaOfficial`, mas eles enviam mensagens de AUTOMAÇÃO avulsas (sem conceito de "campanha"/template vinculado) — **este bloco não precisa mexer neles** (não têm de onde ler um `template_id`, esse conceito não existe pra automação ainda). Mencionar isso explicitamente no PR/commit pra não parecer descuido.
- Org de teste: **"DizPara Admin"** (`1ebf2337-4e4e-4180-839b-3da2a7218f77`). Templates reais já existentes lá: `teste_bloco_c_final` (`approved`, UTILITY) e `teste_validacao_01` (`pending`, UTILITY — não pode ser usado pra enviar, só aprovado serve). Se precisar de um template aprovado pra testar de ponta a ponta e não houver um pronto, pode ser necessário esperar aprovação da Meta ou usar o já aprovado.

---

### Task 1: Migration — vínculo campanha↔template e `campaign_id` no log de custo

**Files:**
- Create: `supabase/migrations/525_campaign_template_link.sql`

- [x] **Step 1: Ler ao vivo o schema atual de `campaigns`, `campaign_steps` e `whatsapp_official_usage_log`** via SSH (`information_schema.columns`, filtrando por `table_schema='public'`) — confirmar que nenhuma dessas 3 colunas já existe com outro nome, e confirmar o tipo exato de `campaigns.id`/`whatsapp_templates.id` (`uuid`, esperado).

- [x] **Step 2: Escrever a migration**

```sql
-- 525_campaign_template_link.sql
--
-- Fase 2 do WhatsApp Oficial, Bloco 2: vincula campanha (e cada passo de
-- sequência) a um template aprovado do canal oficial, e permite rastrear
-- o custo real de whatsapp_official_usage_log por campanha.
--
-- ON DELETE SET NULL (não RESTRICT nem CASCADE): apagar um template não
-- deveria travar nem apagar em cascata uma campanha que já foi enviada
-- usando ele -- só desvincula o histórico. Mesmo raciocínio de
-- campaign_steps.whatsapp_instance_id, que já usa SET NULL hoje.

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS whatsapp_template_id uuid REFERENCES public.whatsapp_templates(id) ON DELETE SET NULL;

ALTER TABLE public.campaign_steps
  ADD COLUMN IF NOT EXISTS whatsapp_template_id uuid REFERENCES public.whatsapp_templates(id) ON DELETE SET NULL;

ALTER TABLE public.whatsapp_official_usage_log
  ADD COLUMN IF NOT EXISTS campaign_id uuid REFERENCES public.campaigns(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_whatsapp_official_usage_log_campaign_id
  ON public.whatsapp_official_usage_log (campaign_id)
  WHERE campaign_id IS NOT NULL;

COMMENT ON COLUMN public.campaigns.whatsapp_template_id IS
  'Template aprovado do canal oficial usado por esta campanha (Fase 2, Bloco 2). NULL = texto livre (sujeito a janela de 24h) ou canal não-oficial.';
COMMENT ON COLUMN public.whatsapp_official_usage_log.campaign_id IS
  'Preenchido via lookup em campaign_recipients.wa_message_id no momento do metering (meta-whatsapp-webhook/index.ts, handleStatuses) -- NULL quando o envio não veio de uma campanha (automação avulsa).';
```

- [x] **Step 3: Dry-run `BEGIN;`/`ROLLBACK;` via SSH**, confirmando que as 3 colunas aparecem em `information_schema.columns` dentro da transação, com o `REFERENCES` correto (`\d campaigns` ou consulta a `information_schema.table_constraints`/`key_column_usage`).

- [x] **Step 4: Aguardar confirmação explícita do usuário antes de aplicar em produção.** (Nesta sessão já há autorização geral pra seguir sem re-perguntar a cada bloco — mas ainda assim rode o dry-run e reporte antes de aplicar de verdade, deixando o controller decidir se aplica em sequência com o resto ou pausa.)

- [x] **Step 5: Commit**

```bash
git add supabase/migrations/525_campaign_template_link.sql
git commit -m "$(cat <<'EOF'
feat(whatsapp): vincula campanha a template aprovado e rastreia custo por campanha

campaigns.whatsapp_template_id e campaign_steps.whatsapp_template_id
permitem escolher um template aprovado do canal oficial em vez de
texto livre (elimina a falha outside_24h_window em lead que nunca
respondeu). whatsapp_official_usage_log.campaign_id permite atribuir
o custo real a uma campanha especifica.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Backend — `usage-log.ts` aceita `campaignId`

**Files:**
- Modify: `supabase/functions/_shared/whatsapp/usage-log.ts`

- [x] **Step 1: Ler o arquivo inteiro** (já colado no contexto acima, mas confirme que não mudou).

- [x] **Step 2: Adicionar `campaignId` opcional a `LogUsageParams` e ao INSERT:**

```ts
interface LogUsageParams {
  // deno-lint-ignore no-explicit-any
  supabase: any
  orgId: string
  instanceId: string
  wamid: string
  pricing: MetaStatusPricing | undefined
  campaignId?: string | null
}
```

E no `insert`, adicionar `campaign_id: campaignId ?? null,` junto dos outros campos.

- [x] **Step 3: `deno check` comparado ao baseline** (`git stash`/`git stash pop`).

- [x] **Step 4: Rodar os testes existentes deste arquivo** (procure por `usage-log.test.ts` — se existir, estenda com um caso cobrindo `campaignId` preenchido e outro com `campaignId` ausente/`null`, confirmando que o INSERT grava `campaign_id: null` sem quebrar quando omitido).

- [x] **Step 5: Commit**

```bash
git add supabase/functions/_shared/whatsapp/usage-log.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): usage-log aceita campaignId opcional

Permite ao caller (meta-whatsapp-webhook) atribuir o custo registrado
a uma campanha especifica quando o envio se origina de uma. Continua
opcional -- automacoes avulsas nunca tem campaignId.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Backend — resolver e propagar `campaign_id` no webhook de status

**Files:**
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts`

- [x] **Step 1: Ler `handleStatuses` inteira** (função em torno da linha 277-330 — confirme os números reais antes de editar, pode ter mudado).

- [x] **Step 2: Antes de chamar `logOfficialWhatsAppUsage`, buscar `campaign_id` de `campaign_recipients` pelo `wa_message_id`:**

```ts
if (st.pricing) {
  // Resolve campaign_id (Fase 2, Bloco 2) -- mesma correlação por
  // wa_message_id que já é feita logo abaixo pros campos delivered_at/
  // read_at/failed, só que precisa vir ANTES pra poder passar adiante
  // pro metering de custo. maybeSingle() porque nem todo envio Meta vem
  // de campanha (automação avulsa não tem campaign_recipients).
  const { data: usageRecipient } = await supabase
    .from('campaign_recipients')
    .select('campaign_id')
    .eq('wa_message_id', st.id)
    .eq('org_id', orgId)
    .maybeSingle()

  logOfficialWhatsAppUsage({
    supabase,
    orgId,
    instanceId,
    wamid: st.id,
    pricing: st.pricing,
    campaignId: usageRecipient?.campaign_id ?? null,
  }).catch((e: unknown) => console.error('[meta-whatsapp-webhook] logOfficialWhatsAppUsage falhou:', e))
}
```

Substitua o bloco existente (que hoje NÃO tem o lookup nem `campaignId`) por este. Preserve o comentário existente acima do bloco (Bloco E, Task 3), só acrescentando a nota sobre o `campaign_id` novo.

- [x] **Step 3: `deno check` comparado ao baseline.**

- [x] **Step 4: Rodar os testes existentes de `meta-whatsapp-webhook`** (`deno test` no arquivo/pasta de teste correspondente) e confirmar que nada quebrou. Se existir um teste de `handleStatuses`/metering de custo, estender com um caso que popula `campaign_recipients.wa_message_id` antes de chamar a função e confirma que `logOfficialWhatsAppUsage` é chamado com o `campaignId` certo (pode precisar de um spy/mock, siga o padrão de teste já usado no arquivo).

- [x] **Step 5: Commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/index.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): resolve campaign_id antes de gravar custo do canal oficial

handleStatuses agora busca campaign_recipients.campaign_id pelo
wa_message_id antes de chamar logOfficialWhatsAppUsage, permitindo
atribuir o custo a uma campanha especifica quando aplicavel.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Backend — wiring de template no motor de campanhas (`send-whatsapp/index.ts`)

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts`

Esta é a task mais delicada do bloco — mexe no arquivo de 2800+ linhas que já tem 2 loops quase idênticos (multi-instância e legado). Leia o arquivo com cuidado antes de editar, e confirme os números de linha reais (podem ter mudado desde a última leitura desta sessão).

- [x] **Step 1: Ler o arquivo inteiro nas regiões relevantes**: onde `campaign` é buscado (em torno da linha 349-350, `select('*, whatsapp_instances(*)')`), e os 2 blocos `isMetaOfficialInst`/`isMetaOfficialLegacy` (em torno de 1568-1615 e 2533-2566 — números confirmados nesta sessão, mas releia antes de editar).

- [x] **Step 2: Logo depois do fetch de `campaign` (uma única vez, fora dos loops de recipient), buscar o template vinculado se houver:**

```ts
// Fase 2, Bloco 2: se a campanha tem um template vinculado, busca a linha
// uma única vez (fora do loop por destinatário -- o template é o mesmo
// pra todos). Só usa se status='approved': um template pausado/rejeitado
// depois de a campanha já estar configurada não deveria voltar a ser
// usado silenciosamente -- cai no fallback de texto livre (e a checagem
// de janela de 24h volta a valer, com a chance real de falhar
// visivelmente em vez de a Meta rejeitar o template direto).
let officialTemplate: {
  name: string
  language: string
  parameter_format: string
  variable_map: string[]
} | null = null
if (campaign.whatsapp_template_id) {
  const { data: templateRow } = await supabase
    .from('whatsapp_templates')
    .select('name, language, parameter_format, variable_map')
    .eq('id', campaign.whatsapp_template_id)
    .eq('status', 'approved')
    .maybeSingle()
  officialTemplate = templateRow ?? null
}
```

Posicionar esse bloco no lugar certo do arquivo real (depois do fetch de `campaign`, antes do loop de destinatários — confirme a estrutura real lendo o arquivo, não assuma a linha exata).

- [x] **Step 3: No modo multi-instância (bloco `isMetaOfficialInst`, em torno da linha 1568-1615), substituir a lógica por:**

```ts
if (isMetaOfficialInst) {
  // WhatsApp API Oficial (Bloco B): ver comentário equivalente no modo
  // legado abaixo — um único caminho cobre texto E mídia.
  //
  // WhatsApp API Oficial (Bloco C + Bloco 2 da Fase 2): com template
  // aprovado vinculado à campanha, a janela de 24h NÃO se aplica —
  // template reabre a conversa mesmo fora da janela, é literalmente pra
  // isso que ele existe. Sem template, mantém a checagem de sempre.
  let metaTemplateParam: MetaTemplateParams | undefined
  if (officialTemplate) {
    const parameters = officialTemplate.parameter_format === 'NAMED'
      ? buildNamedParameters(officialTemplate.variable_map, recipient as unknown as MessageVarsLead)
      : buildPositionalParameters(officialTemplate.variable_map, recipient as unknown as MessageVarsLead)
    metaTemplateParam = {
      name: officialTemplate.name,
      language: officialTemplate.language,
      components: parameters.length > 0 ? [{ type: 'body', parameters }] : [],
    }
  } else {
    const withinWindowMulti = await isWithin24hWindow(supabase, config.instance_id, phone)
    if (!withinWindowMulti) {
      throw new Error(JSON.stringify({
        error: { code: 131047, message: 'Message failed to send because more than 24 hours have passed since the customer last replied to this number.' },
      }))
    }
  }
  const metaResultMulti = await sendViaMetaOfficial(supabase, {
    instanceId: config.instance_id,
    phoneNumberId: instData.phone_number_id ?? '',
    to: phone,
    text: metaTemplateParam ? undefined : body,
    template: metaTemplateParam,
    mediaUrl: mediaUrl || undefined,
    mediaType: (mediaType || undefined) as 'image' | 'video' | 'document' | 'audio' | undefined,
  })
  if (!metaResultMulti.ok) {
    throw Object.assign(new Error(metaResultMulti.rawError ?? 'Falha desconhecida no envio via API oficial'), { status: metaResultMulti.status })
  }
  waMessageIdMulti = metaResultMulti.waMessageId ?? null
  if (!isGroupMulti) {
    await supabase.from('whatsapp_messages').insert({
      org_id: campaign.org_id, instance_id: config.instance_id, lead_id: recipient.lead_id, phone,
      direction: 'outbound', body, external_id: waMessageIdMulti, status: 'delivered', sent_at: new Date().toISOString(),
    }).then(({ error }: { error: unknown }) => {
      if (error) console.error('[send-whatsapp] falha ao gravar outbound em whatsapp_messages (multi):', error)
    })
  }
}
```

**IMPORTANTE:** o parâmetro `recipient` passado pra `buildNamedParameters`/`buildPositionalParameters` precisa ter o formato `MessageVarsLead` esperado por `_shared/message-vars.ts` (`{nome}`, `{email}`, `{telefone}`, `{cidade}`, `{empresa}`, `{data}`, `{hora}`). Confirme como o `recipient`/`lead` já é buscado/formatado nesse ponto do arquivo (provavelmente já existe uma variável `lead` completa vinda de um JOIN anterior, não só `recipient` — leia o código real antes de decidir qual variável passar; o cast `as unknown as MessageVarsLead` acima é só um placeholder de tipo, ajuste pro tipo real disponível no escopo).

Adicione o import necessário no topo do arquivo:
```ts
import { buildNamedParameters, buildPositionalParameters } from '../_shared/whatsapp/template-params.ts'
import type { MetaTemplateParams } from '../_shared/whatsapp/provider.ts'
```
Confirme os caminhos relativos reais (o arquivo está em supabase/functions/send-whatsapp/, os imports de _shared provavelmente já seguem esse padrão — confirme lendo outros imports já existentes no topo do arquivo).

- [x] **Step 4: Replicar EXATAMENTE a mesma mudança no modo legado (bloco `isMetaOfficialLegacy`, em torno da linha 2533-2566)** — mesma lógica, variáveis com sufixo `Legacy` em vez de `Multi` (`withinWindowLegacy`, `metaResultLegacy`, `instance!.id`/`instance!.phone_number_id` em vez de `config.instance_id`/`instData.phone_number_id`), seguindo o padrão de nomenclatura já usado no resto do arquivo pro modo legado.

- [x] **Step 5: Atualizar os 2 comentários desatualizados** que dizem *"Nenhuma campanha ainda especifica 'usar template' (isso é Bloco F...)"* — não é mais verdade, remover ou reescrever citando este bloco (Fase 2, Bloco 2).

- [x] **Step 6: `deno check` comparado ao baseline** (este arquivo tem MUITOS erros baseline pré-existentes documentados nesta sessão — o que importa é nenhum erro NOVO).

- [x] **Step 7: Rodar a suíte completa de testes Deno** (`deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions`) e confirmar que não regrediu nenhum teste existente de `send-whatsapp`.

- [x] **Step 8: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): usa template aprovado da campanha quando vinculado

Quando campaigns.whatsapp_template_id aponta pra um template
status=approved, monta os parametros via buildNamedParameters/
buildPositionalParameters (ja existiam, nunca eram chamados) e envia
como template em vez de texto livre -- pula a checagem de janela de
24h, que so se aplica a texto livre. Sem template vinculado (ou
template nao mais aprovado), mantem o comportamento anterior
inalterado. Replicado nos 2 modos (multi-instancia e legado).

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Validação de template pertencente à org/instância certa

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts` (mesmo lookup da Task 4, Step 2 — estender)

- [x] **Step 1: Estender a query de `officialTemplate` da Task 4 (Step 2) pra também confirmar que o template pertence à MESMA instância que a campanha está usando** (`instance_id` do template = instância resolvida pra este destinatário/config) **e à mesma org** (`org_id = campaign.org_id`, RLS já deveria cobrir isso mas reforçar explicitamente na query é mais seguro e explícito):

```ts
.eq('id', campaign.whatsapp_template_id)
.eq('status', 'approved')
.eq('org_id', campaign.org_id)
```

Nota: em modo multi-instância, a instância pode variar por chip (`config.instance_id`); se o template estiver vinculado a uma instância diferente da que vai enviar, decida (e documente a decisão no código): usar mesmo assim (a Graph API vai aceitar ou rejeitar) ou tratar como "sem template" e cair no texto livre + checagem de 24h. **Recomendação: cair no texto livre** — é o comportamento mais seguro e não quebra silenciosamente uma campanha multi-instância que só tem template configurado pra 1 dos chips.

- [x] **Step 2: Se o template não estiver `approved` (rejeitado/pausado/desativado) e a campanha tinha um `whatsapp_template_id` configurado, decidir o comportamento**: cair em texto livre (com a checagem de 24h voltando a valer, podendo falhar com `outside_24h_window`) é o comportamento mais simples e seguro — documente essa decisão num comentário. Não é necessário notificar o usuário nesta task (fora de escopo — o Bloco 5, tela de detalhe da campanha, é quem vai mostrar a saúde do template).

- [x] **Step 3: `deno check` + testes**, mesmo padrão das tasks anteriores.

- [x] **Step 4: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "$(cat <<'EOF'
fix(whatsapp): valida org/status do template vinculado antes de usar

Reforca eq('status','approved') e eq('org_id', campaign.org_id) na
query do template vinculado -- template rejeitado/pausado depois de
configurado cai de volta pra texto livre (com a checagem de janela de
24h voltando a valer) em vez de falhar silenciosamente ou usar
template de outra org.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Teste funcional real e deploy

> **Não pausar pra pedir confirmação de novo** — a usuária já autorizou seguir por todos os blocos sem pausas repetidas, incluindo aplicar migrations e fazer deploy. Se um subagente for bloqueado pelo classificador de segurança do harness ao tentar rodar um comando de deploy/produção, **reportar BLOCKED pro controller imediatamente com o erro exato**, nunca tentar contornar trocando de ferramenta — o controller (sessão principal) assume o comando sensível diretamente quando isso acontecer.

**Files:** nenhum arquivo novo.

- [x] **Step 1: Confirmar `git push origin main`.**
- [x] **Step 2: Aplicar a migration 525 em produção** (dry-run de novo primeiro, migration pode ter sido escrita há um tempo).
- [x] **Step 3: Deploy do `send-whatsapp/index.ts` e `meta-whatsapp-webhook/index.ts`** (o `index.ts` inteiro desta vez, não só `_shared/` — subir o arquivo completo via SFTP+paramiko, backup `.bak_<timestamp>` do antigo, restart do container de functions, boot-health-check esperando 401/400/403).
- [x] **Step 4: Teste funcional real na org "DizPara Admin":**
  - Editar a campanha ou criar uma nova apontando `whatsapp_template_id` pro template `teste_bloco_c_final` (approved) diretamente via SQL (`UPDATE campaigns SET whatsapp_template_id = ... WHERE id = ...`) já que a UI de escolher template na campanha só vem no Bloco 4 — **isso é esperado, não é bug desta task**.
  - Disparar a campanha pra um lead que NUNCA respondeu (fora da janela de 24h) e confirmar que a mensagem é entregue via template SEM cair em `outside_24h_window`.
  - Confirmar `whatsapp_official_usage_log` ganhando uma linha nova com `campaign_id` preenchido (se o template for de categoria paga — UTILITY é paga fora da janela de atendimento, então deve gerar custo).
- [x] **Step 5: Marcar os checkboxes deste plano e commitar.**
- [x] **Step 6: Atualizar o macro plano** com `STATUS: CONCLUÍDO` no Bloco 2, resumindo achados reais.

---

## Verificação

- Campanha com template aprovado entrega **fora** da janela de 24h pra lead que nunca respondeu (antes: falhava com `outside_24h_window`; depois: entrega via template).
- Campanha SEM template vinculado continua se comportando exatamente como antes (regressão zero) — testar uma campanha de texto livre pra lead que respondeu recentemente (deve continuar funcionando) e outra pra lead que nunca respondeu (deve continuar falhando com `outside_24h_window`, comportamento correto e inalterado).
- `whatsapp_official_usage_log` ganha `campaign_id` preenchido quando aplicável, `null` quando o envio vem de automação avulsa.
- `deno test` completo sem regressão nos 2 arquivos tocados nem nos motores irmãos (`trigger-processor`/`flow-processor` não foram tocados neste bloco — confirmar que continuam passando, já que importam módulos compartilhados que FORAM tocados: `usage-log.ts`).
