# Especialidade Múltipla + Segmento de Tecnologia Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adicionar o segmento "Desenvolvedor/Tecnologia" à taxonomia e permitir marcar mais de uma especialidade por segmento, com a IA das 3 Edge Functions de qualificação considerando todas as especialidades marcadas.

**Architecture:** `organizations.business_subsegment` (texto único) vira `business_subsegments` (array de texto). O helper `buildBusinessContext` ganha `resolveSubsegmentLabels` (plural) e monta a linha do prompt listando todas as especialidades, com uma dica explícita quando há mais de uma — sem precisar tocar o texto dos prompts das 3 Edge Functions, só o nome da coluna que elas buscam.

**Tech Stack:** React 19 + TypeScript + Vite (frontend), Supabase self-hosted Deno Edge Functions (backend), Vitest/Deno test, deploy manual via SSH (backend) e Easypanel (frontend).

**Spec:** `docs/superpowers/specs/2026-09-02-multi-specialty-tech-segment-design.md`

---

### Task 1: Migration 458 (array de especialidades) + RPC atualizada (controller, não subagente)

**Por quê fica com o controller**: exige dry-run via SSH em produção antes de aplicar, e a mudança de tipo de parâmetro da RPC (`text` → `text[]`) exige `DROP FUNCTION` explícito antes do `CREATE OR REPLACE` — o projeto já teve um incidente real de overload ambíguo de função (erro `PGRST203`) por não fazer isso direito, então esta etapa exige atenção redobrada, mais apropriada pro controller que pro fluxo padrão de subagente.

**Files:**
- Create: `supabase/migrations/458_business_subsegments_array.sql`

- [ ] **Passo 1: Escrever a migration**

```sql
-- Migration 458 — Especialidade múltipla (business_subsegment vira array)
--
-- Ver docs/superpowers/specs/2026-09-02-multi-specialty-tech-segment-design.md.
--
-- organizations.business_subsegment (text, valor único) vira
-- business_subsegments (text[]) — usuário pode marcar mais de uma
-- especialidade dentro do segmento escolhido. business_subsegment_custom
-- continua texto único (só um campo de "Outro" livre por vez, mesmo com
-- "outro" misturado a especialidades fixas no array).

-- ============================================================
-- 1. Nova coluna array + backfill do valor único existente + remoção da antiga
-- ============================================================
alter table public.organizations
  add column business_subsegments text[];

update public.organizations
set business_subsegments = array[business_subsegment]
where business_subsegment is not null;

alter table public.organizations
  drop column business_subsegment;

-- ============================================================
-- 2. RPC update_org_business_context: p_subsegment (text) -> p_subsegments (text[])
--
-- CREATE OR REPLACE não permite mudar o tipo de um parâmetro — precisa
-- DROP explícito da assinatura antiga primeiro, senão o Postgres cria uma
-- SEGUNDA função sobrecarregada (mesmo nome, assinatura diferente) e o
-- PostgREST passa a recusar a chamada com erro de overload ambíguo
-- (PGRST203) — já aconteceu de verdade neste projeto antes.
-- ============================================================
drop function if exists public.update_org_business_context(text, text, text, text, text);

create or replace function public.update_org_business_context(
  p_segment text,
  p_segment_custom text,
  p_subsegments text[],
  p_subsegment_custom text,
  p_description text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid;
begin
  v_org_id := public.my_org_id();
  if v_org_id is null then
    raise exception 'Sem organizacao ativa';
  end if;

  if not exists (
    select 1 from public.profiles
    where id = auth.uid() and org_id = v_org_id and role = 'owner'
  ) then
    raise exception 'Apenas o dono da organizacao pode alterar o segmento e a descricao do negocio';
  end if;

  if p_segment_custom is not null and length(p_segment_custom) > 60 then
    raise exception 'Segmento customizado deve ter no maximo 60 caracteres' using errcode = 'check_violation';
  end if;
  if p_subsegment_custom is not null and length(p_subsegment_custom) > 60 then
    raise exception 'Sub-segmento customizado deve ter no maximo 60 caracteres' using errcode = 'check_violation';
  end if;
  if p_description is not null and length(p_description) > 300 then
    raise exception 'Descricao do negocio deve ter no maximo 300 caracteres' using errcode = 'check_violation';
  end if;

  update public.organizations
  set business_segment = p_segment,
      business_segment_custom = p_segment_custom,
      business_subsegments = p_subsegments,
      business_subsegment_custom = p_subsegment_custom,
      business_description = p_description
  where id = v_org_id;

  update public.profiles
  set niche = p_segment
  where id = auth.uid();

  return jsonb_build_object('ok', true, 'org_id', v_org_id);
end;
$$;

grant execute on function public.update_org_business_context(text, text, text[], text, text) to authenticated;
```

- [ ] **Passo 2: Dry-run via SSH (BEGIN/ROLLBACK)**

Usar `ssh_exec.py` (modo `--put` pra subir o arquivo, depois `exec_command` com `psql` envolvendo o conteúdo em `BEGIN; ... ROLLBACK;`). Confirmar:
- A coluna nova é criada, o backfill roda (`UPDATE N` deve bater com o número de orgs que já tinham `business_subsegment` preenchido), a coluna antiga é removida, sem erro.
- O `DROP FUNCTION IF EXISTS` não erra mesmo que a assinatura exata não exista mais por qualquer motivo.
- A nova função compila e o `GRANT` aplica.

Só passar pro Passo 3 com `ROLLBACK` limpo no output.

- [ ] **Passo 3: Aplicar de verdade em produção**

Mesmo processo, sem `ROLLBACK`. Confirmar via `SELECT column_name FROM information_schema.columns WHERE table_name = 'organizations' AND column_name LIKE 'business_subsegment%'` que só `business_subsegments` (plural) e `business_subsegment_custom` existem agora — `business_subsegment` (singular) não deve mais aparecer. Confirmar via `SELECT id, business_subsegments FROM organizations WHERE business_subsegments IS NOT NULL` que o backfill preservou os valores esperados (cada um como array de 1 item).

- [ ] **Passo 4: Confirmar que não há overload ambíguo**

```sql
SELECT proname, pg_get_function_identity_arguments(oid) FROM pg_proc WHERE proname = 'update_org_business_context';
```
Esperado: **uma única linha**, com a assinatura nova (`text, text, text[], text, text`). Duas linhas = o `DROP FUNCTION` não pegou a assinatura antiga corretamente — investigar antes de prosseguir.

- [ ] **Passo 5: Commit**

```bash
git add supabase/migrations/458_business_subsegments_array.sql
git commit -m "feat(ai): especialidade de negocio vira array (multi-select)"
```

---

### Task 2: Taxonomia — segmento "Desenvolvedor/Tecnologia"

**Files:**
- Modify: `src/shared/data/businessSegments.ts`
- Modify: `supabase/functions/_shared/business-segments.ts`
- Modify: `src/shared/data/businessSegmentIcons.ts`

- [ ] **Passo 1: Adicionar o segmento em `src/shared/data/businessSegments.ts`**

Localizar a última entrada do array `BUSINESS_SEGMENTS`:
```ts
  { key: 'outro', label: 'Outro', subOptions: [] },
]
```

Inserir a nova entrada **imediatamente antes** dela (o "Outro" continua sendo o último item do array):
```ts
  { key: 'desenvolvedor', label: 'Desenvolvedor/Tecnologia', subOptions: [
    { key: 'frontend', label: 'Frontend' },
    { key: 'backend', label: 'Backend' },
    { key: 'mobile', label: 'Mobile' },
    { key: 'devops_infraestrutura', label: 'DevOps/Infraestrutura' },
    { key: 'automacao_ia', label: 'Automação/IA' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'outro', label: 'Outro', subOptions: [] },
]
```

- [ ] **Passo 2: Repetir a mesma inserção no espelho Deno**

`supabase/functions/_shared/business-segments.ts` — mesma entrada, na mesma posição (antes do `{ key: 'outro', ... }` final), copiada exatamente igual ao Passo 1.

- [ ] **Passo 3: Adicionar o ícone em `src/shared/data/businessSegmentIcons.ts`**

Adicionar `Code` ao import de `@phosphor-icons/react` já existente no topo do arquivo, e adicionar a entrada no mapa `BUSINESS_SEGMENT_ICONS`:
```ts
import type { Icon } from '@phosphor-icons/react'
import {
  Calculator, Scales, Stethoscope, Briefcase, Heart, Brain, House, Megaphone,
  GraduationCap, ForkKnife, Ruler, Barbell, Sparkle, PawPrint, HardHat,
  ShieldCheck, ShoppingBag, Confetti, PencilSimple, Code,
} from '@phosphor-icons/react'

export const BUSINESS_SEGMENT_ICONS: Record<string, Icon> = {
  contador: Calculator,
  advogado: Scales,
  dentista: Stethoscope,
  consultor: Briefcase,
  medico: Heart,
  psicologo: Brain,
  imobiliaria: House,
  agencia: Megaphone,
  escola: GraduationCap,
  nutricionista: ForkKnife,
  arquiteto: Ruler,
  personal: Barbell,
  estetica: Sparkle,
  petshop: PawPrint,
  construcao: HardHat,
  seguros: ShieldCheck,
  ecommerce: ShoppingBag,
  eventos: Confetti,
  desenvolvedor: Code,
  outro: PencilSimple,
}

export const DEFAULT_SEGMENT_ICON: Icon = Briefcase
```

(Só a linha `Code` foi acrescentada ao import, e a linha `desenvolvedor: Code,` ao mapa — resto do arquivo idêntico.)

- [ ] **Passo 4: Build**

```bash
pnpm build
```
Esperado: sem erros novos.

- [ ] **Passo 5: Commit**

```bash
git add src/shared/data/businessSegments.ts supabase/functions/_shared/business-segments.ts src/shared/data/businessSegmentIcons.ts
git commit -m "feat(ai): adiciona segmento Desenvolvedor/Tecnologia a taxonomia"
```

---

### Task 3: `business-context.ts` — especialidades múltiplas + testes

**Files:**
- Modify: `supabase/functions/_shared/business-context.ts`
- Modify: `supabase/functions/_shared/business-context.test.ts`

- [ ] **Passo 1: Reescrever `business-context.ts` por completo**

Conteúdo final do arquivo:

```ts
// Monta o bloco "Contexto do negócio:" injetado no prompt das 3 Edge
// Functions de qualificação por IA (qualify-leads-manual,
// classify-lead-responses, trigger-processor). Retorna string vazia quando
// a organização não preencheu nada — é essa ausência que produz o
// fallback genérico (nenhum texto artificial tipo "negócio genérico").
// Ver docs/superpowers/specs/2026-09-02-business-context-ai-design.md e
// docs/superpowers/specs/2026-09-02-multi-specialty-tech-segment-design.md.
import { BUSINESS_SEGMENTS } from './business-segments.ts'

export interface OrgBusinessContext {
  business_segment: string | null
  business_segment_custom: string | null
  business_subsegments: string[] | null
  business_subsegment_custom: string | null
  business_description: string | null
}

export function resolveSegmentLabel(segment: string | null, custom: string | null): string | null {
  if (!segment) return null
  if (segment === 'outro') return custom?.trim() || null
  return BUSINESS_SEGMENTS.find(s => s.key === segment)?.label ?? null
}

// Resolve cada chave do array pro rótulo correspondente — 'outro' dentro do
// array usa o texto customizado (mesmo campo único de sempre; só um "Outro"
// livre por vez, mesmo com especialidades fixas marcadas junto). Chaves
// desconhecidas ou sem rótulo (ex: segmento mudou e a chave antiga não
// existe mais) são silenciosamente ignoradas.
export function resolveSubsegmentLabels(
  segment: string | null,
  subsegments: string[] | null,
  custom: string | null,
): string[] {
  if (!segment || !subsegments || subsegments.length === 0) return []
  const segmentDef = BUSINESS_SEGMENTS.find(s => s.key === segment)
  if (!segmentDef) return []

  const labels: string[] = []
  for (const key of subsegments) {
    if (key === 'outro') {
      const customLabel = custom?.trim()
      if (customLabel) labels.push(customLabel)
      continue
    }
    const label = segmentDef.subOptions.find(s => s.key === key)?.label
    if (label) labels.push(label)
  }
  return labels
}

export function buildBusinessContext(org: OrgBusinessContext): string {
  const segmentLabel = resolveSegmentLabel(org.business_segment, org.business_segment_custom)
  const subsegmentLabels = resolveSubsegmentLabels(org.business_segment, org.business_subsegments, org.business_subsegment_custom)
  const description = org.business_description?.trim() || null

  if (!segmentLabel && !description) return ''

  const lines: string[] = []
  if (segmentLabel) {
    const subsegmentPart = subsegmentLabels.length > 0 ? ` > ${subsegmentLabels.join(', ')}` : ''
    const multiHint = subsegmentLabels.length > 1 ? ' (considere TODAS as especialidades listadas, não só a primeira)' : ''
    lines.push(`Segmento: ${segmentLabel}${subsegmentPart}${multiHint}`)
  }
  if (description) lines.push(`Descrição: ${description}`)

  return `Contexto do negócio:\n${lines.join('\n\n')}\n\n`
}
```

- [ ] **Passo 2: Reescrever `business-context.test.ts` por completo**

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { buildBusinessContext, resolveSegmentLabel, resolveSubsegmentLabels } from './business-context.ts'

Deno.test('resolveSegmentLabel - segmento fixo', () => {
  assertEquals(resolveSegmentLabel('advogado', null), 'Advogado')
})

Deno.test('resolveSegmentLabel - segmento outro usa texto customizado', () => {
  assertEquals(resolveSegmentLabel('outro', 'Fabricante de móveis planejados'), 'Fabricante de móveis planejados')
})

Deno.test('resolveSegmentLabel - chave desconhecida vira null', () => {
  assertEquals(resolveSegmentLabel('inexistente', null), null)
})

Deno.test('resolveSegmentLabel - nulo vira null', () => {
  assertEquals(resolveSegmentLabel(null, null), null)
})

Deno.test('resolveSubsegmentLabels - array vazio', () => {
  assertEquals(resolveSubsegmentLabels('advogado', [], null), [])
})

Deno.test('resolveSubsegmentLabels - null vira array vazio', () => {
  assertEquals(resolveSubsegmentLabels('advogado', null, null), [])
})

Deno.test('resolveSubsegmentLabels - uma especialidade fixa', () => {
  assertEquals(resolveSubsegmentLabels('advogado', ['trabalhista'], null), ['Trabalhista'])
})

Deno.test('resolveSubsegmentLabels - multiplas especialidades fixas, na ordem marcada', () => {
  assertEquals(
    resolveSubsegmentLabels('desenvolvedor', ['frontend', 'backend', 'automacao_ia'], null),
    ['Frontend', 'Backend', 'Automação/IA'],
  )
})

Deno.test('resolveSubsegmentLabels - outro misturado com fixas usa texto customizado', () => {
  assertEquals(
    resolveSubsegmentLabels('desenvolvedor', ['frontend', 'outro'], 'Blockchain'),
    ['Frontend', 'Blockchain'],
  )
})

Deno.test('resolveSubsegmentLabels - so outro', () => {
  assertEquals(resolveSubsegmentLabels('advogado', ['outro'], 'Direito Digital'), ['Direito Digital'])
})

Deno.test('resolveSubsegmentLabels - chave desconhecida e ignorada, mantendo as validas', () => {
  assertEquals(resolveSubsegmentLabels('advogado', ['trabalhista', 'inexistente'], null), ['Trabalhista'])
})

Deno.test('buildBusinessContext - segmento fixo com uma especialidade', () => {
  const result = buildBusinessContext({
    business_segment: 'advogado', business_segment_custom: null,
    business_subsegments: ['trabalhista'], business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(result, 'Contexto do negócio:\nSegmento: Advogado > Trabalhista\n\n')
})

Deno.test('buildBusinessContext - multiplas especialidades adiciona dica de considerar todas', () => {
  const result = buildBusinessContext({
    business_segment: 'desenvolvedor', business_segment_custom: null,
    business_subsegments: ['frontend', 'backend'], business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(
    result,
    'Contexto do negócio:\nSegmento: Desenvolvedor/Tecnologia > Frontend, Backend (considere TODAS as especialidades listadas, não só a primeira)\n\n',
  )
})

Deno.test('buildBusinessContext - segmento outro', () => {
  const result = buildBusinessContext({
    business_segment: 'outro', business_segment_custom: 'Fabricante de móveis planejados',
    business_subsegments: null, business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(result, 'Contexto do negócio:\nSegmento: Fabricante de móveis planejados\n\n')
})

Deno.test('buildBusinessContext - so descricao, sem segmento', () => {
  const result = buildBusinessContext({
    business_segment: null, business_segment_custom: null,
    business_subsegments: null, business_subsegment_custom: null,
    business_description: 'Escritório de advocacia trabalhista, atendimento remoto.',
  })
  assertEquals(result, 'Contexto do negócio:\nDescrição: Escritório de advocacia trabalhista, atendimento remoto.\n\n')
})

Deno.test('buildBusinessContext - tudo vazio retorna string vazia', () => {
  const result = buildBusinessContext({
    business_segment: null, business_segment_custom: null,
    business_subsegments: null, business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(result, '')
})

Deno.test('buildBusinessContext - segmento e descricao juntos', () => {
  const result = buildBusinessContext({
    business_segment: 'dentista', business_segment_custom: null,
    business_subsegments: null, business_subsegment_custom: null,
    business_description: 'Clínica com foco em ortodontia infantil.',
  })
  assertEquals(
    result,
    'Contexto do negócio:\nSegmento: Dentista/Clínica Odontológica\n\nDescrição: Clínica com foco em ortodontia infantil.\n\n',
  )
})
```

- [ ] **Passo 3: Rodar os testes**

```bash
cd supabase/functions && deno test --no-check --allow-env _shared/business-context.test.ts
```
Esperado: 17 testes passando. (Use a flag `--allow-env` — sem ela, testes de OUTROS arquivos em `_shared/` falham por permissão, mas isso é ambiental e não afeta este arquivo especificamente; rodando só este arquivo isolado não deveria precisar da flag, mas inclua-a mesmo assim por segurança.)

- [ ] **Passo 4: Commit**

```bash
git add supabase/functions/_shared/business-context.ts supabase/functions/_shared/business-context.test.ts
git commit -m "feat(ai): buildBusinessContext suporta multiplas especialidades"
```

---

### Task 4: As 3 Edge Functions — renomear coluna na consulta

**Files:**
- Modify: `supabase/functions/qualify-leads-manual/index.ts`
- Modify: `supabase/functions/classify-lead-responses/index.ts`
- Modify: `supabase/functions/trigger-processor/index.ts`

Nenhuma das 3 precisa de mudança no TEXTO do prompt — a dica de "considere todas as especialidades" já está dentro de `buildBusinessContext` (Task 3), que essas 3 funções já chamam. Só o nome da coluna buscada no banco muda.

- [ ] **Passo 1: `qualify-leads-manual/index.ts`**

Localizar:
```ts
    const { data: orgRow } = await supabase
      .from('organizations')
      .select('business_segment, business_segment_custom, business_subsegment, business_subsegment_custom, business_description')
      .eq('id', profile.org_id)
      .maybeSingle()
    const businessContext = buildBusinessContext(orgRow ?? {
      business_segment: null, business_segment_custom: null,
      business_subsegment: null, business_subsegment_custom: null, business_description: null,
    })
```

Trocar por:
```ts
    const { data: orgRow } = await supabase
      .from('organizations')
      .select('business_segment, business_segment_custom, business_subsegments, business_subsegment_custom, business_description')
      .eq('id', profile.org_id)
      .maybeSingle()
    const businessContext = buildBusinessContext(orgRow ?? {
      business_segment: null, business_segment_custom: null,
      business_subsegments: null, business_subsegment_custom: null, business_description: null,
    })
```

- [ ] **Passo 2: `classify-lead-responses/index.ts`**

Mesma troca (`business_subsegment` → `business_subsegments` no `.select(...)` e no objeto de fallback) — o resto do bloco é idêntico ao Passo 1, incluindo `.eq('id', profile.org_id)`.

- [ ] **Passo 3: `trigger-processor/index.ts`**

Mesma troca, mas o filtro é `.eq('id', lead.org_id)` (não `profile.org_id` — esta função não tem variável `profile`).

- [ ] **Passo 4: Verificar tipos**

```bash
cd supabase/functions && deno check qualify-leads-manual/index.ts classify-lead-responses/index.ts
deno check trigger-processor/index.ts 2>&1 | grep -c "error:"
```
Esperado: os dois primeiros sem erros novos. `trigger-processor` deve manter a mesma contagem de antes desta mudança (verificar antes de editar e depois, comparando os dois números — não um valor absoluto fixo, já que essa contagem já variou entre medições nesta sessão por motivos de proxy de comando, o que importa é não aumentar).

- [ ] **Passo 5: Commit**

```bash
git add supabase/functions/qualify-leads-manual/index.ts supabase/functions/classify-lead-responses/index.ts supabase/functions/trigger-processor/index.ts
git commit -m "feat(ai): as 3 funcoes de qualificacao buscam business_subsegments (array)"
```

---

### Task 5: `Settings.tsx` — UI multi-select + tipo `DbOrganization`

**Files:**
- Modify: `src/shared/types/database.ts`
- Modify: `src/features/settings/Settings.tsx`

- [ ] **Passo 1: Atualizar `DbOrganization` em `src/shared/types/database.ts`**

Localizar (dentro da interface `DbOrganization`, adicionado numa tarefa anterior):
```ts
  business_subsegment: string | null
```

Trocar por:
```ts
  business_subsegments: string[] | null
```

(Só essa linha muda — as outras 4 linhas de contexto de negócio ao redor dela continuam iguais.)

- [ ] **Passo 2: Trocar o state em `Settings.tsx`**

Localizar:
```ts
  const [businessSubsegment, setBusinessSubsegment] = useState<string | null>(null)
```

Trocar por:
```ts
  const [businessSubsegments, setBusinessSubsegments] = useState<string[]>([])
```

- [ ] **Passo 3: Atualizar o `useEffect` de carregamento**

Localizar:
```ts
  useEffect(() => {
    if (!org) return
    setBusinessSegment(org.business_segment ?? null)
    setBusinessSegmentCustom(org.business_segment_custom ?? '')
    setBusinessSubsegment(org.business_subsegment ?? null)
    setBusinessSubsegmentCustom(org.business_subsegment_custom ?? '')
    setBusinessDescription(org.business_description ?? '')
    // Deps listam campos individuais (não `org` inteiro) de propósito: OrgContext
    // atualiza `org` a cada ~45s (poll) e via Realtime pra campos não relacionados
    // (ex: leads_used) — depender de `org` inteiro re-rodaria este efeito nesses
    // ticks e apagaria uma edição em andamento (descrição/campo "Outro" sendo
    // digitado). Não "corrija" o warning do eslint adicionando `org` aqui.
  }, [org?.id, org?.business_segment, org?.business_segment_custom, org?.business_subsegment, org?.business_subsegment_custom, org?.business_description])
```

Trocar por:
```ts
  useEffect(() => {
    if (!org) return
    setBusinessSegment(org.business_segment ?? null)
    setBusinessSegmentCustom(org.business_segment_custom ?? '')
    setBusinessSubsegments(org.business_subsegments ?? [])
    setBusinessSubsegmentCustom(org.business_subsegment_custom ?? '')
    setBusinessDescription(org.business_description ?? '')
    // Deps listam campos individuais (não `org` inteiro) de propósito: OrgContext
    // atualiza `org` a cada ~45s (poll) e via Realtime pra campos não relacionados
    // (ex: leads_used) — depender de `org` inteiro re-rodaria este efeito nesses
    // ticks e apagaria uma edição em andamento (descrição/campo "Outro" sendo
    // digitado). Não "corrija" o warning do eslint adicionando `org` aqui.
    //
    // business_subsegments é um ARRAY — usar `.join(',')` como dependência
    // em vez do array em si, porque toda vez que `org` é atualizado (poll ou
    // Realtime) uma nova referência de array chega mesmo com o MESMO
    // conteúdo, o que re-rodaria este efeito a cada ~45s e apagaria uma
    // edição em andamento (o mesmo problema que os campos escalares acima já
    // evitam, mas array por referência precisa desse cuidado extra).
  }, [
    org?.id,
    org?.business_segment,
    org?.business_segment_custom,
    (org?.business_subsegments ?? []).join(','),
    org?.business_subsegment_custom,
    org?.business_description,
  ])
```

- [ ] **Passo 4: Trocar os handlers**

Localizar:
```ts
  function handleSelectSegment(key: string) {
    if (key === businessSegment) return
    setBusinessSegment(key)
    setBusinessSubsegment(null)
    setBusinessSubsegmentCustom('')
    if (key !== 'outro') setBusinessSegmentCustom('')
  }

  function handleSelectSubsegment(key: string) {
    setBusinessSubsegment(key)
    if (key !== 'outro') setBusinessSubsegmentCustom('')
  }
```

Trocar por:
```ts
  function handleSelectSegment(key: string) {
    if (key === businessSegment) return
    setBusinessSegment(key)
    setBusinessSubsegments([])
    setBusinessSubsegmentCustom('')
    if (key !== 'outro') setBusinessSegmentCustom('')
  }

  function handleToggleSubsegment(key: string) {
    const isActive = businessSubsegments.includes(key)
    setBusinessSubsegments(
      isActive ? businessSubsegments.filter(k => k !== key) : [...businessSubsegments, key]
    )
    if (isActive && key === 'outro') setBusinessSubsegmentCustom('')
  }
```

- [ ] **Passo 5: Atualizar `saveBusinessContext`**

Localizar:
```ts
  async function saveBusinessContext() {
    if (!user || businessContextSaving) return
    if (businessSegment === 'outro' && !businessSegmentCustom.trim()) {
      toast.error('Descreva seu segmento no campo "Outro".')
      return
    }
    if (businessSegment !== 'outro' && businessSubsegment === 'outro' && !businessSubsegmentCustom.trim()) {
      toast.error('Descreva sua especialidade no campo "Outro".')
      return
    }
    setBusinessContextSaving(true)
    try {
      // Re-deriva o invariante "outro" aqui como rede de segurança independente
      // de handleSelectSegment já zerar businessSubsegment ao trocar de segmento
      // — evita mandar p_subsegment desatualizado se o state ficar dessincronizado
      // por qualquer motivo (ex: edição futura que adicione outro caminho de state).
      const { error } = await supabase.rpc('update_org_business_context', {
        p_segment: businessSegment,
        p_segment_custom: businessSegment === 'outro' ? businessSegmentCustom.trim() : null,
        p_subsegment: businessSegment === 'outro' ? null : businessSubsegment,
        p_subsegment_custom: businessSegment !== 'outro' && businessSubsegment === 'outro' ? businessSubsegmentCustom.trim() : null,
        p_description: businessDescription.trim() || null,
      })
      if (error) throw error
      refetch()
      qc.invalidateQueries({ queryKey: ['onboarding-profile', user.id] })
      toast.success('Segmento e descrição atualizados!')
    } catch (err) {
      toast.error('Erro ao salvar: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setBusinessContextSaving(false)
    }
  }
```

Trocar por:
```ts
  async function saveBusinessContext() {
    if (!user || businessContextSaving) return
    if (businessSegment === 'outro' && !businessSegmentCustom.trim()) {
      toast.error('Descreva seu segmento no campo "Outro".')
      return
    }
    if (businessSegment !== 'outro' && businessSubsegments.includes('outro') && !businessSubsegmentCustom.trim()) {
      toast.error('Descreva sua especialidade no campo "Outro".')
      return
    }
    setBusinessContextSaving(true)
    try {
      // Re-deriva o invariante "outro" aqui como rede de segurança independente
      // de handleSelectSegment já zerar businessSubsegments ao trocar de segmento
      // — evita mandar p_subsegments desatualizado se o state ficar dessincronizado
      // por qualquer motivo (ex: edição futura que adicione outro caminho de state).
      const { error } = await supabase.rpc('update_org_business_context', {
        p_segment: businessSegment,
        p_segment_custom: businessSegment === 'outro' ? businessSegmentCustom.trim() : null,
        p_subsegments: businessSegment === 'outro' ? [] : businessSubsegments,
        p_subsegment_custom: businessSegment !== 'outro' && businessSubsegments.includes('outro') ? businessSubsegmentCustom.trim() : null,
        p_description: businessDescription.trim() || null,
      })
      if (error) throw error
      refetch()
      qc.invalidateQueries({ queryKey: ['onboarding-profile', user.id] })
      toast.success('Segmento e descrição atualizados!')
    } catch (err) {
      toast.error('Erro ao salvar: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setBusinessContextSaving(false)
    }
  }
```

- [ ] **Passo 6: Atualizar o JSX das pills de especialidade**

Localizar (dentro do bloco `{businessSegment && businessSegment !== 'outro' && (...)}`):
```tsx
              {businessSegment && businessSegment !== 'outro' && (
                <div className="space-y-2">
                  <Label className="text-xs">Especialidade (opcional)</Label>
                  <div className="flex flex-wrap gap-2">
                    {(BUSINESS_SEGMENTS.find(s => s.key === businessSegment)?.subOptions ?? []).map(({ key, label }) => {
                      const active = businessSubsegment === key
                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={currentRole !== 'owner'}
                          onClick={() => currentRole === 'owner' && handleSelectSubsegment(key)}
                          className={[
                            'text-xs px-3 py-1.5 rounded-full border transition-colors disabled:opacity-50',
                            active
                              ? 'bg-brand-blue text-white border-brand-blue'
                              : currentRole === 'owner'
                                ? 'bg-background border-border hover:border-brand-blue hover:text-brand-blue'
                                : 'bg-background border-border cursor-default',
                          ].join(' ')}
                        >
                          {label}
                        </button>
                      )
                    })}
                  </div>
                  {businessSubsegment === 'outro' && (
                    <div className="space-y-1">
                      <Input
                        value={businessSubsegmentCustom}
                        onChange={(e) => setBusinessSubsegmentCustom(e.target.value.slice(0, 60))}
                        maxLength={60}
                        placeholder="Descreva sua especialidade"
                        disabled={currentRole !== 'owner'}
                      />
                      <p className="text-[11px] text-muted-foreground text-right">{businessSubsegmentCustom.length}/60</p>
                    </div>
                  )}
                </div>
              )}
```

Trocar por:
```tsx
              {businessSegment && businessSegment !== 'outro' && (
                <div className="space-y-2">
                  <Label className="text-xs">Especialidade (opcional, pode marcar mais de uma)</Label>
                  <div className="flex flex-wrap gap-2">
                    {(BUSINESS_SEGMENTS.find(s => s.key === businessSegment)?.subOptions ?? []).map(({ key, label }) => {
                      const active = businessSubsegments.includes(key)
                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={currentRole !== 'owner'}
                          onClick={() => currentRole === 'owner' && handleToggleSubsegment(key)}
                          className={[
                            'text-xs px-3 py-1.5 rounded-full border transition-colors disabled:opacity-50',
                            active
                              ? 'bg-brand-blue text-white border-brand-blue'
                              : currentRole === 'owner'
                                ? 'bg-background border-border hover:border-brand-blue hover:text-brand-blue'
                                : 'bg-background border-border cursor-default',
                          ].join(' ')}
                        >
                          {label}
                        </button>
                      )
                    })}
                  </div>
                  {businessSubsegments.includes('outro') && (
                    <div className="space-y-1">
                      <Input
                        value={businessSubsegmentCustom}
                        onChange={(e) => setBusinessSubsegmentCustom(e.target.value.slice(0, 60))}
                        maxLength={60}
                        placeholder="Descreva sua especialidade"
                        disabled={currentRole !== 'owner'}
                      />
                      <p className="text-[11px] text-muted-foreground text-right">{businessSubsegmentCustom.length}/60</p>
                    </div>
                  )}
                </div>
              )}
```

- [ ] **Passo 7: Verificar build, lint e testes**

```bash
pnpm build
pnpm lint
pnpm test
```
Esperado: sem erros novos.

- [ ] **Passo 8: Commit**

```bash
git add src/shared/types/database.ts src/features/settings/Settings.tsx
git commit -m "feat(ai): especialidade vira multi-select em Configuracoes"
```

---

### Task 6: Verificação local + deploy completo + verificação ao vivo (controller, não subagente)

**Por quê fica com o controller**: envolve SSH/produção real (migration já aplicada na Task 1 + 3 Edge Functions + frontend) — o usuário já autorizou disparar deploys automaticamente, seguindo o padrão já usado nas rodadas anteriores desta sessão.

- [ ] **Passo 1: Verificação local completa**

```bash
pnpm build
pnpm lint
pnpm test
cd supabase/functions && deno check qualify-leads-manual/index.ts classify-lead-responses/index.ts
deno test --no-check --allow-env _shared/business-context.test.ts
```
Esperado: tudo limpo, incluindo os 17 testes de `business-context.test.ts`.

- [ ] **Passo 2: Deploy das 3 Edge Functions + `_shared/` via SSH**

Backup dos 5 arquivos atuais no servidor (`_shared/business-segments.ts`, `_shared/business-context.ts`, e os 3 `index.ts`) antes de sobrescrever. Upload via `ssh_exec.py --put` (path relativo, depois `mv` pro caminho real via `exec_command` — `trigger-processor/index.ts` é grande, sempre usar `--put`). Reiniciar só o container `functions` com os 3 `-f` do compose. Confirmar `running` e rodar boot-health check nas 3 funções (esperar 401/403/400, nunca 500).

- [ ] **Passo 3: Deploy do frontend via Easypanel**

```bash
git push
```
Disparar o webhook de deploy (`Acessos/Easypanel.md`). Aguardar o build e confirmar por conteúdo (buscar uma string nova, ex: "Especialidade (opcional, pode marcar mais de uma)" ou `desenvolvedor` no chunk certo — os nomes dos chunks já se mostraram instáveis entre builds nesta sessão, então localizar o chunk atual via referência a partir do bundle principal antes de baixar).

- [ ] **Passo 4: Verificação ao vivo — multi-select**

Numa conta de teste (dono), em Configurações: escolher o segmento "Desenvolvedor/Tecnologia" (confirmar que aparece na lista com o ícone novo), marcar 2+ especialidades (ex: Frontend + Backend), marcar também "Outro" com um texto customizado, salvar, recarregar a página e confirmar que todas as 3 especialidades continuam marcadas e o texto customizado persistiu. Desmarcar uma especialidade e confirmar que as outras continuam marcadas (não é tudo-ou-nada).

- [ ] **Passo 5: Verificação ao vivo — IA usando múltiplas especialidades**

Com 2+ especialidades marcadas, rodar "Qualificar por IA" num lead real e conferir (via SQL em `leads.ai_notes` ou no card) que a análise faz sentido considerando mais de uma especialidade — não apenas repete a primeira marcada.

- [ ] **Passo 6: Fechar a tarefa**

Se qualquer verificação dos Passos 4-5 falhar, corrigir imediatamente antes de considerar a feature concluída. Reportar ao usuário o que foi verificado ao vivo e qualquer achado/bug real corrigido no processo.
