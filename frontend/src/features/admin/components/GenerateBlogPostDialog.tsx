import { useState } from 'react'
import { toast } from 'sonner'
import { Sparkle, CircleNotch } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import type { GeneratedDraft } from './BlogPostEditor'

export function GenerateBlogPostDialog({ open, onClose, onGenerated }: {
  open: boolean
  onClose: () => void
  onGenerated: (draft: GeneratedDraft) => void
}) {
  const [topic, setTopic] = useState('')
  const [notes, setNotes] = useState('')
  const [generating, setGenerating] = useState(false)

  function reset() {
    setTopic(''); setNotes('')
  }

  async function handleGenerate() {
    if (!topic.trim()) {
      toast.error('Descreva o tema do artigo')
      return
    }
    setGenerating(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const token = session?.access_token
      if (!token) throw new Error('Sessão expirada — faça login de novo')

      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/generate-blog-post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ mode: 'manual', topic: topic.trim(), notes: notes.trim() || undefined }),
      })
      const json = await res.json()
      if (!res.ok || json.error) throw new Error(json.error ?? 'Erro ao gerar artigo')
      toast.success('Artigo gerado — revise antes de salvar')
      onGenerated(json.post as GeneratedDraft)
      reset()
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao gerar artigo')
    } finally {
      setGenerating(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) { reset(); onClose() } }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Gerar post com IA</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            A IA pesquisa na web e escreve um artigo completo sobre o tema — o resultado abre no editor pra você revisar antes de salvar. Nada é publicado automaticamente.
          </p>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Tema do artigo</label>
            <Input value={topic} onChange={e => setTopic(e.target.value)} placeholder="Ex: Como usar WhatsApp Business API em 2026" disabled={generating} />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold">Notas (opcional)</label>
            <textarea
              value={notes} onChange={e => setNotes(e.target.value)} rows={4} disabled={generating}
              className="w-full rounded-lg border bg-background px-3 py-2 text-xs resize-y"
              placeholder="Pontos específicos que devem aparecer no artigo"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={generating}>Cancelar</Button>
          <Button onClick={handleGenerate} disabled={generating}>
            {generating ? <CircleNotch size={14} className="animate-spin" /> : <Sparkle size={14} />}
            {generating ? 'Gerando...' : 'Gerar artigo'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
