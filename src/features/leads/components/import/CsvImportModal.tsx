import { useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import {
  X,
  UploadSimple,
  DownloadSimple,
  CheckCircle,
  Warning,
  CircleNotch,
} from '@phosphor-icons/react'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { type CsvRow, parseCSV, downloadCsvTemplate } from './csvParsing'
import { importLeadsBatch } from './importLeadsBatch'

// Extraído de Leads.tsx (Fase 1.2 do plano de melhorias) — comportamento
// idêntico, só movido pra arquivo próprio.
export function CsvImportModal({ onClose, onSuccess }: { onClose: () => void; onSuccess: () => void }) {
  const { org, isOverStorageCap, isNearStorageCap } = useOrg()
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
    const result = await importLeadsBatch(rows, org.id)
    setImporting(false)
    setDone(result)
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
