import { ArrowLeft, ArrowSquareOut, Clock, Calendar } from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import DOMPurify from 'dompurify'
import { safeHttpUrl } from '@/shared/lib/safeUrl'

export interface BlogPostData {
  slug: string
  category: string
  title: string
  excerpt: string
  readTime: string
  date: string
  color: string
  content: string // HTML
  sourceUrl?: string // link para fonte original, se houver
  coverImageUrl?: string
  coverImageAlt?: string
}

// Renderização do corpo de um post — compartilhada entre a página pública
// (BlogPost.tsx) e a prévia ao vivo do editor do admin (BlogPostEditor.tsx,
// numa tarefa futura deste mesmo plano). Garante que a prévia é EXATAMENTE
// o que vai pro ar, não uma aproximação.
export function BlogPostView({ post, showBackLink = true, showCta = true }: {
  post: BlogPostData
  showBackLink?: boolean
  showCta?: boolean
}) {
  // Só http(s) vira o link "Ver fonte original" (safeUrl.ts); valor inválido não mostra o link, em vez de um <a> sem destino.
  const sourceHref = safeHttpUrl(post.sourceUrl)
  return (
    <>
      <div className="h-2 w-full" style={{ background: `linear-gradient(90deg, ${post.color}, #008BFE)` }} />

      {post.coverImageUrl && (
        <div className="w-full aspect-[21/9] overflow-hidden bg-muted">
          <img
            src={post.coverImageUrl}
            alt={post.coverImageAlt || post.title}
            className="w-full h-full object-cover"
          />
        </div>
      )}

      {/* Header do artigo */}
      <section className="py-12 bg-white border-b border-border/40">
        <div className="max-w-2xl mx-auto px-4 sm:px-6">
          {showBackLink && (
            <Link
              to="/blog"
              className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors mb-8"
            >
              <ArrowLeft size={14} /> Voltar ao Blog
            </Link>
          )}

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
            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(post.content, { ADD_ATTR: ['target'] }) }}
          />

          {showCta && (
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
          )}

          {showBackLink && (
            <div className="mt-8 flex items-center gap-6 flex-wrap">
              <Link
                to="/blog"
                className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
              >
                <ArrowLeft size={14} /> Ver outros artigos
              </Link>
              {sourceHref && (
                <a
                  href={sourceHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
                >
                  <ArrowSquareOut size={14} /> Ver fonte original
                </a>
              )}
            </div>
          )}
        </div>
      </section>
    </>
  )
}
