# CNPJ Enrichment — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permitir ao usuário informar o CNPJ de um lead e enriquecer automaticamente os dados da empresa (razão social, porte, CNAE, situação) usando a API pública gratuita `publica.cnpj.ws`.

**Architecture:** Campo CNPJ no LeadFormModal (criação/edição manual). Botão "Enriquecer via CNPJ" no LeadDetailModal que chama a Edge Function `enrich-lead-cnpj`. A Edge Function consulta `https://publica.cnpj.ws/cnpj/{cnpj}`, normaliza a resposta e salva nos campos `company_*` que já existem no schema (migration 047). O schema já tem: `cnpj`, `company_name`, `company_size`, `company_cnae`, `company_state`, `company_status`.

**Tech Stack:** Deno Edge Function, `publica.cnpj.ws` API (gratuita, sem auth), React frontend.

---

## Arquivos

- **Criar:** `supabase/functions/enrich-lead-cnpj/index.ts` — Edge Function
- **Modificar:** `src/components/features/leads/LeadFormModal.tsx` — adicionar campo CNPJ
- **Modificar:** `src/components/features/leads/LeadDetailModal.tsx` — botão de enriquecimento + exibir dados
- **Criar:** `supabase/migrations/119_cnpj_enrichment_index.sql` — índice para busca por CNPJ

---

## Task 1: Migração — índice para CNPJ

**Files:** `supabase/migrations/119_cnpj_enrichment_index.sql`

- [ ] **Step 1: Criar migração de índice**

Conteúdo de `supabase/migrations/119_cnpj_enrichment_index.sql`:

```sql
-- Índice para busca/filtro por CNPJ (busca por leads da mesma empresa)
CREATE INDEX IF NOT EXISTS leads_cnpj_idx ON leads (org_id, cnpj)
WHERE cnpj IS NOT NULL;
```

- [ ] **Step 2: Aplicar migração localmente (se tiver CLI do Supabase)**

```bash
supabase db push 2>/dev/null || echo "aplicar via dashboard"
```

- [ ] **Step 3: Commit da migração**

```bash
git add supabase/migrations/119_cnpj_enrichment_index.sql
git commit -m "db: índice para busca por CNPJ em leads"
```

---

## Task 2: Edge Function enrich-lead-cnpj

**Files:** `supabase/functions/enrich-lead-cnpj/index.ts`

- [ ] **Step 1: Criar a edge function**

```bash
mkdir -p supabase/functions/enrich-lead-cnpj
```

Conteúdo de `supabase/functions/enrich-lead-cnpj/index.ts`:

```typescript
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function normalizeCnpj(cnpj: string): string {
  return cnpj.replace(/\D/g, '')
}

function formatCnpj(cnpj: string): string {
  const d = normalizeCnpj(cnpj)
  return `${d.slice(0,2)}.${d.slice(2,5)}.${d.slice(5,8)}/${d.slice(8,12)}-${d.slice(12,14)}`
}

// Mapeia porte da empresa do formato da Receita para português
function mapCompanySize(porte: string | undefined): string | null {
  if (!porte) return null
  const map: Record<string, string> = {
    'ME':    'Microempresa (ME)',
    'EPP':   'Pequeno Porte (EPP)',
    'MEDIO': 'Médio Porte',
    'DEMAIS': 'Grande Porte',
  }
  return map[porte] ?? porte
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Método não permitido' }), {
      status: 405, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization')! } } },
    )

    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
      return new Response(JSON.stringify({ error: 'Não autenticado' }), {
        status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('org_id')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return new Response(JSON.stringify({ error: 'Organização não encontrada' }), {
        status: 403, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const guard = await requireActiveSubscription(supabase, profile.org_id)
    if (guard) return guard

    const body = await req.json()
    const { lead_id, cnpj } = body as { lead_id: string; cnpj: string }

    if (!lead_id || !cnpj) {
      return new Response(JSON.stringify({ error: 'lead_id e cnpj são obrigatórios' }), {
        status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    const cnpjClean = normalizeCnpj(cnpj)
    if (cnpjClean.length !== 14) {
      return new Response(JSON.stringify({ error: 'CNPJ inválido — deve ter 14 dígitos' }), {
        status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Verificar que o lead pertence à org do usuário
    const { data: lead } = await supabase
      .from('leads')
      .select('id, org_id')
      .eq('id', lead_id)
      .eq('org_id', profile.org_id)
      .single()

    if (!lead) {
      return new Response(JSON.stringify({ error: 'Lead não encontrado' }), {
        status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }

    // Consultar API pública da Receita Federal (via publica.cnpj.ws)
    const cnpjRes = await fetch(`https://publica.cnpj.ws/cnpj/${cnpjClean}`, {
      headers: { 'User-Agent': 'DizPara/1.0 (contato@dizpara.com)' },
      signal: AbortSignal.timeout(10_000),
    })

    if (!cnpjRes.ok) {
      if (cnpjRes.status === 404) {
        return new Response(JSON.stringify({ error: 'CNPJ não encontrado na Receita Federal' }), {
          status: 404, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
      if (cnpjRes.status === 429) {
        return new Response(JSON.stringify({ error: 'Limite de consultas atingido. Aguarde alguns minutos.' }), {
          status: 429, headers: { ...CORS, 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`Erro na API de CNPJ: ${cnpjRes.status}`)
    }

    const cnpjData = await cnpjRes.json()

    // Extrair campos relevantes
    const cnaeCode = cnpjData.cnae_fiscal?.toString()
    const cnaeDesc = cnpjData.cnae_fiscal_descricao ?? null

    const updates = {
      cnpj: formatCnpj(cnpjClean),
      company_name: cnpjData.razao_social ?? cnpjData.nome_fantasia ?? null,
      company_size: mapCompanySize(cnpjData.porte),
      company_cnae: cnaeCode && cnaeDesc ? `${cnaeCode} - ${cnaeDesc}` : (cnaeCode ?? null),
      company_state: cnpjData.uf ?? null,
      company_status: cnpjData.descricao_situacao_cadastral ?? null,
    }

    const { error: updateError } = await supabase
      .from('leads')
      .update(updates)
      .eq('id', lead_id)
      .eq('org_id', profile.org_id)

    if (updateError) throw updateError

    return new Response(JSON.stringify({ success: true, data: updates }), {
      status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    console.error('[enrich-lead-cnpj]', err)
    return new Response(JSON.stringify({ error: 'Erro interno ao consultar CNPJ' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
```

- [ ] **Step 2: Commit da edge function**

```bash
git add supabase/functions/enrich-lead-cnpj/
git commit -m "feat(cnpj): edge function enrich-lead-cnpj via publica.cnpj.ws"
```

---

## Task 3: Campo CNPJ no LeadFormModal

**Files:** `src/components/features/leads/LeadFormModal.tsx`

- [ ] **Step 1: Ler o arquivo para entender a estrutura do form**

```bash
grep -n "website\|phone\|Campo\|<Input\|register" src/components/features/leads/LeadFormModal.tsx | head -30
```

- [ ] **Step 2: Adicionar campo CNPJ após o campo "website" no formulário**

Localizar a seção do campo `website` no JSX e adicionar logo após:

```tsx
{/* CNPJ */}
<div className="space-y-1.5">
  <Label htmlFor="cnpj" className="text-xs font-medium text-muted-foreground">CNPJ</Label>
  <Input
    id="cnpj"
    placeholder="00.000.000/0001-00"
    {...register('cnpj')}
    onChange={e => {
      // Formatar CNPJ enquanto digita
      const raw = e.target.value.replace(/\D/g, '').slice(0, 14)
      let formatted = raw
      if (raw.length > 2) formatted = raw.slice(0,2) + '.' + raw.slice(2)
      if (raw.length > 5) formatted = formatted.slice(0,6) + '.' + raw.slice(5)
      if (raw.length > 8) formatted = formatted.slice(0,10) + '/' + raw.slice(8)
      if (raw.length > 12) formatted = formatted.slice(0,15) + '-' + raw.slice(12)
      e.target.value = formatted
      register('cnpj').onChange(e)
    }}
  />
</div>
```

- [ ] **Step 3: Garantir que o campo `cnpj` está no schema Zod do form**

Localizar o schema Zod (geralmente `const schema = z.object({...})`) e adicionar:

```typescript
cnpj: z.string().optional().nullable(),
```

- [ ] **Step 4: Garantir que `cnpj` é incluído no objeto de submit**

No handler de submit, verificar que `cnpj` está sendo incluído no objeto enviado ao Supabase.

- [ ] **Step 5: Commit**

```bash
git add src/components/features/leads/LeadFormModal.tsx
git commit -m "feat(cnpj): campo CNPJ com máscara no formulário de lead"
```

---

## Task 4: Botão de enriquecimento e exibição no LeadDetailModal

**Files:** `src/components/features/leads/LeadDetailModal.tsx`

- [ ] **Step 1: Importar ícones e adicionar estado para loading**

Adicionar ao bloco de imports do LeadDetailModal:

```typescript
import { Buildings, IdentificationCard, CircleNotch, Sparkle } from '@phosphor-icons/react'
```

Adicionar estado:

```typescript
const [enrichingCnpj, setEnrichingCnpj] = useState(false)
```

- [ ] **Step 2: Criar a função de enriquecimento**

Adicionar a função dentro do componente:

```typescript
async function handleEnrichCnpj() {
  if (!lead.cnpj) return
  setEnrichingCnpj(true)
  try {
    const { data: { session } } = await supabase.auth.getSession()
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/enrich-lead-cnpj`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session?.access_token}`,
        apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({ lead_id: lead.id, cnpj: lead.cnpj }),
    })
    const result = await res.json()
    if (!res.ok) {
      toast.error(result.error ?? 'Erro ao consultar CNPJ')
      return
    }
    toast.success('Dados da empresa atualizados!')
    invalidateLeads(qc)
    onClose() // fechar e reabrir para refletir novos dados
  } catch {
    toast.error('Erro ao consultar CNPJ')
  } finally {
    setEnrichingCnpj(false)
  }
}
```

- [ ] **Step 3: Adicionar seção de empresa no JSX do modal**

Encontrar a seção de campos básicos do lead (onde fica website, phone, etc.) e adicionar logo abaixo uma seção de dados da empresa. Localizar com:

```bash
grep -n "website\|Seção\|Section\|<section" src/components/features/leads/LeadDetailModal.tsx | head -20
```

Adicionar seção de CNPJ/Empresa:

```tsx
{/* Seção de dados da empresa */}
{(lead.cnpj || lead.company_name) && (
  <Section title="Empresa" count={undefined}>
    <div className="space-y-2 text-sm">
      {lead.cnpj && (
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-muted-foreground">
            <IdentificationCard size={14} />
            <span className="font-mono text-xs">{lead.cnpj}</span>
          </div>
          <button
            onClick={handleEnrichCnpj}
            disabled={enrichingCnpj}
            className="flex items-center gap-1 text-xs text-brand-blue hover:text-brand-navy font-medium transition-colors disabled:opacity-50"
          >
            {enrichingCnpj ? (
              <><CircleNotch size={12} className="animate-spin" /> Consultando...</>
            ) : (
              <><Sparkle size={12} /> Enriquecer</>
            )}
          </button>
        </div>
      )}
      {lead.company_name && (
        <div className="flex items-center gap-2 text-muted-foreground">
          <Buildings size={14} />
          <span>{lead.company_name}</span>
        </div>
      )}
      {lead.company_size && (
        <div className="text-xs text-muted-foreground pl-5">{lead.company_size}</div>
      )}
      {lead.company_cnae && (
        <div className="text-xs text-muted-foreground pl-5 truncate" title={lead.company_cnae}>
          CNAE: {lead.company_cnae}
        </div>
      )}
      {lead.company_status && (
        <div className={`text-xs pl-5 font-medium ${
          lead.company_status.toLowerCase().includes('ativa')
            ? 'text-green-600 dark:text-green-400'
            : 'text-amber-600 dark:text-amber-400'
        }`}>
          {lead.company_status}
        </div>
      )}
    </div>
  </Section>
)}

{/* Botão para adicionar CNPJ se não tem */}
{!lead.cnpj && !lead.company_name && (
  <div className="px-1">
    <button
      onClick={() => {/* abrir edit modal com foco no campo CNPJ */}}
      className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1"
    >
      <IdentificationCard size={12} /> Adicionar CNPJ para enriquecer dados da empresa
    </button>
  </div>
)}
```

- [ ] **Step 4: Verificar tipos do DbLead incluem company_***

```bash
grep -n "company_name\|company_size\|company_cnae\|company_state\|company_status\|cnpj" src/types/database.ts | head -10
```

Se não estiver, adicionar ao tipo `DbLead`:

```typescript
cnpj: string | null
company_name: string | null
company_size: string | null
company_cnae: string | null
company_state: string | null
company_status: string | null
```

- [ ] **Step 5: Build e verificar sem erros**

```bash
pnpm build 2>&1 | grep -E "error TS" | head -10
```

- [ ] **Step 6: Testar fluxo completo**

```bash
pnpm dev
```

1. Criar lead manual com CNPJ `11222333000181`
2. Abrir LeadDetailModal
3. Clicar "Enriquecer"
4. Verificar que dados da empresa aparecem (razão social, porte, CNAE, situação)

- [ ] **Step 7: Commit**

```bash
git add src/components/features/leads/LeadDetailModal.tsx
git commit -m "feat(cnpj): botão de enriquecimento e exibição de dados da empresa no modal de lead"
```
