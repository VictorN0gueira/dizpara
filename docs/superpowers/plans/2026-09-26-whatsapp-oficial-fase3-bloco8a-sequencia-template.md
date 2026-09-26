# Bloco 8a — Sequência multicanal ganha template Meta por passo

> **Para quem for executar:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans pra executar este plano tarefa a tarefa. Passos usam checkbox (`- [ ]`) pra rastreamento.

**Objetivo:** o Bloco 8 do plano macro (Sequência + Automações + Fluxos PLUS ganham template Meta) é grande demais pra um plano só — mexe em 3 motores/telas completamente diferentes. Este é o primeiro dos 3 sub-blocos: **Sequência multicanal**, dentro do próprio wizard de campanha (`CampaignCreateModal.tsx`). Achado real que muda o escopo esperado: **o banco (`campaign_steps.message_mode`/`template_bindings`, migrations 525/531) e o motor de disparo (`send-whatsapp/index.ts`, Bloco 6a) JÁ SUPORTAM template por passo de sequência** — isso já foi testado/lido no Bloco 6a. O gap é 100% no WIZARD: o tipo `SequenceStep` (frontend) não tem esses 2 campos, os 3 pontos de gravação não os persistem (2 comentários no código dizem explicitamente "decisão de escopo, fica de follow-up"), e não existe NENHUMA UI condicional pra configurar template quando a instância do passo é `meta_official` — hoje esse caso simplesmente perde a seção de mensagem interativa (`return null`) sem nada no lugar.

**Escopo explicitamente FORA deste bloco:** Automações clássicas (Bloco 8b) e Fluxos PLUS (Bloco 8c) — planos separados, a escrever depois. Qualquer migration nova (colunas já existem).

**Tech stack:** React 18 + TypeScript.

---

## Contexto herdado (confirmado nesta sessão por leitura direta do código real — não redescobrir)

- `SequenceStep` (`CampaignCreateModal.tsx:103-126`) hoje: `id, channel, body_text, subject, email_config_id, whatsapp_instance_id, whatsapp_template_id?: string, delay_hours, delay_condition, media_url?, media_type?, instance_split_entries?, instance_limit_action?, interactive?`. **Faltam** `message_mode`/`template_bindings`.
- `DbCampaignStep` (`src/shared/types/database.ts`, linhas ~612-628) **já tem** `whatsapp_template_id`, `message_mode: 'template'|'free'|'combined'|null`, `template_bindings: Record<string, unknown> | null` — nada a mudar aqui.
- `send-whatsapp/index.ts` (Bloco 6a) **já lê** essas 3 colunas do `sequenceStep` quando `step_id` está presente (linha ~526: `campaign.message_mode ?? sequenceStep?.message_mode ?? null`) — o backend está pronto, só esperando o wizard gravar.
- **3 pontos de gravação, hoje SEM os 2 campos** (com comentário explícito de escopo em 2 deles — remover esses comentários ao implementar, já que este bloco fecha o follow-up que eles anunciavam):
  1. `steps_template` (recorrência, `campaign_schedules.campaign_template`, linhas ~1785-1799).
  2. `stepsToUpsert` (edição — delete + re-insert em `campaign_steps`, linhas ~1918-1947, comentário de escopo em 1920-1927).
  3. `stepPayloads` (criação nova, linhas ~2083-2105, comentário de escopo em 2083-2085).
- Onde o step escolhe instância WhatsApp: linhas ~2852-2893 (`CustomSelect` de `whatsapp_instance_id`, atualizado via `setSequenceSteps(prev => prev.map((s,i) => i===idx ? {...s, whatsapp_instance_id: v} : s))` — MESMO padrão de atualização usado em todo o resto do array `sequenceSteps`, sem `react-hook-form`).
- Onde a interativa hoje é bloqueada pra step Meta (linhas ~3097-3123): `stepInstance?.provider === 'meta_official'` → `return null`, sem nada no lugar. **Este é o ponto de inserção da UI nova** — antes desse `return null`, ou substituindo-o por uma UI condicional de template.
- `useMetaMessageState()` (hook) só é chamado 1x no componente, nível campanha — **não dá pra reusar hooks dentro de um `.map()` por step** (regra de hooks do React). A Task 2 abaixo implementa o equivalente como FUNÇÕES PURAS chamadas dentro dos handlers `setSequenceSteps`, não como hook.
- `buildMetaMessagePayload` (`src/features/campaigns/lib/buildMetaMessagePayload.ts:30-33`) **zera** os 3 campos quando `isSequence===true` — correto pra campanha simples, mas **não se aplica** à gravação de `sequenceSteps` em si (que são objetos separados, gravados pelos 3 pontos acima, não por `buildMetaMessagePayload`). Não mexer nessa função.
- `MetaModeSelector`/`TemplateBindingsForm` (Bloco 6b-1) já existem em `src/features/campaigns/components/wizard/meta/` — REUSAR os componentes, só mudando como o estado deles é alimentado (via campos do `SequenceStep`, não via `useMetaMessageState`).
- `TemplateBindingsForm` usa `CAMPAIGN_BODY_VARIABLES` internamente (vocabulário de variável) — mesmo vocabulário já usado no resto do wizard de sequência, não precisa de prop nova aqui (isso só vira relevante no Bloco 8b, Automações, que usa um vocabulário diferente).
- `selectableTemplates` (query de templates aprovados+pendentes, Bloco 6b-1) já existe no componente, nível campanha — reusar a MESMA lista pro seletor por-step (templates são por WABA/instância, não por canal, então a lista é a mesma, só filtrada visualmente se fizer sentido).

---

### Task 1: `SequenceStep` ganha `message_mode`/`template_bindings`

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: estender a interface**

```ts
export interface SequenceStep {
  // ... campos existentes, sem mudança ...
  whatsapp_template_id?: string
  // Bloco 8a (Fase 3): modo de envio e bindings do template, por PASSO --
  // espelha DbCampaignStep.message_mode/template_bindings (migration 531).
  // Só se aplica quando o passo usa uma instância provider='meta_official'.
  message_mode?: 'template' | 'free' | 'combined' | null
  template_bindings?: TemplateBindings | null
  delay_hours: number
  // ... resto sem mudança ...
}
```

(Import de `TemplateBindings` de `@/shared/lib/whatsappTemplate/bindings`, já usado em outro lugar do arquivo — confirmar antes de duplicar.)

- [ ] **Passo 2: `pnpm build`** (deve continuar limpo — campos opcionais não quebram nenhum código existente).

- [ ] **Passo 3: commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): SequenceStep ganha message_mode/template_bindings por passo"
```

---

### Task 2: handlers puros de template por passo (sem hook, dentro do `.map()`)

**Contexto:** não dá pra chamar `useMetaMessageState()` por step (violaria regras de hooks). Em vez disso, 3 funções simples que atualizam o `SequenceStep` certo dentro do array, seguindo EXATAMENTE o mesmo padrão já usado por todo o resto do arquivo pra editar um campo de um step (`setSequenceSteps(prev => prev.map((s, i) => i === idx ? {...s, campo: valor} : s))`).

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: implementar as 3 funções**, próximas de onde `handleSelectInteractiveKind`/outras funções auxiliares de step já vivem:

```ts
// Bloco 8a (Fase 3): equivalente por-passo de useMetaMessageState
// (Bloco 6b-1) -- sem hook, porque não dá pra chamar hook dentro de um
// .map() por step. selectStepTemplate zera/inicializa message_mode e
// bindings ao trocar de template, mesmo raciocínio de
// useMetaMessageState.selectTemplate.
function selectStepTemplate(idx: number, tpl: DbWhatsAppTemplate | null) {
  setSequenceSteps(prev => prev.map((s, i) => {
    if (i !== idx) return s
    if (!tpl) return { ...s, whatsapp_template_id: undefined, message_mode: null, template_bindings: null }
    const parsed = parseTemplateComponents(tpl.components as unknown[])
    return { ...s, whatsapp_template_id: tpl.id, message_mode: 'template', template_bindings: defaultBindings(parsed) }
  }))
}

function setStepMode(idx: number, mode: MessageMode) {
  setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, message_mode: mode } : s))
}

function updateStepBindings(idx: number, partial: Partial<TemplateBindings>) {
  setSequenceSteps(prev => prev.map((s, i) => i === idx ? { ...s, template_bindings: s.template_bindings ? { ...s.template_bindings, ...partial } : (partial as TemplateBindings) } : s))
}
```

(Imports de `parseTemplateComponents`/`defaultBindings`/`MessageMode` já devem existir no arquivo desde os Blocos 6b-1/6b-2 — confirmar antes de duplicar.)

- [ ] **Passo 2: `pnpm build`**

- [ ] **Passo 3: commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): handlers puros de template por passo de sequencia"
```

---

### Task 3: UI condicional no passo Meta — template picker + modo + bindings

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: ler o bloco atual de bloqueio de interativa (linhas ~3097-3123) por completo antes de editar** — o `stepInstance`/`stepGate` calculados ali são reusados; não duplicar esse cálculo.

- [ ] **Passo 2: logo ANTES do `if (stepInstance?.provider === 'meta_official') return null`** (ou substituindo esse early-return por uma UI real), inserir o bloco condicional:

```tsx
{stepInstance?.provider === 'meta_official' && (
  <div className="space-y-2 pt-2 border-t">
    <CustomSelect
      value={s.whatsapp_template_id || '__none__'}
      onValueChange={v => selectStepTemplate(idx, v === '__none__' ? null : (selectableTemplates?.find(t => t.id === v) ?? null))}
      placeholder="Sem template (texto livre)"
      options={[
        { value: '__none__', label: 'Sem template (texto livre)' },
        ...(selectableTemplates ?? []).map(t => ({
          value: t.id, label: t.name,
          sublabel: t.status === 'pending' ? 'Aguardando aprovação da Meta' : `${t.category} · ${t.language}`,
        })),
      ]}
    />
    {s.whatsapp_template_id && (() => {
      const stepChosenTemplate = selectableTemplates?.find(t => t.id === s.whatsapp_template_id) ?? null
      if (!stepChosenTemplate) return null
      const stepMode = s.message_mode ?? 'template'
      const parsed = parseTemplateComponents(stepChosenTemplate.components as unknown[])
      const slots = deriveBindingSlots(parsed)
      return (
        <>
          <MetaModeSelector mode={stepMode} onChange={m => setStepMode(idx, m)} />
          {s.template_bindings && (
            <TemplateBindingsForm slots={slots} bindings={s.template_bindings} onUpdate={partial => updateStepBindings(idx, partial)} />
          )}
        </>
      )
    })()}
  </div>
)}
```

  **Se o passo NÃO tiver template escolhido** (`!s.whatsapp_template_id`), o texto livre (`body_text`, textarea genérica do step, já existente em outro trecho do componente) continua sendo a única opção — mesmo raciocínio do Bloco 6b-1 pra campanha simples (sem template = sempre modo `'free'` implícito).

- [ ] **Passo 3: gate de `body_text`/mídia do step por modo** — igual ao Bloco 6b-2 (que corrigiu esse mesmo bug pra campanha simples), confirmar se a textarea/mídia do STEP já é gated por `!!s.whatsapp_template_id` de forma parecida (um `isTemplateMode`-like local) — se for, ATUALIZAR pra `s.message_mode !== 'template'` (mesma lição do bug já documentado no CLAUDE.md: booleano antigo vs enum novo). Se a textarea de step NUNCA foi escondida por template hoje (grep por essa condição no bloco do step antes de assumir), documentar isso e não inventar um gate novo fora do escopo.

- [ ] **Passo 4: `pnpm build`**

- [ ] **Passo 5: teste manual local** (`pnpm dev`, org "DizPara Admin") — criar campanha de Sequência Multicanal com 1 passo WhatsApp apontando pra instância Meta, escolher template, confirmar visualmente que o seletor de modo + formulário de bindings aparecem.

- [ ] **Passo 6: commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): UI de template Meta por passo de sequencia (picker + modo + bindings)"
```

---

### Task 4: religar os 3 pontos de gravação de `sequenceSteps`

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: ler os 3 pontos de novo (linhas ~1785-1799, ~1918-1947, ~2083-2105) — podem ter deslocado depois das Tasks 1-3.**

- [ ] **Passo 2: em cada um dos 3 `.map()`**, adicionar ao objeto retornado:

```ts
    whatsapp_template_id: s.whatsapp_template_id || null,
    message_mode: s.message_mode ?? null,
    template_bindings: s.template_bindings ?? null,
```

  E **remover os 2 comentários de escopo** ("Fase 2, Bloco 4 (Task 4): whatsapp_template_id NÃO é persistido por step aqui...") nos pontos 2 e 3 — este bloco fecha exatamente esse follow-up, não deve sobrar comentário desatualizado dizendo o contrário.

- [ ] **Passo 3: `pnpm build`**

- [ ] **Passo 4: teste manual local** (continuação do Passo 5 da Task 3) — salvar a campanha de sequência com o passo Meta+template configurado, confirmar via SSH `SELECT whatsapp_template_id, message_mode, template_bindings FROM campaign_steps WHERE campaign_id=...` que os 3 campos foram gravados — **só na org de teste "DizPara Admin"**.

- [ ] **Passo 5: commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): persiste template/modo/bindings por passo nos 3 pontos de gravacao"
```

---

### Task 5: validação por passo em `goNext`

**Contexto:** o Bloco 6b-2 já adicionou validação de bindings pra campanha simples em `goNext` — este passo estende a MESMA ideia pro ramo de sequência (`isSequence`), validando CADA passo Meta com template escolhido.

**Arquivos:**
- Modificar: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [ ] **Passo 1: ler o ramo `isSequence` de `goNext`** (parte que já valida `body_text`/instância/split por step, citada em blocos anteriores desta sessão) — adicionar a checagem de bindings LOGO DEPOIS das validações já existentes por step, dentro do mesmo loop `for (const s of sequenceSteps)`:

```ts
    if (s.whatsapp_template_id && s.message_mode && s.message_mode !== 'free' && s.template_bindings) {
      const stepTemplate = selectableTemplates?.find(t => t.id === s.whatsapp_template_id)
      if (stepTemplate) {
        const parsed = parseTemplateComponents(stepTemplate.components as unknown[])
        const issues = validateBindings(parsed, s.template_bindings, org!.id)
        if (issues.length > 0) {
          setError(`Passo ${i + 1}: configuração do template incompleta — ${issues[0].message}`)
          return
        }
      }
    }
```

- [ ] **Passo 2: `pnpm build`**

- [ ] **Passo 3: commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "feat(whatsapp-oficial): goNext valida bindings de template por passo de sequencia"
```

---

### Task 6: verificação final

- [ ] **Passo 1: `pnpm build` + `pnpm vitest run`** — nenhuma falha nova.

- [ ] **Passo 2: registrar limitações conhecidas**: split multi-instância por passo (`instance_split_entries`) ainda não valida "mesma WABA" pro caso de template em sequência (só a campanha simples ganhou isso no Bloco 6b-2) — fica como gap conhecido, não corrigido aqui; carrossel de template continua sem suporte a envio (herdado do Bloco 6a). **NÃO fazer deploy em produção nesta task.**
