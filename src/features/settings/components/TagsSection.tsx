import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  Tag as TagIcon, PencilSimple, Trash, Check, X, CircleNotch, Plus,
} from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { fetchOrgTagsWithCounts } from '@/shared/lib/tags'
import { invalidateSmartLists } from '@/shared/lib/invalidate'
import { useOrg } from '@/app/providers/OrgContext'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { useAlertDialog } from '@/shared/ui/alert-dialog'

interface TagStat { tag: string; count: number }

export function TagsSection() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const [editing, setEditing] = useState<{ old: string; new: string } | null>(null)
  const [creating, setCreating] = useState(false)
  const [newTagName, setNewTagName] = useState('')
  const { confirm, dialog } = useAlertDialog()

  const { data: tags = [], isLoading } = useQuery<TagStat[]>({
    queryKey: ['leads-tags-detailed', org?.id],
    queryFn: fetchOrgTagsWithCounts,
    enabled: !!org?.id,
  })

  function invalidateAll() {
    qc.invalidateQueries({ queryKey: ['leads-tags-detailed'] })
    qc.invalidateQueries({ queryKey: ['leads-tags'] })
    qc.invalidateQueries({ queryKey: ['leads'] })
    invalidateSmartLists(qc)
  }

  const createMutation = useMutation({
    mutationFn: async (name: string) => {
      const trimmed = name.trim()
      if (!trimmed) throw new Error('Nome da tag não pode ficar vazio')
      if (trimmed.length > 50) throw new Error('Nome da tag deve ter no máximo 50 caracteres')
      // Checa duplicata case-insensitive ANTES do insert pra dar mensagem amigável
      const existsLocal = tags.some(t => t.tag.toLowerCase() === trimmed.toLowerCase())
      if (existsLocal) throw new Error('Essa tag já existe')
      const { error } = await supabase.from('tags').insert({ org_id: org!.id, name: trimmed })
      if (error) {
        // 23505 = unique violation
        if (error.code === '23505') throw new Error('Essa tag já existe')
        throw error
      }
    },
    onSuccess: () => {
      toast.success('Tag criada')
      invalidateAll()
      setCreating(false)
      setNewTagName('')
    },
    onError: (e: Error) => toast.error(e.message || 'Erro ao criar tag'),
  })

  const renameMutation = useMutation({
    mutationFn: async ({ oldName, newName }: { oldName: string; newName: string }) => {
      // RPC custom não está no Database generic — usa cast cirúrgico (supabase as any) pra contornar o tipo
      const { data, error } = await supabase.rpc('rename_tag', { p_old: oldName, p_new: newName })
      if (error) throw error
      return (data ?? 0) as number
    },
    onSuccess: (count) => {
      toast.success(`Tag renomeada em ${count} lead${count !== 1 ? 's' : ''}`)
      invalidateAll()
      setEditing(null)
    },
    onError: (e: Error) => toast.error(e.message || 'Erro ao renomear'),
  })

  const deleteMutation = useMutation({
    mutationFn: async (tag: string) => {
      const { data, error } = await supabase.rpc('delete_tag', { p_tag: tag })
      if (error) throw error
      return { count: (data ?? 0) as number, tag }
    },
    onSuccess: ({ count, tag }) => {
      toast.success(`Tag "${tag}" removida de ${count} lead${count !== 1 ? 's' : ''}`)
      invalidateAll()
    },
    onError: (e: Error) => toast.error(e.message || 'Erro ao excluir'),
  })

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      {dialog}
      <div className="px-6 py-4 border-b flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Tags</p>
          <p className="text-[11px] text-muted-foreground/70 mt-0.5">
            Crie, renomeie ou exclua tags. Renomear/excluir afeta todos os leads que usam a tag.
          </p>
        </div>
        <div className="flex items-center gap-3 flex-shrink-0">
          <span className="text-xs text-muted-foreground tabular-nums">
            {tags.length} tag{tags.length !== 1 ? 's' : ''}
          </span>
          <Button size="sm" variant="outline" onClick={() => setCreating(true)} disabled={creating}>
            <Plus size={13} /> Criar tag
          </Button>
        </div>
      </div>

      {creating && (
        <div className="px-6 py-3 border-b bg-muted/20 flex items-center gap-2">
          <TagIcon size={14} className="text-brand-cyan flex-shrink-0" weight="fill" />
          <Input
            autoFocus
            value={newTagName}
            onChange={e => setNewTagName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && newTagName.trim()) createMutation.mutate(newTagName)
              else if (e.key === 'Escape') { setCreating(false); setNewTagName('') }
            }}
            placeholder="Nome da nova tag (ex: vip, parceiro, hot-lead...)"
            className="flex-1 h-9 text-sm"
          />
          <Button
            size="sm"
            onClick={() => createMutation.mutate(newTagName)}
            disabled={!newTagName.trim() || createMutation.isPending}
          >
            <Check size={13} /> Criar
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { setCreating(false); setNewTagName('') }}>
            <X size={13} />
          </Button>
        </div>
      )}

      {isLoading ? (
        <div className="py-10 flex justify-center">
          <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
        </div>
      ) : tags.length === 0 ? (
        <div className="py-10 text-center text-sm text-muted-foreground">
          <TagIcon size={28} className="mx-auto text-muted-foreground/30 mb-2" />
          Nenhuma tag criada ainda.
          <p className="text-xs text-muted-foreground/60 mt-1">
            Tags aparecem aqui assim que forem adicionadas a um lead.
          </p>
        </div>
      ) : (
        <div className="divide-y">
          {tags.map(({ tag, count }) => {
            const isEditing = editing?.old === tag
            return (
              <div key={tag} className="px-6 py-3 flex items-center gap-3">
                {isEditing ? (
                  (() => {
                    const newTrimmed = editing.new.trim()
                    const conflictsWithExisting = tags.some(
                      t => t.tag.toLowerCase() === newTrimmed.toLowerCase() && t.tag !== editing.old
                    )
                    return (
                      <>
                        <div className="flex-1 space-y-1">
                          <Input
                            autoFocus
                            value={editing.new}
                            onChange={e => setEditing({ ...editing, new: e.target.value })}
                            onKeyDown={e => {
                              if (e.key === 'Enter' && newTrimmed && newTrimmed !== editing.old && !conflictsWithExisting && !renameMutation.isPending) {
                                renameMutation.mutate({ oldName: editing.old, newName: newTrimmed })
                              } else if (e.key === 'Escape') {
                                setEditing(null)
                              }
                            }}
                            className={`h-9 text-sm ${conflictsWithExisting ? 'border-destructive focus-visible:ring-destructive' : ''}`}
                          />
                          {conflictsWithExisting && (
                            <p className="text-xs text-destructive">Já existe uma tag com esse nome</p>
                          )}
                        </div>
                        <Button
                          size="sm"
                          onClick={() => renameMutation.mutate({ oldName: editing.old, newName: newTrimmed })}
                          disabled={!newTrimmed || newTrimmed === editing.old || conflictsWithExisting || renameMutation.isPending}
                        >
                          <Check size={13} /> Salvar
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                          <X size={13} />
                        </Button>
                      </>
                    )
                  })()
                ) : (
                  <>
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-brand-cyan/10 text-brand-cyan text-xs font-medium border border-brand-cyan/20">
                      <TagIcon size={9} weight="fill" /> {tag}
                    </span>
                    <span className="text-xs text-muted-foreground flex-1">
                      em <span className="font-semibold text-foreground">{count}</span> lead{count !== 1 ? 's' : ''}
                    </span>
                    <button
                      onClick={() => setEditing({ old: tag, new: tag })}
                      className="p-1.5 rounded-lg text-muted-foreground hover:text-brand-blue hover:bg-brand-blue/10 transition-colors"
                      title="Renomear"
                    >
                      <PencilSimple size={13} />
                    </button>
                    <button
                      onClick={() => confirm({
                        title: `Remover a tag "${tag}"?`,
                        description: `A tag será removida de todos os ${count} lead${count !== 1 ? 's' : ''} que a contêm. Os leads em si NÃO serão excluídos.`,
                        confirmLabel: 'Remover tag',
                        variant: 'destructive',
                        onConfirm: () => deleteMutation.mutate(tag),
                      })}
                      className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                      title="Excluir"
                    >
                      <Trash size={13} />
                    </button>
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
