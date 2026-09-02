import { useEffect, useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import { ArrowLeft, Clock, Calendar, ArrowSquareOut, Compass } from '@phosphor-icons/react'
import DOMPurify from 'dompurify'
import PublicLayout from '@/shared/components/layout/PublicLayout'
import { useMeta } from '@/shared/hooks/useMeta'
import { posts, BlogPostData } from './Blog'

async function fetchPostBySlug(slug: string): Promise<BlogPostData | null> {
  const url = `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/blog_posts?slug=eq.${encodeURIComponent(slug)}&published=eq.true&select=slug,category,title,excerpt,read_time,date,color,content,source_url&limit=1`
  const res = await fetch(url, {
    headers: {
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
      Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
    },
  })
  if (!res.ok) return null
  const rows = await res.json()
  if (!rows.length) return null
  const row = rows[0]
  return {
    slug: row.slug,
    category: row.category,
    title: row.title,
    excerpt: row.excerpt,
    readTime: row.read_time,
    date: row.date,
    color: row.color,
    content: row.content,
    sourceUrl: (row as typeof row & { source_url?: string }).source_url ?? undefined,
  }
}

export default function BlogPost() {
  const { slug } = useParams<{ slug: string }>()

  // Derived-state pattern: reset synchronously when slug changes (prevents flash of old article)
  const [prevSlug, setPrevSlug] = useState(slug)
  const [post, setPost] = useState<BlogPostData | null>(() => posts.find(p => p.slug === slug) ?? null)
  const [loading, setLoading] = useState(true)

  if (prevSlug !== slug) {
    setPrevSlug(slug)
    setPost(posts.find(p => p.slug === slug) ?? null)
    setLoading(true)
  }

  useEffect(() => { window.scrollTo(0, 0) }, [slug])

  useEffect(() => {
    if (!slug) { setLoading(false); return }
    fetchPostBySlug(slug)
      .then(dbPost => { if (dbPost) setPost(dbPost) })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [slug])

  useMeta({
    title: post?.title ?? (loading ? undefined : 'Post não encontrado'),
    description: post?.excerpt,
    canonical: post ? `https://dizpara.com/blog/${post.slug}/` : undefined,
    // Achado SEO (Search Console: "Página com redirecionamento"): um slug que
    // nunca existiu (ex: link antigo, sitemap morto) não deve virar um
    // redirect client-side pro /blog — isso é exatamente o sinal ambíguo que
    // confunde o Google. noindex deixa explícito "sem conteúdo aqui", sem
    // trocar de rota.
    noindex: !post,
    ogType: post ? 'article' : 'website',
    publishedTime: post?.date ? new Date(post.date).toISOString() : undefined,
    articleSection: post?.category,
    ogImage: 'https://dizpara.com/og-image.png',
    structuredData: post ? {
      '@type': 'Article',
      headline: post.title,
      description: post.excerpt,
      image: 'https://dizpara.com/og-image.png',
      datePublished: new Date(post.date).toISOString(),
      dateModified: new Date(post.date).toISOString(),
      author: { '@type': 'Organization', name: 'DizPara', url: 'https://dizpara.com' },
      publisher: {
        '@type': 'Organization',
        name: 'DizPara',
        logo: { '@type': 'ImageObject', url: 'https://dizpara.com/logo-mark.png' },
      },
      mainEntityOfPage: { '@type': 'WebPage', '@id': `https://dizpara.com/blog/${post.slug}/` },
      articleSection: post.category,
      url: `https://dizpara.com/blog/${post.slug}/`,
      inLanguage: 'pt-BR',
      isPartOf: { '@type': 'Blog', name: 'Blog DizPara', url: 'https://dizpara.com/blog' },
    } : undefined,
  })

  // Aguarda o fetch — post pode existir só no DB
  if (!post && loading) return null
  if (!post) {
    return (
      <PublicLayout>
        <section className="py-24 bg-white">
          <div className="max-w-md mx-auto px-4 sm:px-6 text-center">
            <Compass size={40} className="mx-auto mb-4 text-muted-foreground/40" weight="duotone" />
            <h1 className="text-xl font-bold text-foreground mb-2">Post não encontrado</h1>
            <p className="text-sm text-muted-foreground mb-6">
              Esse artigo não existe ou foi removido. Confira os outros posts do blog.
            </p>
            <Link
              to="/blog"
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-blue hover:underline"
            >
              <ArrowLeft size={14} /> Ver todos os artigos
            </Link>
          </div>
        </section>
      </PublicLayout>
    )
  }

  return (
    <PublicLayout>
      <div className="h-2 w-full" style={{ background: `linear-gradient(90deg, ${post.color}, #008BFE)` }} />

      {/* Header do artigo */}
      <section className="py-12 bg-white border-b border-border/40">
        <div className="max-w-2xl mx-auto px-4 sm:px-6">
          <Link
            to="/blog"
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors mb-8"
          >
            <ArrowLeft size={14} /> Voltar ao Blog
          </Link>

          <div className="flex items-center gap-3 mb-5">
            <span
              className="text-xs font-bold px-3 py-1 rounded-full"
              style={{ background: `${post.color}18`, color: post.color }}
            >
              {post.category}
            </span>
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Clock size={12} /> {post.readTime} de leitura
            </span>
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Calendar size={12} /> {new Date(post.date).toLocaleDateString('pt-BR')}
            </span>
          </div>

          <h1 className="text-3xl font-extrabold text-foreground leading-tight mb-4">{post.title}</h1>
          <p className="text-lg text-muted-foreground leading-relaxed">{post.excerpt}</p>
        </div>
      </section>

      {/* Corpo do artigo */}
      <section className="py-12 bg-background">
        <div className="max-w-2xl mx-auto px-4 sm:px-6">
          <div
            className="prose-blog"
            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(post.content) }}
          />

          {/* CTA no final */}
          <div
            className="mt-14 p-7 rounded-2xl text-center"
            style={{ background: 'linear-gradient(135deg, rgba(10,10,147,0.05) 0%, rgba(9,192,224,0.06) 100%)', border: '1px solid rgba(9,192,224,0.2)' }}
          >
            <p className="font-bold text-foreground mb-1">Pronto para começar?</p>
            <p className="text-sm text-muted-foreground mb-4">Capture leads do Google Maps e dispare campanhas em minutos.</p>
            <Link
              to="/auth"
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl font-bold text-sm text-white hover:opacity-90 transition-opacity"
              style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
            >
              Criar conta →
            </Link>
          </div>

          <div className="mt-8 flex items-center gap-6 flex-wrap">
            <Link
              to="/blog"
              className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
            >
              <ArrowLeft size={14} /> Ver outros artigos
            </Link>
            {post.sourceUrl && /^https?:\/\//.test(post.sourceUrl) && (
              <a
                href={post.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
              >
                <ArrowSquareOut size={14} /> Ver fonte original
              </a>
            )}
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
