import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Newspaper, Plus, Sparkle, PencilSimple, Trash, Eye, EyeSlash, CircleNotch, ArrowSquareOut } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import type { DbBlogPost } from '@/shared/types/database'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CustomSelect } from '@/shared/ui/custom-select'
import { useAlertDialog } from '@/shared/ui/alert-dialog'
import { BlogPostEditor, type GeneratedDraft } from './components/BlogPostEditor'
import { GenerateBlogPostDialog } from './components/GenerateBlogPostDialog'
import { PaginationControls } from '@/shared/ui/pagination-controls'

const PAGE_SIZE = 10

export default function AdminBlog() {
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all')
  const [page, setPage] = useState(1)
  const [editingPost, setEditingPost] = useState<DbBlogPost | null>(null)
  const [creatingDraft, setCreatingDraft] = useState<GeneratedDraft | null>(null)
  const [showEditor, setShowEditor] = useState(false)
  const [showGenerate, setShowGenerate] = useState(false)
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set())

  // Reseta a paginação sempre que um filtro muda -- senão a página 3 de uma
  // busca anterior ficaria selecionada indevidamente numa busca nova.
  useEffect(() => { setPage(1) }, [search, statusFilter])

  const searchTerm = search.trim()

  const { data: queryResult, isLoading, isFetching } = useQuery<{ posts: DbBlogPost[]; total: number }>({
    queryKey: ['admin-blog-posts', searchTerm, statusFilter, page],
    queryFn: async () => {
      const offset = (page - 1) * PAGE_SIZE
      let q = supabase.from('blog_posts')
        .select('*', { count: 'exact' })
        .order('date', { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1)
      if (searchTerm) q = q.ilike('title', `%${searchTerm}%`)
      if (statusFilter !== 'all') q = q.eq('published', statusFilter === 'published')
      const { data, error, count } = await q
      if (error) throw error
      return { posts: (data ?? []) as DbBlogPost[], total: count ?? (data ?? []).length }
    },
    placeholderData: prev => prev,
  })
  const posts = queryResult?.posts ?? []
  const totalCount = queryResult?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  // Corrige `page` automaticamente se ficar maior que o total de páginas --
  // acontece quando uma exclusão (ou o Realtime de outra aba) esvazia a
  // última página exibida. Mesmo padrão de Radar.tsx e LeadGroupDetail.tsx.
  useEffect(() => { if (page > totalPages) setPage(totalPages) }, [page, totalPages])

  function invalidate() {
    qc.invalidateQueries({ queryKey: ['admin-blog-posts'] })
  }

  // Tempo real -- reflete ao vivo criação/edição/exclusão feita em outra
  // aba/sessão (outro admin, ou o cron semanal publicando um post novo em
  // segundo plano) sem precisar de refresh manual.
  useEffect(() => {
    const channel = supabase
      .channel('admin-blog-posts')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'blog_posts' }, () => {
        invalidate()
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function togglePublished(post: DbBlogPost) {
    if (pendingIds.has(post.id)) return
    setPendingIds(prev => new Set(prev).add(post.id))
    try {
      const { error } = await supabase.from('blog_posts').update({ published: !post.published }).eq('id', post.id)
      if (error) { toast.error(error.message); return }
      toast.success(post.published ? 'Post despublicado' : 'Post republicado')
      invalidate()
    } finally {
      setPendingIds(prev => { const next = new Set(prev); next.delete(post.id); return next })
    }
  }

  async function deletePost(post: DbBlogPost) {
    if (pendingIds.has(post.id)) return
    setPendingIds(prev => new Set(prev).add(post.id))
    try {
      const { error } = await supabase.from('blog_posts').delete().eq('id', post.id)
      if (error) { toast.error(error.message); return }
      toast.success('Post excluído permanentemente')
      invalidate()
    } finally {
      setPendingIds(prev => { const next = new Set(prev); next.delete(post.id); return next })
    }
  }

  function openNew() {
    setEditingPost(null); setCreatingDraft(null); setShowEditor(true)
  }
  function openEdit(post: DbBlogPost) {
    setEditingPost(post); setCreatingDraft(null); setShowEditor(true)
  }
  function handleGenerated(draft: GeneratedDraft) {
    setEditingPost(null); setCreatingDraft(draft); setShowEditor(true)
  }

  return (
    <div className="max-w-4xl space-y-5">
      {dialog}

      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center">
            <Newspaper size={20} weight="fill" className="text-cyan-500" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Blog</h1>
            <p className="text-sm text-muted-foreground">
              {totalCount === 0 ? 'Nenhum post' : `${totalCount} post${totalCount !== 1 ? 's' : ''}`}
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setShowGenerate(true)}>
            <Sparkle size={14} /> Gerar com IA
          </Button>
          <Button onClick={openNew}>
            <Plus size={14} /> Novo post
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Buscar por título..."
          className="max-w-xs"
        />
        <CustomSelect
          value={statusFilter}
          onValueChange={v => setStatusFilter(v as 'all' | 'published' | 'draft')}
          options={[
            { value: 'all', label: 'Todos os status' },
            { value: 'published', label: 'Publicados' },
            { value: 'draft', label: 'Rascunhos' },
          ]}
          size="sm"
          className="w-44"
        />
        {isFetching && !isLoading && (
          <CircleNotch size={14} className="animate-spin text-muted-foreground/50 self-center" />
        )}
      </div>

      <div className="bg-card border rounded-2xl overflow-hidden">
        {isLoading ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : posts.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">Nenhum post encontrado</div>
        ) : (
          <div className="divide-y">
            {posts.map(post => (
              <div key={post.id} className="px-5 py-3 flex items-center gap-3 text-sm">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-semibold truncate">{post.title}</p>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${post.published ? 'bg-green-500/10 text-green-600' : 'bg-muted text-muted-foreground'}`}>
                      {post.published ? 'Publicado' : 'Rascunho'}
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {post.category} · {new Date(post.date).toLocaleDateString('pt-BR')}
                  </p>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  {post.published && (
                    <Button size="sm" variant="ghost" asChild title="Ver no blog">
                      <a href={`/blog/${post.slug}/`} target="_blank" rel="noopener noreferrer">
                        <ArrowSquareOut size={12} />
                      </a>
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={pendingIds.has(post.id)} onClick={() => togglePublished(post)} title={post.published ? 'Despublicar' : 'Republicar'}>
                    {post.published ? <EyeSlash size={12} /> : <Eye size={12} />}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => openEdit(post)} title="Editar post">
                    <PencilSimple size={12} />
                  </Button>
                  <Button
                    size="sm" variant="outline" disabled={pendingIds.has(post.id)}
                    onClick={() => confirm({
                      title: 'Excluir permanentemente?',
                      description: `"${post.title}" será apagado do banco de dados — não pode ser desfeito. Pra só tirar do ar mantendo o histórico, use "Despublicar".`,
                      confirmLabel: 'Excluir',
                      variant: 'destructive',
                      onConfirm: () => deletePost(post),
                    })}
                    title="Excluir permanentemente"
                  >
                    <Trash size={12} />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Fora do ternário de cima de propósito -- se ficar em cima só do
            branch "com posts", uma exclusão que esvazia a página atual (ou o
            Realtime de outra aba/sessão invalidando a query com o mesmo
            `page`) faz `posts` cair pra 0 sem que `page` seja corrigido,
            escondendo o único jeito de voltar pra uma página válida junto
            com a lista. Mesmo padrão de AdminAudit.tsx (Task 1) -- o
            componente já retorna null sozinho quando totalPages <= 1. */}
        <PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />
      </div>

      <BlogPostEditor
        open={showEditor}
        post={editingPost}
        draft={creatingDraft}
        onClose={() => setShowEditor(false)}
        onSaved={() => { invalidate(); setShowEditor(false) }}
      />
      <GenerateBlogPostDialog
        open={showGenerate}
        onClose={() => setShowGenerate(false)}
        onGenerated={handleGenerated}
      />
    </div>
  )
}
