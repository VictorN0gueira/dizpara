import { useEffect, useState } from 'react'
import { ArrowRight, Clock } from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import PublicLayout from '@/shared/components/layout/PublicLayout'
import { useMeta } from '@/shared/hooks/useMeta'
import type { BlogPostData } from './BlogPostView'

// Formato retornado pelo Supabase REST (snake_case)
interface DbBlogPost {
  slug: string
  category: string
  title: string
  excerpt: string
  read_time: string
  date: string
  color: string
  content: string
  source_url?: string
  cover_image_url?: string
  cover_image_alt?: string
}

function mapDbPost(row: DbBlogPost): BlogPostData {
  return {
    slug: row.slug,
    category: row.category,
    title: row.title,
    excerpt: row.excerpt,
    readTime: row.read_time,
    date: row.date,
    color: row.color,
    content: row.content,
    sourceUrl: row.source_url ?? undefined,
    coverImageUrl: row.cover_image_url ?? undefined,
    coverImageAlt: row.cover_image_alt ?? undefined,
  }
}

const PAGE_SIZE = 6

async function fetchPostsFromDB(limit: number): Promise<{ posts: BlogPostData[]; total: number }> {
  const url = `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/blog_posts?published=eq.true&order=date.desc&limit=${limit}&select=slug,category,title,excerpt,read_time,date,color,content,source_url,cover_image_url,cover_image_alt`
  const res = await fetch(url, {
    headers: {
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
      Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
      Prefer: 'count=exact',
    },
  })
  if (!res.ok) throw new Error('DB fetch failed')
  const rows: DbBlogPost[] = await res.json()
  // Content-Range: "0-5/23" -- total vem depois da barra, independente do limit aplicado.
  const contentRange = res.headers.get('content-range')
  const total = contentRange ? Number(contentRange.split('/')[1]) : rows.length
  return { posts: rows.map(mapDbPost), total: Number.isFinite(total) ? total : rows.length }
}

export default function BlogPage() {
  useMeta({
    title: 'Blog — Prospecção B2B, Leads e WhatsApp Marketing',
    description: 'Artigos práticos sobre prospecção B2B, captura de leads do Google Maps, WhatsApp marketing, campanhas de e-mail e automação de vendas para PMEs brasileiras.',
    canonical: 'https://dizpara.com/blog',
    structuredData: {
      '@type': 'Blog',
      name: 'Blog DizPara',
      url: 'https://dizpara.com/blog',
      description: 'Artigos sobre prospecção B2B, captura de leads e automação de vendas para PMEs brasileiras.',
      publisher: { '@type': 'Organization', name: 'DizPara', url: 'https://dizpara.com' },
      inLanguage: 'pt-BR',
    },
  })

  useEffect(() => { window.scrollTo(0, 0) }, [])

  // Estado único — evita flash de conteúdo vazio antes do DB responder
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [display, setDisplay] = useState<{ data: BlogPostData[]; total: number; ready: boolean; loadingMore: boolean }>({
    data: [],
    total: 0,
    ready: false,
    loadingMore: false,
  })
  useEffect(() => {
    setDisplay(d => ({ ...d, loadingMore: limit > PAGE_SIZE }))
    fetchPostsFromDB(limit)
      .then(({ posts, total }) => setDisplay({ data: posts, total, ready: true, loadingMore: false }))
      .catch(() => setDisplay(d => ({ data: d.data, total: d.total, ready: true, loadingMore: false })))
  }, [limit])

  const displayPosts = display.data
  const [featured, ...rest] = displayPosts
  const hasMore = displayPosts.length < display.total

  const [email, setEmail] = useState('')
  const [subState, setSubState] = useState<'idle' | 'loading' | 'success' | 'error'>('idle')
  const [subError, setSubError] = useState('')

  async function handleSubscribe(e: React.FormEvent) {
    e.preventDefault()
    if (!email.trim()) return
    setSubState('loading')
    setSubError('')
    try {
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/subscribe-blog`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({ email: email.trim() }),
        }
      )
      const json = await res.json()
      if (!res.ok || json.error) throw new Error(json.error ?? 'Erro ao inscrever')
      setSubState('success')
      setEmail('')
    } catch (err) {
      setSubError(err instanceof Error ? err.message : 'Tente novamente.')
      setSubState('error')
    }
  }

  return (
    <PublicLayout>
      <section className="py-16 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }} />
        <div className="max-w-4xl mx-auto px-4 sm:px-6 relative z-10">
          <p className="text-cyan-400 text-xs font-bold uppercase tracking-widest mb-3">Blog DizPara</p>
          <h1 className="text-4xl font-extrabold text-white mb-4">Conteúdo sobre prospecção digital</h1>
          <p className="text-white/60 text-lg">Estratégias, tutoriais e boas práticas para capturar e converter mais leads.</p>
        </div>
      </section>

      <section className={`py-16 bg-background transition-opacity duration-300 ${display.ready ? 'opacity-100' : 'opacity-0'}`}>
        <div className="max-w-4xl mx-auto px-4 sm:px-6">
          {display.ready && !featured && (
            <p className="text-center text-muted-foreground py-10">Nenhum artigo publicado ainda.</p>
          )}
          {/* Featured */}
          {featured && (
          <Link
            to={`/blog/${featured.slug}/`}
            className="block bg-white border border-border/60 rounded-3xl overflow-hidden mb-10 hover:shadow-xl transition-all duration-300"
          >
            <div className="h-2" style={{ background: `linear-gradient(90deg, ${featured.color}, #008BFE)` }} />
            <div className="p-8">
              <div className="flex items-center gap-3 mb-4">
                <span className="text-xs font-bold px-3 py-1 rounded-full" style={{ background: `${featured.color}18`, color: featured.color }}>
                  {featured.category}
                </span>
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <Clock size={12} /> {featured.readTime} de leitura
                </span>
                <span className="text-xs text-muted-foreground">
                  {new Date(featured.date).toLocaleDateString('pt-BR')}
                </span>
              </div>
              <h2 className="text-2xl font-bold text-foreground mb-3">{featured.title}</h2>
              <p className="text-muted-foreground leading-relaxed mb-6">{featured.excerpt}</p>
              <span className="inline-flex items-center gap-2 font-bold text-sm group" style={{ color: '#0A0A93' }}>
                Ler artigo completo
                <ArrowRight size={15} weight="bold" className="group-hover:translate-x-1 transition-transform" />
              </span>
            </div>
          </Link>
          )}

          {/* Grid */}
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {rest.map(post => (
              <Link
                key={post.slug}
                to={`/blog/${post.slug}/`}
                className="block bg-white border border-border/60 rounded-2xl overflow-hidden hover:shadow-lg hover:-translate-y-1 transition-all duration-300"
              >
                <div className="h-1.5" style={{ background: post.color }} />
                <div className="p-5 flex flex-col">
                  <div className="flex items-center gap-2 mb-3">
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full" style={{ background: `${post.color}18`, color: post.color }}>
                      {post.category}
                    </span>
                  </div>
                  <h3 className="font-bold text-sm text-foreground leading-snug mb-2">{post.title}</h3>
                  <p className="text-xs text-muted-foreground leading-relaxed flex-1">{post.excerpt}</p>
                  <div className="flex items-center justify-between mt-4 pt-4 border-t border-border/40">
                    <span className="text-xs text-muted-foreground flex items-center gap-1">
                      <Clock size={11} /> {post.readTime}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: post.color }}>
                      Ler artigo <ArrowRight size={11} weight="bold" />
                    </span>
                  </div>
                </div>
              </Link>
            ))}
          </div>

          {hasMore && (
            <div className="flex justify-center mt-10">
              <button
                type="button"
                onClick={() => setLimit(l => l + PAGE_SIZE)}
                disabled={display.loadingMore}
                className="h-11 px-6 rounded-xl border border-border text-sm font-bold text-foreground hover:bg-muted transition-colors disabled:opacity-60"
              >
                {display.loadingMore ? 'Carregando...' : 'Ver mais artigos'}
              </button>
            </div>
          )}

          {/* Newsletter */}
          <div className="text-center mt-14 py-10 border-t border-border">
            {subState === 'success' ? (
              <div className="flex flex-col items-center gap-2">
                <div className="w-12 h-12 rounded-full flex items-center justify-center mb-2" style={{ background: 'rgba(9,192,224,0.12)' }}>
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7" stroke="#09C0E0" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
                </div>
                <p className="font-bold text-foreground">Inscrição confirmada!</p>
                <p className="text-sm text-muted-foreground">Você receberá novos artigos diretamente no seu e-mail.</p>
              </div>
            ) : (
              <>
                <p className="text-muted-foreground mb-4">Receba novos artigos diretamente no seu e-mail.</p>
                <form onSubmit={handleSubscribe} className="flex max-w-sm mx-auto gap-2">
                  <input
                    type="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="seu@email.com"
                    required
                    disabled={subState === 'loading'}
                    className="flex-1 h-11 px-4 rounded-xl border border-border text-sm outline-none focus:border-cyan-400 transition-colors disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={subState === 'loading'}
                    className="h-11 px-5 rounded-xl font-bold text-sm text-white flex-shrink-0 disabled:opacity-60"
                    style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
                  >
                    {subState === 'loading' ? '...' : 'Inscrever'}
                  </button>
                </form>
                {subState === 'error' && (
                  <p className="text-xs text-red-500 mt-2">{subError}</p>
                )}
              </>
            )}
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
