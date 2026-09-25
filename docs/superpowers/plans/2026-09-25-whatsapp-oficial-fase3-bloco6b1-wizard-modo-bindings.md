# Bloco 6b-1 — Wizard: modo de mensagem, bindings de template, estado unificado

> **Para quem for executar:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans pra executar este plano tarefa a tarefa. Passos usam checkbox (`- [ ]`) pra rastreamento.

**Objetivo:** o Bloco 6a já religou o BACKEND pra entender `message_mode`/`template_bindings`, mas o wizard (`CampaignCreateModal.tsx`) não tem NENHUMA UI pra configurar isso — hoje só existe um binário implícito "escolheu template = isTemplateMode, senão texto livre", sem noção de modo `combined`, sem formulário de binding (as variáveis do template são preenchidas automaticamente por um vocabulário fixo tipo `{nome}`/`{empresa}`, sem UI de "campo do lead ou valor fixo"), e os 3 pontos que gravam a campanha (UPDATE, INSERT, recorrência) fazem isso com ternários quase-idênticos que já geraram 3 achados HIGH de divergência. Este bloco (6b-1, primeira parte do Bloco 6b) entrega a fundação: estado de modo/bindings + os 3 pontos de gravação unificados. **Não inclui** ainda o `InteractiveComposer` unificado, a UI de modo combinado com abas, a validação de WABA no split, nem a etapa de custo/janela de serviço — isso fica pros Blocos 6b-2 e 6b-3 (planos separados, a escrever depois).

**Por que dividir 6b em 3 partes:** o Bloco 6 inteiro já era XL no plano macro; só o levantamento de contexto pra "6b" revelou que a UI de wizard não tem NENHUMA base pronta pra `message_mode`/bindings (diferente do backend, que reusou módulos já prontos do Bloco 2a/2b) — construir tudo de uma vez arriscaria um plano longo demais pra revisar/executar com segurança. 6b-1 entrega a fundação de dados; 6b-2 entrega a UI de interativa/combinado/WABA; 6b-3 entrega custo/janela de serviço/pagamento.

**Arquitetura:** um hook novo, `useMetaMessageState`, encapsula TODO o estado de "como esta campanha/passo vai mandar a mensagem Meta" (modo, template escolhido, bindings, e os campos de texto livre que já existiam). Uma função pura, `buildMetaMessagePayload`, converte esse estado no payload exato que cada um dos 3 pontos de gravação (UPDATE de campanha existente, INSERT de campanha nova, INSERT de `campaign_schedules` pra recorrência) precisa — ELIMINANDO a duplicação de ternários que causava os 3 achados HIGH anteriores. O formulário de bindings (`TemplateBindingsForm`) é só uma camada de UI sobre `deriveBindingSlots`/`validateBindings`/`resolveBodyBinding`, que **já existem prontos** em `src/shared/lib/whatsappTemplate/bindings.ts` desde o Bloco 2a — este bloco não inventa lógica de binding nova, só constrói o formulário que faltava.

**Tech stack:** React 18 + TypeScript, React Hook Form (já usado no resto do modal), TanStack Query.

---

## Contexto herdado (confirmado nesta sessão por leitura direta do código real — não redescobrir)

- `CampaignCreateModal.tsx` (~5000 linhas). `waProvider: 'evolution' | 'meta_official' | null` (linha 298) é o estado que diz qual canal WhatsApp foi escolhido. `isTemplateMode` é derivado (linha 2144-2145): `const chosenTemplate = approvedTemplates?.find(t => t.id === watch('whatsapp_template_id')); const isTemplateMode = !!selectedMetaInstanceId && !!chosenTemplate`. **Não existem** `isFreeMode`/`isCombinedMode` — hoje é binário.
- Escolha de template é um `<CustomSelect>` inline (linhas 3360-3453), sem componente `TemplatePicker` dedicado. Variáveis do template **não têm formulário de binding** — só uma legenda somente-leitura (linhas 3442-3448) mapeando `{{1}}`→nome da variável via `CAMPAIGN_BODY_VARIABLES` (`src/shared/lib/messageVariables.ts`).
- `src/shared/lib/whatsappTemplate/bindings.ts` **já existe** (espelho do Bloco 2a) e exporta TUDO que este bloco precisa, prontos pra usar: `type BindingSource`, `interface LeadBinding/FixedBinding/TemplateDefaultMediaBinding/StorageMediaBinding`, `type BodyBinding/MediaBinding`, `interface ButtonBinding/CardBindings/TemplateBindings/BindingSlot`, `function deriveBindingSlots(tpl: ParsedTemplate): BindingSlot[]`, `function defaultBindings(tpl: ParsedTemplate): TemplateBindings`, `interface BindingValidationIssue`, `function validateBindings(tpl, bindings, orgId): BindingValidationIssue[]`, `function bindingsStale(tpl, bindings): boolean`, `function resolveBodyBinding(binding, lead, now): string`. **`CampaignCreateModal.tsx` não importa nada disso hoje** — zero conexão entre o módulo pronto e a UI do wizard.
- Query de templates (linhas 760-774) filtra **só `status='approved'`** — não traz `pending`. Precisa virar `status IN ('approved','pending')` (ou 2 queries) com selo visual distinguindo os 2.
- `MediaUploadSection` (`src/features/campaigns/components/MediaUploadSection.tsx`) é montado incondicionalmente na seção de canal WhatsApp/Meta (linhas 3455-3462), **sem gate por `isTemplateMode`** — hoje dá pra escolher um template E anexar mídia solta ao mesmo tempo, o que não faz sentido (mídia de template vem do PRÓPRIO template, resolvida no backend via `template-send-media.ts`, Bloco 6a).
- Os 3 pontos de gravação que este bloco unifica: recorrência (`campaign_template` dentro do INSERT de `campaign_schedules`, linhas ~1673-1698 — **já ganhou `whatsapp_template_id` no Bloco 6a Task 8**, mas `message_mode`/`template_bindings` ficaram como `null` fixo com um `// TODO Bloco 6b` justamente esperando este bloco), UPDATE de campanha existente (linhas ~1731-1766, `whatsapp_template_id` já gravado na linha ~1746), INSERT de campanha nova (linhas ~1900-1939, `whatsapp_template_id` já gravado na linha ~1918). Os 3 usam a MESMA condição-mãe `(!isSequence && waProvider === 'meta_official')`.
- `goNext` (linha 1352) **não valida nada de template/modo hoje** — a obrigatoriedade de corpo de mensagem no modo template é checada em outro lugar (linha ~1453, fora de `goNext`, dentro do fluxo de submit). Este bloco NÃO mexe em `goNext` ainda (fica pro 6b-2, que lida com a validação completa de modo/interativa).
- `src/features/campaigns/lib/` **não existe ainda** como diretório — este bloco cria ele agora, seguindo o mesmo padrão já usado em `src/features/whatsapp/lib/templateDraft.ts` (Bloco 4b) pra lógica de estado pura fora do componente gigante.
- `_shared/whatsapp/message-mode.ts` (backend, Bloco 6a) exporta `resolveMessageMode(explicitMode, hasTemplate): MessageMode` e `type MessageMode = 'template'|'free'|'combined'` — este bloco cria o ESPELHO frontend (`src/shared/lib/whatsappTemplate/messageMode.ts`), mesma convenção de espelhamento manual já usada em todo o resto do módulo `whatsappTemplate/`.
- `src/shared/lib/whatsappTemplate/parse.ts` exporta `parseTemplateComponents` (frontend, espelho de `template-parse.ts`) — usar pra transformar `chosenTemplate.components` (cru) em `ParsedTemplate` antes de chamar `deriveBindingSlots`/`validateBindings`.

---

### Task 1: `src/shared/lib/whatsappTemplate/messageMode.ts` — espelho frontend

**Arquivos:**
- Criar: `src/shared/lib/whatsappTemplate/messageMode.ts`
- Criar: `src/shared/lib/whatsappTemplate/messageMode.test.ts`

- [ ] **Passo 1: escrever os testes primeiro** (mesmos 5 casos do espelho backend — ler `supabase/functions/_shared/whatsapp/message-mode.test.ts` e portar 1:1 pro vitest, trocando só o import e a sintaxe de assert).

- [ ] **Passo 2: implementar** — código idêntico ao backend (`supabase/functions/_shared/whatsapp/message-mode.ts`), só a extensão do arquivo muda:

```ts
// src/shared/lib/whatsappTemplate/messageMode.ts
//
// Espelho frontend de supabase/functions/_shared/whatsapp/message-mode.ts --
// mesma convenção de espelhamento manual já usada no resto deste módulo
// (parse.ts/build.ts/bindings.ts etc.). Nunca editar um sem replicar no outro.
export type MessageMode = 'template' | 'free' | 'combined'

export function resolveMessageMode(explicitMode: MessageMode | null | undefined, hasTemplate: boolean): MessageMode {
  if (explicitMode) return explicitMode
  return hasTemplate ? 'template' : 'free'
}
```

- [ ] **Passo 3: rodar `pnpm vitest run src/shared/lib/whatsappTemplate/messageMode.test.ts`**

- [ ] **Passo 4: commit**

```bash
git add src/shared/lib/whatsappTemplate/messageMode.ts src/shared/lib/whatsappTemplate/messageMode.test.ts
git commit -m "feat(whatsapp-oficial): espelho frontend de resolveMessageMode"
```

---

### Task 2: `src/features/campaigns/lib/useMetaMessageState.ts` — hook de estado unificado

**Contexto:** este hook substitui o controle disperso de `whatsapp_template_id`/`interactiveMsg`/`body_text`/mídia por UM lugar só que sabe em que MODO a campanha está e o que isso implica pra UI (que seções mostrar/esconder). Não substitui os `useState` existentes de corpo/mídia/interativa (isso seria um refactor grande demais fora de escopo) — só ADICIONA o conceito de modo+bindings por cima.

**Arquivos:**
- Criar: `src/features/campaigns/lib/useMetaMessageState.ts`
- Criar: `src/features/campaigns/lib/useMetaMessageState.test.ts`

- [ ] **Passo 1: escrever os testes primeiro**, usando `@testing-library/react`'s `renderHook` (confirmar que já é dependência do projeto — `grep renderHook` em algum `.test.tsx` existente antes de assumir; se não for, usar o padrão de teste de hook já estabelecido no projeto, adaptando).

Casos mínimos:
1. Estado inicial sem template escolhido → `mode==='free'`.
2. `selectTemplate(tpl)` → `mode` vira `'template'` automaticamente (primeira escolha) e `bindings` vira `defaultBindings(parseTemplateComponents(tpl.components))`.
3. `setMode('combined')` depois de já ter um template escolhido → mantém o template e os bindings, só muda `mode`.
4. `selectTemplate(null)` (voltar pra "sem template") → `mode` vira `'free'`, `bindings` vira `undefined`.
5. `updateBindings(partial)` → faz merge raso no binding existente, não substitui o objeto inteiro.

- [ ] **Passo 2: rodar e confirmar falha**

- [ ] **Passo 3: implementar**

```ts
// src/features/campaigns/lib/useMetaMessageState.ts
//
// Estado unificado de "como esta campanha/passo vai mandar a mensagem Meta"
// -- modo (template/free/combined), template escolhido e seus bindings.
// Não substitui os useState de corpo/mídia/interativa já existentes em
// CampaignCreateModal.tsx (fora de escopo do Bloco 6b-1) -- só adiciona o
// conceito de modo+bindings por cima, que hoje não existe (era um binário
// implícito "tem template = isTemplateMode", sem noção de 'combined').
import { useState, useCallback } from 'react'
import { parseTemplateComponents } from '@/shared/lib/whatsappTemplate/parse'
import { defaultBindings, type TemplateBindings } from '@/shared/lib/whatsappTemplate/bindings'
import { resolveMessageMode, type MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'
import type { DbWhatsAppTemplate } from '@/shared/types/database'

export interface MetaMessageState {
  mode: MessageMode
  template: DbWhatsAppTemplate | null
  bindings: TemplateBindings | undefined
}

export interface UseMetaMessageStateResult extends MetaMessageState {
  setMode: (mode: MessageMode) => void
  selectTemplate: (tpl: DbWhatsAppTemplate | null) => void
  updateBindings: (partial: Partial<TemplateBindings>) => void
}

export function useMetaMessageState(): UseMetaMessageStateResult {
  const [template, setTemplate] = useState<DbWhatsAppTemplate | null>(null)
  const [explicitMode, setExplicitMode] = useState<MessageMode | null>(null)
  const [bindings, setBindings] = useState<TemplateBindings | undefined>(undefined)

  const mode = resolveMessageMode(explicitMode, !!template)

  const selectTemplate = useCallback((tpl: DbWhatsAppTemplate | null) => {
    setTemplate(tpl)
    if (!tpl) {
      setExplicitMode(null)
      setBindings(undefined)
      return
    }
    const parsed = parseTemplateComponents(tpl.components as unknown[])
    setBindings(defaultBindings(parsed))
    // primeira escolha de template assume modo 'template' -- o usuário pode
    // trocar pra 'combined' depois via setMode, mantendo o template e os
    // bindings já preenchidos.
    setExplicitMode(prev => prev ?? 'template')
  }, [])

  const updateBindings = useCallback((partial: Partial<TemplateBindings>) => {
    setBindings(prev => prev ? { ...prev, ...partial } : (partial as TemplateBindings))
  }, [])

  return { mode, template, bindings, setMode: setExplicitMode, selectTemplate, updateBindings }
}
```

- [ ] **Passo 4: rodar e confirmar que os 5 casos passam**

- [ ] **Passo 5: commit**

```bash
git add src/features/campaigns/lib/useMetaMessageState.ts src/features/campaigns/lib/useMetaMessageState.test.ts
git commit -m "feat(whatsapp-oficial): hook useMetaMessageState (modo + template + bindings unificados)"
```

---

### Task 3: `src/features/campaigns/lib/buildMetaMessagePayload.ts` — payload único pros 3 pontos de gravação

**Contexto:** hoje os 3 pontos de gravação (UPDATE ~1731-1766, INSERT ~1900-1939, recorrência ~1673-1698) calculam campos parecidos com ternários quase-idênticos, e isso já causou 3 achados HIGH de divergência real (documentado no plano macro). Esta função central faz o cálculo UMA vez.

**Arquivos:**
- Criar: `src/features/campaigns/lib/buildMetaMessagePayload.ts`
- Criar: `src/features/campaigns/lib/buildMetaMessagePayload.test.ts`

- [ ] **Passo 1: ler os 3 pontos de gravação reais em `CampaignCreateModal.tsx` (linhas ~1673-1698, ~1731-1766, ~1900-1939) ANTES de escrever os testes**, pra confirmar os nomes EXATOS de campo que cada um grava hoje (`whatsapp_template_id`, `body_text`, `body_variants`, `interactive`, `media_url`, `media_type`) e a condição-mãe idêntica `(!isSequence && waProvider === 'meta_official')` — a função nova precisa produzir exatamente esses nomes de campo.

- [ ] **Passo 2: escrever os testes primeiro** — tabela de casos:
  1. `isSequence=true` → todos os campos Meta-específicos (`whatsapp_template_id`, `message_mode`, `template_bindings`) vêm `null`, independente do resto (sequência não usa esses 3 campos hoje, escopo de sequência fica pro Bloco 8).
  2. `waProvider !== 'meta_official'` → mesma coisa, tudo `null`.
  3. `waProvider === 'meta_official'`, sem template escolhido → `whatsapp_template_id: null`, `message_mode: 'free'`, `template_bindings: null`.
  4. `waProvider === 'meta_official'`, com template + modo `'template'` → os 3 campos preenchidos corretamente.
  5. modo `'combined'` → `message_mode: 'combined'`, `template_bindings` preenchido, `whatsapp_template_id` preenchido.

- [ ] **Passo 3: rodar e confirmar falha**

- [ ] **Passo 4: implementar**

```ts
// src/features/campaigns/lib/buildMetaMessagePayload.ts
//
// Payload único pros 3 pontos de gravação de campanha (UPDATE, INSERT,
// recorrência em campaign_schedules.campaign_template) -- ELIMINA a
// duplicação de ternários quase-idênticos que já causou 3 achados HIGH de
// divergência real entre os 3 pontos (documentado no plano macro da Fase 3).
// Cobre só os 3 campos NOVOS (whatsapp_template_id/message_mode/
// template_bindings) -- os demais campos de cada INSERT/UPDATE (nome,
// corpo de texto livre, mídia solta, etc.) continuam sendo montados pelos
// call sites como já eram, este helper não tenta abarcar tudo.
import type { MetaMessageState } from './useMetaMessageState'

export interface MetaMessagePayloadInput {
  isSequence: boolean
  waProvider: 'evolution' | 'meta_official' | null
  state: MetaMessageState
}

export interface MetaMessagePayload {
  whatsapp_template_id: string | null
  message_mode: MetaMessageState['mode'] | null
  template_bindings: MetaMessageState['bindings'] | null
}

export function buildMetaMessagePayload({ isSequence, waProvider, state }: MetaMessagePayloadInput): MetaMessagePayload {
  if (isSequence || waProvider !== 'meta_official') {
    return { whatsapp_template_id: null, message_mode: null, template_bindings: null }
  }
  return {
    whatsapp_template_id: state.template?.id ?? null,
    message_mode: state.mode,
    template_bindings: state.bindings ?? null,
  }
}
```

- [ ] **Passo 5: rodar e confirmar que os 5 casos passam**

- [ ] **Passo 6: commit**

```bash
git add src/features/campaigns/lib/buildMetaMessagePayload.ts src/features/campaigns/lib/buildMetaMessagePayload.test.ts
git commit -m "feat(whatsapp-oficial): buildMetaMessagePayload unifica gravacao de modo/template/bindings"
```

---

### Task 4: template com status `pending` também aparece na lista (com selo)

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: ler as linhas 760-774 (query `approvedTemplates`) e o `<CustomSelect>` de escolha de template (linhas ~3360-3453) antes de editar.**

- [ ] **Passo 2: estender o filtro da query** de `.eq('status', 'approved')` pra `.in('status', ['approved', 'pending'])` — renomear a variável/queryKey de `approvedTemplates` pra `selectableTemplates` (refletir que agora inclui pendentes; usar find-and-replace no arquivo todo, são poucas ocorrências) SÓ SE isso não quebrar nenhum outro uso da variável que dependa de "só aprovados" — checar os outros usos (linha ~2144, ~4201) antes de renomear.

- [ ] **Passo 3: no `<CustomSelect>`, adicionar um sufixo visual pro option de template pendente** (ex. `sublabel: t.status === 'pending' ? 'Aguardando aprovação da Meta' : `${t.category} · ${t.language}`)`) — sem bloquear a escolha (o usuário PODE escolher um template pendente; o Bloco 6a já trata isso no backend com o gate `template_pending`, pausando a campanha até aprovar).

- [ ] **Passo 4: `pnpm build`**

- [ ] **Passo 5: commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): wizard mostra tambem templates pendentes de aprovacao"
```

---

### Task 5: `TemplateBindingsForm` — formulário real de binding (substitui a legenda somente-leitura)

**Arquivos:**
- Criar: `src/features/campaigns/components/wizard/meta/TemplateBindingsForm.tsx`
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: ler `deriveBindingSlots`/`BindingSlot` em `src/shared/lib/whatsappTemplate/bindings.ts` por completo antes de desenhar o formulário** — o formulário é gerado DINAMICAMENTE a partir dos slots que `deriveBindingSlots(parsedTemplate)` devolve (um slot por variável de corpo, um pro header se for texto-com-variável ou mídia, um por botão dinâmico) — não hardcodar campos fixos.

- [ ] **Passo 2: criar o componente**, um formulário simples: pra cada `BindingSlot`, renderizar um seletor "Campo do lead" (dropdown com `CAMPAIGN_BODY_VARIABLES`, mesmo vocabulário já usado hoje) OU "Valor fixo" (input de texto) + campo de fallback quando aplicável, chamando `onUpdate(slotKey, newBinding)` a cada mudança (prop que o pai passa, ligada a `updateBindings` do hook da Task 2). Pra slot de mídia de header, oferecer "Usar mídia do template" (binding `{src:'template_default'}`, comportamento padrão) como única opção nesta v1 — trocar mídia (`storage` binding) fica de fora deste bloco (YAGNI: a v1 do binding de mídia sempre reusa a mídia original do template, que já é o caso de uso dominante).

```tsx
// src/features/campaigns/components/wizard/meta/TemplateBindingsForm.tsx
//
// Formulário gerado DINAMICAMENTE a partir de deriveBindingSlots -- nunca
// hardcoda quais slots existem, o template em si que dita a forma. v1: só
// "campo do lead" ou "valor fixo" pra slots de texto; mídia de header
// sempre reusa a mídia original do template (binding template_default) --
// trocar mídia por upload avulso fica pra depois (YAGNI, não é o caso de
// uso dominante).
import { CAMPAIGN_BODY_VARIABLES } from '@/shared/lib/messageVariables'
import { CustomSelect } from '@/shared/ui/custom-select'
import { Input } from '@/shared/ui/input'
import type { BindingSlot, TemplateBindings, BodyBinding } from '@/shared/lib/whatsappTemplate/bindings'

interface Props {
  slots: BindingSlot[]
  bindings: TemplateBindings
  onUpdate: (partial: Partial<TemplateBindings>) => void
  disabled?: boolean
}

// (implementar o corpo do componente: iterar `slots`, renderizar um bloco
// por slot conforme o `kind`/tipo do slot -- ler a interface `BindingSlot`
// primeiro pra saber os campos reais disponíveis, o plano não presume a
// forma exata pra não arriscar inventar um shape errado.)
```

(Deixado deliberadamente incompleto no plano — o corpo real depende da forma exata de `BindingSlot`, que precisa ser lida ao vivo antes de implementar, não presumida.)

- [ ] **Passo 3: integrar no wizard**, substituindo a legenda somente-leitura (linhas ~3442-3448 hoje) por `<TemplateBindingsForm slots={...} bindings={...} onUpdate={...} />` quando `chosenTemplate` existe — usar o hook da Task 2 (`useMetaMessageState`) como fonte de `bindings`/`selectTemplate`/`updateBindings`, substituindo o controle solto de `whatsapp_template_id` via `watch()`/`setValue()` que existe hoje SÓ nesse trecho específico (não precisa arrancar `react-hook-form` do resto do modal, só desse pedaço).

- [ ] **Passo 4: escrever teste(s) de componente** cobrindo pelo menos: renderiza 1 bloco por slot derivado; muda binding de um slot pra "valor fixo" e confere que `onUpdate` foi chamado com o shape certo.

- [ ] **Passo 5: `pnpm build` + `pnpm vitest run`**

- [ ] **Passo 6: commit**

```bash
git add src/features/campaigns/components/wizard/meta/TemplateBindingsForm.tsx src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): TemplateBindingsForm substitui legenda somente-leitura de variaveis"
```

---

### Task 6: `MetaModeSelector` — 3 cards de modo (template/livre/combinado)

**Arquivos:**
- Criar: `src/features/campaigns/components/wizard/meta/MetaModeSelector.tsx`
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: criar o componente** — 3 cards clicáveis (mesmo padrão visual de outros seletores de card já usados no projeto, ex. `InteractiveKindPicker.tsx` — ler esse arquivo primeiro pra copiar o padrão visual/estrutural, não inventar um novo estilo de card):

```tsx
// src/features/campaigns/components/wizard/meta/MetaModeSelector.tsx
//
// 3 modos de envio pro canal oficial da Meta (message_mode, migration 531):
// 'template' (qualquer lead, pago), 'free' (grátis, só quem respondeu nas
// últimas 24h), 'combined' (tenta grátis primeiro, cai pro template fora da
// janela). Só aparece quando um template já foi escolhido -- sem template
// só existe o modo 'free' (não há o que selecionar).
import type { MessageMode } from '@/shared/lib/whatsappTemplate/messageMode'

interface Props {
  mode: MessageMode
  onChange: (mode: MessageMode) => void
  disabled?: boolean
}

const MODES: { value: MessageMode; label: string; desc: string }[] = [
  { value: 'template', label: 'Só template', desc: 'Alcança qualquer lead, mas cada envio é pago' },
  { value: 'free', label: 'Só mensagem livre', desc: 'Grátis, mas só chega em quem respondeu nas últimas 24h' },
  { value: 'combined', label: 'Combinado', desc: 'Tenta grátis primeiro; quem está fora da janela recebe o template pago' },
]

// (implementar o grid de 3 cards seguindo o padrão visual de
// InteractiveKindPicker.tsx -- ler esse arquivo antes de escrever o JSX.)
```

- [ ] **Passo 2: integrar no wizard**, logo abaixo do `<CustomSelect>` de escolha de template (Task 4), só renderizado quando `chosenTemplate` existe (sem template escolhido, não há "modo" pra escolher — é sempre livre).

- [ ] **Passo 3: gate do `MediaUploadSection`** (linhas ~3455-3462) — envolver com `{mode !== 'template' && (<MediaUploadSection ... />)}` (mídia solta só faz sentido nos modos que mandam texto livre; no modo `'template'` puro a mídia vem do próprio template, resolvida no backend).

- [ ] **Passo 4: `pnpm build`**

- [ ] **Passo 5: commit**

```bash
git add src/features/campaigns/components/wizard/meta/MetaModeSelector.tsx src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): MetaModeSelector (template/livre/combinado) + mídia solta gated por modo"
```

---

### Task 7: religar os 3 pontos de gravação com `buildMetaMessagePayload`

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: ler os 3 pontos de gravação de novo (linhas ~1673-1698, ~1731-1766, ~1900-1939) — podem ter deslocado depois das Tasks 4-6.**

- [ ] **Passo 2: em cada um dos 3 pontos**, substituir a linha `whatsapp_template_id: (!isSequence && waProvider === 'meta_official') ? (data.whatsapp_template_id || null) : null,` (e as 2 linhas placeholder de `message_mode`/`template_bindings` com `null` fixo + `// TODO Bloco 6b`, adicionadas no Bloco 6a Task 8) por:

```ts
            ...buildMetaMessagePayload({ isSequence, waProvider, state: metaMessageState }),
```

(usando spread do resultado de `buildMetaMessagePayload` da Task 3, chamado com o `metaMessageState` do hook da Task 2 — substitui as 3 linhas antigas por 1 spread, nos 3 pontos, de forma IDÊNTICA — esse é o objetivo central da unificação.)

- [ ] **Passo 3: remover o comentário `// TODO Bloco 6b` que o Bloco 6a Task 8 deixou** (não deve sobrar TODO morto depois que a task que ele apontava foi feita).

- [ ] **Passo 4: `pnpm build`**

- [ ] **Passo 5: teste manual local** (`pnpm dev` + Playwright, mesmo padrão já usado nesta sessão pros Blocos 3/4b — login, abrir `/campaigns`, criar campanha nova canal Meta, escolher um template aprovado, escolher modo, salvar, confirmar no banco via SSH `SELECT whatsapp_template_id, message_mode, template_bindings FROM campaigns WHERE id=...` que os 3 campos foram gravados corretamente) — **só na org de teste "DizPara Admin"**.

- [ ] **Passo 6: commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "refactor(whatsapp-oficial): unifica os 3 pontos de gravacao via buildMetaMessagePayload"
```

---

### Task 8: verificação final

- [ ] **Passo 1: `pnpm build` + `pnpm vitest run`** — nenhuma falha nova.

- [ ] **Passo 2: registrar limitações conhecidas** (pro controller continuar em 6b-2/6b-3): `InteractiveComposer` unificado ainda não existe (os 2 blocos duplicados de interativa continuam como estão); modo `'combined'` não tem UI de "2 seções numeradas" nem abas no preview ainda (só o seletor de modo em si); split multi-instância ainda não valida WABA; `goNext` ainda não valida nada de modo/template; não há `WindowSplitSummary`/`MetaCostEstimate`/confirmação de pagamento ainda (o bloco de custo estimado inline continua como estava). **NÃO fazer deploy em produção nesta task.**
