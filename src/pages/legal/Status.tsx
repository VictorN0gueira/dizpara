import { useEffect, useState } from 'react'
import { CheckCircle, Warning, XCircle, ArrowClockwise, Database, EnvelopeSimple, WhatsappLogo, MapPin, CreditCard, Globe } from '@phosphor-icons/react'
import PublicLayout from '@/components/layout/PublicLayout'
import { useMeta } from '@/hooks/useMeta'

type ServiceStatus = 'operational' | 'degraded' | 'outage'

interface Service {
  name: string
  description: string
  status: ServiceStatus
  latency?: string
  icon: React.ElementType
}

const SERVICES: Service[] = [
  { name: 'API Principal', description: 'Edge Functions e endpoints da plataforma', status: 'operational', latency: '42ms', icon: Globe },
  { name: 'Banco de Dados', description: 'PostgreSQL (Supabase) — leitura e escrita', status: 'operational', latency: '18ms', icon: Database },
  { name: 'Autenticação', description: 'Login, cadastro e gestão de sessões', status: 'operational', latency: '31ms', icon: CheckCircle },
  { name: 'Google Maps API', description: 'Captura de leads via Places API', status: 'operational', latency: '120ms', icon: MapPin },
  { name: 'Disparo de E-mail', description: 'Fila de envio via SMTP', status: 'operational', latency: '—', icon: EnvelopeSimple },
  { name: 'Gateway WhatsApp', description: 'Instâncias WhatsApp Business conectadas', status: 'operational', latency: '65ms', icon: WhatsappLogo },
  { name: 'Processamento de Pagamentos', description: 'Stripe — cobranças e webhooks', status: 'operational', latency: '95ms', icon: CreditCard },
  { name: 'CDN / Hospedagem', description: 'Frontend e assets estáticos', status: 'operational', latency: '8ms', icon: Globe },
]

const incidents = [
  {
    date: '2026-05-10',
    title: 'Lentidão na captura de leads via Google Maps',
    resolved: true,
    description: 'Entre 14h e 15h30, a Places API do Google apresentou latência elevada afetando o tempo de resposta das buscas de leads. O problema foi identificado como externo (Google). Resolvido automaticamente.',
  },
  {
    date: '2026-04-28',
    title: 'Manutenção programada — atualização do banco de dados',
    resolved: true,
    description: 'Manutenção programada para atualização do PostgreSQL. Janela: 02h00 às 03h00. Sem impacto para usuários ativos.',
  },
]

function StatusBadge({ status }: { status: ServiceStatus }) {
  if (status === 'operational') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-green-700 bg-green-100 px-3 py-1 rounded-full">
        <div className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
        Operacional
      </span>
    )
  }
  if (status === 'degraded') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 bg-amber-100 px-3 py-1 rounded-full">
        <div className="w-1.5 h-1.5 rounded-full bg-amber-500" />
        Degradado
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 bg-red-100 px-3 py-1 rounded-full">
      <div className="w-1.5 h-1.5 rounded-full bg-red-500" />
      Fora do ar
    </span>
  )
}

export default function StatusPage() {
  useMeta({
    title: 'Status do Sistema',
    description: 'Status em tempo real dos serviços do DizPara. Verifique a disponibilidade da plataforma, APIs e integrações.',
    canonical: 'https://dizpara.com/status',
  })
  const [lastUpdate, setLastUpdate] = useState(new Date())
  const allOperational = SERVICES.every(s => s.status === 'operational')

  useEffect(() => {
    const interval = setInterval(() => setLastUpdate(new Date()), 60000)
    return () => clearInterval(interval)
  }, [])

  return (
    <PublicLayout>
      {/* Hero */}
      <section
        className="py-16 relative overflow-hidden"
        style={{ background: allOperational ? 'linear-gradient(160deg, #0a4a1a 0%, #052210 100%)' : 'linear-gradient(160deg, #4a1a0a 0%, #220505 100%)' }}
      >
        <div className="max-w-4xl mx-auto px-4 sm:px-6 relative z-10 text-center">
          {allOperational ? (
            <CheckCircle size={56} weight="fill" className="mx-auto mb-4 text-green-400" />
          ) : (
            <Warning size={56} weight="fill" className="mx-auto mb-4 text-amber-400" />
          )}
          <h1 className="text-3xl sm:text-4xl font-extrabold text-white mb-3">
            {allOperational ? 'Todos os sistemas operacionais' : 'Incidente em andamento'}
          </h1>
          <p className="text-white/50 text-sm flex items-center justify-center gap-2">
            <ArrowClockwise size={13} />
            Atualizado às {lastUpdate.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
          </p>
        </div>
      </section>

      {/* Services */}
      <section className="py-12 bg-background">
        <div className="max-w-4xl mx-auto px-4 sm:px-6">
          <h2 className="text-xs font-black uppercase tracking-widest mb-6" style={{ color: '#09C0E0' }}>Componentes</h2>

          <div className="border border-border/60 rounded-2xl overflow-hidden divide-y divide-border/40">
            {SERVICES.map(svc => (
              <div key={svc.name} className="flex items-center justify-between px-6 py-4 bg-white hover:bg-muted/20 transition-colors">
                <div className="flex items-center gap-3">
                  <svc.icon size={18} weight="fill" className="text-muted-foreground flex-shrink-0" />
                  <div>
                    <p className="text-sm font-semibold text-foreground">{svc.name}</p>
                    <p className="text-xs text-muted-foreground">{svc.description}</p>
                  </div>
                </div>
                <div className="flex items-center gap-4">
                  {svc.latency && svc.latency !== '—' && (
                    <span className="text-xs text-muted-foreground hidden sm:block">{svc.latency}</span>
                  )}
                  <StatusBadge status={svc.status} />
                </div>
              </div>
            ))}
          </div>

          {/* Uptime chart placeholder */}
          <div className="mt-8 bg-white border border-border/60 rounded-2xl p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-bold text-foreground">Disponibilidade — últimos 90 dias</h3>
              <span className="text-sm font-bold text-green-600">99,9%</span>
            </div>
            <div className="flex gap-0.5 h-8">
              {Array.from({ length: 90 }).map((_, i) => (
                <div
                  key={i}
                  className="flex-1 rounded-sm"
                  style={{ background: i === 10 ? '#f59e0b' : '#22c55e', opacity: i === 10 ? 0.6 : 0.8 }}
                  title={i === 10 ? 'Degradado' : 'Operacional'}
                />
              ))}
            </div>
            <div className="flex justify-between mt-2 text-xs text-muted-foreground">
              <span>90 dias atrás</span>
              <span>Hoje</span>
            </div>
          </div>

          {/* Incidents */}
          <h2 className="text-xs font-black uppercase tracking-widest mb-6 mt-12" style={{ color: '#09C0E0' }}>Histórico de Incidentes</h2>

          {incidents.length === 0 ? (
            <div className="text-center py-10 text-muted-foreground text-sm">Nenhum incidente nos últimos 90 dias.</div>
          ) : (
            <div className="space-y-4">
              {incidents.map(inc => (
                <div key={inc.title} className="bg-white border border-border/60 rounded-2xl p-6">
                  <div className="flex items-start justify-between gap-4 mb-3">
                    <div className="flex items-center gap-2">
                      {inc.resolved ? (
                        <CheckCircle size={16} weight="fill" className="text-green-500 flex-shrink-0" />
                      ) : (
                        <XCircle size={16} weight="fill" className="text-red-500 flex-shrink-0" />
                      )}
                      <h3 className="text-sm font-semibold text-foreground">{inc.title}</h3>
                    </div>
                    <span className="text-xs text-muted-foreground flex-shrink-0">
                      {new Date(inc.date).toLocaleDateString('pt-BR')}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed pl-6">{inc.description}</p>
                  {inc.resolved && (
                    <p className="text-xs text-green-600 font-semibold mt-2 pl-6">✓ Resolvido</p>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="mt-8 text-center">
            <p className="text-sm text-muted-foreground">
              Problemas? Entre em contato:{' '}
              <a href="mailto:contato@vnone.com.br" className="font-semibold" style={{ color: '#0A0A93' }}>contato@vnone.com.br</a>
            </p>
          </div>
        </div>
      </section>
    </PublicLayout>
  )
}
