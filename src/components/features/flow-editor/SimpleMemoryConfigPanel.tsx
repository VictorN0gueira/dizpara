import type { SimpleMemoryPayload } from './types'

type Props = {
  node: { id: string; data: Record<string, unknown> }
  onChangeData: (nodeId: string, newData: Record<string, unknown>) => void
}

const ACCENT = '#8b5cf6'

const PRESETS = [5, 10, 20, 30]

export function SimpleMemoryConfigPanel({ node, onChangeData }: Props) {
  const payload = ((node.data?.payload ?? {}) as SimpleMemoryPayload)
  const windowSize = payload.window_size ?? 10

  function patch(fields: Partial<SimpleMemoryPayload>) {
    onChangeData(node.id, {
      payload: { ...(payload as object), ...fields },
    })
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Explanation */}
      <div
        className="rounded-xl p-3 flex flex-col gap-1"
        style={{ background: 'rgba(139,92,246,0.06)', border: '1px solid rgba(139,92,246,0.15)' }}
      >
        <p className="text-xs font-semibold" style={{ color: ACCENT }}>O que é a Memória Simples?</p>
        <p className="text-[11px] text-slate-500 leading-relaxed">
          Armazena as últimas mensagens da conversa com o lead e as envia como contexto para o Agente de IA. Permite conversas contínuas onde a IA lembra do que foi dito anteriormente.
        </p>
      </div>

      {/* Window size slider */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <label className="text-xs font-medium text-slate-600">Janela de memória</label>
          <span
            className="text-sm font-bold px-2 py-0.5 rounded-lg"
            style={{ background: 'rgba(139,92,246,0.1)', color: ACCENT }}
          >
            {windowSize} mensagens
          </span>
        </div>

        <input
          type="range"
          min={1}
          max={30}
          step={1}
          value={windowSize}
          onChange={(e) => patch({ window_size: Number(e.target.value) })}
          className="w-full accent-violet-500"
          style={{ cursor: 'pointer' }}
        />

        <div className="flex justify-between text-[9px] text-slate-400">
          <span>1</span>
          <span>10</span>
          <span>20</span>
          <span>30</span>
        </div>
      </div>

      {/* Presets */}
      <div className="flex flex-col gap-2">
        <p className="text-xs font-medium text-slate-600">Atalhos rápidos</p>
        <div className="grid grid-cols-4 gap-1.5">
          {PRESETS.map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => patch({ window_size: n })}
              className="py-1.5 rounded-lg text-xs font-medium transition-all"
              style={{
                background: windowSize === n ? 'rgba(139,92,246,0.15)' : 'rgba(139,92,246,0.05)',
                border: `1px solid ${windowSize === n ? 'rgba(139,92,246,0.5)' : 'rgba(139,92,246,0.1)'}`,
                color: windowSize === n ? ACCENT : '#64748b',
              }}
            >
              {n} msg
            </button>
          ))}
        </div>
      </div>

      {/* Info box */}
      <div className="rounded-lg bg-amber-50 border border-amber-100 px-3 py-2.5">
        <p className="text-[11px] text-amber-700 leading-relaxed">
          <strong>Escopo:</strong> A memória é isolada por <em>lead + fluxo + nó</em>. Cada lead tem seu próprio histórico e não há compartilhamento entre orgs.
        </p>
      </div>
    </div>
  )
}
