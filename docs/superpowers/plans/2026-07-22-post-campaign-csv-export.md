# Resumo Pós-Campanha — Fase 8: Export CSV — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permitir exportar os destinatários de uma campanha em CSV, com todos os dados já visíveis na página (status, timestamps, erro, tentativas, variante A/B, tags) — mesmo padrão de sanitização/BOM já usado em `Leads.tsx::exportCSV`.

**Architecture:** Uma função pura testável `buildRecipientsCsv(recipients, channel): string` (monta a string CSV completa, incluindo BOM) em `src/lib/exportCampaignRecipients.ts`, mais uma função impura `downloadRecipientsCsv(recipients, channel, campaignId): void` (cria o Blob e dispara o download — mesmo padrão de `Leads.tsx`, não testável por depender de DOM/Blob, consistente com o precedente já existente no projeto, que também não testa essa parte). Um botão novo no cabeçalho do bloco "Destinatários" já existente em `CampaignDetail.tsx` chama `downloadRecipientsCsv`.

**Tech Stack:** TypeScript, Vitest, Web APIs (Blob, URL.createObjectURL).

## Global Constraints

- **Mesmo padrão de sanitização anti-fórmula e BOM UTF-8** já usado em `Leads.tsx::exportCSV` (linhas 1178-1201): campos que começam com `=`, `+`, `-`, `@`, tab ou CR são prefixados com tab; BOM `'﻿'` antes do CSV; `Blob` com `type: 'text/csv;charset=utf-8;'`.
- **Nenhuma query nova** — usa os `recipients` já carregados na página (mesma variável usada pelo accordion/curva de respostas/tag performance das fases anteriores), já com `leads.tags` incluído desde a Fase 6.
- **Nome do arquivo inclui pedaço do `campaign.id`** (8 primeiros caracteres, para diferenciar exports de campanhas diferentes sem vazar o UUID completo).
- **Nunca disparar campanha real para leads reais para testar** — usar dados de teste no org `1ebf2337-4e4e-4180-839b-3da2a7218f77` via SSH/psql, removidos ao final (Task 3).

---

### Task 1: `src/lib/exportCampaignRecipients.ts` — função pura de montagem do CSV

**Files:**
- Create: `src/lib/exportCampaignRecipients.ts`
- Test: `src/lib/__tests__/exportCampaignRecipients.test.ts`

**Interfaces:**
- Produces: `ExportRecipient` (interface), `buildRecipientsCsv(recipients: ExportRecipient[], channel: CampaignChannel): string`. Consumida pela Task 2 (`downloadRecipientsCsv`, mesmo arquivo) e pela Task 3 (botão em `CampaignDetail.tsx`).

- [ ] **Step 1: Escrever os testes (falhando)**

Crie `src/lib/__tests__/exportCampaignRecipients.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { buildRecipientsCsv } from '../exportCampaignRecipients'

function baseRecipient(overrides: Partial<Parameters<typeof buildRecipientsCsv>[0][number]> = {}) {
  return {
    leads: { name: 'João Silva', email: 'joao@example.com', phone: '81999998888', tags: null },
    status: 'enviado' as const,
    sent_at: null,
    replied_at: null,
    error_kind: null,
    error_msg: null,
    retry_count: 0,
    variant_index: null,
    ...overrides,
  }
}

describe('buildRecipientsCsv', () => {
  it('inclui BOM UTF-8 no início da string', () => {
    const csv = buildRecipientsCsv([baseRecipient()], 'whatsapp')
    expect(csv.startsWith('﻿')).toBe(true)
  })

  it('inclui o cabeçalho correto', () => {
    const csv = buildRecipientsCsv([baseRecipient()], 'whatsapp')
    const firstLine = csv.replace('﻿', '').split('\n')[0]
    expect(firstLine).toBe(
      '"Nome","Contato","Status","Enviado em","Respondeu em","Erro (tipo)","Erro (mensagem)","Tentativas","Abriu","Clicou","Variante A/B","Tags"'
    )
  })

  it('usa telefone como contato para whatsapp e email para email', () => {
    const r = baseRecipient()
    const csvWhatsapp = buildRecipientsCsv([r], 'whatsapp')
    const csvEmail = buildRecipientsCsv([r], 'email')
    expect(csvWhatsapp.split('\n')[1]).toContain('81999998888')
    expect(csvEmail.split('\n')[1]).toContain('joao@example.com')
  })

  it('formata Abriu/Clicou com base no status', () => {
    const clicou = buildRecipientsCsv([baseRecipient({ status: 'clicou' })], 'email').split('\n')[1]
    const abriu = buildRecipientsCsv([baseRecipient({ status: 'abriu' })], 'email').split('\n')[1]
    const enviado = buildRecipientsCsv([baseRecipient({ status: 'enviado' })], 'email').split('\n')[1]
    expect(clicou).toContain('"Sim","Sim"') // Abriu=Sim,Clicou=Sim (clicar implica abrir)
    expect(abriu).toContain('"Sim","Não"')
    expect(enviado).toContain('"Não","Não"')
  })

  it('converte variant_index em letra (0=A, 1=B)', () => {
    const a = buildRecipientsCsv([baseRecipient({ variant_index: 0 })], 'whatsapp').split('\n')[1]
    const b = buildRecipientsCsv([baseRecipient({ variant_index: 1 })], 'whatsapp').split('\n')[1]
    const sem = buildRecipientsCsv([baseRecipient({ variant_index: null })], 'whatsapp').split('\n')[1]
    expect(a).toContain('"A"')
    expect(b).toContain('"B"')
    expect(sem.split(',').at(-2)).toBe('""')
  })

  it('junta tags com "; " e sanitiza campos que começam com caracteres de fórmula', () => {
    const r = baseRecipient({ leads: { name: '=cmd|calc', email: null, phone: '81999998888', tags: ['vip', '+novo'] } })
    const csv = buildRecipientsCsv([r], 'whatsapp')
    const line = csv.split('\n')[1]
    expect(line).toContain('"\\tvip; \\t+novo"'.replace('\\t', '\t'))
    expect(line.startsWith('"\t=cmd|calc"')).toBe(true)
  })

  it('linha vazia quando recipients está vazio (só cabeçalho)', () => {
    const csv = buildRecipientsCsv([], 'whatsapp')
    const lines = csv.replace('﻿', '').split('\n')
    expect(lines.length).toBe(1)
  })
})
```

- [ ] **Step 2: Rodar os testes e confirmar que falham**

Run: `npx vitest run src/lib/__tests__/exportCampaignRecipients.test.ts`
Expected: FAIL — `Cannot find module '../exportCampaignRecipients'`.

- [ ] **Step 3: Implementar `src/lib/exportCampaignRecipients.ts`**

```typescript
import type { RecipientStatus, RecipientErrorKind, CampaignChannel } from '@/types/database'

export interface ExportRecipient {
  leads: { name: string; email: string | null; phone: string | null; tags: string[] | null } | null
  status: RecipientStatus
  sent_at: string | null
  replied_at: string | null
  error_kind: RecipientErrorKind | null
  error_msg: string | null
  retry_count: number
  variant_index: number | null
}

const HEADERS = [
  'Nome', 'Contato', 'Status', 'Enviado em', 'Respondeu em',
  'Erro (tipo)', 'Erro (mensagem)', 'Tentativas', 'Abriu', 'Clicou',
  'Variante A/B', 'Tags',
]

const OPENED_STATUSES = new Set<RecipientStatus>(['abriu', 'clicou'])

// Previne CSV injection: campos que começam com =, +, -, @ seriam interpretados
// como fórmulas pelo Excel/Google Sheets se não forem prefixados com tab.
function sanitizeForExport(v: string): string {
  return /^[=+\-@\t\r]/.test(v) ? `\t${v}` : v
}

function formatDate(v: string | null): string {
  return v ? new Date(v).toLocaleString('pt-BR') : ''
}

function formatVariant(index: number | null): string {
  return index != null ? String.fromCharCode(65 + index) : ''
}

/**
 * Monta o CSV completo (com BOM UTF-8, pronto para download) dos
 * destinatários de uma campanha. Cada linha é sanitizada contra CSV
 * injection e escapada com aspas duplas, mesmo padrão de Leads.tsx::exportCSV.
 */
export function buildRecipientsCsv(recipients: ExportRecipient[], channel: CampaignChannel): string {
  const rows = recipients.map(r => {
    const contact = channel === 'email' ? (r.leads?.email ?? '') : (r.leads?.phone ?? '')
    const abriu = OPENED_STATUSES.has(r.status) ? 'Sim' : 'Não'
    const clicou = r.status === 'clicou' ? 'Sim' : 'Não'
    const tags = r.leads?.tags?.map(sanitizeForExport).join('; ') ?? ''
    return [
      sanitizeForExport(r.leads?.name ?? 'Lead desconhecido'),
      sanitizeForExport(contact),
      r.status,
      formatDate(r.sent_at),
      formatDate(r.replied_at),
      r.error_kind ?? '',
      sanitizeForExport(r.error_msg ?? ''),
      String(r.retry_count),
      abriu,
      clicou,
      formatVariant(r.variant_index),
      tags,
    ]
  })

  const csvLines = [HEADERS, ...rows].map(row =>
    row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')
  )
  return '﻿' + csvLines.join('\n')
}
```

- [ ] **Step 4: Rodar os testes e confirmar que passam**

Run: `npx vitest run src/lib/__tests__/exportCampaignRecipients.test.ts`
Expected: PASS — 7/7 testes.

- [ ] **Step 5: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

- [ ] **Step 6: Commit**

```bash
git add src/lib/exportCampaignRecipients.ts src/lib/__tests__/exportCampaignRecipients.test.ts
git commit -m "feat(campaign-summary): funcao pura buildRecipientsCsv (export de destinatarios)"
```

---

### Task 2: `downloadRecipientsCsv` — disparo do download

**Files:**
- Modify: `src/lib/exportCampaignRecipients.ts`

**Interfaces:**
- Consumes: `buildRecipientsCsv` (Task 1).
- Produces: `downloadRecipientsCsv(recipients, channel, campaignId): void`. Consumida pela Task 3.

- [ ] **Step 1: Adicionar a função ao final do arquivo**

```typescript

/** Dispara o download do CSV de destinatários no navegador (cria e revoga um Blob URL). */
export function downloadRecipientsCsv(
  recipients: ExportRecipient[],
  channel: CampaignChannel,
  campaignId: string,
): void {
  const csv = buildRecipientsCsv(recipients, channel)
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  const shortId = campaignId.slice(0, 8)
  const date = new Date().toISOString().slice(0, 10)
  a.download = `campanha-${shortId}-destinatarios-${date}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
```

- [ ] **Step 2: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

- [ ] **Step 3: Commit**

```bash
git add src/lib/exportCampaignRecipients.ts
git commit -m "feat(campaign-summary): downloadRecipientsCsv (dispara download no navegador)"
```

---

### Task 3: Botão "Exportar CSV" em `CampaignDetail.tsx`

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`

**Interfaces:**
- Consumes: `downloadRecipientsCsv` (Task 2).

- [ ] **Step 1: Import**

Junto ao import já existente de `import { buildTagPerformance } from '@/lib/tagPerformance'`, adicione:

```typescript
import { downloadRecipientsCsv } from '@/lib/exportCampaignRecipients'
```

- [ ] **Step 2: Botão no cabeçalho do bloco "Destinatários"**

Encontre o cabeçalho do bloco de destinatários (procure `<h3 className="text-base font-semibold">Destinatários</h3>`, dentro de um `<div className="flex items-center justify-between gap-3 flex-wrap">` que também contém a caixa de busca). O bloco atual é aproximadamente:

```typescript
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h3 className="text-base font-semibold">Destinatários</h3>

            {/* Search */}
            <div className="relative">
              <MagnifyingGlass size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
              <input
                type="text"
                placeholder="Buscar..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="pl-8 pr-3 py-1.5 text-sm border border-input rounded-xl bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 w-48"
              />
            </div>
          </div>
```

Troque por (adiciona o botão de export, envolvendo busca + botão num wrapper flex):

```typescript
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h3 className="text-base font-semibold">Destinatários</h3>

            <div className="flex items-center gap-2">
              {/* Search */}
              <div className="relative">
                <MagnifyingGlass size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                <input
                  type="text"
                  placeholder="Buscar..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  className="pl-8 pr-3 py-1.5 text-sm border border-input rounded-xl bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 w-48"
                />
              </div>

              <button
                type="button"
                onClick={() => downloadRecipientsCsv(recipients ?? [], campaign?.channel ?? 'whatsapp', id ?? '')}
                disabled={!recipients || recipients.length === 0}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-input rounded-xl bg-background hover:bg-muted transition-colors disabled:opacity-50 flex-shrink-0"
              >
                <DownloadSimple size={14} />
                Exportar CSV
              </button>
            </div>
          </div>
```

`DownloadSimple` já está importado no bloco de ícones do `@phosphor-icons/react` (usado no preview de mídia da campanha) — não precisa adicionar de novo.

**IMPORTANTE**: só essas duas inserções pontuais (import + botão). Não altere mais nada no arquivo.

- [ ] **Step 3: `npx tsc --noEmit && npm run build`**

Run: `npx tsc --noEmit && npm run build`
Expected: ambos limpos.

- [ ] **Step 4: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaign-summary): botao de exportar CSV de destinatarios"
```

---

### Task 4: Revisão + deploy + verificação funcional

**Files:**
- Nenhum arquivo novo.

- [ ] **Step 1: Dispatch de revisor react-reviewer (sonnet)**

Confirmar: (a) `buildRecipientsCsv` não tem efeito colateral (função pura); (b) `downloadRecipientsCsv` segue exatamente o mesmo padrão de `Leads.tsx::exportCSV` (BOM, sanitização, revoke do Blob URL); (c) o botão desabilita quando não há destinatários; (d) nenhuma query nova.

- [ ] **Step 2: Confirmar com o usuário antes de aplicar no frontend de produção**

Deploy real do frontend (`git push` + deploy do `dizpara-front` via API tRPC do Easypanel).

- [ ] **Step 3: Verificação funcional real via Playwright**

Usar dados de teste no org `1ebf2337-4e4e-4180-839b-3da2a7218f77`: criar uma campanha concluída com destinatários variados (enviado, falhou com erro, com tags, com variante A/B se aplicável). Clicar em "Exportar CSV", confirmar que o download foi disparado (Playwright expõe o evento de download) e, se possível, ler o conteúdo do arquivo baixado pra confirmar as colunas e a sanitização. Confirmar nenhum erro de console. Login via credenciais em `Acessos/DizPara.md` se a sessão do browser tiver expirado. Remover os dados de teste ao final.

- [ ] **Step 4: Registrar no ledger**

```
## Resumo Pós-Campanha — Fase 8 (Export CSV)
Task 1: complete (commit <hash>) - buildRecipientsCsv (funcao pura, TDD, 7 testes)
Task 2: complete (commit <hash>) - downloadRecipientsCsv (dispara download)
Task 3: complete (commit <hash>) - botao "Exportar CSV" em CampaignDetail
Task 4: complete - deploy real, verificado via Playwright
FASE 8: 4/4 tasks completas.
```

## Self-Review

**Cobertura:** a primeira metade do item 10 do plano mestre ("Exportar CSV + visão de impressão") é cobrida pelas 4 tasks desta fase; a visão de impressão fica pra Fase 9.

**Placeholders:** nenhum — os 7 testes da Task 1 e as duas funções completas das Tasks 1-2 estão escritas por extenso.

**Consistência de tipos:** `ExportRecipient` (Task 1) é estruturalmente compatível com `RecipientWithLead` (já usado em `CampaignDetail.tsx` desde as Fases 1-7) — mesmos campos (`leads.tags` incluído desde a Fase 6, `status`, `sent_at`, `replied_at`, `error_kind`, `error_msg`, `retry_count`, `variant_index`), então `recipients ?? []` satisfaz `ExportRecipient[]` por compatibilidade estrutural sem cast.
