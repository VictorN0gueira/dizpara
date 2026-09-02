# Contexto de Negócio para IA de Qualificação — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar às 3 Edge Functions de qualificação por IA (`qualify-leads-manual`, `classify-lead-responses`, `trigger-processor`) contexto real sobre o segmento e o negócio de cada organização, substituindo o prompt genérico atual por um diagnóstico específico do ramo — com fallback automático pro comportamento genérico quando a organização não preencheu nada.

**Architecture:** `organizations` ganha 5 colunas novas (segmento/sub-segmento fixos ou texto livre "Outro", e uma descrição livre de até 300 caracteres), preenchidas via 2 RPCs `SECURITY DEFINER` (só o dono edita) que também espelham o segmento em `profiles.niche`. Uma taxonomia de 18 segmentos + "Outro" (cada um com sub-opções + "Outro") vive como módulo de dados puro, espelhado em TypeScript (frontend) e Deno (`_shared/`) — mesmo padrão de contrato compartilhado já usado por `AiNoteEntry`. Um helper Deno único (`buildBusinessContext`) monta o bloco de prompt "Contexto do negócio:" e é chamado pelas 3 Edge Functions logo antes da chamada à OpenAI.

**Tech Stack:** React 19 + TypeScript + Vite, Supabase self-hosted (Postgres + Deno Edge Functions), Vitest (frontend, não usado neste plano) / Deno test (backend), deploy manual via SSH (migrations/functions) e Easypanel (frontend).

**Spec:** `docs/superpowers/specs/2026-09-02-business-context-ai-design.md`

---

### Task 1: Migration — colunas + 2 RPCs (controller, não subagente)

**Por quê fica com o controller**: exige dry-run via SSH em produção antes de aplicar (sem Postgres local neste ambiente) — mesma cautela da migration 456, que só revelou um erro de coluna inexistente no dry-run. Direct `UPDATE` em `organizations` é bloqueado por RLS desde a migration 035 (`org_isolation_read` só permite `SELECT`) — toda escrita tem que passar por uma RPC `SECURITY DEFINER`, como `update_org_name` já faz para o campo `name`.

**Files:**
- Create: `supabase/migrations/457_organization_business_context.sql`

- [ ] **Passo 1: Escrever a migration**

```sql
-- Migration 457 — Contexto de negócio da organização para IA de qualificação
--
-- Ver docs/superpowers/specs/2026-09-02-business-context-ai-design.md.
--
-- Adiciona segmento/sub-segmento (com opção "outro" em texto livre) e uma
-- descrição livre do negócio em `organizations` — usados pelas 3 Edge
-- Functions de qualificação por IA (qualify-leads-manual,
-- classify-lead-responses, trigger-processor) para dar contexto real sobre
-- o ramo de atuação do cliente, em vez de um prompt genérico pra qualquer
-- segmento.
--
-- Por que em organizations e não em profiles (onde já existe profiles.niche
-- hoje): as 3 Edge Functions resolvem contexto por org_id, e o negócio
-- pertence à conta inteira, não a um usuário. profiles.niche é MANTIDO
-- (decisão do usuário) e passa a ser espelhado a cada edição pelas RPCs
-- abaixo — evita tocar em OnboardingChecklist.tsx/TeamSection.tsx agora
-- (OnboardingChecklist ganha uma chamada extra na Tarefa 9, mas continua
-- lendo/escrevendo profiles.niche como hoje).

-- ============================================================
-- 1. Novas colunas em organizations
-- ============================================================
alter table public.organizations
  add column business_segment text,
  add column business_segment_custom text,
  add column business_subsegment text,
  add column business_subsegment_custom text,
  add column business_description text;

alter table public.organizations
  add constraint business_segment_custom_length check (char_length(business_segment_custom) <= 60),
  add constraint business_subsegment_custom_length check (char_length(business_subsegment_custom) <= 60),
  add constraint business_description_length check (char_length(business_description) <= 300);

-- ============================================================
-- 2. Backfill: copia profiles.niche do dono pra organizations.business_segment
--    (sub-segmento e descrição não têm equivalente hoje — ficam NULL)
-- ============================================================
update public.organizations o
set business_segment = p.niche
from public.profiles p
where p.org_id = o.id
  and p.role = 'owner'
  and p.niche is not null;

-- ============================================================
-- 3. RPC completa — usada por Settings.tsx (formulário com os 5 campos).
--    Só o dono da organização pode chamar. Espelha o segmento em
--    profiles.niche do próprio dono (quem chama já foi confirmado owner).
-- ============================================================
create or replace function public.update_org_business_context(
  p_segment text,
  p_segment_custom text,
  p_subsegment text,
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
      business_subsegment = p_subsegment,
      business_subsegment_custom = p_subsegment_custom,
      business_description = p_description
  where id = v_org_id;

  update public.profiles
  set niche = p_segment
  where id = auth.uid();

  return jsonb_build_object('ok', true, 'org_id', v_org_id);
end;
$$;

grant execute on function public.update_org_business_context(text, text, text, text, text) to authenticated;

-- ============================================================
-- 4. RPC parcial — usada só pelo seletor do OnboardingChecklist (só
--    conhece o segmento, nunca sub-segmento/descrição). NÃO sobrescreve
--    os outros 4 campos — evita apagar dado já preenchido em Configurações
--    se o dono usar os dois seletores em momentos diferentes.
-- ============================================================
create or replace function public.update_org_business_segment(p_segment text)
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
    raise exception 'Apenas o dono da organizacao pode alterar o segmento';
  end if;

  update public.organizations
  set business_segment = p_segment
  where id = v_org_id;

  update public.profiles
  set niche = p_segment
  where id = auth.uid();

  return jsonb_build_object('ok', true, 'org_id', v_org_id);
end;
$$;

grant execute on function public.update_org_business_segment(text) to authenticated;
```

- [ ] **Passo 2: Dry-run via SSH (BEGIN/ROLLBACK)**

Usar o helper `ssh_exec.py` já existente no scratchpad da sessão (modo `--put` pra subir o arquivo, depois `exec_command` com `psql` envolvendo o conteúdo em `BEGIN; ... ROLLBACK;`). Confirmar:
- As 5 colunas são criadas sem erro (não colidem com nomes existentes).
- O backfill roda sem erro de coluna/tipo (`profiles.role`, `profiles.org_id`, `profiles.niche`, `organizations.id` já são usados por RPCs existentes como `update_org_name` e `my_org_id()`, mas confirmar mesmo assim, já que a migration 456 só achou seu bug de coluna inexistente nesta etapa).
- As 2 funções compilam (sem erro de sintaxe PL/pgSQL).

Se o dry-run falhar, corrigir o SQL e repetir — só passar pro Passo 3 com `ROLLBACK` limpo.

- [ ] **Passo 3: Aplicar de verdade em produção**

Mesmo processo, sem o `ROLLBACK` (ou com `COMMIT`). Confirmar via um `SELECT column_name FROM information_schema.columns WHERE table_name = 'organizations' AND column_name LIKE 'business_%'` que as 5 colunas existem, e via `SELECT count(*) FROM organizations WHERE business_segment IS NOT NULL` que o backfill rodou (deve bater com o número de orgs cujo dono tinha `profiles.niche` preenchido antes da migration).

- [ ] **Passo 4: Commit**

```bash
git add supabase/migrations/457_organization_business_context.sql
git commit -m "feat(ai): adiciona contexto de negocio da organizacao (segmento/sub-segmento/descricao)"
```

---

### Task 2: Taxonomia de segmentos + mapa de ícones (frontend + espelho Deno)

**Files:**
- Create: `src/shared/data/businessSegments.ts`
- Create: `src/shared/data/businessSegmentIcons.ts`
- Create: `supabase/functions/_shared/business-segments.ts`

- [ ] **Passo 1: Criar o módulo de dados no frontend**

`src/shared/data/businessSegments.ts`:

```ts
// Taxonomia de segmento/sub-segmento de negócio, usada pelo seletor em
// Settings.tsx e OnboardingChecklist.tsx, e para montar o contexto de
// negócio enviado às 3 Edge Functions de qualificação por IA. Espelhado
// (mesmo conteúdo) em supabase/functions/_shared/business-segments.ts —
// runtimes diferentes (browser vs Deno) não compartilham import direto,
// mesmo padrão já usado por AiNoteEntry (database.ts <-> ai-notes.ts).
// Ver docs/superpowers/specs/2026-09-02-business-context-ai-design.md.
export interface BusinessSegmentOption {
  key: string
  label: string
  subOptions: { key: string; label: string }[]
}

export const BUSINESS_SEGMENTS: BusinessSegmentOption[] = [
  { key: 'contador', label: 'Contador', subOptions: [
    { key: 'pessoa_fisica', label: 'Pessoa Física' },
    { key: 'pessoa_juridica', label: 'Pessoa Jurídica' },
    { key: 'fiscal_tributario', label: 'Fiscal/Tributário' },
    { key: 'folha_rh', label: 'Folha de Pagamento/RH' },
    { key: 'consultoria_financeira', label: 'Consultoria Financeira' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'advogado', label: 'Advogado', subOptions: [
    { key: 'trabalhista', label: 'Trabalhista' },
    { key: 'civel', label: 'Cível' },
    { key: 'tributario', label: 'Tributário' },
    { key: 'empresarial', label: 'Empresarial' },
    { key: 'familia', label: 'Família' },
    { key: 'criminal', label: 'Criminal' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'dentista', label: 'Dentista/Clínica Odontológica', subOptions: [
    { key: 'ortodontia', label: 'Ortodontia' },
    { key: 'implantodontia', label: 'Implantodontia' },
    { key: 'estetica_dental', label: 'Estética Dental' },
    { key: 'odontopediatria', label: 'Odontopediatria' },
    { key: 'clinica_geral', label: 'Clínica Geral' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'consultor', label: 'Consultor de Negócios', subOptions: [
    { key: 'gestao_estrategia', label: 'Gestão/Estratégia' },
    { key: 'marketing', label: 'Marketing' },
    { key: 'rh', label: 'RH' },
    { key: 'vendas', label: 'Vendas' },
    { key: 'financeiro', label: 'Financeiro' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'medico', label: 'Médico/Clínica', subOptions: [
    { key: 'clinica_geral', label: 'Clínica Geral' },
    { key: 'especialidades', label: 'Especialidades' },
    { key: 'pediatria', label: 'Pediatria' },
    { key: 'ginecologia', label: 'Ginecologia' },
    { key: 'ortopedia', label: 'Ortopedia' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'psicologo', label: 'Psicólogo/Terapeuta', subOptions: [
    { key: 'individual', label: 'Individual' },
    { key: 'casal_familia', label: 'Casal/Família' },
    { key: 'infantil', label: 'Infantil' },
    { key: 'coaching', label: 'Coaching' },
    { key: 'psiquiatria', label: 'Psiquiatria' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'imobiliaria', label: 'Imobiliária/Corretor', subOptions: [
    { key: 'residencial', label: 'Residencial' },
    { key: 'comercial', label: 'Comercial' },
    { key: 'locacao', label: 'Locação' },
    { key: 'lancamentos', label: 'Lançamentos' },
    { key: 'terrenos_rural', label: 'Terrenos/Rural' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'agencia', label: 'Agência de Marketing', subOptions: [
    { key: 'trafego_pago', label: 'Tráfego Pago' },
    { key: 'redes_sociais', label: 'Redes Sociais' },
    { key: 'branding_design', label: 'Branding/Design' },
    { key: 'seo', label: 'SEO' },
    { key: 'producao_conteudo', label: 'Produção de Conteúdo' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'escola', label: 'Escola/Curso', subOptions: [
    { key: 'idiomas', label: 'Idiomas' },
    { key: 'reforco_escolar', label: 'Reforço Escolar' },
    { key: 'tecnico_profissionalizante', label: 'Técnico/Profissionalizante' },
    { key: 'superior_pos', label: 'Superior/Pós' },
    { key: 'infantil', label: 'Infantil' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'nutricionista', label: 'Nutricionista', subOptions: [
    { key: 'emagrecimento', label: 'Emagrecimento' },
    { key: 'esportiva', label: 'Esportiva' },
    { key: 'clinica', label: 'Clínica' },
    { key: 'infantil', label: 'Infantil' },
    { key: 'estetica', label: 'Estética' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'arquiteto', label: 'Arquiteto/Design de Interiores', subOptions: [
    { key: 'residencial', label: 'Residencial' },
    { key: 'comercial', label: 'Comercial' },
    { key: 'paisagismo', label: 'Paisagismo' },
    { key: 'design_interiores', label: 'Design de Interiores' },
    { key: 'reforma', label: 'Reforma' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'personal', label: 'Personal/Academia', subOptions: [
    { key: 'musculacao', label: 'Musculação' },
    { key: 'funcional', label: 'Funcional' },
    { key: 'emagrecimento', label: 'Emagrecimento' },
    { key: 'reabilitacao', label: 'Reabilitação' },
    { key: 'aulas_coletivas', label: 'Aulas Coletivas' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'estetica', label: 'Estética/Beleza', subOptions: [
    { key: 'salao_beleza', label: 'Salão de Beleza' },
    { key: 'clinica_estetica', label: 'Clínica de Estética' },
    { key: 'spa_bem_estar', label: 'Spa/Bem-estar' },
    { key: 'barbearia', label: 'Barbearia' },
    { key: 'nail_design', label: 'Nail Design' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'petshop', label: 'Pet Shop/Veterinária', subOptions: [
    { key: 'clinica_veterinaria', label: 'Clínica Veterinária' },
    { key: 'banho_tosa', label: 'Banho e Tosa' },
    { key: 'adestramento', label: 'Adestramento' },
    { key: 'hotel_creche_pet', label: 'Hotel/Creche Pet' },
    { key: 'loja_produtos', label: 'Loja de Produtos' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'construcao', label: 'Construção/Reforma', subOptions: [
    { key: 'construcao_civil', label: 'Construção Civil' },
    { key: 'reforma_residencial', label: 'Reforma Residencial' },
    { key: 'eletrica_hidraulica', label: 'Elétrica/Hidráulica' },
    { key: 'pintura', label: 'Pintura' },
    { key: 'marcenaria', label: 'Marcenaria' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'seguros', label: 'Corretora de Seguros', subOptions: [
    { key: 'seguro_auto', label: 'Seguro Auto' },
    { key: 'seguro_saude_vida', label: 'Seguro Saúde/Vida' },
    { key: 'seguro_empresarial', label: 'Seguro Empresarial' },
    { key: 'seguro_residencial', label: 'Seguro Residencial' },
    { key: 'consorcio', label: 'Consórcio' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'ecommerce', label: 'Loja/E-commerce', subOptions: [
    { key: 'moda_vestuario', label: 'Moda/Vestuário' },
    { key: 'eletronicos', label: 'Eletrônicos' },
    { key: 'casa_decoracao', label: 'Casa/Decoração' },
    { key: 'alimentos', label: 'Alimentos' },
    { key: 'variedades', label: 'Variedades' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'eventos', label: 'Buffet/Eventos', subOptions: [
    { key: 'casamentos', label: 'Casamentos' },
    { key: 'aniversario_infantil', label: 'Aniversários/Infantil' },
    { key: 'corporativo', label: 'Corporativo' },
    { key: 'formaturas', label: 'Formaturas' },
    { key: 'decoracao', label: 'Decoração' },
    { key: 'outro', label: 'Outro' },
  ] },
  { key: 'outro', label: 'Outro', subOptions: [] },
]
```

- [ ] **Passo 2: Criar o mapa de ícones (só frontend — Deno nunca renderiza ícone)**

`src/shared/data/businessSegmentIcons.ts`:

```ts
import type { Icon } from '@phosphor-icons/react'
import {
  Calculator, Scales, Stethoscope, Briefcase, Heart, Brain, House, Megaphone,
  GraduationCap, ForkKnife, Ruler, Barbell, Sparkle, PawPrint, HardHat,
  ShieldCheck, ShoppingBag, Confetti, PencilSimple,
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
  outro: PencilSimple,
}

export const DEFAULT_SEGMENT_ICON: Icon = Briefcase
```

- [ ] **Passo 3: Criar o espelho Deno (conteúdo idêntico ao Passo 1, header diferente)**

`supabase/functions/_shared/business-segments.ts` — copiar exatamente o array `BUSINESS_SEGMENTS` e a interface `BusinessSegmentOption` do Passo 1, trocando só o comentário de cabeçalho para:

```ts
// Espelho de src/shared/data/businessSegments.ts — DEVE ficar em sincronia
// (mesmo padrão de espelho já usado por AiNoteEntry em _shared/ai-notes.ts).
// Runtimes diferentes (Deno vs browser) não compartilham import direto.
// Ver docs/superpowers/specs/2026-09-02-business-context-ai-design.md.
export interface BusinessSegmentOption {
  key: string
  label: string
  subOptions: { key: string; label: string }[]
}

export const BUSINESS_SEGMENTS: BusinessSegmentOption[] = [
  // ... mesmo array do Passo 1, os 19 segmentos completos
]
```

(Copiar o array completo do Passo 1 sem omitir nenhum segmento.)

- [ ] **Passo 4: Verificar build/type-check local**

```bash
pnpm build
```
Esperado: sem erros novos (os dois arquivos novos são só dados/tipos, sem lógica que possa quebrar).

- [ ] **Passo 5: Commit**

```bash
git add src/shared/data/businessSegments.ts src/shared/data/businessSegmentIcons.ts supabase/functions/_shared/business-segments.ts
git commit -m "feat(ai): adiciona taxonomia de segmentos de negocio (18 + Outro)"
```

---

### Task 3: Helper `buildBusinessContext` (Deno) + testes

**Files:**
- Create: `supabase/functions/_shared/business-context.ts`
- Create: `supabase/functions/_shared/business-context.test.ts`

- [ ] **Passo 1: Escrever o helper**

`supabase/functions/_shared/business-context.ts`:

```ts
// Monta o bloco "Contexto do negócio:" injetado no prompt das 3 Edge
// Functions de qualificação por IA (qualify-leads-manual,
// classify-lead-responses, trigger-processor). Retorna string vazia quando
// a organização não preencheu nada — é essa ausência que produz o
// fallback genérico (nenhum texto artificial tipo "negócio genérico").
// Ver docs/superpowers/specs/2026-09-02-business-context-ai-design.md.
import { BUSINESS_SEGMENTS } from './business-segments.ts'

export interface OrgBusinessContext {
  business_segment: string | null
  business_segment_custom: string | null
  business_subsegment: string | null
  business_subsegment_custom: string | null
  business_description: string | null
}

export function resolveSegmentLabel(segment: string | null, custom: string | null): string | null {
  if (!segment) return null
  if (segment === 'outro') return custom?.trim() || null
  return BUSINESS_SEGMENTS.find(s => s.key === segment)?.label ?? null
}

export function resolveSubsegmentLabel(
  segment: string | null,
  subsegment: string | null,
  custom: string | null,
): string | null {
  if (!segment || !subsegment) return null
  if (subsegment === 'outro') return custom?.trim() || null
  const segmentDef = BUSINESS_SEGMENTS.find(s => s.key === segment)
  return segmentDef?.subOptions.find(s => s.key === subsegment)?.label ?? null
}

export function buildBusinessContext(org: OrgBusinessContext): string {
  const segmentLabel = resolveSegmentLabel(org.business_segment, org.business_segment_custom)
  const subsegmentLabel = resolveSubsegmentLabel(org.business_segment, org.business_subsegment, org.business_subsegment_custom)
  const description = org.business_description?.trim() || null

  if (!segmentLabel && !description) return ''

  const lines: string[] = []
  if (segmentLabel) lines.push(`Segmento: ${segmentLabel}${subsegmentLabel ? ` > ${subsegmentLabel}` : ''}`)
  if (description) lines.push(`Descrição: ${description}`)

  return `Contexto do negócio:\n${lines.join('\n')}\n\n`
}
```

- [ ] **Passo 2: Escrever os testes**

`supabase/functions/_shared/business-context.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { buildBusinessContext, resolveSegmentLabel, resolveSubsegmentLabel } from './business-context.ts'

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

Deno.test('resolveSubsegmentLabel - sub-opcao fixa', () => {
  assertEquals(resolveSubsegmentLabel('advogado', 'trabalhista', null), 'Trabalhista')
})

Deno.test('resolveSubsegmentLabel - sub-opcao outro usa texto customizado', () => {
  assertEquals(resolveSubsegmentLabel('advogado', 'outro', 'Direito Digital'), 'Direito Digital')
})

Deno.test('resolveSubsegmentLabel - sem sub-segmento vira null', () => {
  assertEquals(resolveSubsegmentLabel('advogado', null, null), null)
})

Deno.test('buildBusinessContext - segmento fixo com sub-opcao', () => {
  const result = buildBusinessContext({
    business_segment: 'advogado', business_segment_custom: null,
    business_subsegment: 'trabalhista', business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(result, 'Contexto do negócio:\nSegmento: Advogado > Trabalhista\n\n')
})

Deno.test('buildBusinessContext - segmento outro', () => {
  const result = buildBusinessContext({
    business_segment: 'outro', business_segment_custom: 'Fabricante de móveis planejados',
    business_subsegment: null, business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(result, 'Contexto do negócio:\nSegmento: Fabricante de móveis planejados\n\n')
})

Deno.test('buildBusinessContext - so descricao, sem segmento', () => {
  const result = buildBusinessContext({
    business_segment: null, business_segment_custom: null,
    business_subsegment: null, business_subsegment_custom: null,
    business_description: 'Escritório de advocacia trabalhista, atendimento remoto.',
  })
  assertEquals(result, 'Contexto do negócio:\nDescrição: Escritório de advocacia trabalhista, atendimento remoto.\n\n')
})

Deno.test('buildBusinessContext - tudo vazio retorna string vazia', () => {
  const result = buildBusinessContext({
    business_segment: null, business_segment_custom: null,
    business_subsegment: null, business_subsegment_custom: null,
    business_description: null,
  })
  assertEquals(result, '')
})

Deno.test('buildBusinessContext - segmento e descricao juntos', () => {
  const result = buildBusinessContext({
    business_segment: 'dentista', business_segment_custom: null,
    business_subsegment: null, business_subsegment_custom: null,
    business_description: 'Clínica com foco em ortodontia infantil.',
  })
  assertEquals(result, 'Contexto do negócio:\nSegmento: Dentista/Clínica Odontológica\n\nDescrição: Clínica com foco em ortodontia infantil.\n\n')
})
```

- [ ] **Passo 3: Rodar os testes**

```bash
cd supabase/functions && deno test --no-check _shared/business-context.test.ts
```
Esperado: 11 testes passando.

- [ ] **Passo 4: Commit**

```bash
git add supabase/functions/_shared/business-context.ts supabase/functions/_shared/business-context.test.ts
git commit -m "feat(ai): adiciona buildBusinessContext para prompt das 3 funcoes de qualificacao"
```

---

### Task 4: Tipo `DbOrganization` no frontend

**Files:**
- Modify: `src/shared/types/database.ts:24-47`

- [ ] **Passo 1: Adicionar os 5 campos novos**

Em `src/shared/types/database.ts`, dentro de `export interface DbOrganization { ... }` (linha 24), adicionar antes do fechamento `}` (linha 47):

```ts
  // Contexto de negócio para IA de qualificação (migration 457) — ver
  // docs/superpowers/specs/2026-09-02-business-context-ai-design.md.
  business_segment: string | null
  business_segment_custom: string | null
  business_subsegment: string | null
  business_subsegment_custom: string | null
  business_description: string | null
```

- [ ] **Passo 2: Build**

```bash
pnpm build
```
Esperado: sem erros novos.

- [ ] **Passo 3: Commit**

```bash
git add src/shared/types/database.ts
git commit -m "feat(ai): adiciona campos de contexto de negocio em DbOrganization"
```

---

### Task 5: Integração em `qualify-leads-manual`

**Files:**
- Modify: `supabase/functions/qualify-leads-manual/index.ts`

- [ ] **Passo 1: Import**

No topo do arquivo, junto dos outros imports de `_shared`:

```ts
import { buildBusinessContext } from '../_shared/business-context.ts'
```

- [ ] **Passo 2: Buscar o contexto de negócio da org (uma vez por request, não por lead)**

Logo depois do bloco que resolve `profile.org_id` (após a checagem `if (!profile?.org_id) { ... }`, antes de `const guard = await requireActiveSubscription(...)`), adicionar:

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

- [ ] **Passo 3: Passar `businessContext` pra `classifyProfile`**

Mudar a assinatura de `classifyProfile`:

```ts
async function classifyProfile(lead: LeadRow, history: string, businessContext: string): Promise<{
```

E injetar no início do prompt (logo após a primeira linha, antes de "Dados do lead:"):

```ts
  const prompt = `Você avalia o PERFIL de um lead comercial capturado (Google Maps/CSV/manual), não uma conversa de vendas em andamento.

${businessContext}Dados do lead:
- Nome: ${lead.name}
```

(o resto do template continua idêntico — só a linha `Dados do lead:` ganha o prefixo `${businessContext}` antes dela, na mesma linha da string template).

- [ ] **Passo 4: Atualizar o call site**

Trocar `const result = await classifyProfile(leadRow, history)` por:

```ts
      const result = await classifyProfile(leadRow, history, businessContext)
```

- [ ] **Passo 5: Verificar tipos**

```bash
cd supabase/functions && deno check qualify-leads-manual/index.ts
```
Esperado: mesma contagem de erros de antes da mudança (rodar `git stash` + `deno check` + `git stash pop` se precisar comparar — este arquivo não tinha erros pré-existentes conhecidos, então o esperado aqui é zero erros novos).

- [ ] **Passo 6: Commit**

```bash
git add supabase/functions/qualify-leads-manual/index.ts
git commit -m "feat(ai): injeta contexto de negocio no prompt de qualify-leads-manual"
```

---

### Task 6: Integração em `classify-lead-responses`

**Files:**
- Modify: `supabase/functions/classify-lead-responses/index.ts`

- [ ] **Passo 1: Import**

```ts
import { buildBusinessContext } from '../_shared/business-context.ts'
```

- [ ] **Passo 2: Buscar o contexto de negócio da org**

Logo depois do bloco que resolve `profile.org_id` (após `if (!profile?.org_id) { ... }`, antes de `const guard = await requireActiveSubscription(...)`):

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

- [ ] **Passo 3: Passar `businessContext` pra `classifyIntent`**

Mudar a assinatura:

```ts
async function classifyIntent(history: string, businessContext: string): Promise<{
```

Injetar no prompt, antes de "Histórico da conversa (mais antiga primeiro):":

```ts
  const prompt = `Você lê uma conversa de WhatsApp entre uma empresa e um lead comercial, e classifica a
INTENÇÃO da resposta mais recente do lead (a última linha marcada "Lead:").

${businessContext}Histórico da conversa (mais antiga primeiro):
${history}
```

- [ ] **Passo 4: Atualizar o call site**

Trocar `const result = await classifyIntent(history)` por:

```ts
      const result = await classifyIntent(history, businessContext)
```

- [ ] **Passo 5: Verificar tipos**

```bash
cd supabase/functions && deno check classify-lead-responses/index.ts
```
Esperado: sem erros novos.

- [ ] **Passo 6: Commit**

```bash
git add supabase/functions/classify-lead-responses/index.ts
git commit -m "feat(ai): injeta contexto de negocio no prompt de classify-lead-responses"
```

---

### Task 7: Integração em `trigger-processor` (`ai_qualify_lead`)

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts`

- [ ] **Passo 1: Import**

Junto dos outros imports de `_shared` no topo do arquivo:

```ts
import { buildBusinessContext } from '../_shared/business-context.ts'
```

- [ ] **Passo 2: Buscar o contexto de negócio da org**

Dentro de `actionAiQualifyLead`, logo depois da checagem `if (!OPENAI_API_KEY) { ... }` (antes do bloco que monta `messages`/`history`):

```ts
  const { data: orgRow } = await supabase
    .from('organizations')
    .select('business_segment, business_segment_custom, business_subsegment, business_subsegment_custom, business_description')
    .eq('id', lead.org_id)
    .maybeSingle()
  const businessContext = buildBusinessContext(orgRow ?? {
    business_segment: null, business_segment_custom: null,
    business_subsegment: null, business_subsegment_custom: null, business_description: null,
  })
```

- [ ] **Passo 3: Injetar no prompt, antes de `<CONVERSA>`**

Trocar:

```ts
LEMBRE-SE DO PRINCÍPIO: quando em dúvida → "neutro". Sempre.

<CONVERSA>
${history}
</CONVERSA>
```

por:

```ts
LEMBRE-SE DO PRINCÍPIO: quando em dúvida → "neutro". Sempre.

${businessContext}<CONVERSA>
${history}
</CONVERSA>
```

- [ ] **Passo 4: Verificar tipos**

```bash
cd supabase/functions && deno check trigger-processor/index.ts 2>&1 | grep -c "error:"
```
Este arquivo já tem 14 erros de tipo pré-existentes (genéricos `SupabaseClient<any,...>`, não relacionados a esta mudança — confirmado em sessão anterior). Esperado: contagem continua 14 (nenhum erro novo introduzido). Se o número mudar, investigar antes de prosseguir.

- [ ] **Passo 5: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "feat(ai): injeta contexto de negocio no prompt de trigger-processor"
```

---

### Task 8: UI de Configurações — segmento, sub-segmento e descrição do negócio

**Files:**
- Modify: `src/features/settings/Settings.tsx`

- [ ] **Passo 1: Atualizar imports**

Trocar o bloco de import do `@phosphor-icons/react` (linhas 6-38) removendo `Calculator, Scales, Stethoscope, Briefcase, Heart, Brain, House, Megaphone, GraduationCap, ForkKnife, Ruler, Barbell` (não são mais usados diretamente — vêm do mapa de ícones agora) e mantendo o resto:

```ts
import {
  CircleNotch,
  User,
  Buildings,
  SignOut,
  Envelope,
  IdentificationCard,
  Warning,
  Plus,
  Trash,
  TextT,
  Hash,
  CalendarBlank,
  ToggleLeft,
  ListBullets,
  Tag,
  Camera,
  Database,
  Check,
  DownloadSimple,
} from '@phosphor-icons/react'
```

Adicionar, junto dos outros imports de `@/shared`:

```ts
import { BUSINESS_SEGMENTS } from '@/shared/data/businessSegments'
import { BUSINESS_SEGMENT_ICONS, DEFAULT_SEGMENT_ICON } from '@/shared/data/businessSegmentIcons'
```

- [ ] **Passo 2: Remover `NICHES`/`NicheKey` (linhas 99-114)**

Deletar o array `const NICHES = [...] as const` e a linha `type NicheKey = typeof NICHES[number]['key']`.

- [ ] **Passo 3: Trocar o state de nicho (linhas 659-660)**

Remover:
```ts
  const [nicheSaving, setNicheSaving] = useState(false)
  const [currentNiche, setCurrentNiche] = useState<NicheKey | null>(null)
```

Adicionar no lugar:
```ts
  const [businessSegment, setBusinessSegment] = useState<string | null>(null)
  const [businessSegmentCustom, setBusinessSegmentCustom] = useState('')
  const [businessSubsegment, setBusinessSubsegment] = useState<string | null>(null)
  const [businessSubsegmentCustom, setBusinessSubsegmentCustom] = useState('')
  const [businessDescription, setBusinessDescription] = useState('')
  const [businessContextSaving, setBusinessContextSaving] = useState(false)
```

- [ ] **Passo 4: Trocar o useEffect de carregamento (linhas 678-693)**

Remover o bloco:
```ts
  // Carrega nicho salvo do perfil
  useEffect(() => {
    if (!user) return
    // profiles.niche existe no banco mas não foi regenerado no Database
    // (src/types/database.ts) — as any é o escape hatch até a próxima
    // regeneração de tipos; a resposta já é tipada manualmente no .then abaixo.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(supabase as any)
      .from('profiles')
      .select('niche')
      .eq('id', user.id)
      .single()
      .then(({ data }: { data: { niche: string | null } | null }) => {
        if (data?.niche) setCurrentNiche(data.niche as NicheKey)
      })
  }, [user?.id])
```

Adicionar no lugar:
```ts
  // Carrega segmento/sub-segmento/descrição salvos da organização — já vêm
  // inclusos em `org` via get_my_org_context() (to_jsonb(o) inclui toda
  // coluna nova sem precisar de query própria, diferente do antigo
  // profiles.niche que exigia select manual por não estar no Database
  // gerado — ver migration 457).
  useEffect(() => {
    if (!org) return
    setBusinessSegment(org.business_segment ?? null)
    setBusinessSegmentCustom(org.business_segment_custom ?? '')
    setBusinessSubsegment(org.business_subsegment ?? null)
    setBusinessSubsegmentCustom(org.business_subsegment_custom ?? '')
    setBusinessDescription(org.business_description ?? '')
  }, [org?.id, org?.business_segment, org?.business_segment_custom, org?.business_subsegment, org?.business_subsegment_custom, org?.business_description])
```

- [ ] **Passo 5: Trocar `saveNiche` (linhas 783-802) por `saveBusinessContext` + handlers de seleção**

Remover:
```ts
  async function saveNiche(niche: NicheKey) {
    if (!user || nicheSaving) return
    setNicheSaving(true)
    try {
      // Mesmo motivo do useEffect acima: profiles.niche não está no Database gerado.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error } = await (supabase as any)
        .from('profiles')
        .update({ niche })
        .eq('id', user.id)
      if (error) throw error
      setCurrentNiche(niche)
      qc.invalidateQueries({ queryKey: ['onboarding-profile', user.id] })
      toast.success('Segmento atualizado!')
    } catch (err) {
      toast.error('Erro ao salvar: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setNicheSaving(false)
    }
  }
```

Adicionar no lugar:
```ts
  function handleSelectSegment(key: string) {
    setBusinessSegment(key)
    setBusinessSubsegment(null)
    setBusinessSubsegmentCustom('')
    if (key !== 'outro') setBusinessSegmentCustom('')
  }

  function handleSelectSubsegment(key: string) {
    setBusinessSubsegment(key)
    if (key !== 'outro') setBusinessSubsegmentCustom('')
  }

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

- [ ] **Passo 6: Trocar o JSX do `SettingRow` "Segmento de atuação" (linhas 947-983)**

Remover o bloco inteiro de `<SettingRow label="Segmento de atuação" ...>` até seu `</SettingRow>` de fechamento (linhas 947-983).

Adicionar no lugar:
```tsx
          <SettingRow
            label="Segmento de atuação e descrição do negócio"
            description={
              currentRole === 'owner'
                ? 'Usado pela IA de qualificação de leads pra dar um diagnóstico específico do seu ramo — sem isso, a IA analisa de forma genérica.'
                : 'Definido pelo dono da conta.'
            }
          >
            <div className="space-y-4 max-w-xl">
              <div className="space-y-2">
                <Label className="text-xs">Segmento</Label>
                <div className="flex flex-wrap gap-2">
                  {BUSINESS_SEGMENTS.map(({ key, label }) => {
                    const active = businessSegment === key
                    const SegmentIcon = BUSINESS_SEGMENT_ICONS[key] ?? DEFAULT_SEGMENT_ICON
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={currentRole !== 'owner'}
                        onClick={() => currentRole === 'owner' && handleSelectSegment(key)}
                        className={[
                          'flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border transition-colors disabled:opacity-50',
                          active
                            ? 'bg-brand-blue text-white border-brand-blue'
                            : currentRole === 'owner'
                              ? 'bg-background border-border hover:border-brand-blue hover:text-brand-blue'
                              : 'bg-background border-border cursor-default',
                        ].join(' ')}
                      >
                        <SegmentIcon size={12} />
                        {label}
                      </button>
                    )
                  })}
                </div>
                {businessSegment === 'outro' && (
                  <div className="space-y-1">
                    <Input
                      value={businessSegmentCustom}
                      onChange={(e) => setBusinessSegmentCustom(e.target.value.slice(0, 60))}
                      maxLength={60}
                      placeholder="Descreva seu segmento"
                      disabled={currentRole !== 'owner'}
                    />
                    <p className="text-[11px] text-muted-foreground text-right">{businessSegmentCustom.length}/60</p>
                  </div>
                )}
                {!businessSegment && (
                  <p className="text-xs text-muted-foreground">Nenhum segmento selecionado.</p>
                )}
              </div>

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

              <div className="space-y-1.5">
                <Label className="text-xs">Sobre o seu negócio (opcional)</Label>
                <textarea
                  value={businessDescription}
                  onChange={(e) => setBusinessDescription(e.target.value.slice(0, 300))}
                  maxLength={300}
                  rows={3}
                  disabled={currentRole !== 'owner'}
                  placeholder="O que você faz, o que oferece, quais serviços, seu diferencial..."
                  className="flex w-full rounded-lg border border-input bg-background px-3 py-2 text-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 resize-none"
                />
                <p className="text-[11px] text-muted-foreground text-right">{businessDescription.length}/300</p>
              </div>

              {currentRole === 'owner' && (
                <Button type="button" size="sm" onClick={saveBusinessContext} disabled={businessContextSaving}>
                  {businessContextSaving ? <CircleNotch size={13} className="animate-spin" /> : <Check size={13} />}
                  Salvar segmento e descrição
                </Button>
              )}
            </div>
          </SettingRow>
```

- [ ] **Passo 7: Verificar build e lint**

```bash
pnpm build
pnpm lint
```
Esperado: sem erros novos (o `disabled:opacity-50` da textarea usa a mesma paleta de tokens já usada pelo `Input` compartilhado — ver `src/shared/ui/input.tsx`).

- [ ] **Passo 8: Commit**

```bash
git add src/features/settings/Settings.tsx
git commit -m "feat(ai): tela de segmento/sub-segmento/descricao do negocio em Configuracoes"
```

---

### Task 9: `OnboardingChecklist.tsx` — sincronizar com o segmento da organização

**Files:**
- Modify: `src/features/dashboard/components/OnboardingChecklist.tsx`

**Contexto**: este arquivo tem seu próprio seletor de nicho independente (mostrado pra qualquer membro sem `profiles.niche` definido, não só o dono), com uma cópia duplicada da lista antiga de 12 segmentos. Passa a usar a taxonomia compartilhada e, além de gravar `profiles.niche` (como já faz), tenta espelhar em `organizations.business_segment` via a RPC parcial da Tarefa 1 — que falha silenciosamente pra quem não é dono, preservando a escolha cosmética pessoal sem arriscar sobrescrever o segmento da organização.

- [ ] **Passo 1: Atualizar imports**

Trocar:
```ts
import { CheckCircle, Circle, Calculator, Scales, Stethoscope, Briefcase, Heart, Brain, House, Megaphone, GraduationCap, ForkKnife, Ruler, Barbell } from '@phosphor-icons/react'
```
por:
```ts
import { CheckCircle, Circle } from '@phosphor-icons/react'
```

Adicionar, junto dos outros imports de `@/`:
```ts
import { BUSINESS_SEGMENTS } from '@/shared/data/businessSegments'
import { BUSINESS_SEGMENT_ICONS, DEFAULT_SEGMENT_ICON } from '@/shared/data/businessSegmentIcons'
```

- [ ] **Passo 2: Remover `NICHES`/`NicheKey` locais (linhas 8-23)**

Deletar:
```ts
const NICHES = [
  { key: 'contador',    label: 'Contador',         Icon: Calculator   },
  { key: 'advogado',    label: 'Advogado',          Icon: Scales       },
  { key: 'dentista',    label: 'Dentista',          Icon: Stethoscope  },
  { key: 'consultor',   label: 'Consultor',         Icon: Briefcase    },
  { key: 'medico',      label: 'Médico / Clínica',  Icon: Heart        },
  { key: 'psicologo',   label: 'Psicólogo',         Icon: Brain        },
  { key: 'imobiliaria', label: 'Imobiliária',       Icon: House        },
  { key: 'agencia',     label: 'Agência',           Icon: Megaphone    },
  { key: 'escola',         label: 'Escola / Curso',      Icon: GraduationCap },
  { key: 'nutricionista',  label: 'Nutricionista',       Icon: ForkKnife     },
  { key: 'arquiteto',      label: 'Arquiteto',           Icon: Ruler         },
  { key: 'personal',       label: 'Personal / Academia', Icon: Barbell       },
] as const

type NicheKey = typeof NICHES[number]['key']

interface ProfileData {
  onboarding_completed_at: string | null
  niche: NicheKey | null
}
```

Adicionar no lugar:
```ts
interface ProfileData {
  onboarding_completed_at: string | null
  niche: string | null
}
```

- [ ] **Passo 3: Atualizar `selectNiche` (mirroring pra organizations)**

Trocar:
```ts
  async function selectNiche(niche: NicheKey) {
    if (!user) return
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase as any)
      .from('profiles')
      .update({ niche })
      .eq('id', user.id)
    qc.invalidateQueries({ queryKey: ['onboarding-profile', user.id] })
  }
```
por:
```ts
  async function selectNiche(niche: string) {
    if (!user) return
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase as any)
      .from('profiles')
      .update({ niche })
      .eq('id', user.id)
    // Best-effort: update_org_business_segment é dono-only e falha
    // silenciosamente pra membro comum — preserva a escolha cosmética
    // pessoal dele sem sobrescrever o segmento da organização (usado pela
    // IA). Não toca sub-segmento/descrição — evita apagar dado já
    // preenchido em Configurações (migration 457).
    await supabase.rpc('update_org_business_segment', { p_segment: niche })
    qc.invalidateQueries({ queryKey: ['onboarding-profile', user.id] })
  }
```

- [ ] **Passo 4: Atualizar o render (linhas ~135-189)**

Trocar `const selectedNiche = NICHES.find(n => n.key === niche)` por:
```ts
  const selectedNiche = BUSINESS_SEGMENTS.find(n => n.key === niche)
  const SelectedNicheIcon = selectedNiche ? (BUSINESS_SEGMENT_ICONS[selectedNiche.key] ?? DEFAULT_SEGMENT_ICON) : null
```

Trocar o `.map` dos pills:
```tsx
            {NICHES.map(({ key, label, Icon }) => (
              <button
                key={key}
                onClick={() => selectNiche(key)}
                className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border bg-background
                           hover:border-brand-blue hover:text-brand-blue transition-colors"
              >
                <Icon size={13} />
                {label}
              </button>
            ))}
```
por:
```tsx
            {BUSINESS_SEGMENTS.filter(({ key }) => key !== 'outro').map(({ key, label }) => {
              const SegmentIcon = BUSINESS_SEGMENT_ICONS[key] ?? DEFAULT_SEGMENT_ICON
              return (
                <button
                  key={key}
                  onClick={() => selectNiche(key)}
                  className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full border bg-background
                             hover:border-brand-blue hover:text-brand-blue transition-colors"
                >
                  <SegmentIcon size={13} />
                  {label}
                </button>
              )
            })}
```

(o "Outro" é excluído aqui de propósito — este seletor não tem campo de texto pra capturar o valor customizado; quem precisar de "Outro" usa a tela de Configurações, que tem o campo completo.)

Trocar:
```tsx
      {niche && selectedNiche && (
        <div className="mb-4 flex items-center justify-between gap-2 py-2 px-3 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900">
          <div className="flex items-center gap-1.5 text-xs text-blue-700 dark:text-blue-300">
            <selectedNiche.Icon size={13} />
            <span>Perfil: <strong>{selectedNiche.label}</strong></span>
          </div>
```
por:
```tsx
      {niche && selectedNiche && SelectedNicheIcon && (
        <div className="mb-4 flex items-center justify-between gap-2 py-2 px-3 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900">
          <div className="flex items-center gap-1.5 text-xs text-blue-700 dark:text-blue-300">
            <SelectedNicheIcon size={13} />
            <span>Perfil: <strong>{selectedNiche.label}</strong></span>
          </div>
```

- [ ] **Passo 5: Verificar build e lint**

```bash
pnpm build
pnpm lint
```
Esperado: sem erros novos.

- [ ] **Passo 6: Commit**

```bash
git add src/features/dashboard/components/OnboardingChecklist.tsx
git commit -m "feat(ai): OnboardingChecklist espelha segmento em organizations"
```

---

### Task 10: Verificação local + deploy completo + verificação ao vivo (controller, não subagente)

**Por quê fica com o controller**: envolve SSH/produção real (3 Edge Functions + frontend) — o usuário pediu explicitamente pra disparar todos os deploys automaticamente ao final, sem pausar pra confirmação, seguindo o mesmo padrão já usado na feature anterior (AI Notes Redesign) desta sessão.

- [ ] **Passo 1: Verificação local completa**

```bash
pnpm build
pnpm lint
pnpm test
cd supabase/functions && deno test --no-check _shared/
```
Esperado: build limpo, lint sem warnings novos, suite de testes vitest passando, testes Deno de `_shared/` (incluindo os novos de `business-context.test.ts` e os já existentes de `ai-notes.test.ts`) passando.

- [ ] **Passo 2: Deploy das 3 Edge Functions + `_shared/` via SSH**

Usar `ssh_exec.py` (modo `--put` pra arquivos grandes como `trigger-processor/index.ts`, que já passou de 114KB nesta sessão — usar upload pra caminho relativo seguido de `mv` via `exec_command`, documentado no runbook). Arquivos a subir: `_shared/business-segments.ts`, `_shared/business-context.ts`, `qualify-leads-manual/index.ts`, `classify-lead-responses/index.ts`, `trigger-processor/index.ts`. Reiniciar/recarregar o container de functions conforme o runbook de deploy self-hosted (`docs/runbooks/`).

- [ ] **Passo 3: Deploy do frontend via Easypanel**

```bash
git push
```
Depois, disparar o webhook de deploy do serviço `dizpara-front` documentado em `Acessos/Easypanel.md` (URL específica do serviço, não o token geral do painel — já causou confusão em sessão anterior). Aguardar o build e comparar o hash do bundle servido (`curl https://dizpara.com | grep index-*.js`) contra o build local, confirmando que o deploy realmente foi ao ar (não só "parece ter ido").

- [ ] **Passo 4: Verificação ao vivo — Settings.tsx**

Via Playwright (`webapp-testing` skill), numa conta de teste real (dono): abrir Configurações, escolher um segmento (ex: Advogado), escolher uma especialidade (ex: Trabalhista), preencher a descrição do negócio, salvar, recarregar a página e confirmar que os 3 valores persistiram. Testar também o fluxo "Outro" em segmento e em sub-segmento (digitar texto customizado, salvar, recarregar, confirmar persistência).

- [ ] **Passo 5: Verificação ao vivo — IA**

Na mesma conta de teste, com o segmento/descrição já preenchidos: rodar "Qualificar por IA" (`qualify-leads-manual`) num lead real e confirmar, no `AiNoteCard` resultante, que os pontos fortes/atenção/recomendação fazem sentido com o segmento escolhido (ex: menção a termos do ramo jurídico se o segmento for Advogado > Trabalhista). Repetir para uma resposta de WhatsApp simulada, se houver ambiente de teste disponível para `classify-lead-responses`/`trigger-processor`; caso não haja mensagem de teste disponível no momento, documentar como verificação pendente sem bloquear o fechamento da tarefa.

- [ ] **Passo 6: Verificação do fallback genérico**

Numa organização SEM segmento/descrição preenchidos (ou temporariamente limpando os campos numa conta de teste), rodar "Qualificar por IA" de novo e confirmar que o comportamento continua idêntico ao pré-mudança (prompt sem o bloco "Contexto do negócio:", qualificação genérica).

- [ ] **Passo 7: Verificação do OnboardingChecklist**

Numa conta de teste sem `profiles.niche` definido (ou criando uma organização nova), confirmar que o seletor "Qual é o seu segmento de atuação?" aparece com os 18 segmentos (sem "Outro"), que clicar um deles atualiza `profiles.niche` E `organizations.business_segment` (conferir via SSH/SQL direto), e que um membro não-dono clicando ali só atualiza seu `profiles.niche` pessoal sem alterar `organizations.business_segment`.

- [ ] **Passo 8: Fechar a tarefa**

Se qualquer verificação dos Passos 4-7 falhar, corrigir imediatamente antes de considerar a feature concluída — nenhuma correção fica pra depois. Reportar ao usuário: o que foi verificado ao vivo, qualquer achado/bug real corrigido no processo, e qualquer item explicitamente adiado (com o motivo).
