import { Robot, ShieldCheck, Clock, Prohibit, EnvelopeSimple } from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import PublicLayout from '@/shared/components/layout/PublicLayout'
import { useMeta } from '@/shared/hooks/useMeta'

// Página pública que o User-Agent do robô aponta (`DizParaBot/1.0 (+https://dizpara.com/bot)`, supabase/functions/_shared/site-enrich/fetch-site.ts).
// Quem chega aqui é o DONO de um site que viu o robô nos logs: precisa entender o que ele faz e como pedir para NÃO ser lido.
// Os limites citados (1 pedido por segundo, até 2 páginas de contato, leitura só na captura pela busca ou a pedido do cliente, com no mínimo
// 24 h entre leituras do mesmo lead, sem guardar o conteúdo) são os do código (rate-limit/enrich-run/collect-leads/migrations 605 e 607) —
// mude aqui e lá juntos. NÃO existe releitura automática periódica: a janela de 30 dias de enqueue_lead_enrichment só vale para chamadas sem p_force. A rota /bot está registrada em App.tsx; o texto desta página é o que o advogado revisa (docs/compliance/). Desde 09/10/2026 um erro do SITE (HTTP 4xx/5xx/429, sem resposta) encerra a leitura na primeira tentativa (enrich-run.ts, failureOutcome); só falha NOSSA (banco/interruptor) reagenda a mesma linha até max_attempts=3 (migration 605), sem tocar o site. As 24 h do botão são por LEAD, não por site.

export const BOT_USER_AGENT = 'DizParaBot/1.0 (+https://dizpara.com/bot)'
export const BOT_ROBOTS_SNIPPET = 'User-agent: DizParaBot\nDisallow: /'
export const BOT_CONTACT_EMAIL = 'contato@vnone.com.br'

const rules = [
  { icon: ShieldCheck, title: 'Respeitamos o robots.txt', desc: 'Antes de qualquer página, lemos o robots.txt do site. Se ele proíbe o DizParaBot (ou robôs em geral) de acessar a página inicial, não lemos nada.' },
  { icon: Clock, title: 'Ritmo de cortesia', desc: 'Em regra, no máximo uma página por segundo no mesmo site. O robô lê o site de um lead quando o cliente do DizPara capta esse lead pela busca ou pede a leitura. Se o site responder com erro ou não responder, o robô não insiste: a leitura termina ali, sem tentar de novo. O mesmo lead só é relido a pedido do cliente, depois de pelo menos 24 horas. Um mesmo site pode ser lido mais de uma vez se houver vários leads ou clientes do DizPara com ele.' },
  { icon: Prohibit, title: 'Pouco e só o necessário', desc: 'Lemos a página inicial e, só se não houver nela um e-mail de contato utilizável, até duas páginas de contato ou "sobre" do mesmo site. Não seguimos links para outros sites.' },
]

export default function BotPage() {
  useMeta({
    title: 'DizParaBot',
    description: 'O DizParaBot é o robô da plataforma DizPara. Saiba o que ele lê, como bloquear o acesso pelo robots.txt e como pedir que o seu site não seja lido.',
    canonical: 'https://dizpara.com/bot',
  })
  return (
    <PublicLayout>
      <section className="py-16 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="max-w-4xl mx-auto px-4 sm:px-6 relative z-10">
          <div className="flex items-center gap-4 mb-6">
            <div className="w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(188,227,79,0.15)', border: '1px solid rgba(188,227,79,0.3)' }}>
              <Robot size={24} weight="fill" style={{ color: '#BCE34F' }} />
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-widest mb-1" style={{ color: '#BCE34F' }}>Robô do DizPara</p>
              <h1 className="text-3xl font-extrabold text-white">DizParaBot</h1>
            </div>
          </div>
          <p className="text-white/70 max-w-2xl text-lg leading-relaxed">
            O DizParaBot é o robô da plataforma DizPara (dizpara.com). Ele lê a <strong className="text-white">página inicial</strong> e, se necessário,
            {' '}<strong className="text-white">até duas páginas de contato ou "sobre"</strong> do site de uma empresa que um cliente do DizPara cadastrou como lead, para localizar o e-mail de contato e os links dos perfis da empresa em redes sociais.
          </p>
        </div>
      </section>

      <section className="py-14 bg-background">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 space-y-12">
          <div className="grid md:grid-cols-3 gap-6">
            {rules.map(({ icon: Icon, title, desc }) => (
              <div key={title} className="rounded-2xl border border-border p-5">
                <Icon size={22} weight="duotone" className="mb-3" style={{ color: '#0A0A93' }} />
                <h2 className="font-bold text-foreground mb-2">{title}</h2>
                <p className="text-sm text-muted-foreground leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>

          <div>
            <h2 className="text-xl font-bold text-foreground mb-3">Como identificar o robô nos seus registros</h2>
            <p className="text-sm text-muted-foreground leading-relaxed mb-3">O robô se apresenta sempre com este User-Agent:</p>
            <pre className="rounded-xl bg-muted p-4 text-sm overflow-x-auto"><code>{BOT_USER_AGENT}</code></pre>
          </div>

          <div>
            <h2 className="text-xl font-bold text-foreground mb-3">Como impedir o acesso ao seu site</h2>
            <p className="text-sm text-muted-foreground leading-relaxed mb-3">Acrescente ao arquivo robots.txt do seu site:</p>
            <pre className="rounded-xl bg-muted p-4 text-sm overflow-x-auto"><code>{BOT_ROBOTS_SNIPPET}</code></pre>
            <p className="text-sm text-muted-foreground leading-relaxed mt-3">
              Se preferir, escreva para nós pedindo que o seu site não seja lido: incluímos o domínio (e seus subdomínios) em uma lista de bloqueio que vale para todos os clientes do DizPara.
            </p>
          </div>

          <div>
            <h2 className="text-xl font-bold text-foreground mb-3">O que fazemos com o que o robô encontra</h2>
            <ul className="text-sm text-muted-foreground leading-relaxed space-y-2 list-disc pl-5">
              <li>Guardamos, no cadastro do lead do nosso cliente, apenas o e-mail de contato e os links de perfil da empresa (Instagram, Facebook, LinkedIn de empresa) e de WhatsApp encontrados. Não guardamos o conteúdo das páginas.</li>
              <li>Ignoramos e-mails de outros domínios (agência, plataforma), caixas de privacidade, jurídico, RH e caixas automáticas. E-mails de webmail (como o Gmail) só valem quando vêm de um link "mailto:" do próprio site.</li>
              <li>Não lemos o site de leads descadastrados, em pausa ou descartados no cadastro do cliente do DizPara, nem o de domínios que pediram para não ser lidos (lista de bloqueio acima).</li>
            </ul>
          </div>

          <div className="rounded-2xl border border-border p-6">
            <div className="flex items-center gap-3 mb-3">
              <EnvelopeSimple size={22} weight="duotone" style={{ color: '#0A0A93' }} />
              <h2 className="text-xl font-bold text-foreground">Fale com a gente</h2>
            </div>
            <p className="text-sm text-muted-foreground leading-relaxed">
              Para pedir que o seu site não seja lido, ou que dados seus sejam corrigidos ou apagados, escreva para{' '}
              <a href={`mailto:${BOT_CONTACT_EMAIL}`} className="font-semibold text-foreground underline">{BOT_CONTACT_EMAIL}</a>{' '}
              informando o endereço do site. Respondemos em até 15 dias. Você também pode usar o{' '}
              <Link to="/meus-dados" className="font-semibold text-foreground underline">formulário de direitos do titular</Link>{' '}
              e conhecer a <Link to="/privacidade" className="font-semibold text-foreground underline">Política de Privacidade</Link>.
            </p>
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
