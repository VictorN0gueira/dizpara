# Bloco 6b-2 — Wizard: InteractiveComposer unificado, validação de modo combinado, split por WABA

> **Para quem for executar:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans pra executar este plano tarefa a tarefa. Passos usam checkbox (`- [ ]`) pra rastreamento.

**Objetivo:** o Bloco 6b-1 entregou a fundação de dados (modo/bindings). Este bloco (6b-2) entrega 3 coisas independentes: (1) elimina a duplicação real dos 2 blocos de "Mensagem interativa" do wizard, corrigindo de carona um bug real que só o bloco de sequência tem (perde o conteúdo do editor ao trocar de tipo de interativa, porque nunca usa stash); (2) valida modo/bindings ao avançar da etapa "Mensagem" pro resto do wizard (hoje não existe NENHUMA validação disso); (3) impede um split multi-instância Meta de misturar números de WABAs diferentes quando o modo exige template.

**Escopo explicitamente FORA deste bloco:** `WindowSplitSummary`/`MetaCostEstimate`/confirmação de pagamento (Bloco 6b-3, a escrever depois); qualquer mudança de backend (já concluído no Bloco 6a); qualquer migration.

**Tech stack:** React 18 + TypeScript.

---

## Contexto herdado (confirmado nesta sessão por leitura direta do código real, JÁ COM o Bloco 6b-1 aplicado — não redescobrir)

- `CampaignCreateModal.tsx` tem 5038 linhas. Os 2 blocos de "Mensagem interativa": **Bloco B (sequência, por step) linhas 3004-3101**; **Bloco A (campanha simples) linhas 3518-3575**.
- **Diferenças reais entre A e B** (não são cópias idênticas, cuidado ao unificar):
  1. Gate: A usa `interactiveAllowedForCampaignType && !isSequence && recipientMode !== 'whatsapp_groups'` (memoizado fora, `interactiveGate`/`interactivePickerDisabled` vêm da instância GLOBAL escolhida na Etapa 0); B usa `seqStep.channel === 'whatsapp' && org?.interactive_messages_enabled === true && recipientMode !== 'whatsapp_groups'` + um `if (stepInstance?.provider === 'meta_official') return null` e calcula `stepGate`/`stepPickerDisabled` INLINE a partir da instância DAQUELE STEP especificamente (`whatsappInstances?.find(i => i.id === seqStep.whatsapp_instance_id)`).
  2. B só trata o motivo de gate `'warmup'` (aviso de dia do aquecimento); A trata `'warmup'` E `'no_connection'` (aviso de "selecione uma conexão"). **Isso é um gap real em B**, não uma escolha deliberada — B nunca mostra nada quando o motivo é `'no_connection'`.
  3. **Bug real em B**: `onSelect` do `InteractiveKindPicker` em B chama `switchKind(s.interactive ?? null, kind, {})` — o terceiro argumento (stash) é **sempre um objeto vazio `{}`**, nunca um stash de verdade. A (`handleSelectInteractiveKind`, linha ~495-506) usa um `interactiveStash` real (`useState<InteractiveStash>({})`, linha 480) que preserva o conteúdo de cada tipo de interativa ao trocar entre eles. Resultado: numa campanha de SEQUÊNCIA, trocar de "Botões" pra "Lista" e voltar pra "Botões" apaga o que já tinha sido configurado; numa campanha SIMPLES isso é preservado. Este bloco corrige isso de carona ao unificar.
  4. Estado: A é um único `interactiveMsg`/`setInteractiveMsg` (nível campanha); B é `seqStep.interactive` dentro do array `sequenceSteps`, atualizado via `setSequenceSteps(prev => prev.map((s, i) => i === idx ? {...s, interactive: next} : s))` repetido 8 vezes (uma por editor) — sem um `updateStepInteractive` centralizado.
  5. Os 8 editores (`ButtonsEditor`/`ListEditor`/`CtaEditor`/`PixEditor`/`PollEditor`/`LocationEditor`/`ContactEditor`/`CarouselEditor`, todos em `src/features/campaigns/components/`) têm props idênticas entre si: `{ value: InteractiveMessage; onChange: (next: InteractiveMessage) => void }`, exceto `CarouselEditor` que tem uma prop extra `onUploadImage: (file: File, cardIndex: number) => Promise<string>`. `InteractiveKindPicker` tem `{ selected: InteractiveKind | null; onSelect: (kind: InteractiveKind | null) => void; disabled?: boolean }`.
- `goNext` (linha 1370-1535) **não tem NENHUMA validação relacionada a `mode`/template/bindings** (confirmado por leitura completa) — a única validação Meta-relacionada que já existia e continua é `!(channel === 'whatsapp' && (interactiveMsg || isTemplateMode)) && !watch('body_text')?.trim()` (linha ~1471), que usa `isTemplateMode` (derivado, não o hook novo do 6b-1). O avanço de "Mensagem" (`step===1`) pro resto acontece em 2 ramos (`isSequence` vs canal único) dentro de `goNext`, cada um terminando com `setStep(isEditing ? 3 : 2)`.
- Controle de step do wizard: `const [step, setStep] = useState(0)` (linha 289), valores `0`(Canal)/`1`(Mensagem)/`2`(Destinatários)/`3`(Agendamento).
- `InstanceSplitConfig.tsx` (188 linhas): props incluem `instances: WhatsAppInstance[]` onde `WhatsAppInstance` é uma **interface LOCAL reduzida** (linhas 12-19: `id, instance_name, phone_number, display_name?, provider?, display_phone_number?`) — **não inclui `waba_id`**, mesmo que os objetos reais passados (`providerInstances`, tipados como `DbWhatsAppInstance[]`, que TEM `waba_id: string | null`, `database.ts:222`) já tragam esse campo em runtime. A lista de opções de cada entrada do split é montada em `availableInstances(idx)` (linhas 81-86, filtra por `usedIds`) e renderizada nas linhas 88-131, com `options={availableInstances(idx).map(inst => ({ value: inst.id, label: ..., sublabel: ..., disabled: inst.provider === 'meta_official' && officialWhatsAppBlocked }))}` — o `disabled` condicional é o ponto natural pra adicionar a checagem de WABA.
- Preview: `useMemo` de `previewMessage` (linhas 2193-2206) decide por `isTemplateMode` (não por `metaMessageState.mode`) — com um template escolhido, o preview SEMPRE mostra só o template (`fromTemplate`), em QUALQUER modo (`template`/`free`/`combined`). Não existe nenhuma combinação visual dos dois nem abas.
- `MetaModeSelector` já é renderizado (Bloco 6b-1) só quando `chosenTemplate` existe (linha ~3474-3476). `MediaUploadSection`/`InteractiveComposer` (após este bloco) já são gated por `mode !== 'template'` desde o Bloco 6b-1 (Task 6) — ou seja, em modo `combined`, a seção de mensagem livre JÁ aparece; falta só rotular como "seção" numerada e refletir isso no preview.

---

### Task 1: `InteractiveComposer.tsx` — componente compartilhado (corrige o bug de stash em sequência)

**Arquivos:**
- Criar: `src/features/campaigns/components/wizard/meta/InteractiveComposer.tsx`
- Criar: `src/features/campaigns/components/wizard/meta/InteractiveComposer.test.tsx`

- [ ] **Passo 1: ler `handleSelectInteractiveKind` (linhas ~495-506) e a declaração de `interactiveStash`/`switchKind` por completo antes de escrever o componente** — pra replicar EXATAMENTE a lógica de stash que já existe e funciona em A, generalizada pra aceitar um stash próprio por instância do componente (não mais compartilhado globalmente via `useState` externo).

- [ ] **Passo 2: escrever os testes primeiro.** Casos mínimos:
  1. Renderiza `InteractiveKindPicker` + nenhum editor quando `value` é `null`.
  2. Selecionar um `kind` chama `onChange` com uma `InteractiveMessage` válida daquele kind.
  3. Trocar de `kind` A pra B e voltar pra A preserva o conteúdo que A tinha antes da troca (via stash interno) — **este é o teste que prova a correção do bug de B**.
  4. `disabled=true` desabilita o picker e não renderiza nenhum editor mesmo com `value` presente.
  5. Passa `gateReason='warmup'` + `gateDayNumber=5` → renderiza o aviso de warmup com o dia certo; `gateReason='no_connection'` → renderiza o aviso de conexão; `gateReason={undefined}` → nenhum aviso.

- [ ] **Passo 3: rodar e confirmar falha**

- [ ] **Passo 4: implementar**

```tsx
// src/features/campaigns/components/wizard/meta/InteractiveComposer.tsx
//
// Componente único de "Mensagem interativa (opcional)" -- substitui os 2
// blocos quase-duplicados que existiam em CampaignCreateModal.tsx (campanha
// simples, linhas 3518-3575 antes desta task; por passo de sequência,
// linhas 3004-3101 antes desta task). Corrige de carona um bug real: o
// bloco de sequência nunca tinha stash de verdade (sempre chamava
// switchKind(..., {}) ), perdendo o conteúdo do editor ao trocar de tipo
// -- o stash agora é interno a este componente, sempre presente pros 2
// call sites.
import { useState } from 'react'
import { Label } from '@/shared/ui/label'
import { ChatsCircle } from '@phosphor-icons/react'
import { InteractiveKindPicker } from '../../InteractiveKindPicker'
import { ButtonsEditor } from '../../ButtonsEditor'
import { ListEditor } from '../../ListEditor'
import { CtaEditor } from '../../CtaEditor'
import { PixEditor } from '../../PixEditor'
import { PollEditor } from '../../PollEditor'
import { LocationEditor } from '../../LocationEditor'
import { ContactEditor } from '../../ContactEditor'
import { CarouselEditor } from '../../CarouselEditor'
import { switchKind, type InteractiveStash } from '@/shared/lib/interactive/...' // confirmar caminho real de switchKind/InteractiveStash lendo o import usado em CampaignCreateModal.tsx antes de escrever
import type { InteractiveMessage } from '@/shared/lib/interactive/...' // idem

export interface InteractiveComposerProps {
  value: InteractiveMessage | null
  onChange: (next: InteractiveMessage | null) => void
  disabled?: boolean
  gateReason?: 'warmup' | 'no_connection'
  gateDayNumber?: number
  onUploadCarouselImage: (file: File, cardIndex: number) => Promise<string>
}

export function InteractiveComposer({ value, onChange, disabled, gateReason, gateDayNumber, onUploadCarouselImage }: InteractiveComposerProps) {
  const [stash, setStash] = useState<InteractiveStash>({})

  function handleSelect(kind: InteractiveMessage['kind'] | null) {
    if (kind === null) {
      onChange(null)
      return
    }
    const { next, stash: nextStash } = switchKind(value, kind, stash)
    setStash(nextStash)
    onChange(next)
  }

  return (
    <div className="space-y-2.5 pt-1">
      <Label className="flex items-center gap-1.5">
        <ChatsCircle size={12} className="text-muted-foreground" />
        Mensagem interativa <span className="text-muted-foreground font-normal">(opcional)</span>
      </Label>

      {disabled && gateReason === 'warmup' && (
        <p className="text-[11px] text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/20 border border-amber-300/70 dark:border-amber-800/50 rounded-lg px-2.5 py-1.5">
          Botões e listas liberam quando o número terminar o aquecimento (dia {gateDayNumber} de 10).
        </p>
      )}
      {disabled && gateReason === 'no_connection' && (
        <p className="text-[11px] text-muted-foreground bg-muted/40 border border-dashed rounded-lg px-2.5 py-1.5">
          Selecione uma conexão WhatsApp conectada para liberar botões e listas.
        </p>
      )}

      <InteractiveKindPicker selected={value?.kind ?? null} onSelect={handleSelect} disabled={disabled} />

      {value?.kind === 'reply' && <ButtonsEditor value={value} onChange={onChange} />}
      {value?.kind === 'list' && <ListEditor value={value} onChange={onChange} />}
      {value?.kind === 'cta' && <CtaEditor value={value} onChange={onChange} />}
      {value?.kind === 'pix' && <PixEditor value={value} onChange={onChange} />}
      {value?.kind === 'poll' && <PollEditor value={value} onChange={onChange} />}
      {value?.kind === 'location' && <LocationEditor value={value} onChange={onChange} />}
      {value?.kind === 'contact' && <ContactEditor value={value} onChange={onChange} />}
      {value?.kind === 'carousel' && <CarouselEditor value={value} onChange={onChange} onUploadImage={onUploadCarouselImage} />}
    </div>
  )
}
```

(Confirmar o import real de `switchKind`/`InteractiveStash`/`InteractiveMessage` lendo o topo de `CampaignCreateModal.tsx` antes de escrever — o plano não tem certeza do caminho exato do módulo. Confirmar também se `switchKind` retorna `{next, stash}` ou tem outra assinatura — releia a chamada real em B: `const { next } = switchKind(s.interactive ?? null, kind, {})` só desestrutura `next`, então pode ser que `switchKind` MUTE o stash por referência em vez de devolvê-lo — ler a implementação real de `switchKind` antes de assumir o contrato acima.)

- [ ] **Passo 5: rodar e confirmar que os 5 casos passam**

- [ ] **Passo 6: commit**

```bash
git add src/features/campaigns/components/wizard/meta/InteractiveComposer.tsx src/features/campaigns/components/wizard/meta/InteractiveComposer.test.tsx
git commit -m "feat(whatsapp-oficial): InteractiveComposer unificado (corrige perda de stash em sequencia)"
```

---

### Task 2: religar os 2 blocos com `InteractiveComposer`

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: substituir o Bloco A (linhas 3518-3575)** pelo componente novo, preservando o `<div>`/gate condicional que envolve o bloco (`{interactiveAllowedForCampaignType && !isSequence && recipientMode !== 'whatsapp_groups' && (<InteractiveComposer value={interactiveMsg} onChange={setInteractiveMsg} disabled={interactivePickerDisabled} gateReason={interactiveGate?.reason} gateDayNumber={interactiveGate?.dayNumber} onUploadCarouselImage={uploadCarouselImage} />)}`).

- [ ] **Passo 2: substituir o Bloco B (linhas 3004-3101)**, mantendo o cálculo de `stepInstance`/`stepGate` (que é POR STEP, não pode ser removido) mas trocando o JSX interno pelo componente novo: `{seqStep.channel === 'whatsapp' && org?.interactive_messages_enabled === true && recipientMode !== 'whatsapp_groups' && (() => { const stepInstance = ...; if (stepInstance?.provider === 'meta_official') return null; const stepGate = ...; return (<InteractiveComposer value={seqStep.interactive} onChange={next => setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, interactive: next } : s))} disabled={stepGate?.allowed === false} gateReason={stepGate?.reason} gateDayNumber={stepGate?.dayNumber} onUploadCarouselImage={uploadCarouselImage} />) })()}`.

- [ ] **Passo 3: remover código morto** que ficou sem uso depois da unificação — SE `interactiveStash` (linha 480) e/ou `handleSelectInteractiveKind` (linhas ~495-506) não forem mais referenciados em NENHUM outro lugar do arquivo depois desta task, removê-los (o stash agora vive dentro de `InteractiveComposer`). Confirmar com grep antes de apagar — se ainda houver outro uso, deixar como está.

- [ ] **Passo 4: `pnpm build`**

- [ ] **Passo 5: commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "refactor(whatsapp-oficial): unifica os 2 blocos de mensagem interativa via InteractiveComposer"
```

---

### Task 3: validação de modo/bindings em `goNext`

**Contexto:** hoje `goNext` não valida NADA relacionado a `mode`/`template`/`bindings` — uma campanha pode avançar com bindings incompletos (ex.: variável de corpo sem nenhum binding definido), e só descobrir o problema quando o backend rejeitar o destinatário individualmente (Bloco 6a, `error_kind='template_invalid'`) já depois de criada.

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: ler o ramo `else if (step === 1)` de `goNext` (linhas ~1370-1454, canal único — não-sequência) por completo antes de editar**, pra achar o ponto exato onde inserir a checagem, mantendo a ordem de validações já existente (a checagem de template/bindings deve vir DEPOIS das validações de corpo/mídia já existentes, não antes — segue o padrão já usado de "primeiro o básico, depois o específico").

- [ ] **Passo 2: adicionar a checagem**, só quando `waProvider === 'meta_official' && metaMessageState.template` (isto é, só quando há de fato um template escolhido — sem template não há bindings pra validar):

```ts
    if (waProvider === 'meta_official' && metaMessageState.template && metaMessageState.bindings) {
      const parsedForValidation = parseTemplateComponents((metaMessageState.template.components as unknown[]) ?? [])
      const issues = validateBindings(parsedForValidation, metaMessageState.bindings, org!.id)
      if (issues.length > 0) {
        setError(`Configuração do template incompleta: ${issues[0].message}`)
        return
      }
    }
```

(Import de `validateBindings`/`parseTemplateComponents` já devem existir no arquivo desde o Bloco 6b-1 — confirmar antes de duplicar o import.)

- [ ] **Passo 3: repetir a MESMA checagem no ramo de sequência (`isSequence`)** — releia esse ramo (parte de `goNext` que trata `sequenceSteps`) pra ver se cada step de sequência tem seu PRÓPRIO `metaMessageState`/bindings (o Bloco 6b-1 não estendeu o hook pra sequência — confirmar isso lendo o código; se `useMetaMessageState` só existe UMA vez no componente, nível campanha, então a validação de bindings NÃO SE APLICA a passos de sequência ainda, e este passo do plano deve ser pulado com um comentário explicando que sequência fica pro Bloco 8, que é onde o resto da integração de template em sequência está mapeado no plano macro).

- [ ] **Passo 4: `pnpm build`**

- [ ] **Passo 5: commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): goNext valida bindings de template antes de avancar etapa"
```

---

### Task 4: split multi-instância impede misturar WABAs diferentes em modo template/combinado

**Arquivos:**
- Modificar: `src/features/campaigns/components/InstanceSplitConfig.tsx`
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: estender a interface local `WhatsAppInstance` (linhas 12-19) pra incluir `waba_id: string | null`** — os objetos reais já têm esse campo (`DbWhatsAppInstance`), só a interface local do componente não declarava.

- [ ] **Passo 2: estender `InstanceSplitConfigProps`** com uma prop nova opcional, `requireSameWaba?: boolean` (só relevante quando a campanha está em modo `template`/`combined` — Evolution nunca tem esse requisito).

- [ ] **Passo 3: no map de `options` (linhas ~98-103), estender a condição de `disabled`**: além de `inst.provider === 'meta_official' && officialWhatsAppBlocked` (já existe), adicionar `|| (requireSameWaba && value.length > 0 && value[0].instance_id && inst.waba_id !== instances.find(i => i.id === value[0].instance_id)?.waba_id)` — desabilita qualquer instância cuja `waba_id` não bata com a da PRIMEIRA entrada já escolhida no split (referência simples: a primeira escolha "trava" a WABA do resto do split).

- [ ] **Passo 4: em `CampaignCreateModal.tsx`, passar `requireSameWaba={waProvider === 'meta_official' && metaMessageState.mode !== 'free'}` na chamada de `<InstanceSplitConfig ... />` (linha ~3194-3199).**

- [ ] **Passo 5: escrever/ajustar teste** — se `InstanceSplitConfig.tsx` já tem arquivo de teste, adicionar um caso ("com `requireSameWaba=true`, uma instância de WABA diferente da já escolhida vem `disabled: true` nas opções"); se não existir teste pro componente ainda, criar um mínimo cobrindo só este caso novo (não é obrigatório cobrir o componente inteiro nesta task).

- [ ] **Passo 6: `pnpm build`**

- [ ] **Passo 7: commit**

```bash
git add src/features/campaigns/components/InstanceSplitConfig.tsx src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): split multi-instancia impede misturar WABAs diferentes em modo template/combinado"
```

---

### Task 5: seções numeradas + abas no preview pro modo combinado

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: rotular visualmente as 2 seções quando `metaMessageState.mode === 'combined'`** — envolver o bloco de "mensagem livre" (`MediaUploadSection` + `InteractiveComposer`, já gated por `mode !== 'template'` desde o Bloco 6b-1) com um cabeçalho "1. Mensagem livre (dentro da janela de 24h)" e o bloco de template+bindings (`TemplateBindingsForm`) com "2. Template (fora da janela)" — só quando `mode === 'combined'` (nos modos `'template'`/`'free'` puros não faz sentido numerar, já que só uma seção aparece).

- [ ] **Passo 2: preview com abas no modo combinado** — o `useMemo` de `previewMessage` (linhas ~2193-2206) precisa virar 2 mensagens quando `metaMessageState.mode === 'combined'` (uma via `fromTemplate`, outra via `fromInteractive`/`fromPlainText`), e o componente de preview (`<PhoneFrame><MessagePreview message={previewMessage} /></PhoneFrame>`, ache a linha real) precisa de um seletor de aba simples (2 botões "Mensagem livre" / "Template") acima do `MessagePreview`, com um `useState` local pra qual aba está ativa. Nos modos `'template'`/`'free'` puros, mantém o comportamento atual (1 preview só, sem abas).

- [ ] **Passo 3: `pnpm build`**

- [ ] **Passo 4: teste manual local** (`pnpm dev`, org "DizPara Admin") — criar campanha Meta com template, mudar pra modo combinado, confirmar visualmente que aparecem as 2 seções numeradas e as abas de preview alternam entre os 2 conteúdos.

- [ ] **Passo 5: commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): secoes numeradas e abas de preview pro modo combinado"
```

---

### Task 6: verificação final

- [ ] **Passo 1: `pnpm build` + `pnpm vitest run`** — nenhuma falha nova. Confirmar que a suíte roda limpa (não esquecer: se este bloco for executado num worktree separado, `.claude/worktrees/**` já está excluído do `vitest.config.ts` desde o Bloco 6b-1 — não deveria reaparecer o problema, mas confirmar mesmo assim).

- [ ] **Passo 2: registrar limitações conhecidas**: `CampaignPrefill` ainda não carrega `template_bindings`/`message_mode` ao reabrir campanha existente (gap do 6b-1, ainda não corrigido); sequência (`sequenceSteps`) ainda não tem seu próprio `useMetaMessageState`/bindings — template em passo de sequência é escopo do Bloco 8; `WindowSplitSummary`/`MetaCostEstimate`/pagamento ficam pro Bloco 6b-3. **NÃO fazer deploy em produção nesta task.**
