import React from 'react'
import { MapPin, Sparkle, WhatsappLogo } from '@phosphor-icons/react'

const BADGES = [
  { label: 'Google Maps',      color: '#4285F4' },
  { label: 'WhatsApp',         color: '#25D366' },
  { label: 'Gmail',            color: '#EA4335' },
  { label: 'SMTP',             color: '#008BFE' },
  { label: 'Qualificação IA',  color: '#BCE34F' },
  { label: 'Stripe',           color: '#635BFF' },
]

export function IntegrationHub({ className = '' }: { className?: string }) {
  return (
    <>
      <style>{`
        @keyframes hubTravel {
          0%   { left: 0%;            opacity: 0; }
          8%   { opacity: 1; }
          92%  { opacity: 1; }
          100% { left: calc(100% - 6px); opacity: 0; }
        }
        @keyframes hubBreathe {
          0%, 100% {
            box-shadow:
              0 0 28px rgba(0,139,254,0.18),
              0 0 60px rgba(9,192,224,0.07),
              inset 0 1px 0 rgba(255,255,255,0.10);
          }
          50% {
            box-shadow:
              0 0 44px rgba(0,139,254,0.30),
              0 0 90px rgba(9,192,224,0.14),
              inset 0 1px 0 rgba(255,255,255,0.10);
          }
        }
      `}</style>

      <div
        className={`relative rounded-3xl overflow-hidden ${className}`}
        style={{ background: '#040418', border: '1px solid rgba(9,192,224,0.14)' }}
        role="region"
        aria-label="Como funciona o DizPara"
      >
        {/* Grid de linhas sutis — mais "infra/dashboard" que dots */}
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{
            backgroundImage:
              'linear-gradient(rgba(255,255,255,0.028) 1px, transparent 1px), ' +
              'linear-gradient(90deg, rgba(255,255,255,0.028) 1px, transparent 1px)',
            backgroundSize: '44px 44px',
          }}
        />

        {/* Glows ambientes */}
        <div
          aria-hidden="true"
          className="absolute pointer-events-none"
          style={{
            top: -80, right: -80, width: 360, height: 360,
            borderRadius: '50%',
            background: 'radial-gradient(circle, rgba(0,139,254,0.13) 0%, transparent 65%)',
          }}
        />
        <div
          aria-hidden="true"
          className="absolute pointer-events-none"
          style={{
            bottom: -100, left: -60, width: 300, height: 300,
            borderRadius: '50%',
            background: 'radial-gradient(circle, rgba(188,227,79,0.07) 0%, transparent 65%)',
          }}
        />

        <div className="relative z-10 p-8 sm:p-10">

          {/* ── Header ───────────────────────────────────────── */}
          <div className="mb-8">
            <span
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest mb-4"
              style={{
                background: 'rgba(188,227,79,0.1)',
                color: '#BCE34F',
                border: '1px solid rgba(188,227,79,0.28)',
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                style={{ background: '#BCE34F' }}
              />
              Como funciona
            </span>

            <h2
              className="text-2xl sm:text-3xl font-extrabold text-white leading-tight tracking-tight"
              style={{ textWrap: 'balance' } as React.CSSProperties}
            >
              Capture, qualifique e dispare —{' '}
              <span style={{ color: '#09C0E0' }}>tudo em automático</span>
            </h2>

            <p
              className="text-sm leading-relaxed mt-2.5 max-w-lg"
              style={{ color: 'rgba(255,255,255,0.45)' }}
            >
              DizPara orquestra suas ferramentas favoritas num único fluxo.
              Você define as regras, a plataforma executa.
            </p>
          </div>

          {/* ── Pipeline 3-atos ──────────────────────────────── */}
          <div className="flex items-stretch mb-7 overflow-x-auto pb-1 -mx-1 px-1">

            {/* Ato 1: Captura */}
            <FlowCard
              icon={<MapPin size={20} weight="fill" style={{ color: '#4285F4' }} />}
              iconBg="rgba(66,133,244,0.12)"
              iconBorder="rgba(66,133,244,0.25)"
              step="01"
              label="Captura"
              title="Leads do Google Maps"
              desc="Encontra e importa negócios por cidade ou categoria automaticamente"
              chips={[{ label: 'Google Maps', color: '#4285F4' }]}
            />

            {/* Conector 1 */}
            <Connector animDelay="0s" />

            {/* Ato 2: Hub central DizPara */}
            <div
              className="flex-1 flex flex-col items-center text-center gap-2.5 px-5 py-6 rounded-2xl min-w-[160px]"
              style={{
                background: 'linear-gradient(150deg, rgba(10,10,147,0.85) 0%, rgba(0,100,200,0.55) 100%)',
                border: '1px solid rgba(9,192,224,0.4)',
                animation: 'hubBreathe 4s ease-in-out infinite',
                position: 'relative',
                zIndex: 2,
              }}
            >
              <div
                className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0"
                style={{
                  background: 'rgba(9,192,224,0.15)',
                  border: '1px solid rgba(9,192,224,0.35)',
                }}
              >
                <Sparkle size={22} weight="fill" style={{ color: '#09C0E0' }} />
              </div>
              <span
                className="text-[10px] font-bold uppercase tracking-[0.09em]"
                style={{ color: 'rgba(9,192,224,0.8)' }}
              >
                02 — Hub central
              </span>
              <div className="text-sm font-bold text-white leading-tight">IA DizPara</div>
              <p
                className="text-[11.5px] leading-[1.55] max-w-[150px]"
                style={{ color: 'rgba(255,255,255,0.42)' }}
              >
                Score automático + enriquecimento de perfil em tempo real
              </p>
            </div>

            {/* Conector 2 */}
            <Connector animDelay="1.2s" />

            {/* Ato 3: Disparo */}
            <FlowCard
              icon={<WhatsappLogo size={20} weight="fill" style={{ color: '#25D366' }} />}
              iconBg="rgba(37,211,102,0.12)"
              iconBorder="rgba(37,211,102,0.25)"
              step="03"
              label="Disparo"
              title="Mensagens e campanhas"
              desc="WhatsApp, e-mail e sequências automáticas no momento certo"
              chips={[
                { label: 'WhatsApp', color: '#25D366' },
                { label: 'E-mail', color: '#EA4335' },
              ]}
            />

          </div>

          {/* ── Badges de integração ─────────────────────────── */}
          <div
            className="flex flex-wrap gap-2 pt-4"
            style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}
          >
            {BADGES.map(b => (
              <span
                key={b.label}
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium"
                style={{
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid rgba(255,255,255,0.075)',
                  color: 'rgba(255,255,255,0.55)',
                }}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                  style={{ background: b.color }}
                />
                {b.label}
              </span>
            ))}
          </div>

        </div>
      </div>
    </>
  )
}

// ── Sub-componentes ───────────────────────────────────────

function FlowCard({
  icon, iconBg, iconBorder, step, label, title, desc, chips,
}: {
  icon: React.ReactNode
  iconBg: string
  iconBorder: string
  step: string
  label: string
  title: string
  desc: string
  chips: { label: string; color: string }[]
}) {
  return (
    <div
      className="flex-1 flex flex-col items-center text-center gap-2.5 px-4 py-5 rounded-2xl min-w-[140px]"
      style={{
        background: 'rgba(255,255,255,0.04)',
        border: '1px solid rgba(255,255,255,0.085)',
      }}
    >
      <div
        className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0"
        style={{ background: iconBg, border: `1px solid ${iconBorder}` }}
      >
        {icon}
      </div>

      <span
        className="text-[10px] font-bold uppercase tracking-[0.08em]"
        style={{ color: 'rgba(255,255,255,0.35)' }}
      >
        {step} — {label}
      </span>

      <div className="text-sm font-bold text-white leading-tight">{title}</div>

      <p
        className="text-[11.5px] leading-[1.55] max-w-[150px]"
        style={{ color: 'rgba(255,255,255,0.42)' }}
      >
        {desc}
      </p>

      <div className="flex flex-wrap items-center justify-center gap-1.5 mt-auto pt-1">
        {chips.map(c => (
          <span
            key={c.label}
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
            style={{
              background: 'rgba(255,255,255,0.06)',
              border: '1px solid rgba(255,255,255,0.08)',
              color: 'rgba(255,255,255,0.55)',
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full flex-shrink-0"
              style={{ background: c.color }}
            />
            {c.label}
          </span>
        ))}
      </div>
    </div>
  )
}

function Connector({ animDelay }: { animDelay: string }) {
  return (
    <div
      aria-hidden="true"
      className="flex-shrink-0 flex items-center justify-center"
      style={{ width: 48, alignSelf: 'center' }}
    >
      <div className="relative w-full" style={{ height: 2 }}>
        {/* Linha */}
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(90deg, rgba(9,192,224,0.1), rgba(9,192,224,0.4), rgba(9,192,224,0.1))',
          }}
        />
        {/* Dot que percorre */}
        <div
          className="absolute top-1/2 -translate-y-1/2"
          style={{
            width: 6, height: 6,
            background: '#09C0E0',
            borderRadius: '50%',
            boxShadow: '0 0 8px rgba(9,192,224,0.9)',
            animation: `hubTravel 2.4s ease-in-out ${animDelay} infinite`,
          }}
        />
        {/* Seta */}
        <span
          className="absolute -right-1 text-[11px] font-bold leading-none select-none"
          style={{ color: 'rgba(9,192,224,0.5)', top: '50%', transform: 'translateY(-60%)' }}
        >
          ›
        </span>
      </div>
    </div>
  )
}
