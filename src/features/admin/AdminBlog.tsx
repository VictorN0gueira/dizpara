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

const PAGE_SIZE = 10

export default function AdminBlog() {
  const qc = useQueryClient()
  const { confirm, dialog } = useAlertDialog()
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [editingPost, setEditingPost] = useState<DbBlogPost | null>(null)
  const [creatingDraft, setCreatingDraft] = useState<GeneratedDraft | null>(null)
  const [showEditor, setShowEditor] = useState(false)
  const [showGenerate, setShowGenerate] = useState(false)
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set())

  // Reseta a paginação sempre que um filtro muda -- senão "carregar mais" de
  // uma busca anterior ficaria acumulado indevidamente numa busca nova.
  useEffect(() => { setLimit(PAGE_SIZE) }, [search, statusFilter])

  const searchTerm = search.trim()

  const { data: queryResult, isLoading, isFetching } = useQuery<{ posts: DbBlogPost[]; total: number }>({
    queryKey: ['admin-blog-posts', searchTerm, statusFilter, limit],
    queryFn: async () => {
      let q = supabase.from('blog_posts')
        .select('*', { count: 'exact' })
        .order('date', { ascending: false })
        .limit(limit)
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
  const isAtLimit = posts.length >= limit && posts.length < totalCount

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
              {totalCount === 0 ? 'Nenhum post' : isAtLimit ? `${posts.length}+ de ${totalCount} posts` : `${totalCount} post${totalCount !== 1 ? 's' : ''}`}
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
      </div>

      <div className="bg-card border rounded-2xl overflow-hidden">
        {isLoading ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : posts.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">Nenhum post encontrado</div>
        ) : (
          <>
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
            {isAtLimit && (
              <div className="px-5 py-4 border-t flex items-center justify-center gap-3">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLimit(l => l + PAGE_SIZE)}
                  disabled={isFetching}
                >
                  {isFetching ? <CircleNotch size={13} className="animate-spin" /> : null}
                  Carregar {PAGE_SIZE} mais
                </Button>
                <span className="text-[11px] text-muted-foreground">{posts.length} de {totalCount} exibidos</span>
              </div>
            )}
          </>
        )}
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
