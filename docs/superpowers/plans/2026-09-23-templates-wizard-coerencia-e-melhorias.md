# Templates + Wizard: coerência mensagem/template, edição de aprovado e melhorias da tela

**STATUS: CONCLUÍDO em 2026-09-23.** As 9 tasks fechadas e verificadas ao vivo em produção. Entregue: (1) módulo compartilhado de preview de template, consolidando 3 cópias divergentes; (2) wizard corrigido — texto livre e template agora mutuamente exclusivos, preview honesto, sem mais o bug de "mensagem prometida ≠ mensagem enviada"; (3) contador de caracteres (limite 1024) no editor; (4) lista de templates mostrando a conexão dona de cada template; (5) badge de uso em campanhas + aviso honesto na exclusão; (6) bloco de rejeição com orientação real de como contestar (link pro WhatsApp Manager, já que a Meta não expõe endpoint de apelação); (7) nova ação `edit` no backend (`manage-whatsapp-templates`) pra editar template aprovado com reanálise automática pela Meta; (8) frontend usando essa ação, com nome/idioma travados e aviso do limite de 1 edição/24h; (9) deploy de backend + frontend em produção, com todas as verificações centrais confirmadas ao vivo — incluindo o ciclo completo `edit → pending → sync → approved` contra a Graph API real, e o bug do TermsGate do addendum abaixo (que era um gap de deploy do frontend, não um bug de código) confirmado resolvido via logout/login real sem o modal reaparecer. Ver Task 9 para o detalhe completo da verificação de produção.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Corrigir a incoerência real entre "mensagem personalizável" e "template aprovado" no wizard de campanha (hoje o texto livre é descartado em silêncio e o preview mente sobre o que será enviado), permitir editar template aprovado com reanálise automática pela Meta, e fechar 4 lacunas concretas da tela de Templates.

**Architecture:** Mudança majoritariamente de frontend (React/Vite) — o backend de envio já faz a coisa certa, o bug é de UI. Uma única adição de backend: ação `edit` no Edge Function `manage-whatsapp-templates` chamando `POST /{meta_template_id}` da Graph API. Lógica de preview de template hoje duplicada em 3 arquivos é consolidada num módulo compartilhado antes de ganhar um 4º consumidor.

**Tech Stack:** React 19 + TypeScript + Vite, TanStack Query, Radix (Dialog/Select), Supabase self-hosted (Postgres + Edge Functions em Deno), Meta WhatsApp Cloud API (Graph API v23.0).

---

## Contexto: o que foi confirmado antes de escrever este plano

**O bug central (confirmado lendo o código real, não suposto):**

1. `CampaignCreateModal.tsx:3185-3193` — a textarea de texto livre (com variáveis `{nome}`, `{email}`...) é renderizada SEMPRE que o canal é WhatsApp.
2. `CampaignCreateModal.tsx:3249-3277` — o seletor "Template aprovado (opcional)" aparece logo abaixo quando `waProvider === 'meta_official'`, sem nenhuma interação com o bloco de texto livre acima.
3. `send-whatsapp/index.ts:1700` — `text: metaTemplateParamMulti ? undefined : body`. **Com template selecionado, o texto livre é descartado por completo.** O mesmo padrão se repete no modo legado (`:2675`).
4. `CampaignCreateModal.tsx:4723-4727` — `WhatsAppPhonePreview` recebe SEMPRE `body={activeBody}` (o texto livre), nunca o template. **O preview mente**: mostra um texto que não será enviado.

**Sobre "duas variáveis diferentes" (preocupação da usuária):** não são dois sistemas. Template e texto livre usam o MESMO vocabulário de variáveis (`CAMPAIGN_BODY_VARIABLES` em `src/shared/lib/messageVariables.ts`: nome/email/telefone/cidade/empresa/data/hora — confirmado pelo comentário em `TemplateEditorModal.tsx:17-21`). A diferença é só de SINTAXE, imposta pela Meta: template exige placeholders numerados (`{{1}}`, `{{2}}`) na ordem do `variable_map`, texto livre usa tags nomeadas inline. Não há o que unificar — há o que deixar explícito na UI.

**Decisão da usuária (AskUserQuestion, 2026-09-23):** esconder o texto livre ao escolher template (em vez de reestruturar a etapa em abas), e implementar as 4 melhorias da tela de templates (conexão na lista, contador de caracteres, uso em campanhas, bloco de rejeição melhorado).

**Fatos da Graph API confirmados por pesquisa na documentação oficial (setembro/2026):**

- **Editar template aprovado É possível**: `POST /v23.0/{template-id}` com novo `components` (substituição total do conjunto, não edição parcial). A Meta **reavalia automaticamente** ("the API automatically re-approves the template unless it fails template review"). Limite: **1 edição por 24h, até 10 por 30 dias** para status `APPROVED`. `REJECTED`/`PAUSED` não têm esse limite. Nome e idioma NÃO podem mudar num template já submetido.
- **Contestar rejeição NÃO tem endpoint de API.** Só existe pela UI do WhatsApp Manager (abrir o template rejeitado → "Request Review" → justificativa → Submit; resposta em 24-48h). O status resultante (`Appeal Requested`) é LEGÍVEL via API, mas não DISPARÁVEL. Portanto este plano **não** cria um botão que finge contestar — cria orientação honesta + link.
- **Fora de escopo deste plano (projeto separado):** templates com `HEADER`/`FOOTER`/`BUTTONS`/`CAROUSEL`. São suportados pela Meta (carrossel: até 10 cards, só MARKETING; botões: até 10, com regras de mistura entre quick-reply e não-quick-reply), mas exigem editor novo, builder de payload novo e preview novo — tamanho comparável ao estúdio de templates inteiro.

**Bug de "tela travada ao clicar em + Novo template": NÃO reproduzido, fora deste plano por ora.** Uma investigação dedicada (~20 execuções via Playwright, Chromium/Firefox/WebKit + viewport mobile, produção e local, com captura de `console`/`pageerror`) não conseguiu reproduzir o congelamento em nenhum cenário: clique simples, duplo-clique, preenchimento completo, abrir/fechar os 3 selects, fechar por Cancelar/X/backdrop/Escape (inclusive com select aberto), 3 ciclos seguidos, e entrada pelos fluxos de visualizar/duplicar. A hipótese mais promissora (`pointer-events: none` travado por conflito Radix Dialog+Select) foi **descartada com evidência** — `@radix-ui/react-select@2.3.7` não expõe a prop `modal`, e `document.body.style.pointerEvents` sempre voltou a `''` após o fechamento. Nenhum fix foi aplicado (seria palpite). **Pendente de informação da usuária** antes de nova tentativa: navegador/versão/SO, se ocorre em aba anônima sem extensões, print do console do DevTools no instante do clique, qual organização, e se o botão aparece acinzentado ou normal quando trava. Achado colateral registrado (não é a causa, não corrigido aqui): warning React `Select is changing from uncontrolled to controlled`, vindo do select de Conexão enquanto a query de instâncias não resolve.

**Armadilhas do projeto que se aplicam aqui (CLAUDE.md):**
- `npx tsc --noEmit -p .` é no-op. Use `pnpm build` / `tsc -b`.
- `_shared/` de Edge Function é versionado à mão no servidor: comparar `md5sum` antes de subir.
- Deploy de frontend se verifica por **string literal** no chunk real, nunca só pelo hash do `index-*.js`.
- Espelho manual dessincronizado é a classe de bug mais recorrente deste repo — por isso a Task 1 consolida `extractTemplateBodyText` (hoje duplicada em 2 arquivos) ANTES de acrescentar o 3º consumidor.

---

## File Structure

| Arquivo | Responsabilidade | Ação |
|---|---|---|
| `src/shared/lib/whatsappTemplatePreview.ts` | Extrair o corpo de um template e resolver seus placeholders pra exibição | **Criar** (consolida duplicação existente) |
| `src/features/campaigns/components/CampaignCreateModal.tsx` | Wizard: esconder texto livre em modo template, preview honesto | Modificar |
| `src/features/campaigns/CampaignDetail.tsx` | Passa a importar o helper compartilhado | Modificar (só o import) |
| `src/features/whatsapp/WhatsAppTemplates.tsx` | Lista: conexão, uso em campanhas, bloco de rejeição | Modificar |
| `src/features/whatsapp/components/TemplateEditorModal.tsx` | Editor: contador de caracteres, edição de aprovado, orientação de contestação | Modificar |
| `supabase/functions/manage-whatsapp-templates/index.ts` | Nova ação `edit` (Graph API `POST /{template-id}`) | Modificar |

---

### Task 1: Helper compartilhado de preview de template

**Por quê primeiro:** `extractTemplateBodyText` já está duplicada byte-a-byte em `CampaignDetail.tsx:81` e `CampaignCreateModal.tsx:248`, e `resolvePreviewText` vive isolada em `TemplateEditorModal.tsx:97`. A Task 2 precisa das duas no wizard — sem consolidar, viraria a 3ª/4ª cópia, exatamente a armadilha de espelho manual que já causou incidente real neste repo.

**Files:**
- Create: `src/shared/lib/whatsappTemplatePreview.ts`
- Modify: `src/features/campaigns/CampaignDetail.tsx:81` (remover a cópia local, importar)
- Modify: `src/features/campaigns/components/CampaignCreateModal.tsx:248` (idem)
- Modify: `src/features/whatsapp/components/TemplateEditorModal.tsx:74-106` (idem)

- [x] **Step 1: Leia as 3 implementações atuais** (`CampaignDetail.tsx:81`, `CampaignCreateModal.tsx:248`, `TemplateEditorModal.tsx:79-106`) e confirme se são idênticas ou se divergiram. Se divergiram, a versão de `TemplateEditorModal` é a mais completa (resolve NAMED e POSITIONAL — ver o comentário `:85-96` sobre o artefato visual `{João Silva}` achado em teste real) e deve ser a base. (As duas cópias de `extractTemplateBodyText` eram byte-idênticas no corpo; só o comentário divergia.)

- [x] **Step 2: Crie o módulo compartilhado** com as 3 funções, preservando **integralmente** os comentários de "por quê" das versões originais (eles documentam achados reais de produção):

```ts
// src/shared/lib/whatsappTemplatePreview.ts
//
// Leitura/preview de template da API oficial do WhatsApp. Consolidado aqui
// em 2026-09-23 porque `extractTemplateBodyText` ja existia duplicada em
// CampaignDetail.tsx e CampaignCreateModal.tsx, e `resolvePreviewText` vivia
// isolada em TemplateEditorModal.tsx -- o wizard passou a precisar das duas
// (coerencia mensagem/template), e uma 4a copia manual repetiria a classe de
// bug de "espelho dessincronizado" ja documentada no CLAUDE.md deste projeto.

interface MetaBodyComponent {
  type: 'BODY'
  text: string
  example?: { body_text?: string[][] }
}

function isBodyComponent(c: unknown): c is MetaBodyComponent {
  return typeof c === 'object' && c !== null
    && (c as Record<string, unknown>).type === 'BODY'
    && typeof (c as Record<string, unknown>).text === 'string'
}

/** Corpo cru do template, com os placeholders ainda no formato da Meta. */
export function extractTemplateBodyText(components: unknown[]): string {
  return components.find(isBodyComponent)?.text ?? ''
}

/** Valores de exemplo que a Meta exige em template com variavel. */
export function extractTemplateExampleValues(components: unknown[]): string[] {
  return components.find(isBodyComponent)?.example?.body_text?.[0] ?? []
}

// Resolve tanto {{1}},{{2}}... (POSITIONAL) quanto {{nome}},{{empresa}}...
// (NAMED) -- achado ao vivo contra dado real de producao (2026-09-21): o
// template "teste_bloco_c_final" usa NAMED com placeholder `{{nome}}`. Sem o
// segundo `.split()`, esse `{{nome}}` chegava intacto em WhatsAppPhonePreview,
// que faz sua PROPRIA substituicao de `{nome}` (chave simples) -- e `{{nome}}`
// contem `{nome}` como substring, entao sobrava um artefato tipo "{Joao Silva}".
export function resolveTemplatePreviewText(
  bodyText: string,
  variableMap: string[],
  exampleValues: string[],
): string {
  let result = bodyText
  variableMap.forEach((varName, i) => {
    const n = i + 1
    const value = exampleValues[i]?.trim() || `[exemplo ${n}]`
    result = result.split(`{{${n}}}`).join(value)
    result = result.split(`{{${varName}}}`).join(value)
  })
  return result
}
```

- [x] **Step 3: Troque os 3 call sites por imports do módulo novo** e apague as definições locais. Em `TemplateEditorModal.tsx`, `resolvePreviewText` vira `resolveTemplatePreviewText` (renomeie a chamada em `:312`).

- [x] **Step 4: `pnpm build`** — precisa passar limpo. (NÃO use `npx tsc --noEmit -p .`, é no-op neste repo.)

- [x] **Step 5: Commit** (`4b74877`)

---

### Task 2: Wizard — texto livre e template mutuamente exclusivos

**Files:**
- Modify: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [x] **Step 1: Releia o bloco de mensagem** (`:3100-3280`), o seletor de template (`:3249-3277`), o schema zod de `body_text` (perto de `:137`) e o ponto onde `WhatsAppPhonePreview` é montado (`:4721-4728`). Confirme os números de linha reais antes de editar — outras tasks desta sessão podem ter deslocado o arquivo. (Confirmado: o schema zod nunca chegou a exigir `body_text` — é `.optional()` desde sempre; a obrigatoriedade real é um check manual em `goNext()`, ver Step 6.)

- [x] **Step 2: Derive o estado de "modo template"** perto de onde `activeBody` é calculado (`:2068`):

```tsx
// Fase pos-Bloco 8 (2026-09-23): com template selecionado, o backend
// DESCARTA o texto livre (`send-whatsapp/index.ts:1700`:
// `text: metaTemplateParamMulti ? undefined : body`) -- a Meta so aceita a
// redacao exata que aprovou. Manter a textarea visivel nesse modo fazia a
// tela prometer uma personalizacao que nunca era enviada, e o preview do
// celular mostrava justamente o texto descartado.
const chosenTemplate = approvedTemplates?.find(t => t.id === watch('whatsapp_template_id'))
const isTemplateMode = waProvider === 'meta_official' && !!chosenTemplate
const templatePreviewText = chosenTemplate
  ? resolveTemplatePreviewText(
      extractTemplateBodyText(chosenTemplate.components),
      chosenTemplate.variable_map ?? [],
      extractTemplateExampleValues(chosenTemplate.components),
    )
  : ''
```

- [x] **Step 3: Esconda o bloco de texto livre em modo template.** Envolva o bloco que contém a textarea, os botões de variável, o seletor de variante e o aviso anti-ban (aprox. `:3100-3242`) em `{!isTemplateMode && ( ... )}`. **Não** apague nada — só condicione.

- [x] **Step 4: Aviso explícito no bloco de template** (dentro do `<div>` do seletor, logo acima do `CustomSelect` em `:3257`), visível só quando `isTemplateMode`:

```tsx
{isTemplateMode && (
  <div className="flex items-start gap-2 rounded-xl border border-indigo-300/70 bg-indigo-50 dark:bg-indigo-950/20 dark:border-indigo-800/50 px-3 py-2.5">
    <SealCheck size={14} weight="fill" className="text-indigo-500 flex-shrink-0 mt-0.5" />
    <p className="text-[11px] leading-relaxed text-indigo-800 dark:text-indigo-300">
      Esta campanha vai enviar <strong>exatamente o texto do template aprovado</strong> abaixo — a Meta
      só aceita a redação que ela mesma aprovou. As variáveis do template são preenchidas automaticamente
      com os dados de cada lead. Para escrever uma mensagem livre, selecione <strong>&quot;Sem template&quot;</strong>
      (nesse caso, a entrega só acontece dentro de 24h da última resposta do lead).
    </p>
  </div>
)}
```

Importe `SealCheck` de `@phosphor-icons/react` se ainda não estiver importado neste arquivo (é o ícone já padronizado pra "oficial/Meta" em toda a Fase 2).

- [x] **Step 5: Preview do celular honesto** (`:4724`):

```tsx
<WhatsAppPhonePreview
  body={isTemplateMode ? templatePreviewText : activeBody}
  mediaPreviewUrl={mediaPreviewUrl}
  mediaType={mediaType}
/>
```

- [x] **Step 6: Resolva a validação de `body_text`.** Com a textarea escondida, `body_text` pode ficar vazio e travar o submit. **Verifique o schema real** e torne `body_text` obrigatório apenas quando NÃO houver template (`whatsapp_template_id` vazio) — via `.superRefine()` ou `.refine()` no schema do wizard. **Antes de escolher a abordagem**, confirme o que `CampaignDetail.tsx` renderiza pra uma campanha Meta com `body_text` vazio + template vinculado (o Bloco 5 adicionou um bloco de template dedicado lá, `:1644`) — se a tela de detalhe já mostra o template, persistir `body_text` vazio é correto e preferível a gravar lixo com `{{1}}`. (O schema zod de `body_text` já era `z.string().trim().optional()` — nunca exigiu nada por si só; a obrigatoriedade "sem interativa → precisa de texto" já era um check manual em `goNext()`, não no zod. Em vez de introduzir um `.superRefine()` novo e duplicar a regra em dois lugares, estendi o check manual existente pra também isentar `isTemplateMode`, espelhando exatamente o tratamento que `interactiveMsg` já recebia ali. Confirmado em `CampaignDetail.tsx`: `linkedTemplate`/`extractTemplateBodyText` renderizam o template a partir de `whatsapp_template_id`, nunca de `body_text` — gravar vazio é seguro.)

- [x] **Step 7: Limpar ao trocar de modo.** Ao selecionar um template, o `interactiveMsg` e as variantes extras não fazem sentido (a Meta não renderiza interativas fora de template, e variante A/B de texto livre não se aplica). Verifique o que já existe em `:3018` e `:3067` (já há `setValue('whatsapp_template_id', undefined)` em trocas de instância/canal) e faça o caminho inverso: ao escolher template, limpe `interactiveMsg` e reduza `variantBodies` a 1. **Há precedente registrado** de resíduo em banco por não limpar (`project_wizard_stale_interactive_meta_gap_2026_09_22` na memória) — feche essa ponta aqui. (Reusa `handleSelectInteractiveKind(null)` já existente em vez de duplicar a lógica de stash. Limpeza roda no `onValueChange` do `CustomSelect`, só quando o novo valor é um template real — ver Step 9 sobre o sentinel `__none__` que essa mesma mudança precisou.)

- [x] **Step 8: `pnpm build`** limpo.

- [x] **Step 9: Verificação funcional real** — suba `pnpm dev`, abra o wizard, canal WhatsApp API Meta, e confirme: (a) sem template, tudo como antes; (b) ao escolher template, a textarea some, o aviso aparece e o preview do celular passa a mostrar o corpo do template com os valores de exemplo; (c) ao voltar pra "Sem template", a textarea volta com o texto preservado; (d) dá pra avançar de etapa nos dois modos. **Mate o servidor pela árvore de processos ao terminar** (`Get-NetTCPConnection -LocalPort <porta>` → `taskkill /PID <pid> /T /F`) — `child.kill()` não mata netos neste projeto (incidente documentado no CLAUDE.md).

  **Testado ao vivo** contra produção real (local `pnpm dev` apontando pro Supabase self-hosted de produção, org "DizPara Admin", instância `meta-1333247149872650`, templates aprovados reais `teste_bloco_c_final`/`teste_validacao_01`) via Playwright, login com as credenciais de `Acessos/DizPara.md`: (a) confirmado — textarea/variáveis/aviso anti-ban normais, preview mostra texto livre; (b) confirmado — textarea some, aviso indigo aparece, preview passa a mostrar `Ola [exemplo 1], este e um teste do Bloco C.` (resolvendo `{{nome}}` NAMED do template `teste_bloco_c_final` com o fallback `[exemplo N]`, já que o template não tem `example.body_text` cadastrado); (c) e (d) — **achado real durante o teste, não previsto no plano**: o `CustomSelect` nunca teve uma opção pra "desmarcar" template (Radix `SelectItem` não aceita `value=""`), então depois de escolher um template **não existia nenhuma forma de voltar pra "Sem template" pela própria tela** — o dropdown reaberto só listava os templates aprovados. Corrigido no mesmo Step 7 usando o sentinel `'__none__'` (padrão já usado em `Leads.tsx`/`Radar.tsx`/`TestTriggerModal.tsx`/`FlowConfigPanel.tsx` neste repo) como opção real de "Sem template (texto livre)" na lista, mapeado de volta pra `undefined` no `onValueChange`. Reverificado depois do fix: volta pra "Sem template" reidrata a textarea com o texto original intacto ("Ola {nome}, temos uma condicao especial pra voce hoje!"), e avançar de etapa funciona nos dois modos (só bloqueou por "Nome da campanha" vazio, campo não relacionado a esta task). Console do browser: zero erros/warnings novos atribuíveis a esta mudança — só um 400 pré-existente de refresh-token expirado no boot da sessão de teste (nada a ver com o código) e um warning pré-existente do Radix Select ("uncontrolled to controlled", causado por `value={value || undefined}` dentro de `CustomSelect`, não tocado por esta task). Dev server morto pela árvore (`taskkill /PID <pid> /T /F`) e porta 5173 confirmada livre ao final. Não testado: template em status `draft`/`pending` (a org só tinha `approved`) e canal Evolution/email (fora de escopo desta task).

- [x] **Step 10: Commit** (`1a9c9d5` — SHA reescrita pra corrigir atribuição faltante, conteúdo idêntico)

  **Correção pós-revisão (2026-09-23):** um revisor independente achou 2 HIGH reais neste commit: (1) `isTemplateMode` usava `waProvider`, que só resolve via efeito assíncrono em modo edição — mesma armadilha de timing já documentada e corrigida nesta feature com `selectedMetaInstanceId` (commit `2de8d80`); (2) `body_text` obsoleto nunca era de fato zerado ao entrar em modo template (só limpava se houvesse >1 variante), reaparecendo em `CampaignDetail.tsx` como "Mensagem enviada" ao lado do bloco correto "Template vinculado", com texto DIFERENTE — exatamente a classe de bug que esta task existe pra fechar, só que relocada pra tela de relatório pós-envio. Também achou 1 MEDIUM (2 avisos do wizard — link/mídia e variáveis vazias — ainda lendo texto obsoleto em modo template). Tudo corrigido nos commits `bc43115`/`26dce94` (implementados num worktree isolado, cherry-picked pra `main` pelo controller após verificação direta do diff + confirmação de que `campaign_schedules.campaign_template` é `jsonb NOT NULL` — zerar uma chave interna do JSON não viola a constraint). Também incluída, na mesma leva, a legenda `{{1}} = Nome · {{2}} = Empresa` pedida pela usuária (variável real por posição, sem precisar abrir o editor de template). Verificação visual completa (incluindo o cenário que motivou o achado HIGH 2 — texto livre digitado antes de escolher template não deve sobreviver) delegada a um agente com acesso a `.env` real, já que a implementação da correção rodou num worktree sem credenciais.

  **Verificação visual concluída (2026-09-23), roteiro completo confirmado contra produção real** (org "DizPara Admin", template `teste_bloco_c_final`): sem template funciona normal; ao selecionar template, textarea/variantes somem, aviso indigo aparece, preview cru mostra a legenda nova `{{1}} = Nome`, preview do celular mostra o corpo resolvido (não `{{1}}` cru); voltar pra "Sem template" reseta a textarea pra vazio (comportamento esperado, documentado no código); avançar de etapa funciona sem bloqueio indevido. **Confirmação direta do fix do HIGH 2**: criada uma campanha de teste real com template vinculado + texto livre digitado antes (agendada bem no futuro, nunca disparada), aberta a tela de detalhe — bloco "Template vinculado" aparece corretamente, busca full-page confirmou que o bloco "Mensagem enviada" (texto obsoleto) **não aparece em lugar nenhum**. Campanha de teste pausada e excluída ao final, zero envio real. Console sem erros/warnings novos. Achado incidental fora de escopo, registrado em memória (`project_meta_warmup_banner_inconsistency_2026_09_23`): banner de aquecimento aparece incorretamente em campanha do canal Meta, contradizendo o texto do próprio wizard — não corrigido aqui.

---

### Task 3: Editor — contador de caracteres e limite de 1024

**Files:**
- Modify: `src/features/whatsapp/components/TemplateEditorModal.tsx`

- [x] **Step 1:** Adicione a constante perto de `NAME_PATTERN` (`:45`, na prática ficou `:46`):

```ts
// Limite de corpo de template da Meta. Sem isso, o usuario so descobria que
// passou do limite quando a Meta rejeitava -- horas ou ate 24h depois.
const BODY_MAX_LENGTH = 1024
```

- [x] **Step 2:** Contador ao lado do label "Corpo da mensagem" (`:406`, na prática `:371`), mudando de cor ao estourar:

```tsx
<label htmlFor="tpl-body" className="text-xs font-semibold">
  Corpo da mensagem
  <span className={cn(
    'ml-2 font-normal tabular-nums',
    bodyText.length > BODY_MAX_LENGTH ? 'text-destructive' : 'text-muted-foreground',
  )}>
    {bodyText.length}/{BODY_MAX_LENGTH}
  </span>
</label>
```

- [x] **Step 3:** Validação em `validate()` (`:215-235`, na prática `:189-192`), logo depois da checagem de corpo vazio:

```ts
if (bodyText.trim().length > BODY_MAX_LENGTH) {
  return `O corpo passa do limite da Meta: ${bodyText.trim().length} de ${BODY_MAX_LENGTH} caracteres`
}
```

- [x] **Step 4: `pnpm build`** limpo.

- [x] **Step 5: Commit** (`72e8e33`)
```

---

### Task 4: Lista — mostrar a conexão de cada template e filtrar por ela

**Files:**
- Modify: `src/features/whatsapp/WhatsAppTemplates.tsx`

- [ ] **Step 1:** A query de `instances` já existe (`:68-76`) e `metaInstances` já é derivada (`:77`). Crie um mapa id→rótulo perto dela:

```tsx
// Todo template pertence a exatamente 1 conexao (whatsapp_templates.instance_id
// NOT NULL, migration 516) e SO funciona com o numero dela -- foi o achado HIGH
// do Bloco 2 (template aplicado ao chip errado numa campanha multi-instancia).
// Com 2-3 conexoes Meta (Pro/Business), a lista sem essa coluna nao deixava
// distinguir qual template era de qual numero.
const instanceLabelById = new Map(
  instances.map(i => [i.id, i.display_name ?? i.display_phone_number ?? i.instance_name]),
)
```

- [ ] **Step 2:** Novo estado de filtro, junto dos outros (`:55-57`), e reset de página no `useEffect` de `:64`:

```tsx
const [instanceFilter, setInstanceFilter] = useState<string>('all')
// ...
useEffect(() => { setPage(1) }, [search, statusFilter, instanceFilter])
```

- [ ] **Step 3:** Aplique o filtro na query (`:116-133`) — acrescente `instanceFilter` à `queryKey` e, dentro da `queryFn`, `if (instanceFilter !== 'all') q = q.eq('instance_id', instanceFilter)`.

- [ ] **Step 4:** `CustomSelect` novo ao lado do filtro de status (`:282-296`), renderizado só quando houver mais de uma conexão Meta (com 1 só, o filtro é ruído):

```tsx
{metaInstances.length > 1 && (
  <CustomSelect
    value={instanceFilter}
    onValueChange={setInstanceFilter}
    options={[
      { value: 'all', label: 'Todas as conexões' },
      ...metaInstances.map(i => ({
        value: i.id,
        label: i.display_name ?? i.display_phone_number ?? i.instance_name,
      })),
    ]}
    size="sm"
    className="w-52"
  />
)}
```

- [ ] **Step 5:** Mostre a conexão em cada linha da lista, na linha de metadados (`:343-346`, junto de "Criado em"):

```tsx
{instanceLabelById.get(tpl.instance_id) && (
  <> · {instanceLabelById.get(tpl.instance_id)}</>
)}
```

- [ ] **Step 6: `pnpm build`** limpo + verificação visual real (a org de teste tem ao menos 1 conexão Meta; se tiver só 1, confirme que o seletor NÃO aparece e que o rótulo aparece na linha).

- [ ] **Step 7: Commit**

```bash
git add src/features/whatsapp/WhatsAppTemplates.tsx
git commit -m "feat(templates): mostra e filtra templates pela conexao Meta dona"
```

---

### Task 5: Lista — uso em campanhas e aviso honesto na exclusão

**Files:**
- Modify: `src/features/whatsapp/WhatsAppTemplates.tsx`

**Contexto:** `campaigns.whatsapp_template_id` existe desde o Bloco 2 (migration 525) com `ON DELETE SET NULL`. Hoje o diálogo de exclusão (`:381-389`) diz genericamente que "campanhas que já usam esse template não são afetadas retroativamente" — sem dizer quais nem quantas. `campaign_steps.whatsapp_template_id` também existe no schema, mas **nenhuma UI o popula ainda** (follow-up explícito do Bloco 4), então esta task consulta só `campaigns` (YAGNI).

- [x] **Step 1:** Query nova, ao lado das outras (depois de `:133`), buscando as campanhas que referenciam qualquer template da org:

```tsx
// Uso de template por campanha (campaigns.whatsapp_template_id, migration 525).
// Query separada e leve (so id/nome/template) em vez de join na query paginada
// -- a lista de templates e paginada e o uso precisa ser contado sobre a org
// inteira, nao sobre a pagina atual.
const { data: templateUsage } = useQuery<Map<string, { id: string; name: string }[]>>({
  queryKey: ['whatsapp-template-usage', org?.id],
  queryFn: async () => {
    const { data, error } = await supabase
      .from('campaigns')
      .select('id, name, whatsapp_template_id')
      .eq('org_id', org!.id)
      .not('whatsapp_template_id', 'is', null)
    if (error) throw error
    const map = new Map<string, { id: string; name: string }[]>()
    for (const c of data ?? []) {
      const key = c.whatsapp_template_id as string
      const list = map.get(key) ?? []
      list.push({ id: c.id, name: c.name })
      map.set(key, list)
    }
    return map
  },
  enabled: !!org?.id,
})
```

Acrescente `qc.invalidateQueries({ queryKey: ['whatsapp-template-usage', org?.id] })` dentro de `invalidate()` (`:140-143`).

- [x] **Step 2:** Badge de uso na linha do template (junto dos badges de categoria/status, `:337-342`):

```tsx
{(templateUsage?.get(tpl.id)?.length ?? 0) > 0 && (
  <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-blue-500/10 text-blue-600 dark:text-blue-400">
    {templateUsage!.get(tpl.id)!.length} campanha{templateUsage!.get(tpl.id)!.length !== 1 ? 's' : ''}
  </span>
)}
```

- [x] **Step 3:** Diálogo de exclusão passa a nomear as campanhas afetadas. Substitua a `description` (`:383-385`) por uma que liste até 3 nomes e resuma o resto. (Frase final ajustada pós-implementação pra "Usado hoje em N campanha(s)", evitando a concordância verbal estranha de "N campanha(s) usam" no singular.)

> **Atenção:** essa última frase precisa ser verdadeira. Confirme em `send-whatsapp/index.ts:1669-1695` que, com `whatsapp_template_id` nulo (efeito do `ON DELETE SET NULL`), o envio realmente cai no caminho de texto livre com checagem de janela de 24h. Se o comportamento real for outro, ajuste o texto — **não** deixe o aviso prometendo algo que o backend não faz. (**Confirmado verdadeiro**: lido `send-whatsapp/index.ts:372-388` e `1638-1708` — com `whatsapp_template_id` nulo, `officialTemplate` resolve `null` e o código cai no `isWithin24hWindow`, erro 131047 se a janela expirou.)

- [x] **Step 4: `pnpm build`** limpo.

- [x] **Step 5: Verificação funcional real** — testado ao vivo contra produção (org "DizPara Admin"): template `teste_bloco_c_final` mostra badge "1 campanha"; diálogo de exclusão nomeou a campanha real "Teste - 09"; cancelado sem excluir nada.

- [x] **Step 6: Commit** (`a2b455b`, mais o fix de concordância `3ee4271`)

---

### Task 6: Rejeição — bloco destacado e como contestar de verdade

**Files:**
- Modify: `src/features/whatsapp/WhatsAppTemplates.tsx`
- Modify: `src/features/whatsapp/components/TemplateEditorModal.tsx`

**Contexto (pesquisa oficial, setembro/2026):** a Meta **não expõe endpoint de apelação**. Contestar só existe na UI do WhatsApp Manager. Portanto: nada de botão que finge contestar. O que se entrega é orientação honesta + link externo.

- [x] **Step 1:** Na lista (`WhatsAppTemplates.tsx:347-349`), troque a linha minúscula de motivo por um bloco destacado com orientação e link:

```tsx
{tpl.status === 'rejected' && (
  <div className="mt-1.5 rounded-lg border border-red-300/70 bg-red-50 dark:bg-red-950/30 dark:border-red-900/50 px-3 py-2">
    <p className="text-[11px] text-red-700 dark:text-red-400">
      <strong>Rejeitado pela Meta{tpl.rejection_reason ? `: ${tpl.rejection_reason}` : ''}.</strong>{' '}
      Você pode corrigir o texto e reenviar aqui mesmo (botão de editar), ou contestar a decisão —
      a contestação só existe no WhatsApp Manager da Meta, não temos como abrir no seu lugar.
    </p>
    <a
      href="https://business.facebook.com/wa/manage/message-templates/"
      target="_blank"
      rel="noopener noreferrer"
      className="text-[11px] font-medium text-red-700 dark:text-red-400 underline mt-1 inline-block"
    >
      Abrir o WhatsApp Manager para contestar →
    </a>
  </div>
)}
```

- [x] **Step 2:** No editor (`TemplateEditorModal.tsx:475-479`), acrescente a mesma orientação ao bloco de motivo que já existe ali (sem duplicar o link se o layout ficar poluído — julgue ao ver a tela).

- [x] **Step 3:** Explique o caminho da contestação em 1 frase: no WhatsApp Manager, abrir o template rejeitado → "Request Review" → justificar → a Meta responde em 24-48h. Não prometa prazo garantido.

- [x] **Step 4: `pnpm build`** limpo + conferência visual. **Ressalva honesta**: a org de teste "DizPara Admin" não tem nenhum template `rejected` (só 2, ambos aprovados) — não deu pra confirmar visualmente o bloco vermelho em si. Confirmado o caminho negativo (status aprovado não mostra o bloco, tela renderiza normal) e por inferência lógica que `pending`/`draft` também não disparam (condição é uma igualdade simples `status === 'rejected'`, sem caso especial). Implementador deliberadamente não criou um template rejeitado fake em produção só pra forçar o teste — decisão correta (mutação de dado real fora do escopo pedido).

- [x] **Step 5: Commit** (`dda932e`)
```

---

### Task 7: Backend — ação `edit` para template aprovado

**Files:**
- Modify: `supabase/functions/manage-whatsapp-templates/index.ts`

**Contexto:** hoje existem 4 ações (`create`, `submit`, `sync`, `delete` — `:88-95`). Editar um aprovado exige `POST /{meta_template_id}`, que não existe em lugar nenhum do backend. A Meta reavalia automaticamente após a edição.

- [x] **Step 1: Releia `handleSubmit` (`:147-195`) inteira** — é o padrão a seguir (resolução de instância, `get_meta_token`, `metaGraphPost`, tratamento de erro, update local). Releia também o `switch` (`:88-95`) e a interface `RequestBody`.

- [x] **Step 2: Acrescente o case** no switch:

```ts
      case 'edit':
        return await handleEdit(supabase, profile.org_id, body)
```

- [x] **Step 3: Implemente `handleEdit`**, logo após `handleSubmit`:

```ts
// Edicao de template JA submetido a Meta. Diferente de `submit` (que CRIA um
// template novo na WABA), aqui o POST vai no proprio template-id e a Meta
// REAVALIA automaticamente -- doc oficial: "After you edit an approved or
// paused template, the API automatically re-approves the template unless it
// fails template review". Limite da Meta: 1 edicao/24h e 10/30 dias para
// APPROVED (REJECTED/PAUSED nao tem esse teto). Nome e idioma NAO podem
// mudar num template ja submetido -- por isso nao entram no payload.
// deno-lint-ignore no-explicit-any
async function handleEdit(supabase: any, orgId: string, body: RequestBody): Promise<Response> {
  const { template_id, components, variable_map, category } = body
  if (!template_id) return jsonResponse({ error: 'template_id é obrigatório' }, 400)
  if (!Array.isArray(components) || components.length === 0) {
    return jsonResponse({ error: 'components é obrigatório' }, 400)
  }

  const { data: tpl } = await supabase.from('whatsapp_templates')
    .select('id, instance_id, meta_template_id, status, category')
    .eq('id', template_id).eq('org_id', orgId).maybeSingle()
  if (!tpl) return jsonResponse({ error: 'Template não encontrado' }, 404)
  if (!tpl.meta_template_id) {
    return jsonResponse({ error: 'Template ainda não foi submetido à Meta — use "submit"' }, 409)
  }
  if (!['approved', 'paused', 'rejected'].includes(tpl.status)) {
    return jsonResponse({ error: `Template com status "${tpl.status}" não pode ser editado na Meta` }, 409)
  }

  const { data: instance } = await supabase.from('whatsapp_instances')
    .select('id').eq('id', tpl.instance_id).eq('org_id', orgId).maybeSingle()
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)

  const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: instance.id })
  if (tokenErr || !accessToken) return jsonResponse({ error: 'Token da Meta indisponível para essa instância' }, 502)

  const editBody: Record<string, unknown> = { components }
  if (category && category !== tpl.category) editBody.category = category

  const result = await metaGraphPost(`/${encodeURIComponent(tpl.meta_template_id)}`, accessToken as string, editBody)
  if (!result.ok) {
    console.error('[manage-whatsapp-templates] Meta rejeitou edição:', result.status, result.rawBody)
    return jsonResponse({ error: 'A Meta rejeitou a edição do template', detail: result.rawBody }, 502)
  }

  // Volta pra 'pending' localmente: a reavaliacao da Meta e assincrona e o
  // resultado real chega pelo webhook message_template_status_update (ou pelo
  // botao de sincronizar). Nao assumir 'approved' aqui -- a edicao PODE ser
  // reprovada.
  const updatePayload: Record<string, unknown> = {
    status: 'pending', components, synced_at: new Date().toISOString(), rejection_reason: null,
  }
  if (Array.isArray(variable_map)) updatePayload.variable_map = variable_map
  if (category) updatePayload.category = category

  const { error: updateErr } = await supabase.from('whatsapp_templates')
    .update(updatePayload).eq('id', template_id)
  if (updateErr) {
    console.error('[manage-whatsapp-templates] falha ao gravar edição local:', updateErr.message)
    return jsonResponse({ error: 'Edição aceita pela Meta, mas falhou ao gravar no banco', detail: updateErr.message }, 500)
  }

  return jsonResponse({ id: template_id, status: 'pending' })
}
```

> O `updateErr` é capturado e **retornado como erro** de propósito: um sucesso na Meta com falha no banco deixaria o estado local mentindo sobre o real. Esse é exatamente o achado HIGH da Task 6 do Bloco 7 (`reconcile_meta_webhook` reportava `ok:true` com o `UPDATE` falhando) — não repetir. **Confirmado correto por revisão de segurança independente**: o 500 retornado aqui nunca é convertido em 200 pelo try/catch mais externo do arquivo (ele só intercepta exceção lançada, não `Response` retornada).

- [x] **Step 4: Estenda a interface `RequestBody`** com `components?`, `variable_map?` e `category?` se ainda não tiver os três. (Já existiam todos os três — nenhuma mudança necessária.)

- [x] **Step 5: `deno check` comparado ao baseline** (`git stash`/`git stash pop`) — zero erros NOVOS (0 antes, 0 depois). Suíte: `624 passed / 1 failed`, idêntico antes/depois (a falha é pré-existente, `_shared/stripe-prices.test.ts`, não relacionada).

- [x] **Step 6: Commit** (`0976266`)

  **Correção necessária no código do plano**: `type Action` (linha ~33 do arquivo real) precisava incluir `'edit'` na união — sem isso, `deno check` falha (TS2678, literal não pertence ao tipo). Não estava explícito no plano, mas é obrigatório; implementador identificado e corrigido corretamente.

  **Revisão de segurança independente (2026-09-23): APROVADO, zero CRITICAL/HIGH.** Confirmado sem gap de isolamento cross-org (tracing completo da cadeia JWT→profile.org_id→2 SELECTs org-scoped antes de qualquer chamada à Meta ou escrita). 1 achado MEDIUM real, corrigido no mesmo dia (commit `4be7c18`): `category` era gravada otimisticamente no banco logo após a Meta aceitar a edição, sem esperar confirmação — inconsistente com a mesma cautela já aplicada a `status` (que fica `'pending'`, nunca assume `'approved'`). Corrigido: `category` some do UPDATE otimista, só o `sync`/webhook estabelece o valor real; também adicionada validação de `category` contra o enum (paridade com `handleCreate`) e reforçado `.eq('org_id', orgId)` no UPDATE final (defesa em profundidade). Achados LOW não corrigidos (não bloqueantes, aceitos como estão): sem validação de forma de `components` (mesmo padrão de `handleCreate`/`handleSubmit`, não é regressão); resposta de sucesso da Meta não é parseada (aceitável — a doc indica resposta minimalista pra este endpoint, resultado real vem do webhook); rate limit da Meta (1 edição/24h) não é checado localmente (aceitável — Task 8 vai avisar preventivamente no frontend).

---

### Task 8: Frontend — usar a ação `edit` para templates aprovados

**Files:**
- Modify: `src/features/whatsapp/components/TemplateEditorModal.tsx`
- Modify: `src/features/whatsapp/WhatsAppTemplates.tsx`

- [x] **Step 1:** Em `TemplateEditorModal.tsx`, hoje `isEditableInPlace` é `status === 'draft' || status === 'rejected'` (`:145`) e tudo o mais vira duplicata. Introduza um terceiro modo, **sem quebrar os dois atuais**:

```ts
// Rascunho/rejeitado continuam sendo editados localmente (UPDATE direto, sem
// tocar a Meta -- rascunho nunca foi submetido, rejeitado precisa de um
// `submit` novo). Aprovado/pausado passam a poder ser editados NA META via a
// acao 'edit', que dispara reavaliacao automatica. Nome e idioma ficam
// travados nesse modo: a Meta nao permite alterar nenhum dos dois depois da
// submissao.
const isEditableInPlace = !!template && (template.status === 'draft' || template.status === 'rejected')
const isMetaEditable = !!template && (template.status === 'approved' || template.status === 'paused')
const isDuplicate = !!template && !isEditableInPlace && !isMetaEditable
```

- [x] **Step 2:** Desabilite os campos `name` e `language` quando `isMetaEditable` (a Meta rejeita mudança) e explique numa linha logo abaixo por quê.

- [x] **Step 3:** No `persist()` (`:251-278`), acrescente o caminho novo ANTES do fallback de `create`:

```ts
if (isMetaEditable && template) {
  await callTemplatesEdge({
    action: 'edit',
    template_id: template.id,
    components,
    variable_map: variableMap,
    category,
  })
  return template.id
}
```

- [x] **Step 4:** Ajuste os rótulos: o botão principal, em modo `isMetaEditable`, deve dizer **"Salvar e reenviar pra análise"** (não "Enviar para aprovação"), e `handleSubmitForApproval` **não** deve chamar `action:'submit'` nesse modo (a edição já dispara a reavaliação — um `submit` depois criaria um template duplicado na WABA). Trate isso explicitamente: se `isMetaEditable`, só `persist()` + toast.
  Título do modal: `'Editar template aprovado'`. (Decisão adicional, não prevista no plano: o botão "Salvar rascunho" também some em modo `isMetaEditable` — os dois botões disparariam a mesma ação `edit` com rótulos diferentes, risco de duplo clique gastar a janela de 1 edição/24h da Meta à toa.)

- [x] **Step 5:** Aviso de limite da Meta no modo `isMetaEditable`:

```tsx
<p className="text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 rounded-lg px-3 py-2">
  Ao salvar, a Meta reavalia o template automaticamente — ele volta para <strong>Em análise</strong> e
  pode ser aprovado ou reprovado. A Meta permite <strong>1 edição a cada 24h</strong> (máx. 10 por mês)
  em template aprovado. O nome e o idioma não podem mudar.
</p>
```

- [x] **Step 6:** Em `WhatsAppTemplates.tsx`, `isEditActionDuplicate` (`:332`) precisa deixar de tratar aprovado/pausado como duplicata: agora o ícone/tooltip deve indicar edição real pra esses dois status. Ajuste também `isDuplicateBlocked` (`:333`) — editar um aprovado **não** cria linha nova, logo **não** deve ser bloqueado pelo limite de plano.

- [x] **Step 7: `pnpm build`** limpo.

- [x] **Step 8: Verificação funcional real** — testado ao vivo contra produção real (org "DizPara Admin", template aprovado `teste_validacao_01`): UI 100% correta (título, nome/idioma travados, aviso, botão único). **Achado importante, não um bug**: o payload de rede disparado bate EXATAMENTE com o contrato do backend (`{action:'edit', template_id, components, variable_map, category}`), mas o servidor de produção respondeu 400 "action inválida" — confirma que o backend de produção ainda não tem o deploy da Task 7 (esperado, Task 9 ainda não rodou). Regressão do modo rascunho confirmada sem erro (criado e excluído um rascunho de teste, `teste_task8_regressao`, zero lixo deixado). **Pendente pra depois do deploy da Task 9**: reverificar o ciclo completo (editar → Meta aceita → status "pending" → sync confirma).

- [x] **Step 9: Commit** (`e25d3fc`)

  **Exceção necessária, fora da lista original de arquivos**: `src/features/whatsapp/lib/templatesEdgeClient.ts` também precisou de ajuste — a união `TemplatesEdgeRequest` ainda não tinha a variante `'edit'` (sem ela, `pnpm build` falha, mesma classe de correção que a própria Task 7 precisou fazer em `type Action` no backend).

---

### Task 9: Deploy e verificação em produção

- [x] **Step 1: Confirme `git push`** antes de qualquer deploy — o Easypanel builda do GitHub, não do working tree (armadilha já registrada).

  **Confirmado (2026-09-23)**: `git log origin/main..HEAD` vazio antes de iniciar qualquer coisa — `main` local já estava em sincronia com `origin/main` em `795e790`, nada pendente de push.

- [x] **Step 2: Backend** — subir `manage-whatsapp-templates/index.ts`. Antes: `grep -n "_shared/" supabase/functions/manage-whatsapp-templates/index.ts` e comparar `md5sum` de cada `_shared/` importado contra o servidor; subir junto os que divergirem (armadilha real: `_shared` desatualizado derrubou uma função inteira em produção). Backup `.bak_<timestamp>`, `docker compose restart functions`, boot-health-check por curl esperando 401/400/403 — **nunca 500**.

  **Feito (2026-09-23)**: `grep` confirmou que `manage-whatsapp-templates/index.ts` importa `_shared/subscription-guard.ts`, `_shared/permissions.ts`, `_shared/log-error.ts` e `_shared/whatsapp/meta.ts`; `connect-whatsapp/index.ts` importa os 3 primeiros (não usa `meta.ts`); `_shared/transactional-templates.ts` não importa nada de outro `_shared/` (arquivo autocontido). `md5sum` local vs. servidor via SSH mostrou os 4 módulos `_shared/` já em sincronia (zero drift desta vez) — só os 3 arquivos esperados (`manage-whatsapp-templates/index.ts`, `connect-whatsapp/index.ts`, `_shared/transactional-templates.ts`) precisaram subir. Backup `.bak_20260923_134729` criado pros 3 no servidor antes de sobrescrever. Upload via SFTP pra `/root/` + `mv` pro destino real, `md5sum` local vs. remoto bateu exatamente nos 3 depois do upload. `docker compose -p dizpara_supabase ... restart functions` executado; `docker inspect` confirmou `running`, não `restarting`. Boot-health-check via `curl` nas 6 Edge Functions afetadas (as 2 que mudaram + as 4 que importam `_shared/transactional-templates.ts`: `send-transactional-email`, `invite-member`, `send-radar-digest`, `weekly-report`): `manage-whatsapp-templates`→401, `connect-whatsapp`→401, `invite-member`→401, `send-transactional-email`→403, `send-radar-digest`→403, `weekly-report`→403 — nenhum 500.

  **Pendência acumulada fechada**: `connect-whatsapp/index.ts` e `_shared/transactional-templates.ts` (commits `8c05bb1` e `3e8fdd8` do Bloco 8) subiram juntos no mesmo lote, como planejado.

- [x] **Step 3: Frontend** — disparar o build no Easypanel e verificar por **string literal** nova dentro do chunk real (`WhatsAppTemplates-*.js` e o chunk do wizard), não pelo hash do `index-*.js`.

  **Feito (2026-09-23)**: deploy disparado via `deploymentUrl` (resposta `"Deploying..."`, HTTP 200). Container novo `dizpara_dizpara-front.1.8vbfhmn1djsuxhe5kh8z0bud4` confirmado via `docker ps` (createdAt `2026-09-23T16:51:46Z`, `healthy`, ~78s de build — baseline anterior era `xrcsf6dnbtoqcvwxvjguqv1mw`, criado 5h antes). Verificação por conteúdo real (não só hash): `fetch(url, {cache:'no-store'})` no bundle principal `index-D30or1vg.js` confirmou a string `2026-09-accept` presente e `2026-07-accept` **ausente**; chunk `CampaignCreateModal-DqZCquic.js` (200 OK) contém a string nova "exatamente o texto do template aprovado"; chunk `WhatsAppTemplates-2ZGYdXxb.js` (200 OK) contém "Abrir o WhatsApp Manager para contestar", "Editar template aprovado", "Salvar e reenviar pra análise" e "edição a cada 24h" — todas strings introduzidas nesta sessão, confirmando deploy real do código novo. **Achado registrado no CLAUDE.md**: a primeira navegação logo após o container ficar `healthy` mostrou 56 erros 503 em chunks estáticos no console — transitório, não reproduzido nos `fetch(..., {cache:'no-store'})` seguintes (~1-2min depois), todos 200.

- [x] **Step 4: Verificação funcional real em produção** na org de teste "DizPara Admin" (`1ebf2337-4e4e-4180-839b-3da2a7218f77`), **nunca** em org de cliente: wizard em modo template (texto livre some, preview honesto), lista mostrando conexão e uso em campanhas, contador de caracteres, bloco de rejeição.

  **Confirmado ao vivo (2026-09-23), via Playwright contra produção real, login `santoosvictor447@gmail.com`:**
  - **TermsGate (o teste mais importante desta rodada)**: logout completo + login de novo — modal "Nossos termos foram atualizados" **não apareceu**. Reload de `/dashboard` depois: também não apareceu, zero erros de console. Bug do addendum (gap de deploy do frontend) confirmado **resolvido**.
  - **Wizard em modo template**: canal WhatsApp API Meta, template `teste_validacao_01` selecionado — textarea de texto livre, botões de variável e aviso anti-ban **somem**; aviso indigo aparece com o texto exato do plano; bloco de preview cru mostra o corpo com a legenda nova `{{1}} = Nome`; preview do celular mostra o corpo **resolvido** ("Olá Maria , isso é um teste de validação do canal oficial."), não o texto cru nem `{{1}}`. Wizard cancelado sem criar campanha.
  - **Lista de templates**: conexão `+55 81 8445-1243` aparece na linha de metadados dos 2 templates (org só tem 1 conexão Meta — filtro corretamente ausente, conforme esperado pra Task 4 com 1 conexão só); badge "1 campanha" em `teste_bloco_c_final` (Task 5); nenhum template `rejected` nesta org pra testar o bloco vermelho (mesma ressalva honesta já registrada na Task 6 — só 2 templates, ambos aprovados).
  - **Contador de caracteres**: confirmado ao vivo no editor (58/1024 antes do edit, 59/1024 depois de acrescentar 1 espaço).
  - **Ação `edit` ponta a ponta (a outra verificação central desta rodada)**: editado `teste_validacao_01` (acrescentado 1 espaço no fim do corpo, mudança mínima). Salvo com sucesso — **sem** o erro 400 "action inválida" que a Task 8 tinha confirmado antes do deploy (prova de que o backend antigo saiu do ar); status mudou imediatamente pra "Em análise". Botão "Ressincronizar" usado em seguida: status voltou pra "Aprovado" segundos depois, confirmando que a Meta reavaliou e reaprovou automaticamente o template editado, exatamente como a doc oficial descreve. Ciclo completo (`edit` → `pending` → `sync` → `approved`) confirmado contra a Graph API real, não simulado.

- [x] **Step 5: Regressão obrigatória** — criar/disparar uma campanha por conexão **Evolution** e confirmar comportamento idêntico ao de antes. A maioria dos bugs reais desta integração veio de mexida no lado Meta afetando o Evolution (ou o contrário).

  **Feito com uma limitação de ambiente honesta (2026-09-23)**: a única instância Evolution da org ("teste-zap") está com status "Desconectado", então o card "WhatsApp API Web" fica desabilitado tanto em "Nova campanha" quanto em "Duplicar campanha" — comportamento pré-existente da tela, não relacionado a este deploy, e não deu pra reconectar via QR code num agente (exigiria o celular físico). Regressão confirmada por dois caminhos alternativos: (1) leitura de código — `isTemplateMode` exige `waProvider === 'meta_official'` E o seletor de template só renderiza nesse mesmo modo, então é estruturalmente impossível o bug (ou o fix) desta feature vazar pro canal Evolution; (2) verificação ao vivo da tela de detalhe de uma campanha Evolution já concluída ("teste", id `25b46517`) — renderiza o bloco "Mensagem enviada" de texto livre normal, **sem** nenhum bloco de custo Meta/template aparecendo, exatamente como funcionava antes desta feature inteira existir. **Não verificado**: as etapas 2+ do wizard (mensagem/destinatários/agendamento) com Evolution selecionado ao vivo, por causa da instância desconectada — registrado aqui como limitação de ambiente, não como regressão encontrada.

- [x] **Step 6:** Atualizar `CLAUDE.md` se algum achado novo desta leva merecer virar armadilha documentada, e a memória do projeto com o estado final.

  **Feito (2026-09-23)**: 1 achado real adicionado ao `CLAUDE.md` (rajada de 503 transitória nos primeiros segundos após deploy de frontend — não indica deploy quebrado, ver seção de Armadilhas). Memória do projeto atualizada com o status final desta rodada de deploy.

---

## Verificação (resumo)

- **Task 1:** `pnpm build` limpo; as 3 telas que usam preview de template continuam renderizando igual.
- **Task 2:** os 4 cenários do Step 9 (com/sem template, ida e volta, submit funcionando nos dois modos).
- **Task 3:** colar 1100 caracteres no corpo bloqueia o envio com mensagem clara.
- **Task 4:** com 2+ conexões, o filtro aparece e funciona; com 1, não aparece mas o rótulo sim.
- **Task 5:** badge com contagem correta; diálogo de exclusão nomeando campanhas reais.
- **Task 6:** bloco de rejeição visível só em `rejected`, com link externo funcionando.
- **Task 7:** `deno check` sem erros novos + suíte passando.
- **Task 8:** template aprovado editável, nome/idioma travados, status indo pra `pending`.
- **Task 9:** boot-health-check sem 500, string literal no chunk, regressão Evolution limpa.

## Fora de escopo (decidido, não esquecido)

- **Templates com HEADER/FOOTER/BUTTONS/CAROUSEL** — suportados pela Meta, mas exigem editor, builder de payload de envio e preview novos. Projeto próprio.
- **Botão que contesta rejeição automaticamente** — impossível: a Meta não expõe endpoint de apelação (só a UI do WhatsApp Manager).
- **Seletor de template por passo de sequência** — follow-up já registrado no Bloco 4; o schema (`campaign_steps.whatsapp_template_id`) existe, a UI não.
- **Freeze ao abrir "+ Novo template"** — não reproduzido em ~20 tentativas (4 engines, produção e local). Aguardando detalhes da usuária; ver o bloco de contexto no topo deste plano.
- **Templates com HEADER/FOOTER/BUTTONS/CAROUSEL** (pergunta reaberta pela usuária em 2026-09-23) — reconfirmado: suportados pela Meta (carrossel até 10 cards MARKETING-only; botões até 10 com regras de mistura entre quick-reply e não-quick-reply; AUTHENTICATION muito mais restrito, sem header/carrossel, só botões OTP), mas exigem editor/builder/preview novos — mantido fora de escopo, decisão reafirmada, não esquecida.
- **Origem real das variáveis de campanha** (dúvida da usuária em 2026-09-23, respondida, nada a corrigir aqui): confirmado lendo `_shared/message-vars.ts` + a query de `send-whatsapp/index.ts` — `{nome}`→`leads.name`, `{email}`→`leads.email`, `{telefone}`→`leads.phone`, `{cidade}`→`leads.city`, `{empresa}`→`leads.category` (a CATEGORIA do Maps, não um nome de empresa — ex. "Restaurante", não "Restaurante Bom Sabor"), `{data}`/`{hora}` são hora atual (não vêm do lead). Dado buscado **ao vivo, por destinatário, no momento do envio** (join `campaign_recipients`↔`leads`), nunca uma cópia congelada da criação da campanha. **Achado cosmético não corrigido**: `WhatsAppPhonePreview.tsx` usa o exemplo `'Restaurante Bom Sabor'` pra `{empresa}` no mock — não bate com o valor real (`category`, ex. só `'Restaurante'`), preview levemente otimista mas sem efeito no envio real.

## Addendum: bug urgente encontrado durante a sessão, fora do escopo original (TermsGate reaparecendo)

Reportado pela usuária em 2026-09-23 com screenshot: o modal "Nossos termos foram atualizados" (`TermsGate`) aparece de novo a cada reload/login, mesmo depois de aceito. Não é o comportamento esperado do bump de `TERMS_VERSION` do Bloco 8 (que deveria pedir reaceite **uma vez só** por usuário). Investigação sistemática disparada em background (fora da sequência de tasks deste plano, por ser um bug de sessão/auth, não de templates) — status e causa raiz a atualizar aqui assim que a investigação concluir.

**Causa raiz confirmada (2026-09-23, investigação concluída) — não é bug de código, é gap de deploy do frontend.**

Toda a cadeia de código está correta e já em `main`/`origin main` (nada pra corrigir): `TermsGate.tsx` → `OrgContext.acceptTerms()` → Edge Function `record-terms-acceptance` → RPC `record_terms_acceptance` (migration 348, viva) → trigger `prevent_profile_sensitive_update` (migration 504, viva, com o bypass `app.trusted_terms_update` restaurado corretamente). Testado ao vivo (conta admin de teste, org "DizPara Admin", via Playwright): forçar `profiles.terms_version` pra um valor antigo e rodar o ciclo completo (marcar checkbox → aceitar → reload → logout/login) usando o `pnpm dev` local (código atual do HEAD) funciona perfeitamente e não reaparece — a Edge Function retorna 200, a RPC grava `terms_version`/`accepted_terms_at` de verdade, sem erro do trigger.

O problema real: **o site publicado em `https://dizpara.com` está rodando um build do frontend anterior ao commit `af28790` (bump de `TERMS_VERSION` pra `'2026-09-accept'`, hoje 09:36) — na verdade anterior a TODOS os ~20 commits de hoje**. Confirmado por evidência direta, não suposição: buscando o conteúdo real do chunk `https://dizpara.com/assets/index-59vYjm7W.js` (8 fetches consecutivos com `cache: 'no-store'`, todos idênticos, `cf-cache-status: DYNAMIC` — descarta cache de borda/CDN inconsistente ou containers antigo+novo coexistindo no load balancer) a string literal encontrada é `'2026-07-accept'`, o valor ANTERIOR ao bump. Isso bate exatamente com a armadilha já documentada no CLAUDE.md ("Deploy não é automático... frontend precisa disparar o build no Easypanel manualmente") e com o runbook `docs/runbooks/deploy-frontend-easypanel.md`: `autoDeploy` está desligado pra `dizpara-front`, e ninguém disparou o `curl` do deploy depois do push de hoje.

Efeito prático pra qualquer usuário cujo `profiles.terms_version` não seja literalmente `'2026-07-accept'` (o que inclui qualquer aceite feito nas últimas horas via um ambiente que já tivesse o código novo, ou qualquer conta cujo valor armazenado tenha ficado diferente por qualquer outro motivo): o bundle desatualizado nunca reconhece o aceite como válido, e cada clique em "Aceitar" grava de volta a versão ANTIGA (`'2026-07-accept'`) — nunca a nova (`'2026-09-accept'`) que motivou o bump. Ou seja, o aceite real da mudança de termos de hoje não está sendo registrado pra NINGUÉM em produção, além de (pra qualquer conta na condição acima) o modal reaparecer indefinidamente.

**Fix**: nenhuma mudança de código — `pnpm build` local (mesmo comando do Easypanel) rodou limpo no HEAD atual (`tsc -b && vite build`, 0 erros). Só falta disparar o deploy real do frontend (passo 3 do runbook `deploy-frontend-easypanel.md`, `curl` no webhook com o token de `Acessos/Easypanel.md`) e confirmar via SSH que o container `dizpara-front` foi recriado, seguido de smoke test + reconfirmação do ciclo aceitar→reload no site real. **Não disparado nesta investigação** — é uma ação de produção que afeta todos os usuários simultaneamente (mesma classe de risco de uma migration), então foi deixada para confirmação explícita antes de executar.
