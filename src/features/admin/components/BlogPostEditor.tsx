import { useEffect, useState } from 'react'
import DOMPurify from 'dompurify'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Link from '@tiptap/extension-link'
import Image from '@tiptap/extension-image'
import { toast } from 'sonner'
import { Check, CircleNotch, Eye, PencilSimple } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import type { DbBlogPost } from '@/shared/types/database'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { BlogEditorToolbar } from './BlogEditorToolbar'
import { BlogImageUpload } from './BlogImageUpload'
import { BlogPostView, type BlogPostData } from '@/features/legal/BlogPostView'

const COLOR_OPTIONS = [
  { value: '#09C0E0', label: 'Ciano' },
  { value: '#008BFE', label: 'Azul' },
  { value: '#BCE34F', label: 'Verde-limão' },
  { value: '#0A0A93', label: 'Navy' },
  { value: '#25d366', label: 'Verde' },
  { value: '#E67E22', label: 'Laranja' },
  { value: '#9B59B6', label: 'Roxo' },
]

// Dados que a geração por IA (GenerateBlogPostDialog) devolve pra pré-popular
// o formulário — não vem gravado no banco ainda, então não tem id/published.
export interface GeneratedDraft {
  slug: string
  category: string
  title: string
  excerpt: string
  read_time: string
  date: string
  color: string
  content: string
  source_url: string | null
}

export function BlogPostEditor({ open, post, draft, onClose, onSaved }: {
  open: boolean
  post: DbBlogPost | null
  draft?: GeneratedDraft | null
  onClose: () => void
  onSaved: () => void
}) {
  const isEdit = !!post
  const [slug, setSlug] = useState('')
  const [category, setCategory] = useState('')
  const [title, setTitle] = useState('')
  const [excerpt, setExcerpt] = useState('')
  const [readTime, setReadTime] = useState('5 min')
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [color, setColor] = useState(COLOR_OPTIONS[0].value)
  const [sourceUrl, setSourceUrl] = useState('')
  const [coverImageUrl, setCoverImageUrl] = useState('')
  const [coverImageAlt, setCoverImageAlt] = useState('')
  const [published, setPublished] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [tab, setTab] = useState<'editar' | 'previa'>('editar')

  const editor = useEditor({
    extensions: [StarterKit, Link.configure({ openOnClick: false }), Image],
    content: '',
  })

  // Sincroniza o form sempre que abre pra editar um post diferente, criar um
  // novo do zero, ou receber um rascunho gerado por IA — useEffect keyed no
  // identificador relevante de cada caso, mesmo padrão de TemplateModal
  // (AdminCampaigns.tsx).
  useEffect(() => {
    if (!open) return
    if (post) {
      setSlug(post.slug); setCategory(post.category); setTitle(post.title)
      setExcerpt(post.excerpt); setReadTime(post.read_time); setDate(post.date)
      setColor(post.color); setSourceUrl(post.source_url ?? '')
      setCoverImageUrl(post.cover_image_url ?? ''); setCoverImageAlt(post.cover_image_alt ?? '')
      setPublished(post.published)
      editor?.commands.setContent(post.content)
    } else if (draft) {
      setSlug(draft.slug); setCategory(draft.category); setTitle(draft.title)
      setExcerpt(draft.excerpt); setReadTime(draft.read_time); setDate(draft.date)
      setColor(draft.color); setSourceUrl(draft.source_url ?? '')
      setCoverImageUrl(''); setCoverImageAlt(''); setPublished(false)
      editor?.commands.setContent(draft.content)
    } else {
      setSlug(''); setCategory(''); setTitle(''); setExcerpt('')
      setReadTime('5 min'); setDate(new Date().toISOString().slice(0, 10))
      setColor(COLOR_OPTIONS[0].value); setSourceUrl('')
      setCoverImageUrl(''); setCoverImageAlt(''); setPublished(false)
      editor?.commands.setContent('')
    }
    setTab('editar')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, post?.id, draft])

  function slugify(text: string): string {
    return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  }

  const previewPost: BlogPostData = {
    slug: slug || 'previa', category: category || 'Categoria', title: title || 'Título do post',
    excerpt: excerpt || 'Resumo do post...', readTime: readTime || '5 min', date,
    color, content: editor?.getHTML() ?? '', sourceUrl: sourceUrl || undefined,
    coverImageUrl: coverImageUrl || undefined, coverImageAlt: coverImageAlt || undefined,
  }

  async function submit() {
    const content = editor?.getHTML() ?? ''
    if (!title.trim() || !category.trim() || !excerpt.trim() || !content || (editor?.isEmpty ?? true)) {
      toast.error('Título, categoria, excerto e conteúdo são obrigatórios')
      return
    }
    const finalSlug = slug.trim() || slugify(title)
    setSubmitting(true)
    try {
      const payload = {
        slug: finalSlug, category: category.trim(), title: title.trim(),
        excerpt: excerpt.trim(), read_time: readTime.trim() || '5 min', date,
        color, content: DOMPurify.sanitize(content, { ADD_ATTR: ['target'] }), source_url: sourceUrl.trim() || null,
        cover_image_url: coverImageUrl.trim() || null, cover_image_alt: coverImageAlt.trim() || null,
        published,
      }
      if (isEdit && post) {
        const { error } = await supabase.from('blog_posts').update(payload).eq('id', post.id)
        if (error) throw error
        toast.success('Post atualizado')
      } else {
        const { error } = await supabase.from('blog_posts').insert(payload)
        if (error) throw error
        toast.success('Post criado')
      }
      onSaved()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao salvar')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? 'Editar post' : 'Novo post'}</DialogTitle>
        </DialogHeader>

        <div className="flex gap-2 border-b mb-4">
          <button type="button" onClick={() => setTab('editar')} className={`px-3 py-2 text-sm font-semibold flex items-center gap-1.5 border-b-2 ${tab === 'editar' ? 'border-brand-blue text-brand-blue' : 'border-transparent text-muted-foreground'}`}>
            <PencilSimple size={14} /> Editar
          </button>
          <button type="button" onClick={() => setTab('previa')} className={`px-3 py-2 text-sm font-semibold flex items-center gap-1.5 border-b-2 ${tab === 'previa' ? 'border-brand-blue text-brand-blue' : 'border-transparent text-muted-foreground'}`}>
            <Eye size={14} /> Prévia
          </button>
        </div>

        {tab === 'previa' ? (
          <div className="theme-force-light border rounded-2xl overflow-hidden bg-white">
            <BlogPostView post={previewPost} showBackLink={false} showCta={false} />
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-semibold">Título</label>
                <Input value={title} onChange={e => setTitle(e.target.value)} placeholder="Título do artigo" />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold">Slug (opcional — gerado do título se em branco)</label>
                <Input value={slug} onChange={e => setSlug(e.target.value)} placeholder="titulo-em-kebab-case" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-xs font-semibold">Categoria</label>
                  <Input value={category} onChange={e => setCategory(e.target.value)} placeholder="Ex: Estratégia" />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold">Tempo de leitura</label>
                  <Input value={readTime} onChange={e => setReadTime(e.target.value)} placeholder="5 min" />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold">Excerto</label>
                <textarea
                  value={excerpt} onChange={e => setExcerpt(e.target.value)} rows={3}
                  className="w-full rounded-lg border bg-background px-3 py-2 text-xs resize-y"
                  placeholder="Resumo curto exibido na listagem do blog"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-xs font-semibold">Data</label>
                  <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold">Cor</label>
                  <select
                    value={color} onChange={e => setColor(e.target.value)}
                    className="w-full h-9 rounded-lg border bg-background px-2 text-sm"
                  >
                    {COLOR_OPTIONS.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold">Fonte original (opcional)</label>
                <Input value={sourceUrl} onChange={e => setSourceUrl(e.target.value)} placeholder="https://..." />
              </div>
              <BlogImageUpload value={coverImageUrl} onChange={setCoverImageUrl} label="Imagem de capa" />
              {coverImageUrl && (
                <div className="space-y-1">
                  <label className="text-xs font-semibold">Texto alternativo da capa</label>
                  <Input value={coverImageAlt} onChange={e => setCoverImageAlt(e.target.value)} placeholder="Descrição da imagem para acessibilidade" />
                </div>
              )}
              <label className="flex items-center gap-2 text-sm cursor-pointer pt-1">
                <input type="checkbox" checked={published} onChange={e => setPublished(e.target.checked)} />
                Publicado (visível no blog público)
              </label>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold">Conteúdo</label>
              <div className="border rounded-lg overflow-hidden">
                <BlogEditorToolbar editor={editor} />
                <EditorContent editor={editor} className="prose-blog p-3 min-h-[300px] max-h-[400px] overflow-y-auto text-sm" />
              </div>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>Cancelar</Button>
          <Button onClick={submit} disabled={submitting}>
            {submitting ? <CircleNotch size={14} className="animate-spin" /> : <Check size={14} />} Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
