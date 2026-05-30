import { useState } from 'react'
import { CaretDown, MagnifyingGlass, Envelope, WhatsappLogo, ChatCircleDots } from '@phosphor-icons/react'
import PublicLayout from '@/components/layout/PublicLayout'
import { useMeta } from '@/hooks/useMeta'

const faqs = [
  {
    category: 'Primeiros passos',
    items: [
      {
        q: 'Como começo a usar o DizPara?',
        a: 'Crie sua conta em dizpara.com/auth. Após confirmar o e-mail, escolha um plano e você já pode buscar leads via Google Maps, configurar seu SMTP e disparar campanhas.',
      },
      {
        q: 'Preciso de conhecimento técnico?',
        a: 'Não. A plataforma foi desenhada para times de vendas e marketing. Basta preencher categoria + cidade no buscador de leads, escrever o e-mail e clicar em disparar.',
      },
      {
        q: 'Qual a diferença entre os planos?',
        a: 'Os planos diferem na quantidade de leads que você pode capturar por mês (500, 2.000 ou 10.000) e no acesso ao canal WhatsApp. O plano Profissional libera 1 instância WhatsApp; o Elite libera até 3 instâncias.',
      },
    ],
  },
  {
    category: 'Captura de Leads',
    items: [
      {
        q: 'De onde vêm os leads?',
        a: 'Os leads são extraídos diretamente do Google Maps (Places API). Você busca por categoria e cidade e o DizPara retorna nome, e-mail, telefone, endereço, site e avaliação do estabelecimento.',
      },
      {
        q: 'Os leads ficam duplicados?',
        a: 'Não. Cada lead tem um Place ID único do Google. O sistema ignora automaticamente empresas que você já capturou.',
      },
      {
        q: 'O que acontece quando minha cota de leads acaba?',
        a: 'O sistema informa quando você está próximo do limite. Ao atingir o limite mensal, a busca é bloqueada até o próximo ciclo (início do mês). Você pode fazer upgrade para um plano maior a qualquer momento.',
      },
    ],
  },
  {
    category: 'Campanhas de E-mail',
    items: [
      {
        q: 'Como configuro meu servidor de e-mail?',
        a: 'Acesse Conexões → E-mail → Adicionar configuração. Preencha os dados SMTP (host, porta, usuário, senha). O sistema valida a conexão antes de salvar.',
      },
      {
        q: 'Posso enviar para quantos leads de uma vez?',
        a: 'Não há limite por campanha além da sua cota mensal. O disparo é feito em lotes de 50 e-mails por vez para respeitar limites de servidores SMTP.',
      },
      {
        q: 'O HTML do e-mail é suportado?',
        a: 'Sim. O editor aceita HTML completo. Você pode colar templates responsivos ou usar o editor de texto simples.',
      },
    ],
  },
  {
    category: 'WhatsApp',
    items: [
      {
        q: 'Como conecto meu WhatsApp?',
        a: 'Acesse Conexões → WhatsApp → Adicionar instância. Um QR Code será exibido. Escaneie com o WhatsApp do celular que deseja usar.',
      },
      {
        q: 'Meu número pode ser banido?',
        a: 'O risco existe em qualquer disparo em massa pelo WhatsApp. Recomendamos mensagens personalizadas, volume gradual e sempre ter opt-out disponível. Use números de negócio (WhatsApp Business) para maior tolerância.',
      },
      {
        q: 'Quantas instâncias WhatsApp posso conectar?',
        a: 'Plano Profissional: 1 instância. Plano Elite: até 3 instâncias simultâneas.',
      },
    ],
  },
  {
    category: 'Faturamento',
    items: [
      {
        q: 'Posso cancelar quando quiser?',
        a: 'Sim. Cancele a qualquer momento sem multa. O acesso continua até o fim do período já pago.',
      },
      {
        q: 'Como funciona o pagamento?',
        a: 'O pagamento é processado via Stripe (cartão de crédito). Assinaturas são renovadas automaticamente todo mês.',
      },
      {
        q: 'Emitem nota fiscal?',
        a: 'Sim. Notas fiscais eletrônicas são emitidas automaticamente após cada cobrança e enviadas para o e-mail cadastrado.',
      },
    ],
  },
]

function Accordion({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="border border-border/60 rounded-2xl overflow-hidden">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between gap-4 px-6 py-4 text-left bg-white hover:bg-muted/40 transition-colors"
      >
        <span className="font-semibold text-sm text-foreground">{q}</span>
        <CaretDown
          size={16}
          weight="bold"
          className="flex-shrink-0 text-muted-foreground transition-transform duration-200"
          style={{ transform: open ? 'rotate(180deg)' : 'rotate(0deg)' }}
        />
      </button>
      {open && (
        <div className="px-6 pb-5 pt-0 bg-white border-t border-border/40">
          <p className="text-sm text-muted-foreground leading-relaxed">{a}</p>
        </div>
      )}
    </div>
  )
}

// Schema FAQPage gerado a partir do array de FAQs para rich results no Google
const faqSchema = {
  '@type': 'FAQPage',
  mainEntity: faqs.flatMap(cat =>
    cat.items.map(item => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: { '@type': 'Answer', text: item.a },
    }))
  ),
}

export default function AjudaPage() {
  useMeta({
    title: 'Central de Ajuda — Perguntas Frequentes',
    description: 'Tire suas dúvidas sobre o DizPara. Perguntas frequentes sobre captura de leads do Google Maps, disparos por WhatsApp e e-mail, automações de prospecção B2B e planos.',
    canonical: 'https://dizpara.com/ajuda',
    structuredData: faqSchema,
  })
  const [search, setSearch] = useState('')

  const filtered = faqs.map(cat => ({
    ...cat,
    items: cat.items.filter(
      item =>
        item.q.toLowerCase().includes(search.toLowerCase()) ||
        item.a.toLowerCase().includes(search.toLowerCase())
    ),
  })).filter(cat => cat.items.length > 0)

  return (
    <PublicLayout>
      {/* Hero */}
      <section className="py-20 relative overflow-hidden" style={{ background: 'linear-gradient(160deg, #0A0A93 0%, #050540 100%)' }}>
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{
          backgroundImage: 'linear-gradient(rgba(9,192,224,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(9,192,224,0.2) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }} />
        <div className="max-w-3xl mx-auto px-4 sm:px-6 text-center relative z-10">
          <div className="w-14 h-14 rounded-2xl flex items-center justify-center mx-auto mb-6" style={{ background: 'rgba(9,192,224,0.15)', border: '1px solid rgba(9,192,224,0.3)' }}>
            <ChatCircleDots size={28} weight="fill" className="text-cyan-400" />
          </div>
          <h1 className="text-3xl sm:text-5xl font-extrabold text-white mb-4">Central de Ajuda</h1>
          <p className="text-white/60 text-lg mb-8">Encontre respostas para as dúvidas mais frequentes sobre o DizPara.</p>

          {/* Search */}
          <div className="relative max-w-xl mx-auto">
            <MagnifyingGlass size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              placeholder="Buscar na central de ajuda..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="w-full h-12 pl-11 pr-4 rounded-2xl bg-white text-sm text-foreground outline-none border-2 border-transparent focus:border-cyan-400 transition-colors"
            />
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className="py-16 bg-muted/30">
        <div className="max-w-3xl mx-auto px-4 sm:px-6">
          {filtered.length === 0 ? (
            <div className="text-center py-12">
              <p className="text-muted-foreground">Nenhum resultado para "{search}".</p>
            </div>
          ) : (
            filtered.map(cat => (
              <div key={cat.category} className="mb-10">
                <h2 className="text-xs font-black uppercase tracking-widest mb-4" style={{ color: '#09C0E0' }}>{cat.category}</h2>
                <div className="space-y-2">
                  {cat.items.map(item => (
                    <Accordion key={item.q} q={item.q} a={item.a} />
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Contact CTA */}
      <section className="py-16 bg-white border-t border-border">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 text-center">
          <h2 className="text-2xl font-bold text-foreground mb-2">Não encontrou o que procurava?</h2>
          <p className="text-muted-foreground mb-8">Nossa equipe responde em até 24 horas úteis.</p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <a
              href="mailto:contato@vnone.com.br"
              className="inline-flex items-center gap-2 h-12 px-6 rounded-xl font-bold text-sm text-white transition-all"
              style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
            >
              <Envelope size={16} weight="fill" />
              Enviar e-mail
            </a>
            <a
              href="https://wa.me/5581987348633"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 h-12 px-6 rounded-xl font-bold text-sm border-2 transition-all"
              style={{ borderColor: '#25d366', color: '#25d366' }}
            >
              <WhatsappLogo size={16} weight="fill" />
              WhatsApp
            </a>
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
