import { useState, useRef, useEffect, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { createPortal } from 'react-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  Users,
  MagnifyingGlass,
  Export,
  UploadSimple,
  Trash,
  Phone,
  EnvelopeSimple,
  Globe,
  MapPin,
  Star,
  CheckSquare,
  Square,
  X,
  Plus,
  PencilSimple,
  Tag,
  CaretDown,
  CircleNotch,
  Warning,
  CheckCircle,
  GoogleLogo,
  FileText,
  DownloadSimple,
  Info,
  UserPlus,
  Buildings,
  Check,
} from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { fetchAllOrgTags } from '@/lib/tags'
import { invalidateLeads, invalidateSmartLists } from '@/lib/invalidate'
import { useAutoEnrichLeadEmails } from '@/hooks/useAutoEnrichLeadEmails'
import { useOrg } from '@/contexts/OrgContext'
import { useAuth } from '@/contexts/AuthContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { useAlertDialog } from '@/components/ui/alert-dialog'
import { LeadSearchModal } from '@/components/features/leads/LeadSearchModal'
import { LeadFormModal } from '@/components/features/leads/LeadFormModal'
import { LeadScoreBadge } from '@/components/features/leads/LeadScoreBadge'
import { LeadDetailModal } from '@/components/features/leads/LeadDetailModal'
import { ScheduledSearchesSection } from '@/components/features/leads/ScheduledSearchesSection'
import { TagPicker } from '@/components/ui/tag-picker'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { useTeamMembers } from '@/hooks/useTeamMembers'
import { MemberAvatar } from '@/components/ui/MemberAvatar'
import type { DbLead, DbOrgMember, LeadStatus } from '@/types/database'

// ── CSV column aliases (case-insensitive) ──────────────────────────────────
const COL_MAP: Record<string, keyof CsvRow> = {
  nome: 'name', name: 'name',
  email: 'email', 'e-mail': 'email',
  telefone: 'phone', phone: 'phone', tel: 'phone', fone: 'phone',
  categoria: 'category', category: 'category',
  endereço: 'address', endereco: 'address', address: 'address',
  cidade: 'city', city: 'city',
  estado: 'state', state: 'state', uf: 'state',
  website: 'website', site: 'website', url: 'website',
  avaliação: 'rating', avaliacao: 'rating', rating: 'rating',
  status: 'status',
  tags: 'tags',
}

interface CsvRow {
  name: string; email: string; phone: string; category: string
  address: string; city: string; state: string; website: string
  rating: string; status: string; tags: string
}

const MAX_CSV_ROWS = 5_000

// Detecta automaticamente o delimitador da primeira linha do CSV.
// Conta ocorrências de ',', ';' e '\t' fora de aspas e usa o mais frequente.
function detectDelimiter(firstLine: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 }
  let inQ = false
  for (const c of firstLine) {
    if (c === '"') { inQ = !inQ; continue }
    if (!inQ && c in counts) counts[c]++
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]
  return best[1] > 0 ? best[0] : ','
}

function parseCSV(text: string): { rows: CsvRow[]; delimiter: string } {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  if (lines.length < 2) return { rows: [], delimiter: ',' }
  // Limite de linhas para evitar DoS e esgotar cota do plano acidentalmente
  if (lines.length - 1 > MAX_CSV_ROWS) {
    throw new Error(`O arquivo tem mais de ${MAX_CSV_ROWS.toLocaleString('pt-BR')} linhas. Divida em arquivos menores.`)
  }

  const delimiter = detectDelimiter(lines[0])

  function splitLine(line: string): string[] {
    const result: string[] = []
    let cur = ''; let inQ = false
    for (let i = 0; i < line.length; i++) {
      const c = line[i]
      if (c === '"') { if (inQ && line[i + 1] === '"') { cur += '"'; i++ } else inQ = !inQ }
      else if (c === delimiter && !inQ) { result.push(cur.trim()); cur = '' }
      else cur += c
    }
    result.push(cur.trim())
    return result
  }

  const headers = splitLine(lines[0]).map(h => h.toLowerCase().replace(/[^a-záéíóúâêîôûãõç\-_]/g, '').trim())
  const colKeys = headers.map(h => COL_MAP[h] ?? null)

  // Sanitiza células contra CSV injection (fórmulas Excel/Sheets)
  const sanitizeCell = (v: string) =>
    /^[=+\-@\t\r]/.test(v) ? `'${v}` : v

  const rows = lines.slice(1).filter(l => l.trim()).map(line => {
    const cells = splitLine(line).map(sanitizeCell)
    const row: CsvRow = { name: '', email: '', phone: '', category: '', address: '', city: '', state: '', website: '', rating: '', status: '', tags: '' }
    colKeys.forEach((key, i) => { if (key && cells[i] !== undefined) row[key] = cells[i] })
    return row
  }).filter(r => r.name.trim())
  return { rows, delimiter }
}

// ── CSV Import Modal ────────────────────────────────────────────────────────
const CSV_TEMPLATE_ROWS = [
  ['nome', 'email', 'telefone', 'categoria', 'endereço', 'cidade', 'estado', 'website', 'avaliação', 'status', 'tags'],
  ['João Silva', 'joao@email.com', '11999999999', 'Restaurante', 'Rua das Flores 123', 'São Paulo', 'SP', 'www.site.com.br', '4.5', 'novo', 'cliente;vip'],
  ['Maria Santos', 'maria@email.com', '21988888888', 'Loja', 'Av. Principal 456', 'Rio de Janeiro', 'RJ', '', '5', 'em_contato', ''],
]

function downloadCsvTemplate() {
  const csv = '﻿' + CSV_TEMPLATE_ROWS.map(r =>
    r.map(cell => (cell.includes(',') || cell.includes('"') ? `"${cell.replace(/"/g, '""')}"` : cell)).join(',')
  ).join('\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }))
  a.download = 'modelo-leads-dizpara.csv'
  a.click()
  URL.revokeObjectURL(a.href)
}

function CsvImportModal({ onClose, onSuccess }: { onClose: () => void; onSuccess: () => void }) {
  const { org } = useOrg()
  const [rows, setRows] = useState<CsvRow[]>([])
  const [fileName, setFileName] = useState('')
  const [detectedDelimiter, setDetectedDelimiter] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [done, setDone] = useState<{ inserted: number; skipped: number } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  function handleFile(file: File) {
    const MAX_CSV_SIZE = 10 * 1024 * 1024 // 10 MB
    if (file.size > MAX_CSV_SIZE) {
      toast.error(`Arquivo muito grande (${(file.size / 1024 / 1024).toFixed(1)} MB). Máximo: 10 MB.`)
      return
    }
    setFileName(file.name)
    const reader = new FileReader()
    reader.onload = e => {
      const buffer = e.target?.result as ArrayBuffer
      try {
        // Tenta UTF-8 primeiro; se houver caractere de substituição (U+FFFD),
        // re-decodifica com Windows-1252 (padrão do Excel no Brasil).
        let text = new TextDecoder('utf-8').decode(buffer)
        if (text.includes('�')) {
          text = new TextDecoder('windows-1252').decode(buffer)
        }
        const { rows: parsed, delimiter } = parseCSV(text)
        setRows(parsed)
        setDetectedDelimiter(delimiter)
        setDone(null)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Erro ao processar o arquivo CSV.')
        setRows([])
        setDetectedDelimiter(null)
      }
    }
    reader.readAsArrayBuffer(file)
  }

  async function doImport() {
    if (!org || rows.length === 0) return
    setImporting(true)
    let inserted = 0; let skipped = 0

    const BATCH = 50
    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH).map(r => ({
        org_id: org.id,
        name: r.name.trim(),
        email: r.email.trim() || null,
        phone: r.phone.trim() || null,
        category: r.category.trim() || null,
        address: r.address.trim() || null,
        city: r.city.trim() || null,
        state: r.state.trim().toUpperCase().slice(0, 2) || null,
        website: r.website.trim() || null,
        rating: r.rating && !isNaN(Number(r.rating)) ? Number(r.rating) : null,
        status: (['novo', 'em_contato', 'qualificado', 'descartado'].includes(r.status) ? r.status : 'novo') as LeadStatus,
        tags: r.tags ? r.tags.split(';').map(t => t.trim()).filter(Boolean) : [],
        source: 'csv' as const,
        // source_id com email ou telefone normalizado como chave de dedup.
        // Sem identificador único, source_id=null faz upsert nunca colidir e cria duplicatas.
        source_id: (() => {
          const e = r.email.trim().toLowerCase()
          const p = r.phone.replace(/\D/g, '')
          // Usar email apenas se válido (evita emails inválidos como source_id)
          if (e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return e
          return p || null
        })(),
        custom_fields: {},
      }))

      const { data, error } = await supabase
        .from('leads')
        .upsert(batch, { onConflict: 'org_id,source,source_id', ignoreDuplicates: true })
        .select('id')

      if (error) {
        // Fallback: insert individualmente para registrar o que passou/falhou
        for (const row of batch) {
          const { error: e2 } = await supabase.from('leads').insert(row)
          if (e2) skipped++; else inserted++
        }
      } else {
        inserted += (data?.length ?? batch.length)
        skipped += batch.length - (data?.length ?? batch.length)
      }
    }

    setImporting(false)
    setDone({ inserted, skipped })
    onSuccess()
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg bg-card rounded-2xl shadow-2xl overflow-hidden animate-scale-in">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b">
          <div>
            <h3 className="font-bold text-base">Importar leads via CSV</h3>
            <p className="text-xs text-muted-foreground mt-0.5">Colunas reconhecidas automaticamente</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-muted transition-colors">
            <X size={16} />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {done ? (
            <div className="text-center py-6 space-y-3">
              <CheckCircle size={40} weight="fill" className="mx-auto text-green-500" />
              <div>
                <p className="font-bold text-lg">{done.inserted} leads importados</p>
                {done.skipped > 0 && <p className="text-sm text-muted-foreground">{done.skipped} ignorados (erro ou duplicata)</p>}
              </div>
              <Button onClick={onClose}>Fechar</Button>
            </div>
          ) : (
            <>
              {/* Drop zone */}
              <div
                className="border-2 border-dashed rounded-xl p-8 text-center cursor-pointer hover:border-brand-blue/50 hover:bg-brand-blue/5 transition-colors"
                onClick={() => fileRef.current?.click()}
                onDragOver={e => e.preventDefault()}
                onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) handleFile(f) }}
              >
                <UploadSimple size={28} className="mx-auto text-muted-foreground mb-2" />
                {fileName ? (
                  <p className="text-sm font-medium">{fileName}</p>
                ) : (
                  <>
                    <p className="text-sm font-medium">Clique ou arraste o arquivo CSV</p>
                    <p className="text-xs text-muted-foreground mt-1">Exportado do DizPara ou de qualquer outra fonte</p>
                  </>
                )}
                <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) handleFile(f) }} />
              </div>

              {/* Column guide */}
              <div className="bg-muted/50 rounded-xl p-3 text-xs text-muted-foreground space-y-1">
                <div className="flex items-center justify-between mb-1.5">
                  <p className="font-semibold text-foreground">Colunas aceitas (em qualquer ordem):</p>
                  <button
                    type="button"
                    onClick={downloadCsvTemplate}
                    className="flex items-center gap-1 text-brand-blue hover:text-brand-navy font-semibold transition-colors shrink-0"
                  >
                    <DownloadSimple size={13} weight="bold" />
                    Baixar modelo
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {['nome / name', 'email', 'telefone / phone', 'categoria', 'endereço', 'cidade', 'estado (SP)', 'website', 'avaliação (0-5)', 'status', 'tags (;)'].map(c => (
                    <span key={c} className="font-mono bg-background rounded px-1.5 py-0.5">{c}</span>
                  ))}
                </div>
              </div>

              {/* Preview */}
              {rows.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm flex-wrap">
                    <CheckCircle size={14} className="text-green-500 flex-shrink-0" />
                    <span><strong>{rows.length}</strong> leads encontrados no arquivo</span>
                    {detectedDelimiter && (
                      <span className="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded font-mono">
                        separador: {detectedDelimiter === ',' ? 'vírgula' : detectedDelimiter === ';' ? 'ponto-e-vírgula' : 'tab'}
                      </span>
                    )}
                  </div>
                  <div className="max-h-36 overflow-y-auto rounded-xl border text-xs">
                    <table className="w-full">
                      <thead className="sticky top-0 bg-muted/80">
                        <tr>{['Nome', 'Email', 'Telefone', 'Cidade'].map(h => <th key={h} className="text-left px-3 py-2 font-semibold">{h}</th>)}</tr>
                      </thead>
                      <tbody>
                        {rows.slice(0, 10).map((r) => (
                          <tr key={`${r.name}-${r.email || r.phone || ''}`} className="border-t">
                            <td className="px-3 py-1.5 truncate max-w-[100px]">{r.name}</td>
                            <td className="px-3 py-1.5 truncate max-w-[120px] text-muted-foreground">{r.email || '—'}</td>
                            <td className="px-3 py-1.5 text-muted-foreground">{r.phone || '—'}</td>
                            <td className="px-3 py-1.5 text-muted-foreground">{r.city || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {rows.length > 10 && <p className="text-center py-2 text-muted-foreground">+ {rows.length - 10} mais...</p>}
                  </div>
                </div>
              )}

              {rows.length === 0 && fileName && (
                <div className="flex items-center gap-2 text-sm text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
                  <Warning size={14} weight="fill" />
                  Nenhum lead encontrado. Verifique se o arquivo tem a coluna "nome" ou "name".
                </div>
              )}
            </>
          )}
        </div>

        {!done && (
          <div className="px-6 pb-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Cancelar</Button>
            <Button onClick={doImport} disabled={rows.length === 0 || importing}>
              {importing ? <><CircleNotch size={14} className="animate-spin" /> Importando...</> : <>Importar {rows.length > 0 ? rows.length : ''} leads</>}
            </Button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

// ── Google Sheets Import Modal ────────────────────────────────────────────────
function GoogleSheetsImportModal({ onClose, onSuccess }: { onClose: () => void; onSuccess: () => void }) {
  const { org } = useOrg()
  const [url, setUrl] = useState('')
  const [rows, setRows] = useState<CsvRow[]>([])
  const [fetching, setFetching] = useState(false)
  const [importing, setImporting] = useState(false)
  const [done, setDone] = useState<{ inserted: number; skipped: number } | null>(null)
  const [fetchErr, setFetchErr] = useState<string | null>(null)

  async function fetchSheet() {
    if (!url.trim()) return
    if (!url.includes('docs.google.com/spreadsheets')) {
      setFetchErr('Cole um link do Google Sheets (docs.google.com/spreadsheets/…)')
      return
    }
    setFetching(true)
    setFetchErr(null)
    setRows([])
    try {
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/fetch-sheet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}` },
        body: JSON.stringify({ url: url.trim() }),
      })
      const data = await res.json()
      if (!res.ok) { setFetchErr(data.error ?? 'Erro ao buscar planilha'); return }
      const { rows: parsed } = parseCSV(data.csv as string)
      if (parsed.length === 0) { setFetchErr('Nenhum lead encontrado. A planilha precisa ter uma coluna "nome" ou "name".'); return }
      setRows(parsed)
    } catch {
      setFetchErr('Erro de rede ao buscar planilha.')
    } finally {
      setFetching(false)
    }
  }

  async function doImport() {
    if (!org || rows.length === 0) return
    setImporting(true)
    let inserted = 0; let skipped = 0
    const BATCH = 50
    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH).map(r => ({
        org_id: org.id,
        name: r.name.trim(),
        email: r.email.trim() || null,
        phone: r.phone.trim() || null,
        category: r.category.trim() || null,
        address: r.address.trim() || null,
        city: r.city.trim() || null,
        state: r.state.trim().toUpperCase().slice(0, 2) || null,
        website: r.website.trim() || null,
        rating: r.rating && !isNaN(Number(r.rating)) ? Number(r.rating) : null,
        status: (['novo', 'em_contato', 'qualificado', 'descartado'].includes(r.status) ? r.status : 'novo') as LeadStatus,
        tags: r.tags ? r.tags.split(';').map(t => t.trim()).filter(Boolean) : [],
        source: 'csv' as const,
        source_id: (() => {
          const e = r.email.trim().toLowerCase()
          const p = r.phone.replace(/\D/g, '')
          // Usar email apenas se válido (evita emails inválidos como source_id)
          if (e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return e
          return p || null
        })(),
        custom_fields: {},
      }))
      const { data, error } = await supabase.from('leads').upsert(batch, { onConflict: 'org_id,source,source_id', ignoreDuplicates: true }).select('id')
      if (error) {
        for (const row of batch) {
          const { error: e2 } = await supabase.from('leads').insert(row)
          if (e2) skipped++; else inserted++
        }
      } else {
        inserted += (data?.length ?? batch.length)
        skipped += batch.length - (data?.length ?? batch.length)
      }
    }
    setImporting(false)
    setDone({ inserted, skipped })
    onSuccess()
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg bg-card rounded-2xl shadow-2xl overflow-hidden animate-scale-in">
        <div className="flex items-center justify-between px-6 py-4 border-b">
          <div>
            <h3 className="font-bold text-base flex items-center gap-2">
              <GoogleLogo size={16} weight="fill" className="text-[#EA4335]" /> Importar do Google Sheets
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">A planilha deve estar compartilhada publicamente ("Qualquer pessoa com o link")</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-muted transition-colors"><X size={16} /></button>
        </div>

        <div className="p-6 space-y-4">
          {done ? (
            <div className="text-center py-6 space-y-3">
              <CheckCircle size={40} weight="fill" className="mx-auto text-green-500" />
              <div>
                <p className="font-bold text-lg">{done.inserted} leads importados</p>
                {done.skipped > 0 && <p className="text-sm text-muted-foreground">{done.skipped} ignorados (erro ou duplicata)</p>}
              </div>
              <Button onClick={onClose}>Fechar</Button>
            </div>
          ) : (
            <>
              <div className="flex gap-2">
                <input
                  value={url}
                  onChange={e => { setUrl(e.target.value); setFetchErr(null) }}
                  onKeyDown={e => { if (e.key === 'Enter') fetchSheet() }}
                  placeholder="https://docs.google.com/spreadsheets/d/..."
                  className="flex-1 border border-input rounded-xl px-3 py-2 text-sm bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 font-mono text-xs"
                />
                <Button onClick={fetchSheet} disabled={fetching || !url.trim()} variant="outline">
                  {fetching ? <CircleNotch size={14} className="animate-spin" /> : 'Buscar'}
                </Button>
              </div>

              {fetchErr && (
                <div className="flex items-center gap-2 text-sm text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl px-3 py-2.5">
                  <Warning size={14} weight="fill" /> {fetchErr}
                </div>
              )}

              <div className="bg-muted/50 rounded-xl p-3 text-xs text-muted-foreground">
                <p className="font-semibold text-foreground mb-1">Como compartilhar a planilha:</p>
                <p>No Google Sheets: <strong>Arquivo → Compartilhar → Qualquer pessoa com o link → Leitor</strong></p>
              </div>

              {rows.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm">
                    <CheckCircle size={14} className="text-green-500 flex-shrink-0" />
                    <span><strong>{rows.length}</strong> leads encontrados</span>
                  </div>
                  <div className="max-h-36 overflow-y-auto rounded-xl border text-xs">
                    <table className="w-full">
                      <thead className="sticky top-0 bg-muted/80">
                        <tr>{['Nome', 'Email', 'Telefone', 'Cidade'].map(h => <th key={h} className="text-left px-3 py-2 font-semibold">{h}</th>)}</tr>
                      </thead>
                      <tbody>
                        {rows.slice(0, 10).map((r) => (
                          <tr key={`${r.name}-${r.email || r.phone || ''}`} className="border-t">
                            <td className="px-3 py-1.5 truncate max-w-[100px]">{r.name}</td>
                            <td className="px-3 py-1.5 truncate max-w-[120px] text-muted-foreground">{r.email || '—'}</td>
                            <td className="px-3 py-1.5 text-muted-foreground">{r.phone || '—'}</td>
                            <td className="px-3 py-1.5 text-muted-foreground">{r.city || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {rows.length > 10 && <p className="text-center py-2 text-muted-foreground">+ {rows.length - 10} mais...</p>}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {!done && rows.length > 0 && (
          <div className="px-6 pb-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Cancelar</Button>
            <Button onClick={doImport} disabled={importing}>
              {importing ? <><CircleNotch size={14} className="animate-spin" /> Importando...</> : <>Importar {rows.length} leads</>}
            </Button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

const PAGE_SIZE = 20

// ── Cursor Pagination helpers ──────────────────────────────────────────────
interface LeadCursor {
  createdAt: string
  id: string
}

function encodeCursor(c: LeadCursor): string {
  return btoa(JSON.stringify(c))
}

function decodeCursor(s: string): LeadCursor | null {
  try { return JSON.parse(atob(s)) } catch { return null }
}

const statusConfig: Record<LeadStatus, { label: string; variant: 'default' | 'cyan' | 'success' | 'destructive' | 'secondary'; dot: string; bg: string; text: string }> = {
  novo: { label: 'Novo', variant: 'cyan', dot: 'bg-brand-cyan', bg: 'bg-brand-cyan/10', text: 'text-brand-cyan' },
  em_contato: { label: 'Em contato', variant: 'default', dot: 'bg-brand-blue', bg: 'bg-brand-blue/10', text: 'text-brand-blue' },
  qualificado: { label: 'Qualificado', variant: 'success', dot: 'bg-green-500', bg: 'bg-green-100 dark:bg-green-950/40', text: 'text-green-700 dark:text-green-400' },
  descartado: { label: 'Descartado', variant: 'destructive', dot: 'bg-red-500', bg: 'bg-red-100 dark:bg-red-950/40', text: 'text-red-700 dark:text-red-400' },
}

const SCORE_OPTIONS = [
  { value: 0,  label: 'Score: todos' },
  { value: 50, label: 'Score ≥ 50' },
  { value: 71, label: '🔥 Só quentes (≥71)' },
  { value: 85, label: '🔥 Score ≥ 85' },
]

const SORT_OPTIONS = [
  { value: 'recent',    label: 'Mais recentes' },
  { value: 'score',     label: 'Maior score' },
  { value: 'favorites', label: 'Favoritos primeiro' },
]

function ScoreFilterDropdown({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [open, setOpen] = useState(false)
  const label = SCORE_OPTIONS.find(o => o.value === value)?.label ?? 'Score: todos'
  return (
    <div className="relative">
      <button
        onClick={() => setOpen(v => !v)}
        className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border font-medium transition-all ${
          value > 0
            ? 'bg-brand-navy/10 text-brand-navy dark:text-white border-brand-navy/30'
            : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40'
        }`}
      >
        <span className="truncate max-w-[110px]">{label}</span>
        <CaretDown size={10} className="flex-shrink-0" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute top-full left-0 mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-[160px]">
            {SCORE_OPTIONS.map(opt => (
              <button
                key={opt.value}
                onClick={() => { onChange(opt.value); setOpen(false) }}
                className={`w-full text-left px-3 py-2 text-xs transition-colors ${
                  value === opt.value
                    ? 'bg-brand-navy text-white font-semibold'
                    : 'text-foreground hover:bg-muted/60'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function SortDropdown({ value, onChange }: { value: string; onChange: (v: 'recent' | 'score' | 'favorites') => void }) {
  const [open, setOpen] = useState(false)
  const label = SORT_OPTIONS.find(o => o.value === value)?.label ?? 'Mais recentes'
  return (
    <div className="relative">
      <button
        onClick={() => setOpen(v => !v)}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-border font-medium text-muted-foreground hover:text-foreground hover:border-muted-foreground/40 transition-all"
      >
        <span className="truncate max-w-[120px]">{label}</span>
        <CaretDown size={10} className="flex-shrink-0" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute top-full right-0 mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-[170px]">
            {SORT_OPTIONS.map(opt => (
              <button
                key={opt.value}
                onClick={() => { onChange(opt.value as 'recent' | 'score' | 'favorites'); setOpen(false) }}
                className={`w-full text-left px-3 py-2 text-xs transition-colors ${
                  value === opt.value
                    ? 'bg-brand-navy text-white font-semibold'
                    : 'text-foreground hover:bg-muted/60'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

export default function LeadsPage() {
  const { org, leadsUsed, leadsLimit, leadsPercent, refetch: refetchOrg, isAdmin, hasPermission } = useOrg()
  const { user } = useAuth()
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()

  // URL como source of truth pro filtro de favoritos. Sem state local —
  // assim a navegacao do Sidebar (/leads <-> /leads?fav=true) atualiza
  // imediatamente sem precisar remontar o componente.
  //
  // Bug anterior: useState(initialFavFilter) so leu URL na 1a montagem.
  // useEffect sincronizando state -> URL acabava APAGANDO o ?fav=true
  // recem-adicionado pelo Sidebar (porque o state local ainda era false).
  const [urlParams, setUrlParams] = useSearchParams()
  const favoriteFilter = urlParams.get('fav') === 'true'
  const setFavoriteFilter = (next: boolean) => {
    const np = new URLSearchParams(urlParams)
    if (next) np.set('fav', 'true')
    else np.delete('fav')
    setUrlParams(np, { replace: true })
  }

  const [searchInput, setSearchInput] = useState('')  // valor exibido no input (imediato)
  const [search, setSearch] = useState('')            // valor no queryKey (debounced 350ms)
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rtInvalidateRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [statusFilter, setStatusFilter] = useState<LeadStatus | 'all'>('all')
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [showTagDropdown, setShowTagDropdown] = useState(false)
  const [formFilter, setFormFilter] = useState<string | null>(null)
  const [showFormDropdown, setShowFormDropdown] = useState(false)
  const [categoryFilter, setCategoryFilter] = useState<string[]>([])
  const [showCategoryDropdown, setShowCategoryDropdown] = useState(false)
  const [stateFilter, setStateFilter] = useState<string | null>(null)
  const [showStateDropdown, setShowStateDropdown] = useState(false)
  const [minScore, setMinScore] = useState(0)               // 0 = sem filtro
  // sortBy default segue o filtro: vindo de Favoritos -> ordena favoritos primeiro
  const [sortBy, setSortBy] = useState<'recent' | 'score' | 'favorites'>(
    favoriteFilter ? 'favorites' : 'recent'
  )
  const [cursor, setCursor] = useState<string | null>(null)
  const [prevCursors, setPrevCursors] = useState<Array<string | null>>([])
  const [pageIndex, setPageIndex] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [showLegalBanner, setShowLegalBanner] = useState(
    () => localStorage.getItem('leads-legal-banner-closed') !== 'true'
  )
  const [showSearch, setShowSearch] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [showGSheetsImport, setShowGSheetsImport] = useState(false)
  const [editingLead, setEditingLead] = useState<DbLead | null>(null)
  const [viewingLead, setViewingLead] = useState<DbLead | null>(null)
  const [bulkTagAction, setBulkTagAction] = useState<'add' | 'remove' | null>(null)
  const [bulkTags, setBulkTags] = useState<string[]>([])
  const [exporting, setExporting] = useState(false)
  // Filtro "Meus leads" — só relevante para admins (members já só veem os deles via RLS)
  const [myLeadsFilter, setMyLeadsFilter] = useState(false)

  // Quando o user navega entre /leads e /leads?fav=true (mesma rota — sem
  // remount), reseta paginacao + selecao pra evitar pagina vazia.
  const prevFavFilter = useRef(favoriteFilter)
  useEffect(() => {
    if (prevFavFilter.current !== favoriteFilter) {
      setCursor(null)
      setPrevCursors([])
      setPageIndex(0)
      setSelected(new Set())
      prevFavFilter.current = favoriteFilter
    }
  }, [favoriteFilter])

  // Abre o lead diretamente quando a URL contém ?id=<leadId>
  // (usado pelo link "Leads Quentes" do dashboard)
  const deepLinkId = urlParams.get('id')
  useEffect(() => {
    if (!deepLinkId || !org?.id) return
    let cancelled = false
    // Remove o param da URL imediatamente para não reabrir no F5
    const np = new URLSearchParams(urlParams)
    np.delete('id')
    setUrlParams(np, { replace: true })
    // Busca o lead por ID e abre o modal de detalhe
    supabase
      .from('leads')
      .select('*')
      .eq('id', deepLinkId)
      .eq('org_id', org.id)
      .single()
      .then(({ data }: { data: DbLead | null }) => {
        if (!cancelled && data) setViewingLead(data)
      })
    return () => { cancelled = true }
  }, [deepLinkId, org?.id, setUrlParams])

  const { data: allTagsData } = useQuery<string[]>({
    queryKey: ['leads-tags', org?.id],
    queryFn: fetchAllOrgTags,
    staleTime: 30_000,
    enabled: !!org?.id,
  })

  const { data: allCategoriesData = [] } = useQuery<string[]>({
    queryKey: ['leads-categories', org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('leads')
        .select('category')
        .not('category', 'is', null)
        .neq('category', '')
        .limit(500)
      const cats = new Set<string>()
      ;(data ?? []).forEach((r: { category: string | null }) => r.category && cats.add(r.category))
      return Array.from(cats).sort()
    },
    enabled: !!org?.id,
  })

  const { data: allStatesData = [] } = useQuery<string[]>({
    queryKey: ['leads-states', org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('leads')
        .select('state')
        .not('state', 'is', null)
        .neq('state', '')
        .limit(500)
      const states = new Set<string>()
      ;(data ?? []).forEach((r: { state: string | null }) => r.state && states.add(r.state))
      return Array.from(states).sort()
    },
    enabled: !!org?.id,
  })

  const { data: teamMembers = [] } = useTeamMembers()

  const { data: captureFormsData } = useQuery<{ id: string; title: string }[]>({
    queryKey: ['capture-forms', org?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('capture_forms')
        .select('id, title')
        .order('title')
      return (data ?? []) as { id: string; title: string }[]
    },
    enabled: !!org?.id,
  })

  // Favoritos do usuário atual — declarado ANTES da query de leads para evitar
  // referência à variável antes da declaração (TDZ) e para que enabled seja estável.
  const { data: userFavData, isPending: userFavIsPending } = useQuery<{ leadId: string; createdAt: string }[]>({
    queryKey: ['user-lead-favorites', user?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from('lead_favorites')
        .select('lead_id, created_at')
        .order('created_at', { ascending: false })
      return ((data as { lead_id: string; created_at: string }[] | null) ?? []).map(r => ({ leadId: r.lead_id, createdAt: r.created_at }))
    },
    staleTime: 30_000,
    enabled: !!user?.id,
  })
  const userFavSet = useMemo(() => new Set(userFavData?.map(f => f.leadId) ?? []), [userFavData])
  const favoriteCount = userFavData?.length ?? 0
  const favIdsKey = useMemo(
    () => favoriteFilter ? (userFavData?.map(f => f.leadId).sort().join(',') ?? '') : null,
    [favoriteFilter, userFavData],
  )

  const { data, isLoading, isFetching } = useQuery<{ leads: DbLead[]; total: number; hasMore: boolean }>({
    queryKey: ['leads', org?.id, search, statusFilter, tagFilter, formFilter, categoryFilter, stateFilter, favoriteFilter, minScore, sortBy, cursor, pageIndex, myLeadsFilter, favIdsKey],
    queryFn: async () => {
      // Favoritos: retorna vazio imediatamente sem chamada ao banco
      if (favoriteFilter && userFavSet.size === 0) {
        return { leads: [], total: 0, hasMore: false }
      }

      // Query de total (separada, sem paginação)
      let countQ = supabase
        .from('leads')
        .select('*', { count: 'exact', head: true })
        .or('radar_status.is.null,radar_status.eq.aceito')

      if (search.trim()) countQ = countQ.ilike('name', `%${search.trim()}%`)
      if (statusFilter !== 'all') countQ = countQ.eq('status', statusFilter)
      if (tagFilter) countQ = countQ.contains('tags', [tagFilter])
      if (formFilter) countQ = countQ.eq('source', 'form').like('source_id', `form_${formFilter}_%`)
      if (favoriteFilter) countQ = countQ.in('id', [...userFavSet])
      if (minScore > 0) countQ = countQ.gte('lead_score', minScore)
      if (isAdmin && myLeadsFilter && user?.id) countQ = countQ.or(`assigned_to.eq.${user.id},created_by.eq.${user.id}`)
      if (categoryFilter.length > 0) countQ = countQ.in('category', categoryFilter)
      if (stateFilter) countQ = countQ.eq('state', stateFilter)

      const { count, error: countErr } = await countQ
      if (countErr) throw countErr

      // Query de dados com cursor keyset
      // Campos explícitos: exclui notes, custom_fields e outros campos pesados não exibidos na tabela
      let q = supabase.from('leads').select('id,name,email,phone,website,city,state,category,status,tags,lead_score,rating,is_favorite,favorited_at,assigned_to,created_by,created_at,source,radar_status,photo_url')

      // Radar de Oportunidades: oculta da lista principal os leads em triagem
      // (radar_status 'pendente') e os recusados ('arquivado'). Leads normais
      // (radar_status null) e os aceitos continuam aparecendo normalmente.
      q = q.or('radar_status.is.null,radar_status.eq.aceito')

      // Ordenação: 'favorites' (mais recentes dentre os favoritos),
      // 'score' (maior primeiro) ou 'recent' (default)
      // Sempre termina com .order('id') como desempate determinístico
      if (sortBy === 'favorites') {
        q = q.order('created_at', { ascending: false })
             .order('id', { ascending: false })
      } else if (sortBy === 'score') {
        q = q.order('lead_score', { ascending: false, nullsFirst: false })
             .order('created_at', { ascending: false })
             .order('id', { ascending: false })
      } else {
        q = q.order('created_at', { ascending: false })
             .order('id', { ascending: false })
      }

      // Aplicar paginação: cursor keyset apenas para 'recent' (ordenação simples
      // por created_at+id). Para 'favorites' e 'score' a ordenação é multi-coluna
      // complexa — usar offset simples para evitar duplicação/pulo de registros.
      if (cursor && (sortBy === 'recent' || sortBy === undefined)) {
        const c = decodeCursor(cursor)
        if (c) {
          q = q.or(
            `created_at.lt.${c.createdAt},and(created_at.eq.${c.createdAt},id.lt.${c.id})`
          )
        }
      } else if (sortBy === 'favorites' || sortBy === 'score') {
        // Ordenação multi-coluna: usar offset simples (+1 para detectar hasMore)
        q = q.range(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE)
      }

      if (search.trim()) q = q.ilike('name', `%${search.trim()}%`)
      if (statusFilter !== 'all') q = q.eq('status', statusFilter)
      if (tagFilter) q = q.contains('tags', [tagFilter])
      if (formFilter) q = q.eq('source', 'form').like('source_id', `form_${formFilter}_%`)
      if (favoriteFilter) q = q.in('id', [...userFavSet])
      if (minScore > 0) q = q.gte('lead_score', minScore)
      if (isAdmin && myLeadsFilter && user?.id) q = q.or(`assigned_to.eq.${user.id},created_by.eq.${user.id}`)
      if (categoryFilter.length > 0) q = q.in('category', categoryFilter)
      if (stateFilter) q = q.eq('state', stateFilter)

      // Busca PAGE_SIZE+1 para detectar se há próxima página sem query extra
      q = q.limit(PAGE_SIZE + 1)

      const { data: leads, error } = await q
      if (error) throw error

      const raw = (leads ?? []) as unknown as DbLead[]
      return { leads: raw.slice(0, PAGE_SIZE), total: count ?? 0, hasMore: raw.length > PAGE_SIZE }
    },
    staleTime: 30_000,
    // Aguarda query de favoritos terminar (sucesso ou erro) antes de rodar.
    // isPending=true só enquanto a query está realmente buscando dados — se errar,
    // isPending volta a false e enabled vira true com userFavSet vazio (comportamento seguro).
    enabled: !!org?.id && (!favoriteFilter || !userFavIsPending),
    placeholderData: prev => prev,
  })

  // Toggle estrela no card — otimista (atualiza UI antes da resposta).
  //
  // BUG fix: o predicate matcha SO queries com shape { leads, total } (a lista
  // paginada). O genérico { queryKey: ['leads'] } pegava tambem queries com
  // shapes diferentes (leads-favorites-count = number, leads-tags = string[]
  // etc), e o callback do setQueriesData retornava undefined silenciosamente
  // quando tentava acessar .leads em um number — sem refresh visual ate hard
  // reload. Agora usamos predicate runtime check + onSettled pra invalidacao
  // garantida pos-mutation.
  const isLeadsListQueryKey = (key: readonly unknown[]) =>
    Array.isArray(key) && key[0] === 'leads' && key.length > 2  // ['leads', orgId, ...]

  const toggleFavMutation = useMutation({
    mutationFn: async (leadId: string) => {
      const { data, error } = await supabase.rpc('toggle_lead_favorite', { p_lead_id: leadId })
      if (error) throw error
      return data as boolean
    },
    onMutate: async (leadId) => {
      await qc.cancelQueries({ queryKey: ['user-lead-favorites', user?.id] })

      // Snapshot para rollback
      const prevFavs = qc.getQueryData<{ leadId: string; createdAt: string }[]>(['user-lead-favorites', user?.id]) ?? []
      const wasFav = prevFavs.some(f => f.leadId === leadId)

      // Atualização otimista: adiciona/remove do cache de favoritos per-user
      if (wasFav) {
        qc.setQueryData(['user-lead-favorites', user?.id], prevFavs.filter(f => f.leadId !== leadId))
      } else {
        qc.setQueryData(['user-lead-favorites', user?.id], [{ leadId, createdAt: new Date().toISOString() }, ...prevFavs])
      }

      return { prevFavs }
    },
    onError: (_err, _leadId, ctx) => {
      if (ctx?.prevFavs !== undefined) {
        qc.setQueryData(['user-lead-favorites', user?.id], ctx.prevFavs)
      }
      toast.error('Não foi possível atualizar o favorito')
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['user-lead-favorites', user?.id] })
      qc.invalidateQueries({ predicate: q => isLeadsListQueryKey(q.queryKey) })
      qc.invalidateQueries({ queryKey: ['leads-favorites-count'] })
      qc.invalidateQueries({ queryKey: ['dashboard-top-favorites'] })
    },
  })

  // Score médio da base — via RPC de agregação (não traz todas as rows;
  // o Supabase corta em 1000 e a média sairia errada em orgs grandes).
  const { data: scoreStats } = useQuery<{ avg: number; total: number }>({
    queryKey: ['leads-score-stats', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('lead_score_stats')
      if (error) throw error
      return { avg: data?.avg ?? 0, total: data?.total ?? 0 }
    },
    enabled: !!org?.id,
  })

  // is_favorite agora é virtual: baseado nos favoritos pessoais do usuário (lead_favorites)
  const leads = useMemo(
    () => (data?.leads ?? []).map(l => ({ ...l, is_favorite: userFavSet.has(l.id) })),
    [data?.leads, userFavSet],
  )
  const total = data?.total ?? 0
  const hasNextPage = data?.hasMore ?? false
  const hasPrevPage = prevCursors.length > 0
  const currentStart = pageIndex * PAGE_SIZE + 1
  const currentEnd = pageIndex * PAGE_SIZE + leads.length

  // Realtime: invalida cache quando automações ou outros processos modificam leads
  // (tags adicionadas por gatilhos, score atualizado, status mudado, etc.)
  useEffect(() => {
    if (!org?.id) return
    const channel = supabase
      .channel(`leads-rt-${org.id}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'leads',
        filter: `org_id=eq.${org.id}`,
      }, (payload) => {
        // Atualiza modal aberto imediatamente sem esperar o debounce
        if (payload.eventType === 'UPDATE' && payload.new && 'id' in payload.new) {
          const updated = payload.new as Partial<DbLead> & { id: string }
          setViewingLead(prev => {
            if (!prev || prev.id !== updated.id) return prev
            return { ...prev, ...updated }
          })
        }
        // Debounce: a inserção de 23 leads dispara 23 eventos em rajada.
        // Sem debounce, cada evento cancela o refetch anterior, criando uma
        // cascata que pode deixar o cache em estado intermediário (0 leads).
        if (rtInvalidateRef.current) clearTimeout(rtInvalidateRef.current)
        rtInvalidateRef.current = setTimeout(() => {
          qc.invalidateQueries({ predicate: q => isLeadsListQueryKey(q.queryKey) })
          qc.invalidateQueries({ queryKey: ['leads-score-stats', org.id] })
          qc.invalidateQueries({ queryKey: ['leads-favorites-count', org.id] })
        }, 400)
      })
      .subscribe()
    return () => {
      if (rtInvalidateRef.current) clearTimeout(rtInvalidateRef.current)
      channel.unsubscribe()
      supabase.removeChannel(channel)
    }
  }, [org?.id, qc])

  // Auto-enriquece emails de leads .br sem email em background (silent).
  // Roda do navegador do usuário (rdap.registro.br tem CORS aberto) — cada IP
  // residencial fica abaixo do rate limit que bloqueia chamadas do servidor.
  useAutoEnrichLeadEmails(leads)

  const deleteMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      const { error } = await supabase.from('leads').delete().in('id', ids)
      if (error) throw error
    },
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: ['leads'] })
      const snapshot = qc.getQueriesData<{ leads: DbLead[]; total: number; hasMore: boolean }>({ queryKey: ['leads'] })
      const idSet = new Set(ids)

      const photoUrls: string[] = []
      for (const [, data] of snapshot) {
        if (!data) continue
        for (const lead of data.leads) {
          if (idSet.has(lead.id) && lead.photo_url) photoUrls.push(lead.photo_url)
        }
      }

      qc.setQueriesData<{ leads: DbLead[]; total: number; hasMore: boolean }>(
        { queryKey: ['leads'] },
        (old) => {
          if (!old) return old
          const filtered = old.leads.filter(l => !idSet.has(l.id))
          return { ...old, leads: filtered, total: Math.max(0, old.total - (old.leads.length - filtered.length)) }
        },
      )
      setSelected(new Set())
      return { snapshot, photoUrls }
    },
    onError: (_err, _ids, context) => {
      if (context?.snapshot) {
        for (const [key, data] of context.snapshot) qc.setQueryData(key, data)
      }
      toast.error('Erro ao excluir leads')
    },
    onSuccess: async (_, ids, context) => {
      refetchOrg()
      const photoUrls = context?.photoUrls ?? []
      if (photoUrls.length > 0) {
        const STORAGE_PREFIX = '/storage/v1/object/public/lead-photos/'
        const filenames = photoUrls
          .map(url => {
            const idx = url.indexOf(STORAGE_PREFIX)
            return idx !== -1 ? url.slice(idx + STORAGE_PREFIX.length) : null
          })
          .filter((f): f is string => f !== null && f.length > 0)
        if (filenames.length > 0) {
          await supabase.storage.from('lead-photos').remove(filenames)
        }
      }
      toast.success(`${ids.length} lead${ids.length !== 1 ? 's' : ''} excluído${ids.length !== 1 ? 's' : ''}`)
    },
    onSettled: () => invalidateLeads(qc),
  })

  const updateStatusMutation = useMutation({
    mutationFn: async ({ ids, status }: { ids: string[]; status: LeadStatus }) => {
      const { error } = await supabase.from('leads').update({ status }).in('id', ids)
      if (error) throw error
    },
    onSuccess: () => {
      setSelected(new Set())
      invalidateLeads(qc)
      toast.success('Status atualizado')
    },
    onError: () => toast.error('Erro ao atualizar status'),
  })

  const bulkTagMutation = useMutation({
    mutationFn: async ({ action, ids, tags }: { action: 'add' | 'remove'; ids: string[]; tags: string[] }) => {
      const fn = action === 'add' ? 'bulk_add_tags' : 'bulk_remove_tags'
      const { data, error } = await supabase.rpc(fn, { p_lead_ids: ids, p_tags: tags })
      if (error) throw error
      return { count: (data ?? 0) as number, action }
    },
    onSuccess: ({ count, action }) => {
      toast.success(
        action === 'add'
          ? `Tags adicionadas em ${count} lead${count !== 1 ? 's' : ''}`
          : `Tags removidas de ${count} lead${count !== 1 ? 's' : ''}`,
      )
      invalidateLeads(qc)
      setBulkTagAction(null)
      setBulkTags([])
      setSelected(new Set())
    },
    onError: () => {
      toast.error('Erro ao atualizar tags')
      setBulkTagAction(null)
      setBulkTags([])
      setSelected(new Set())
    },
  })

  function toggleSelect(id: string) {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAll() {
    if (selected.size === leads.length) setSelected(new Set())
    else setSelected(new Set(leads.map(l => l.id)))
  }

  async function exportCSV() {
    if (exporting) return
    setExporting(true)
    try {
      let target: DbLead[]

      if (selected.size > 0) {
        // Export only the selected leads (already in memory)
        target = leads.filter(l => selected.has(l.id))
      } else {
        // Fetch ALL leads matching current filters (no pagination limit)
        // Colunas explícitas para evitar trazer campos pesados (notes, custom_fields)
        // Limite de 50.000 como proteção contra OOM em orgs grandes
        let q = supabase
          .from('leads')
          .select('id,name,email,phone,city,state,category,status,tags,lead_score,rating,is_favorite,favorited_at,assigned_to,created_by,created_at,source,radar_status,address,website')
          .order('created_at', { ascending: false })
          .limit(50000)
        if (search.trim()) q = q.ilike('name', `%${search.trim()}%`)
        if (statusFilter !== 'all') q = q.eq('status', statusFilter)
        if (tagFilter) q = q.contains('tags', [tagFilter])
        if (favoriteFilter) q = q.in('id', [...userFavSet])
        if (formFilter) q = q.eq('source', 'form').like('source_id', `form_${formFilter}_%`)
        if (minScore > 0) q = q.gte('lead_score', minScore)
        const { data: allLeads, error } = await q
        if (error) throw error
        target = (allLeads ?? []) as unknown as DbLead[]
      }

      if (target.length === 0) {
        toast.info('Nenhum lead para exportar.')
        return
      }

      const headers = [
        'Nome', 'Email', 'Telefone', 'Categoria',
        'Endereço', 'Cidade', 'Estado', 'Website',
        'Avaliação', 'Status', 'Tags', 'Fonte',
      ]
      // Previne CSV injection: campos que começam com =, +, -, @ seriam interpretados
      // como fórmulas pelo Excel/Google Sheets se não forem prefixados com tab.
      const sanitizeForExport = (v: string) => {
        const s = String(v)
        return /^[=+\-@\t\r]/.test(s) ? `\t${s}` : s
      }
      const rows = target.map(l => [
        sanitizeForExport(l.name),
        sanitizeForExport(l.email ?? ''),
        sanitizeForExport(l.phone ?? ''),
        sanitizeForExport(l.category ?? ''),
        sanitizeForExport(l.address ?? ''),
        sanitizeForExport(l.city ?? ''),
        sanitizeForExport(l.state ?? ''),
        sanitizeForExport(l.website ?? ''),
        l.rating != null ? l.rating.toString() : '',
        l.status,
        sanitizeForExport(l.tags?.join('; ') ?? ''),
        sanitizeForExport(l.source ?? ''),
      ])

      const csvLines = [headers, ...rows].map(r =>
        r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')
      )
      const csv = '﻿' + csvLines.join('\n') // BOM for Excel UTF-8
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `leads-${new Date().toISOString().slice(0, 10)}.csv`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)

      toast.success(`${target.length} lead${target.length !== 1 ? 's' : ''} exportado${target.length !== 1 ? 's' : ''} com sucesso.`)
    } catch (err) {
      toast.error('Erro ao exportar: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setExporting(false)
    }
  }

  function handleSuccess() {
    setCursor(null)
    setPrevCursors([])
    setPageIndex(0)
    invalidateLeads(qc)
    invalidateSmartLists(qc)
    refetchOrg()
  }

  return (
    <div className="space-y-6">
      {dialog}

      {/* Buscas agendadas — só aparece se houver alguma ativa ou pendente de visualização */}
      <ScheduledSearchesSection />

      {/* Banner LGPD — base legal dos dados do Google Maps */}
      {showLegalBanner && (
        <div className="flex items-start gap-3 p-3.5 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800 rounded-xl">
          <Info size={14} className="text-brand-blue flex-shrink-0 mt-0.5" weight="fill" />
          <div className="flex-1 text-xs text-blue-800 dark:text-blue-300 space-y-0.5">
            <p className="font-semibold">Base legal — dados coletados do Google Maps</p>
            <p className="leading-relaxed">
              Os dados capturados são informações públicas de estabelecimentos comerciais
              (nome, contato, endereço). A prospecção B2B com dados públicos é permitida
              pela LGPD com base em <strong>legítimo interesse comercial (Art. 7º, IX)</strong>.
              Todo e-mail enviado inclui link de descadastro. O operador é responsável
              por contatar apenas estabelecimentos empresariais, não pessoas físicas.
            </p>
          </div>
          <button
            onClick={() => {
              localStorage.setItem('leads-legal-banner-closed', 'true')
              setShowLegalBanner(false)
            }}
            className="text-blue-400 hover:text-blue-600 flex-shrink-0"
            aria-label="Fechar"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-foreground">Leads</h2>
          <p className="text-sm text-muted-foreground mt-1 flex items-center gap-2 flex-wrap">
            <span>{total.toLocaleString('pt-BR')} leads cadastrados</span>
            {scoreStats && scoreStats.total > 0 && (
              <>
                <span className="text-muted-foreground/40">·</span>
                <span className="inline-flex items-center gap-1">
                  Score médio
                  <LeadScoreBadge score={scoreStats.avg} size="sm" showLabel />
                </span>
              </>
            )}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setShowImport(true)}>
            <UploadSimple size={16} weight="bold" />
            Importar CSV
          </Button>
          <Button variant="outline" onClick={() => setShowGSheetsImport(true)} title="Importar do Google Sheets">
            <GoogleLogo size={16} weight="fill" className="text-[#EA4335]" />
            Google Sheets
          </Button>
          <Button variant="outline" onClick={() => setShowCreate(true)}>
            <Plus size={16} weight="bold" />
            Adicionar manual
          </Button>
          <Button onClick={() => setShowSearch(true)} className="btn-shimmer">
            <MagnifyingGlass size={16} weight="bold" />
            Buscar no Maps
          </Button>
        </div>
      </div>

      {/* Usage */}
      <div className="relative rounded-xl border overflow-hidden">
        <div className={`absolute top-0 left-0 right-0 h-0.5 ${leadsPercent > 90 ? 'bg-destructive' : leadsPercent > 70 ? 'bg-amber-400' : 'bg-brand-cyan'}`} />
        <div className="p-4 flex items-center gap-4">
          <div className="w-9 h-9 rounded-lg bg-brand-cyan/10 flex items-center justify-center flex-shrink-0">
            <Users size={17} className="text-brand-cyan" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-sm font-medium">Cota de leads este mês</span>
              <span className="text-sm font-bold tabular-nums">
                {leadsUsed.toLocaleString('pt-BR')}
                <span className="text-muted-foreground font-normal"> / {leadsLimit.toLocaleString('pt-BR')}</span>
              </span>
            </div>
            <Progress
              value={leadsPercent}
              className={`h-2 ${leadsPercent > 90 ? '[&>div]:bg-destructive' : leadsPercent > 70 ? '[&>div]:bg-amber-500' : '[&>div]:bg-brand-cyan'}`}
            />
            {leadsPercent >= 90 && (
              <p className="text-xs text-amber-600 dark:text-amber-400 mt-1.5 flex items-center gap-1">
                ⚠️ Cota quase no limite — considere fazer upgrade do plano.
              </p>
            )}
          </div>
          <span className={`text-sm font-bold flex-shrink-0 ${leadsPercent > 90 ? 'text-destructive' : leadsPercent > 70 ? 'text-amber-500' : 'text-brand-cyan'}`}>
            {leadsPercent}%
          </span>
        </div>
      </div>

      {/* Filters + Table */}
      <div className="bg-card border rounded-2xl overflow-hidden">
        <div className="px-5 pt-4 pb-3 border-b">
          <div className="flex flex-col gap-2">
            <div className="relative">
              <MagnifyingGlass size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Buscar por nome..."
                value={searchInput}
                onChange={e => {
                  const v = e.target.value
                  setSearchInput(v)
                  if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
                  searchDebounceRef.current = setTimeout(() => {
                    setSearch(v)
                    setCursor(null)
                    setPrevCursors([])
                    setPageIndex(0)
                    setSelected(new Set())
                  }, 350)
                }}
                className="pl-9"
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
            <div className="flex gap-1 flex-wrap p-1 bg-muted/40 rounded-lg border">
              {(['all', 'novo', 'em_contato', 'qualificado', 'descartado'] as const).map(s => (
                <button
                  key={s}
                  onClick={() => { setStatusFilter(s); setCursor(null); setPrevCursors([]); setPageIndex(0); setSelected(new Set()) }}
                  className={`flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md font-medium transition-all duration-150 ${
                    statusFilter === s
                      ? 'bg-background shadow-sm text-foreground border border-border'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {s !== 'all' && (
                    <span className={`w-1.5 h-1.5 rounded-full ${statusConfig[s].dot}`} />
                  )}
                  {s === 'all' ? 'Todos' : statusConfig[s].label}
                </button>
              ))}
            </div>

            {/* Toggle filtro Favoritos */}
            <button
              onClick={() => { setFavoriteFilter(!favoriteFilter); setCursor(null); setPrevCursors([]); setPageIndex(0); setSelected(new Set()) }}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                favoriteFilter
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-600 dark:text-amber-400'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
              title={favoriteFilter ? 'Mostrar todos os leads' : 'Mostrar apenas favoritos'}
            >
              <Star size={13} weight={favoriteFilter ? 'fill' : 'regular'} />
              Favoritos
              {favoriteCount > 0 && (
                <span className={`tabular-nums ${favoriteFilter ? '' : 'text-muted-foreground/70'}`}>
                  {favoriteCount}
                </span>
              )}
            </button>

            {/* Filtro "Meus leads" — apenas admins (members já têm isolamento via RLS) */}
            {isAdmin && (
              <button
                onClick={() => { setMyLeadsFilter(v => !v); setCursor(null); setPrevCursors([]); setPageIndex(0); setSelected(new Set()) }}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-lg font-medium border transition-all duration-150 ${
                  myLeadsFilter
                    ? 'bg-brand-navy/10 border-brand-navy/40 text-brand-navy'
                    : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
                }`}
                title={myLeadsFilter ? 'Mostrar todos os leads' : 'Mostrar apenas meus leads'}
              >
                <Users size={13} weight={myLeadsFilter ? 'fill' : 'regular'} />
                Meus leads
              </button>
            )}

            {/* Score filter — custom dropdown */}
            <ScoreFilterDropdown value={minScore} onChange={v => { setMinScore(v); setCursor(null); setPrevCursors([]); setPageIndex(0); setSelected(new Set()) }} />

            {/* Ordenação — custom dropdown */}
            <SortDropdown value={sortBy} onChange={v => { setSortBy(v); setCursor(null); setPrevCursors([]); setPageIndex(0) }} />

            {/* Tag filter */}
            {allTagsData && allTagsData.length > 0 && (
              <div className="relative">
                <button
                  onClick={() => setShowTagDropdown(v => !v)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border font-medium transition-all ${
                    tagFilter
                      ? 'bg-brand-cyan/10 text-brand-cyan border-brand-cyan/30'
                      : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40'
                  }`}
                >
                  <Tag size={12} />
                  {tagFilter ?? 'Tag'}
                  {tagFilter && (
                    <span
                      className="ml-0.5 hover:text-destructive"
                      onClick={e => { e.stopPropagation(); setTagFilter(null); setShowTagDropdown(false) }}
                    >
                      <X size={11} />
                    </span>
                  )}
                  {!tagFilter && <CaretDown size={10} />}
                </button>
                {showTagDropdown && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setShowTagDropdown(false)} />
                    <div className="absolute top-full left-0 mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-[140px] max-h-48 overflow-y-auto">
                      {allTagsData.map(tag => (
                        <button
                          key={tag}
                          onClick={() => { setTagFilter(tag); setShowTagDropdown(false); setCursor(null); setPrevCursors([]); setPageIndex(0); setSelected(new Set()) }}
                          className={`w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2 ${
                            tagFilter === tag
                              ? 'bg-brand-navy text-white font-semibold'
                              : 'text-foreground hover:bg-muted/60'
                          }`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${tagFilter === tag ? 'bg-white/70' : 'bg-brand-cyan'}`} />
                          {tag}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Form filter */}
            {captureFormsData && captureFormsData.length > 0 && (
              <div className="relative">
                <button
                  onClick={() => setShowFormDropdown(v => !v)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border font-medium transition-all ${
                    formFilter
                      ? 'bg-brand-blue/10 text-brand-blue border-brand-blue/30'
                      : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40'
                  }`}
                >
                  <FileText size={12} />
                  {formFilter
                    ? (captureFormsData.find(f => f.id === formFilter)?.title ?? 'Formulário')
                    : 'Formulário'
                  }
                  {formFilter && (
                    <span
                      className="ml-0.5 hover:text-destructive"
                      onClick={e => { e.stopPropagation(); setFormFilter(null); setShowFormDropdown(false) }}
                    >
                      <X size={11} />
                    </span>
                  )}
                  {!formFilter && <CaretDown size={10} />}
                </button>
                {showFormDropdown && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setShowFormDropdown(false)} />
                    <div className="absolute top-full left-0 mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-[180px] max-h-48 overflow-y-auto">
                      {captureFormsData.map(form => (
                        <button
                          key={form.id}
                          onClick={() => { setFormFilter(form.id); setShowFormDropdown(false); setCursor(null); setPrevCursors([]); setPageIndex(0); setSelected(new Set()) }}
                          className={`w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2 ${
                            formFilter === form.id
                              ? 'bg-brand-navy text-white font-semibold'
                              : 'text-foreground hover:bg-muted/60'
                          }`}
                        >
                          <FileText size={11} className={formFilter === form.id ? 'text-white/70' : 'text-brand-blue'} />
                          <span className="truncate">{form.title}</span>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Category filter */}
            {allCategoriesData.length > 0 && (
              <div className="relative">
                <button
                  onClick={() => setShowCategoryDropdown(v => !v)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border font-medium transition-all ${
                    categoryFilter.length > 0
                      ? 'bg-brand-navy/10 text-brand-navy border-brand-navy/30'
                      : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40'
                  }`}
                >
                  <Buildings size={12} />
                  {categoryFilter.length === 0
                    ? 'Categoria'
                    : categoryFilter.length === 1
                      ? categoryFilter[0]
                      : `${categoryFilter.length} categorias`}
                  {categoryFilter.length > 0 && (
                    <span
                      className="ml-0.5 hover:text-destructive"
                      onClick={e => { e.stopPropagation(); setCategoryFilter([]); setShowCategoryDropdown(false); setCursor(null); setPrevCursors([]); setPageIndex(0); setSelected(new Set()) }}
                    >
                      <X size={11} />
                    </span>
                  )}
                  {categoryFilter.length === 0 && <CaretDown size={10} />}
                </button>
                {showCategoryDropdown && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setShowCategoryDropdown(false)} />
                    <div className="absolute top-full left-0 mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-[180px] max-h-56 overflow-y-auto">
                      {allCategoriesData.map(cat => (
                        <button
                          key={cat}
                          onClick={() => { setCategoryFilter(prev => prev.includes(cat) ? prev.filter(c => c !== cat) : [...prev, cat]); setCursor(null); setPrevCursors([]); setPageIndex(0); setSelected(new Set()) }}
                          className="w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2 hover:bg-muted/60"
                        >
                          <span className={`w-3.5 h-3.5 rounded flex-shrink-0 border flex items-center justify-center ${
                            categoryFilter.includes(cat) ? 'bg-brand-navy border-brand-navy' : 'border-border'
                          }`}>
                            {categoryFilter.includes(cat) && <Check size={9} weight="bold" className="text-white" />}
                          </span>
                          <span className="truncate">{cat}</span>
                        </button>
                      ))}
                      {categoryFilter.length > 0 && (
                        <div className="border-t border-border mt-1 pt-1">
                          <button
                            onClick={() => { setCategoryFilter([]); setShowCategoryDropdown(false); setCursor(null); setPrevCursors([]); setPageIndex(0); setSelected(new Set()) }}
                            className="w-full text-left px-3 py-2 text-xs text-muted-foreground hover:text-destructive transition-colors"
                          >
                            Limpar filtro
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* State/region filter */}
            {allStatesData.length > 0 && (
              <div className="relative">
                <button
                  onClick={() => setShowStateDropdown(v => !v)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border font-medium transition-all ${
                    stateFilter
                      ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30 dark:text-emerald-400'
                      : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40'
                  }`}
                >
                  <MapPin size={12} />
                  {stateFilter ?? 'Região'}
                  {stateFilter && (
                    <span
                      className="ml-0.5 hover:text-destructive"
                      onClick={e => { e.stopPropagation(); setStateFilter(null); setShowStateDropdown(false); setCursor(null); setPrevCursors([]); setPageIndex(0); setSelected(new Set()) }}
                    >
                      <X size={11} />
                    </span>
                  )}
                  {!stateFilter && <CaretDown size={10} />}
                </button>
                {showStateDropdown && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setShowStateDropdown(false)} />
                    <div className="absolute top-full left-0 mt-1.5 z-20 bg-card border border-border rounded-xl shadow-lg py-1.5 min-w-[140px] max-h-56 overflow-y-auto">
                      {allStatesData.map(state => (
                        <button
                          key={state}
                          onClick={() => { setStateFilter(state); setShowStateDropdown(false); setCursor(null); setPrevCursors([]); setPageIndex(0); setSelected(new Set()) }}
                          className={`w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2 ${
                            stateFilter === state
                              ? 'bg-brand-navy text-white font-semibold'
                              : 'text-foreground hover:bg-muted/60'
                          }`}
                        >
                          <MapPin size={11} className={stateFilter === state ? 'text-white/70' : 'text-emerald-500'} />
                          {state}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {hasPermission('can_export_leads') && (
            <Button
              variant="outline"
              size="sm"
              onClick={exportCSV}
              className="ml-auto"
              disabled={exporting || total === 0}
              title={
                selected.size > 0
                  ? `Exportar ${selected.size} lead${selected.size !== 1 ? 's' : ''} selecionado${selected.size !== 1 ? 's' : ''}`
                  : `Exportar todos os ${total} lead${total !== 1 ? 's' : ''} filtrados`
              }
            >
              {exporting
                ? <CircleNotch size={15} className="animate-spin" />
                : <Export size={15} />
              }
              {selected.size > 0
                ? `Exportar ${selected.size}`
                : `Exportar CSV${total > 0 ? ` (${total.toLocaleString('pt-BR')})` : ''}`
              }
            </Button>
            )}
            </div>{/* end flex-wrap filters row */}
          </div>

          {/* Bulk actions bar */}
          {selected.size > 0 && (
            <div className="flex items-center gap-2 mt-2 p-2 bg-primary/5 rounded-lg border border-primary/20 flex-wrap">
              <span className="text-sm font-medium text-primary">{selected.size} selecionados</span>
              <div className="flex gap-1 ml-auto flex-wrap">
                {(['em_contato', 'qualificado', 'descartado'] as LeadStatus[]).map(s => (
                  <Button
                    key={s}
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => updateStatusMutation.mutate({ ids: Array.from(selected), status: s })}
                  >
                    {statusConfig[s].label}
                  </Button>
                ))}
                {user?.id && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={async () => {
                      const selectedIds = Array.from(selected)
                      const selectedLeads = leads.filter(l => selectedIds.includes(l.id))

                      // Membros (não-admin) não podem pegar leads que já têm dono
                      const blocked = isAdmin
                        ? []
                        : selectedLeads.filter(l => l.assigned_to && l.assigned_to !== user.id)
                      const toAssign = isAdmin
                        ? selectedIds
                        : selectedLeads.filter(l => !l.assigned_to || l.assigned_to === user.id).map(l => l.id)

                      if (toAssign.length > 0) {
                        await supabase.from('leads').update({ assigned_to: user.id }).in('id', toAssign)
                        invalidateLeads(qc)
                      }

                      if (blocked.length > 0) {
                        const nomes = blocked.map(l => l.name || 'Lead sem nome').join(', ')
                        toast.warning(
                          `${blocked.length === 1 ? '1 lead ignorado' : `${blocked.length} leads ignorados`} — já têm dono: ${nomes}`,
                          { duration: 6000 }
                        )
                      }

                      setSelected(new Set())
                    }}
                  >
                    <UserPlus size={13} />
                    Atribuir a mim
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => { setBulkTags([]); setBulkTagAction('add') }}
                >
                  <Tag size={13} />
                  Adicionar tag
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => { setBulkTags([]); setBulkTagAction('remove') }}
                >
                  <Tag size={13} />
                  Remover tag
                </Button>
                {hasPermission('can_delete_leads') && (
                <Button
                  variant="destructive"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => confirm({
                    title: `Excluir ${selected.size} lead${selected.size !== 1 ? 's' : ''}?`,
                    description: 'Esta ação não pode ser desfeita.',
                    confirmLabel: 'Excluir',
                    onConfirm: () => deleteMutation.mutate(Array.from(selected)),
                  })}
                >
                  <Trash size={13} />
                  Excluir
                </Button>
                )}
                <button onClick={() => setSelected(new Set())} className="ml-1 text-muted-foreground hover:text-foreground">
                  <X size={16} />
                </button>
              </div>
            </div>
          )}
        </div>

        <div>
          {isLoading && !data ? (
            <div className="p-10 text-center">
              <div className="w-7 h-7 border-2 border-brand-blue border-t-transparent rounded-full animate-spin mx-auto" />
            </div>
          ) : leads.length === 0 && !isFetching ? (
            <div className="p-14 text-center">
              <div className="w-14 h-14 rounded-2xl bg-brand-cyan/10 flex items-center justify-center mx-auto mb-3">
                <Users size={26} className="text-brand-cyan" />
              </div>
              <p className="font-semibold">Nenhum lead encontrado</p>
              <p className="text-sm text-muted-foreground mt-1 mb-4">
                Adicione manualmente ou busque via Google Maps
              </p>
              <div className="flex gap-2 justify-center">
                <Button variant="outline" onClick={() => setShowCreate(true)}>
                  <Plus size={15} />
                  Adicionar manual
                </Button>
                <Button onClick={() => setShowSearch(true)}>
                  <MagnifyingGlass size={15} />
                  Buscar no Maps
                </Button>
              </div>
            </div>
          ) : (
            <>
              {/* Mobile: card list (< 768px) */}
              <div className="md:hidden divide-y">
                {leads.map(lead => (
                  <button
                    key={lead.id}
                    onClick={() => setViewingLead(lead)}
                    className="w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors"
                  >
                    <div
                      className="w-9 h-9 rounded-full flex items-center justify-center text-white text-xs font-bold flex-shrink-0"
                      style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
                    >
                      {lead.name.split(' ').slice(0, 2).map((n: string) => n[0]).join('').toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 mb-0.5">
                        <span className="font-semibold text-sm truncate">{lead.name}</span>
                        {lead.lead_score != null && (
                          <span className={`text-xs font-bold px-2 py-0.5 rounded-full flex-shrink-0 ${
                            lead.lead_score >= 80 ? 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400' :
                            lead.lead_score >= 50 ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400' :
                            'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400'
                          }`}>
                            {lead.lead_score}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="truncate">{lead.phone ?? lead.email ?? '—'}</span>
                        {lead.status && <span className="flex-shrink-0">· {lead.status}</span>}
                      </div>
                    </div>
                  </button>
                ))}
              </div>

              {/* Desktop/tablet: table header */}
              <div className="hidden md:flex px-5 py-2.5 border-b items-center gap-3 bg-muted/30 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                <button onClick={toggleAll} className="flex-shrink-0 w-9 flex justify-center">
                  {selected.size === leads.length && leads.length > 0
                    ? <CheckSquare size={15} className="text-brand-blue" />
                    : <Square size={15} />
                  }
                </button>
                <span className="flex-1 flex items-center gap-2">
                  Lead
                  {leads.some(l => (l.lead_score ?? 0) >= 71) && (
                    <button
                      onClick={() => {
                        const hot = leads.filter(l => (l.lead_score ?? 0) >= 71).map(l => l.id)
                        setSelected(new Set(hot))
                      }}
                      className="normal-case tracking-normal text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-300/60 dark:border-emerald-800 font-semibold hover:bg-emerald-200 dark:hover:bg-emerald-900/50 transition-colors"
                      title="Selecionar todos os leads quentes desta página"
                    >
                      🔥 Selecionar quentes
                    </button>
                  )}
                </span>
                <span className="w-40 hidden sm:block">Contato</span>
                <span className="w-20 hidden md:block">Avaliação</span>
                <span className="w-28 text-right hidden lg:block">Status</span>
                <span className="w-16 text-right">Ações</span>
              </div>

              <div className="hidden md:block divide-y">
                {leads.map(lead => (
                  <LeadRow
                    key={lead.id}
                    lead={lead}
                    selected={selected.has(lead.id)}
                    assignedMember={lead.assigned_to ? (teamMembers.find(m => m.id === lead.assigned_to) ?? null) : null}
                    onToggle={() => toggleSelect(lead.id)}
                    onView={() => setViewingLead(lead)}
                    onEdit={() => setEditingLead(lead)}
                    onToggleFavorite={() => toggleFavMutation.mutate(lead.id)}
                    onDelete={hasPermission('can_delete_leads') ? () => confirm({
                      title: `Excluir "${lead.name}"?`,
                      description: 'Esta ação não pode ser desfeita.',
                      confirmLabel: 'Excluir',
                      onConfirm: () => deleteMutation.mutate([lead.id]),
                    }) : undefined}
                  />
                ))}
              </div>

              {/* Pagination */}
              <div className="flex items-center justify-between px-4 py-3 border-t bg-muted/10">
                <span className="text-xs text-muted-foreground">
                  Mostrando{' '}
                  <span className="font-semibold text-foreground">
                    {total === 0 ? '0' : `${currentStart}–${currentEnd}`}
                  </span>{' '}
                  de{' '}
                  <span className="font-semibold text-foreground">
                    {total.toLocaleString('pt-BR')}
                  </span>{' '}
                  leads
                </span>
                {(hasPrevPage || hasNextPage) && (
                  <div className="flex items-center gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={!hasPrevPage}
                      onClick={() => {
                        const newPrev = [...prevCursors]
                        const prevCursor = newPrev.pop() ?? null
                        setPrevCursors(newPrev)
                        setCursor(prevCursor)
                        setPageIndex(p => p - 1)
                        setSelected(new Set())
                      }}
                    >
                      ← Anterior
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={!hasNextPage}
                      onClick={() => {
                        const lastLead = leads[leads.length - 1]
                        if (!lastLead) return
                        const nextCursor = encodeCursor({
                          createdAt: lastLead.created_at,
                          id: lastLead.id,
                        })
                        setPrevCursors(prev => [...prev, cursor])
                        setCursor(nextCursor)
                        setPageIndex(p => p + 1)
                        setSelected(new Set())
                      }}
                    >
                      Próxima →
                    </Button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Modals */}
      {showImport && (
        <CsvImportModal
          onClose={() => setShowImport(false)}
          onSuccess={handleSuccess}
        />
      )}
      {showGSheetsImport && (
        <GoogleSheetsImportModal
          onClose={() => setShowGSheetsImport(false)}
          onSuccess={handleSuccess}
        />
      )}
      {showSearch && (
        <LeadSearchModal
          onClose={() => setShowSearch(false)}
          onSuccess={handleSuccess}
        />
      )}
      {showCreate && (
        <LeadFormModal
          onClose={() => setShowCreate(false)}
          onSuccess={handleSuccess}
        />
      )}
      {editingLead && (
        <LeadFormModal
          lead={editingLead}
          onClose={() => setEditingLead(null)}
          onSuccess={handleSuccess}
        />
      )}
      {viewingLead && (
        <LeadDetailModal
          lead={viewingLead}
          onClose={() => setViewingLead(null)}
          onEdit={() => { setEditingLead(viewingLead); setViewingLead(null) }}
        />
      )}

      {/* Bulk tag — adicionar/remover tag em N leads selecionados */}
      {bulkTagAction && (
        <Dialog open onOpenChange={v => !v && setBulkTagAction(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Tag size={16} className="text-brand-cyan" weight="fill" />
                {bulkTagAction === 'add'
                  ? `Adicionar tags a ${selected.size} lead${selected.size !== 1 ? 's' : ''}`
                  : `Remover tags de ${selected.size} lead${selected.size !== 1 ? 's' : ''}`}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-2">
              <TagPicker
                value={bulkTags}
                onChange={setBulkTags}
                suggestions={allTagsData ?? []}
                placeholder={
                  bulkTagAction === 'add'
                    ? 'Selecione tags existentes ou digite para criar...'
                    : 'Selecione as tags a remover...'
                }
              />
              <p className="text-[11px] text-muted-foreground">
                {bulkTagAction === 'add'
                  ? 'Tags já presentes em algum dos leads serão preservadas — não duplicam.'
                  : 'Leads que não tinham essas tags não são afetados.'}
              </p>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setBulkTagAction(null)}>Cancelar</Button>
              <Button
                onClick={() => bulkTagMutation.mutate({
                  action: bulkTagAction,
                  ids: Array.from(selected),
                  tags: bulkTags,
                })}
                disabled={bulkTags.length === 0 || bulkTagMutation.isPending}
                variant={bulkTagAction === 'remove' ? 'destructive' : 'default'}
              >
                {bulkTagMutation.isPending
                  ? 'Aplicando...'
                  : bulkTagAction === 'add' ? 'Adicionar' : 'Remover'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}

const avatarBg: Record<LeadStatus, string> = {
  novo:       'bg-brand-cyan/15 text-brand-cyan',
  em_contato: 'bg-brand-blue/15 text-brand-blue',
  qualificado: 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400',
  descartado: 'bg-muted text-muted-foreground',
}

function LeadAvatar({ lead, initial }: { lead: DbLead; initial: string }) {
  const [imgFailed, setImgFailed] = useState(false)
  if (lead.photo_url && !imgFailed) {
    return (
      <div className="w-9 h-9 rounded-xl overflow-hidden flex-shrink-0 bg-muted ring-1 ring-border/40">
        <img
          src={lead.photo_url}
          alt={lead.name}
          className="w-full h-full object-cover"
          onError={() => setImgFailed(true)}
        />
      </div>
    )
  }
  return (
    <div className={`w-9 h-9 rounded-xl flex items-center justify-center text-sm font-bold flex-shrink-0 ${avatarBg[lead.status]}`}>
      {initial}
    </div>
  )
}

function LeadRow({
  lead,
  selected,
  assignedMember,
  onToggle,
  onView,
  onEdit,
  onDelete,
  onToggleFavorite,
}: {
  lead: DbLead
  selected: boolean
  assignedMember?: DbOrgMember | null
  onToggle: () => void
  onView: () => void
  onEdit: () => void
  onDelete?: () => void
  onToggleFavorite: () => void
}) {
  const s = statusConfig[lead.status]
  const initial = lead.name.trim().charAt(0).toUpperCase()

  return (
    <div className={`px-5 py-3 flex items-center gap-3 hover:bg-muted/20 transition-colors group ${selected ? 'bg-brand-blue/3' : ''}`}>
      <button onClick={onToggle} className="flex-shrink-0 w-9 flex justify-center">
        {selected
          ? <CheckSquare size={15} className="text-brand-blue" />
          : <Square size={15} className="text-muted-foreground/40 group-hover:text-muted-foreground transition-colors" />
        }
      </button>

      {/* Avatar */}
      <LeadAvatar lead={lead} initial={initial} />

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          {/* Estrela favoritar — sempre visivel, click stop propagation pra nao abrir o lead */}
          <button
            onClick={(e) => { e.stopPropagation(); onToggleFavorite() }}
            className={`flex-shrink-0 p-0.5 rounded transition-all hover:scale-110 ${
              lead.is_favorite
                ? 'text-amber-400 drop-shadow-[0_0_4px_rgba(251,191,36,0.5)]'
                : 'text-muted-foreground/30 hover:text-amber-400'
            }`}
            title={lead.is_favorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
            aria-label={lead.is_favorite ? 'Remover favorito' : 'Marcar favorito'}
          >
            <Star size={15} weight={lead.is_favorite ? 'fill' : 'regular'} />
          </button>
          <button
            onClick={onView}
            className="font-semibold text-sm truncate hover:text-brand-blue hover:underline underline-offset-2 transition-colors text-left"
            title="Ver detalhes do lead"
          >
            {lead.name}
          </button>
          <LeadScoreBadge score={lead.lead_score} size="sm" />
          {lead.cnpj && (
            <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-blue-100 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400 flex-shrink-0 font-medium" title={`CNPJ: ${lead.cnpj}`}>
              CNPJ ✓
            </span>
          )}
          {lead.source === 'manual' && (
            <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-violet-100 dark:bg-violet-950/40 text-violet-700 dark:text-violet-400 flex-shrink-0 font-medium" title="Contato manual — não consumiu cota">
              contato
            </span>
          )}
          {lead.source === 'form' && (
            <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-brand-blue/10 text-brand-blue dark:text-blue-400 flex-shrink-0 font-medium flex items-center gap-0.5" title="Lead capturado via formulário">
              <FileText size={9} weight="fill" />
              form
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 mt-0.5 flex-wrap">
          {lead.category && (
            <span className="text-xs text-muted-foreground capitalize">{lead.category}</span>
          )}
          {(lead.city || lead.address) && (
            <span className="text-xs text-muted-foreground/60 flex items-center gap-0.5">
              <MapPin size={10} />
              {lead.city ?? lead.address?.split(',').slice(-2).join(',').trim()}
            </span>
          )}
          {lead.tags && lead.tags.length > 0 && (
            <div className="flex gap-1">
              {lead.tags.slice(0, 2).map(tag => (
                <span key={tag} className="text-[10px] px-1.5 py-0.5 rounded-full bg-brand-cyan/10 text-brand-cyan font-medium">
                  {tag}
                </span>
              ))}
              {lead.tags.length > 2 && (
                <span className="text-[10px] text-muted-foreground/60">+{lead.tags.length - 2}</span>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="w-40 hidden sm:flex flex-col gap-0.5">
        {lead.phone && (
          <a href={`tel:${lead.phone}`} className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1.5 truncate transition-colors">
            <Phone size={11} className="flex-shrink-0" />
            <span className="truncate">{lead.phone}</span>
          </a>
        )}
        {lead.email && (
          <a href={`mailto:${lead.email}`} className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1.5 truncate transition-colors">
            <EnvelopeSimple size={11} className="flex-shrink-0" />
            <span className="truncate">{lead.email}</span>
          </a>
        )}
        {!lead.phone && !lead.email && lead.website && (
          <a href={lead.website} target="_blank" rel="noopener noreferrer" className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1.5 truncate transition-colors">
            <Globe size={11} className="flex-shrink-0" />
            <span className="truncate">{lead.website.replace(/^https?:\/\//, '')}</span>
          </a>
        )}
        {!lead.phone && !lead.email && !lead.website && (
          <span className="text-xs text-muted-foreground/40 italic">sem contato</span>
        )}
      </div>

      <div className="w-20 hidden md:flex items-center gap-1.5">
        {lead.rating ? (
          <div className="flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-100 dark:border-amber-900/30">
            <Star size={11} weight="fill" className="text-amber-400 flex-shrink-0" />
            <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">{lead.rating.toFixed(1)}</span>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground/40">—</span>
        )}
      </div>

      <div className="w-28 hidden lg:flex items-center justify-end gap-2">
        {assignedMember && (
          <MemberAvatar
            name={assignedMember.name}
            avatarUrl={assignedMember.avatar_url}
            size="xs"
            showName={false}
            className="flex-shrink-0 opacity-70"
          />
        )}
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold ${s.bg} ${s.text}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${s.dot} flex-shrink-0`} />
          {s.label}
        </span>
      </div>

      {/* Row actions — visíveis no hover */}
      <div className="w-16 flex items-center justify-end gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
        <button
          onClick={onEdit}
          className="p-1.5 rounded-lg text-muted-foreground hover:text-brand-blue hover:bg-brand-blue/10 transition-colors"
          title="Editar"
        >
          <PencilSimple size={14} />
        </button>
        {onDelete && (
        <button
          onClick={onDelete}
          className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
          title="Excluir"
        >
          <Trash size={14} />
        </button>
        )}
      </div>
    </div>
  )
}
