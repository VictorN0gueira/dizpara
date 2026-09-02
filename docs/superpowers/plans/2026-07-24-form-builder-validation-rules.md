# Regras de Validação do Construtor de Formulários — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development para implementar tarefa a tarefa. Steps usam checkbox (`- [ ]`) para tracking.

**Goal:** Fechar a causa raiz do bug reportado (backend valida e-mail pela chave `email`, não pelo tipo real do campo — permitindo formulários com "E-mail" configurado como tipo Data e rejeitando envios com mensagem sem sentido) e travar a configuração do editor pra impedir essa classe de erro, junto de 3 lacunas de validação adjacentes (rótulo vazio, aviso de tipo trocado em campo com respostas, limite de 30 campos travado no editor).

**Architecture:** Fix pontual no switch de validação por-tipo do `submit-capture-form` (mover a checagem de formato de e-mail de "por chave" para "por tipo"); no editor (`Forms.tsx`), travar o seletor de tipo para as 3 chaves reservadas (`name`/`email`/`phone`) e auto-normalizar formulários legados ao carregar no editor; mais 3 checagens novas em `save()`/JSX do mesmo arquivo.

**Tech Stack:** Deno Edge Function (TypeScript), React + TypeScript (Vite).

**Spec:** `docs/superpowers/specs/2026-07-24-form-builder-validation-rules-design.md`

---

### Task 1: Backend — validar formato de e-mail pelo `type` do campo, não pela chave

**Files:**
- Modify: `supabase/functions/submit-capture-form/index.ts:108-112` (remove checagem hardcoded), `:180-224` (adiciona `case 'email'` no switch)

**Contexto:** Lido nesta sessão. Hoje, `submit-capture-form` valida formato de e-mail com uma checagem fixa em `sanitizedFields.email` (linhas 108-112), **antes** de qualquer lookup do formulário — roda independente do `type` configurado pra aquele campo no editor. O switch que já existe (linha 180) valida por `fieldDef.type` (`rating`/`multiple_choice`/`yes_no`/`date`) mas não tem um `case 'email'` — essa é a lacuna real.

- [ ] **Step 1: Remover a checagem hardcoded, mantendo a extração de `email` (usada depois em dedup/lead)**

Localizar (linha 108-112):

```typescript
  // Validação de email mais rigorosa
  const email = sanitizedFields.email?.trim() || null
  if (email && !/^[^\s@]{2,200}@[^\s@]{2,200}\.[^\s@]{2,50}$/.test(email)) {
    return json({ error: 'E-mail inválido' }, 400)
  }
```

Substituir por:

```typescript
  // E-mail é extraído aqui (usado no dedup e na criação do lead), mas o FORMATO
  // só é validado no switch por tipo abaixo (case 'email') — não mais fixo pela
  // chave 'email', pra respeitar o type real configurado no editor do formulário.
  const email = sanitizedFields.email?.trim() || null
```

- [ ] **Step 2: Adicionar `case 'email'` ao switch de validação por tipo**

Localizar o final do `case 'date'` e o fechamento do switch (linha 215-225):

```typescript
        case 'date': {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) {
            return json({ error: `${label}: data inválida (use AAAA-MM-DD)` }, 400)
          }
          const d = new Date(val)
          if (isNaN(d.getTime())) {
            return json({ error: `${label}: data inválida` }, 400)
          }
          break
        }
      }
    }
  }
```

Substituir por (adiciona o novo `case` entre `date` e o fechamento):

```typescript
        case 'date': {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) {
            return json({ error: `${label}: data inválida (use AAAA-MM-DD)` }, 400)
          }
          const d = new Date(val)
          if (isNaN(d.getTime())) {
            return json({ error: `${label}: data inválida` }, 400)
          }
          break
        }
        case 'email': {
          if (!/^[^\s@]{2,200}@[^\s@]{2,200}\.[^\s@]{2,50}$/.test(val)) {
            return json({ error: `${label}: e-mail inválido` }, 400)
          }
          break
        }
      }
    }
  }
```

- [ ] **Step 3: Checar sintaxe/tipos com `deno check`**

Run: `deno check --no-lock supabase/functions/submit-capture-form/index.ts`
Expected: sem erros novos (baseline pré-existente = 0 erros).

- [ ] **Step 4: Verificação manual do comportamento (sem servidor local — leitura do fluxo)**

Confirmar por leitura: um campo com `key !== 'email'` mas `type === 'email'` (ex.: campo customizado "E-mail do responsável") agora também recebe a validação de formato — bônus correto, não regressão. Um campo com `key === 'email'` mas `type` diferente de `'email'` (o bug reportado) **não** aciona mais essa validação — mas isso só é totalmente resolvido em conjunto com a Task 2 (que impede esse descompasso de existir). Um formulário sem campo `email` configurado nunca aciona esse case (o loop só itera `form.fields`, nunca chaves arbitrárias que o cliente possa enviar — tightening correto: hoje o hardcoded rodava até em chaves que o form nem tinha).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/submit-capture-form/index.ts
git commit -m "fix(forms): valida formato de e-mail pelo type do campo, nao mais pela chave 'email'"
```

**Não fazer deploy ainda** — deploy é a última etapa deste plano (Task 4), após as 2 tasks de frontend.

---

### Task 2: Editor — travar o tipo dos campos com chave reservada (name/email/phone)

**Files:**
- Modify: `src/pages/Forms.tsx:26-30` (nova constante), `:933` (inicialização de `fields`), `:950-952` (`updateField`), `:1189-1196` (render do seletor de tipo)

**Contexto:** Lido nesta sessão (conteúdo atual confirmado nas linhas citadas). Esta é a correção central do bug reportado: impede que o editor deixe o `type` de um campo com `key` reservada (`name`/`email`/`phone`) divergir do único tipo que faz sentido pra essa chave — e normaliza formulários legados (como o do print) automaticamente ao reabrir no editor.

- [ ] **Step 1: Nova constante `RESERVED_KEY_TYPES`**

Em `src/pages/Forms.tsx`, logo após `DEFAULT_FIELDS` (linha 26-30):

```typescript
const DEFAULT_FIELDS: CaptureFormField[] = [
  { key: 'name',  label: 'Nome',      type: 'text',  required: true  },
  { key: 'email', label: 'E-mail',    type: 'email', required: false },
  { key: 'phone', label: 'Telefone',  type: 'phone', required: false },
]
```

Adicionar logo depois:

```typescript
// Chaves com significado especial no backend (mapeiam direto pra colunas do
// lead e têm validação de formato fixa em submit-capture-form) — o tipo do
// campo não pode ser trocado livremente, senão a validação do backend e o
// rótulo saem de sincronia (ex.: campo "E-mail" configurado como tipo Data —
// bug real já reportado).
const RESERVED_KEY_TYPES: Partial<Record<string, CaptureFormField['type']>> = {
  name: 'text',
  email: 'email',
  phone: 'phone',
}
```

- [ ] **Step 2: Auto-normalizar `fields` ao carregar no editor**

Dentro de `FormEditor`, localizar (linha 933):

```typescript
  const [fields, setFields] = useState<CaptureFormField[]>(initial?.fields ?? DEFAULT_FIELDS)
```

Substituir por (lazy initializer — roda só na montagem, não em todo render):

```typescript
  const [fields, setFields] = useState<CaptureFormField[]>(() => {
    const source = initial?.fields ?? DEFAULT_FIELDS
    return source.map(f => {
      const lockedType = RESERVED_KEY_TYPES[f.key]
      return lockedType && f.type !== lockedType ? { ...f, type: lockedType } : f
    })
  })
```

- [ ] **Step 3: Blindar `updateField` contra troca de tipo em chave reservada**

Localizar (linha 950-952):

```typescript
  function updateField(i: number, patch: Partial<CaptureFormField>) {
    setFields(f => f.map((field, idx) => idx === i ? { ...field, ...patch } : field))
  }
```

Substituir por:

```typescript
  function updateField(i: number, patch: Partial<CaptureFormField>) {
    setFields(f => f.map((field, idx) => {
      if (idx !== i) return field
      const lockedType = RESERVED_KEY_TYPES[field.key]
      const safePatch = lockedType && patch.type ? { ...patch, type: lockedType } : patch
      return { ...field, ...safePatch }
    }))
  }
```

- [ ] **Step 4: UI — trocar o seletor de tipo por um badge fixo nas chaves reservadas**

Na aba "Campos", localizar o bloco do seletor de tipo (linha 1189-1196):

```tsx
                    {/* Tipo */}
                    <CustomSelect
                      size="sm"
                      value={f.type}
                      onValueChange={v => updateField(i, { type: v as CaptureFormField['type'] })}
                      options={FIELD_TYPES}
                      className="w-28 flex-shrink-0"
                    />
```

Substituir por:

```tsx
                    {/* Tipo — travado para campos com chave reservada (name/email/phone) */}
                    {RESERVED_KEY_TYPES[f.key] ? (
                      <span
                        title="Tipo fixo — este é um campo padrão do lead"
                        className="w-28 flex-shrink-0 text-[11px] text-muted-foreground border border-input rounded-lg px-2 py-1.5 text-center bg-muted/60"
                      >
                        {FIELD_TYPES.find(t => t.value === f.type)?.label ?? f.type}
                      </span>
                    ) : (
                      <CustomSelect
                        size="sm"
                        value={f.type}
                        onValueChange={v => updateField(i, { type: v as CaptureFormField['type'] })}
                        options={FIELD_TYPES}
                        className="w-28 flex-shrink-0"
                      />
                    )}
```

- [ ] **Step 5: Checar tipos**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros novos relacionados a `Forms.tsx`.

- [ ] **Step 6: Commit**

```bash
git add src/pages/Forms.tsx
git commit -m "fix(forms): trava o tipo dos campos com chave reservada (name/email/phone) no editor"
```

---

### Task 3: Editor — rótulo vazio bloqueado, aviso de tipo trocado, limite de 30 campos

**Files:**
- Modify: `src/pages/Forms.tsx:63-68` (nova constante `MAX_FORM_FIELDS`), `:964-983` (`save()`), `:1172-1174` (botão "Adicionar campo")

**Contexto:** Lido nesta sessão. Três checagens independentes e de baixo risco, todas no mesmo arquivo já tocado pela Task 2 — agrupadas numa task porque nenhuma delas justifica um gate de revisão próprio (mudanças pequenas, sem interdependência de lógica entre si).

- [ ] **Step 1: Nova constante `MAX_FORM_FIELDS`**

Logo após `FORM_LIMITS` (linha 63-68):

```typescript
const FORM_LIMITS: Record<string, number> = {
  basico:   1,
  inicial:  5,
  pro:      25,
  business: -1,   // ilimitado
}
```

Adicionar logo depois:

```typescript
// Limite de campos por formulário — espelho de MAX_FIELDS_COUNT em
// supabase/functions/submit-capture-form/index.ts. Acima disso o backend
// rejeita TODA submissão do formulário ("Número de campos excede o limite
// permitido"), tornando-o inutilizável — por isso é travado aqui, não só avisado.
const MAX_FORM_FIELDS = 30
```

- [ ] **Step 2: Bloquear salvar com rótulo vazio + avisar sobre tipo trocado em campo com respostas**

Localizar em `save()` (linha 964-983):

```typescript
  async function save() {
    if (!title.trim()) { toast.error('Título obrigatório'); return }
    const cleanSlug = slug.trim().replace(/[^a-z0-9-]/g, '').toLowerCase()
    if (!cleanSlug) { setSlugErr('Slug inválido'); return }
    const trimmedRedirect = redirectUrl.trim()
    if (trimmedRedirect && !/^https?:\/\//.test(trimmedRedirect)) {
      toast.error('URL de redirecionamento deve começar com http:// ou https://')
      return
    }
    // Validar campos select/multiple_choice com opções vazias
    for (const f of fields) {
      if (['select', 'multiple_choice'].includes(f.type)) {
        const validOpts = (f.options ?? []).filter(o => o.trim())
        if (validOpts.length === 0) {
          toast.error(`Campo "${f.label || f.type}" precisa ter pelo menos 1 opção`)
          return
        }
      }
    }
    if (!org) return
```

Substituir por (insere a checagem de rótulo vazio antes da de opções, e o aviso de tipo trocado depois):

```typescript
  async function save() {
    if (!title.trim()) { toast.error('Título obrigatório'); return }
    const cleanSlug = slug.trim().replace(/[^a-z0-9-]/g, '').toLowerCase()
    if (!cleanSlug) { setSlugErr('Slug inválido'); return }
    const trimmedRedirect = redirectUrl.trim()
    if (trimmedRedirect && !/^https?:\/\//.test(trimmedRedirect)) {
      toast.error('URL de redirecionamento deve começar com http:// ou https://')
      return
    }
    // Rótulo vazio deixa o formulário público com um título em branco pro campo
    for (const f of fields) {
      if (!f.label.trim()) {
        toast.error('Todo campo precisa de um rótulo (nome visível)')
        return
      }
    }
    // Validar campos select/multiple_choice com opções vazias
    for (const f of fields) {
      if (['select', 'multiple_choice'].includes(f.type)) {
        const validOpts = (f.options ?? []).filter(o => o.trim())
        if (validOpts.length === 0) {
          toast.error(`Campo "${f.label || f.type}" precisa ter pelo menos 1 opção`)
          return
        }
      }
    }
    // Aviso não-bloqueante: mudar o tipo de um campo que já tem respostas pode
    // deixar dados antigos inconsistentes com o novo tipo — não impede salvar.
    if (initial && initial.submit_count > 0) {
      for (const f of fields) {
        const prev = initial.fields.find(pf => pf.key === f.key)
        if (prev && prev.type !== f.type) {
          toast.warning(`O campo "${f.label}" mudou de tipo — as ${initial.submit_count} respostas já recebidas usavam o tipo anterior.`)
        }
      }
    }
    if (!org) return
```

- [ ] **Step 3: Desabilitar "Adicionar campo" ao atingir o limite**

Na aba "Campos", localizar o botão (linha 1172-1174):

```tsx
                <button type="button" onClick={addField} className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80 whitespace-nowrap">
                  <Plus size={10} /> Adicionar campo
                </button>
```

Substituir por:

```tsx
                <button
                  type="button"
                  onClick={addField}
                  disabled={fields.length >= MAX_FORM_FIELDS}
                  title={fields.length >= MAX_FORM_FIELDS ? `Limite de ${MAX_FORM_FIELDS} campos por formulário atingido` : undefined}
                  className="flex items-center gap-1 text-[11px] font-semibold text-brand-blue hover:text-brand-blue/80 whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Plus size={10} /> Adicionar campo
                </button>
```

- [ ] **Step 4: Checar tipos e build**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Run: `npm run build`
Expected: ambos sem erros novos.

- [ ] **Step 5: Commit**

```bash
git add src/pages/Forms.tsx
git commit -m "feat(forms): bloqueia rotulo vazio, avisa troca de tipo com respostas existentes, limita 30 campos no editor"
```

---

### Task 4: Deploy e verificação end-to-end (produção, org de teste)

**Files:** nenhum (só execução via SSH + Playwright + SQL).

**Pré-requisito:** Tasks 1-3 revisadas e commitadas. **Pedir confirmação explícita ao usuário antes do deploy da Edge Function** (a única etapa de backend deste plano) — as Tasks 2/3 são só frontend, deploy via git push + Easypanel.

- [ ] **Step 1: Deploy da Edge Function `submit-capture-form`**

Via SSH (runbook em `Acessos/Servidor VPS.md`): backup do `index.ts` atualmente em produção, SFTP do novo `index.ts`, restart do container `functions` (3 arquivos `-f` do compose), confirmar `running`, grep de logs por erro de import.

Expected: sem erro nos logs; `docker inspect ... --format "{{.State.Status}}"` retorna `running`.

- [ ] **Step 2: Deploy do frontend**

`git push origin main` + clique "Implantar" no serviço `dizpara-front` no Easypanel (autoDeploy desligado).

- [ ] **Step 3: Reproduzir o bug do print e confirmar que foi corrigido**

Na org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`, via SQL direto (dentro de transação com `ROLLBACK` se for só pra inspeção, ou `COMMIT` se for pra testar de fato — usar um formulário de teste dedicado, nunca um formulário real de cliente): criar um formulário com um campo `key: 'email'` e `type: 'date'` diretamente no banco (simulando o estado legado do print). Abrir esse formulário no editor (`Forms.tsx`): confirmar que o tipo já aparece travado em "E-mail" (corrigido automaticamente ao carregar) e o seletor está desabilitado. Salvar e confirmar no banco que `fields[].type` para a chave `email` ficou `'email'`.

- [ ] **Step 4: Verificar as 3 regras novas**

Criar formulário novo: confirmar que os campos `name`/`email`/`phone` vêm com o tipo travado (badge, não `CustomSelect`) desde o início. Tentar salvar com um campo de rótulo vazio: bloqueado com toast. Adicionar campos até 30: confirmar que "Adicionar campo" fica desabilitado no 30º. Em um formulário de teste com `submit_count > 0`, mudar o tipo de um campo não-reservado: confirmar o toast de aviso aparece e o salvamento não é bloqueado.

- [ ] **Step 5: Verificar o backend com um campo customizado tipo e-mail**

Criar um campo extra (não-reservado) com tipo "E-mail" num formulário de teste; enviar um valor com formato inválido pelo formulário público; confirmar que o backend agora rejeita esse envio com "e-mail inválido" (bônus — comportamento novo, correto).

- [ ] **Step 6: Verificação estática final**

Run: `npx tsc -p tsconfig.app.json --noEmit && npm run build`
Run: `deno check --no-lock supabase/functions/submit-capture-form/index.ts`
Expected: ambos sem erros.

---

## Riscos / atenção

- **Formulários legados com o descompasso continuam quebrados até serem reabertos e salvos no editor** — decisão explícita do usuário (sem migração em massa). Se o usuário quiser, pode reabrir e salvar o formulário "teste" do print manualmente depois do deploy pra corrigi-lo (a Task 2 já normaliza automaticamente ao abrir).
- **`updateField` blindado contra patch de tipo em chave reservada** é defesa em profundidade — a UI já impede a troca visualmente (Task 2, Step 4), mas a blindagem na função garante que nenhum outro caminho de código (atual ou futuro) consiga reintroduzir o descompasso.
- **Nenhuma migration nova** — todas as mudanças são lógica de validação em TypeScript (frontend + Edge Function), sem alteração de schema.

## Verificação (resumo)

Testar sempre na org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`. Por task: `deno check`/`tsc --noEmit` conforme aplicável. Task 3 também roda `npm run build`. Ao final (Task 4): deploy real + reprodução do bug original confirmando a correção + checagem das 3 regras novas.
