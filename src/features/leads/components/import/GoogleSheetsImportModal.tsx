import { useState } from 'react'
import { createPortal } from 'react-dom'
import {
  X,
  GoogleLogo,
  CheckCircle,
  Warning,
  CircleNotch,
} from '@phosphor-icons/react'
import { useOrg } from '@/app/providers/OrgContext'
import { supabase } from '@/shared/lib/supabase'
import { Button } from '@/shared/ui/button'
import { type CsvRow, parseCSV } from './csvParsing'
import { importLeadsBatch } from './importLeadsBatch'

// Extraído de Leads.tsx (Fase 1.2 do plano de melhorias) — comportamento
// idêntico, só movido pra arquivo próprio.
export function GoogleSheetsImportModal({ onClose, onSuccess }: { onClose: () => void; onSuccess: () => void }) {
  const { org, isOverStorageCap, isNearStorageCap } = useOrg()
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
      // Fase 9 da mega-auditoria (ALTO): usava a anon key pública em vez do
      // token de sessão real — fetch-sheet exige JWT de USUÁRIO (userClient.
      // auth.getUser(jwt)), que a anon key nunca satisfaz. Feature 100%
      // quebrada em produção: todo usuário real recebia "Sessão inválida".
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/fetch-sheet`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token ?? ''}`,
          apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
        },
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
    const result = await importLeadsBatch(rows, org.id)
    setImporting(false)
    setDone(result)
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
                {done.skipped > 0 && (
                  <p className="text-sm text-muted-foreground">
                    {done.skipped} ignorados (erro ou duplicata{(isOverStorageCap || isNearStorageCap) ? ' — ou a base de leads pode ter atingido o limite' : ''})
                  </p>
                )}
                {isOverStorageCap && done.skipped > 0 && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    Sua base de leads está no limite do plano. Libere espaço ou faça upgrade pra importar o restante.
                  </p>
                )}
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
