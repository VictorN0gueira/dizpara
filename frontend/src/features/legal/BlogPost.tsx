import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Compass, ArrowLeft } from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import PublicLayout from '@/shared/components/layout/PublicLayout'
import { useMeta } from '@/shared/hooks/useMeta'
import { BlogPostView, type BlogPostData } from './BlogPostView'

async function fetchPostBySlug(slug: string): Promise<BlogPostData | null> {
  const url = `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/blog_posts?slug=eq.${encodeURIComponent(slug)}&published=eq.true&select=slug,category,title,excerpt,read_time,date,color,content,source_url,cover_image_url,cover_image_alt&limit=1`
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
    sourceUrl: row.source_url ?? undefined,
    coverImageUrl: row.cover_image_url ?? undefined,
    coverImageAlt: row.cover_image_alt ?? undefined,
  }
}

export default function BlogPost() {
  const { slug } = useParams<{ slug: string }>()

  const [prevSlug, setPrevSlug] = useState(slug)
  const [post, setPost] = useState<BlogPostData | null>(null)
  const [loading, setLoading] = useState(true)

  if (prevSlug !== slug) {
    setPrevSlug(slug)
    setPost(null)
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
    noindex: !post,
    ogType: post ? 'article' : 'website',
    publishedTime: post?.date ? new Date(post.date).toISOString() : undefined,
    articleSection: post?.category,
    ogImage: post?.coverImageUrl ?? 'https://dizpara.com/og-image.png',
    structuredData: post ? {
      '@graph': [
        {
          '@type': 'Article',
          headline: post.title,
          description: post.excerpt,
          image: post.coverImageUrl ?? 'https://dizpara.com/og-image.png',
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
        },
        // Ajuda o Google (breadcrumbs no resultado de busca) e IAs de busca a
        // entender a hierarquia da página sem precisar inferir pela URL.
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Início', item: 'https://dizpara.com/' },
            { '@type': 'ListItem', position: 2, name: 'Blog', item: 'https://dizpara.com/blog' },
            { '@type': 'ListItem', position: 3, name: post.title, item: `https://dizpara.com/blog/${post.slug}/` },
          ],
        },
      ],
    } : undefined,
  })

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
      <BlogPostView post={post} />
    </PublicLayout>
  )
}
