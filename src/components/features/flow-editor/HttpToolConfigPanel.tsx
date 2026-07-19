import { useRef, useState } from 'react'
import { CaretDown, CaretRight } from '@phosphor-icons/react'
import { CustomSelect } from '@/components/ui/custom-select'
import { VarChips } from './FlowConfigPanel'
import { HTTP_METHODS, FLOW_VARS } from './types'
import type { HttpToolPayload } from './types'

type FlowVar = typeof FLOW_VARS[number]

type Props = {
  node: { id: string; data: Record<string, unknown> }
  onChangeData: (nodeId: string, newData: Record<string, unknown>) => void
  vars?: FlowVar[]
}

const inputCls = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300'
const textareaCls = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-slate-300'
const labelCls = 'block text-xs font-medium text-slate-600 mb-1'
const fieldCls = 'flex flex-col'

type KVPair = { key: string; value: string }

function KVEditor({
  items,
  onChange,
  keyPlaceholder = 'Chave',
  valuePlaceholder = 'Valor',
}: {
  items: KVPair[]
  onChange: (items: KVPair[]) => void
  keyPlaceholder?: string
  valuePlaceholder?: string
}) {
  const idsRef = useRef<string[]>([])
  while (idsRef.current.length < items.length) idsRef.current.push(crypto.randomUUID())
  idsRef.current = idsRef.current.slice(0, items.length)

  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item, i) => (
        <div key={idsRef.current[i]} className="flex gap-1 items-center">
          <input
            className={`${inputCls} flex-1 min-w-0`}
            placeholder={keyPlaceholder}
            value={item.key}
            onChange={e => onChange(items.map((it, j) => j === i ? { ...it, key: e.target.value } : it))}
          />
          <input
            className={`${inputCls} flex-1 min-w-0`}
            placeholder={valuePlaceholder}
            value={item.value}
            onChange={e => onChange(items.map((it, j) => j === i ? { ...it, value: e.target.value } : it))}
          />
          <button
            type="button"
            onClick={() => onChange(items.filter((_, j) => j !== i))}
            className="shrink-0 p-1 text-slate-400 hover:text-red-500 transition-colors"
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...items, { key: '', value: '' }])}
        className="text-xs text-slate-500 hover:text-slate-700 border border-dashed border-slate-300 rounded-lg py-1.5 hover:bg-slate-50 transition-colors"
      >
        + Adicionar
      </button>
    </div>
  )
}

export function HttpToolConfigPanel({ node, onChangeData, vars = FLOW_VARS }: Props) {
  const payload = ((node.data?.payload ?? {}) as HttpToolPayload) ?? ({} as HttpToolPayload)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const urlRef = useRef<HTMLInputElement>(null)

  function patchPayload(fields: Partial<HttpToolPayload>) {
    onChangeData(node.id, {
      payload: { ...(payload as object), ...fields },
    })
  }

  const method = payload.method ?? 'GET'
  const authMode = payload.auth_mode ?? 'none'
  const bodyType = payload.body_type ?? 'none'
  const queryParams = Array.isArray(payload.query_params) ? (payload.query_params as KVPair[]) : []
  const headersKv = Array.isArray(payload.headers_kv) ? (payload.headers_kv as KVPair[]) : []
  const bodyForm = Array.isArray(payload.body_form) ? (payload.body_form as KVPair[]) : []
  const hasBody = ['POST', 'PUT', 'PATCH'].includes(method)

  return (
    <div className="flex flex-col gap-4">
      {/* Identidade da ferramenta para IA */}
      <div className="rounded-lg bg-cyan-50 border border-cyan-100 p-3 flex flex-col gap-3">
        <p className="text-[10px] font-semibold text-cyan-700 uppercase tracking-wide">Identidade para o Agente IA</p>
        <div className={fieldCls}>
          <label className={labelCls}>Nome da ferramenta</label>
          <input
            className={inputCls}
            type="text"
            placeholder="ex: buscar_lead, consultar_crm"
            value={payload.tool_name ?? ''}
            onChange={(e) => patchPayload({ tool_name: e.target.value.replace(/\s+/g, '_') })}
          />
          <p className="text-[10px] text-slate-400 mt-0.5">Sem espaços. Ex: buscar_produto</p>
        </div>
        <div className={fieldCls}>
          <label className={labelCls}>Descrição (o que faz)</label>
          <textarea
            className={textareaCls}
            rows={2}
            placeholder="Ex: Busca informações do lead no CRM externo"
            value={payload.tool_description ?? ''}
            onChange={(e) => patchPayload({ tool_description: e.target.value })}
          />
        </div>
      </div>

      {/* Método + URL */}
      <div className={fieldCls}>
        <label className={labelCls}>Método</label>
        <CustomSelect
          value={method}
          onValueChange={(val) => patchPayload({ method: val as HttpToolPayload['method'] })}
          options={HTTP_METHODS.map(m => ({ value: m, label: m }))}
          size="sm"
        />
      </div>

      <div className={fieldCls}>
        <label className={labelCls}>URL <span className="text-red-500">*</span></label>
        <input
          ref={urlRef}
          className={`${inputCls} ${!payload.url?.trim() ? 'border-amber-300 focus:ring-amber-300' : ''}`}
          type="text"
          placeholder="https://api.exemplo.com/endpoint"
          value={payload.url ?? ''}
          onChange={(e) => patchPayload({ url: e.target.value })}
        />
        <VarChips
          fieldRef={urlRef}
          onInsert={(val) => patchPayload({ url: val })}
          vars={vars}
        />
        {!payload.url?.trim() && (
          <p className="text-[10px] text-amber-600 mt-0.5">URL obrigatória para execução.</p>
        )}
      </div>

      {/* Autenticação */}
      <div className={fieldCls}>
        <label className={labelCls}>Autenticação</label>
        <CustomSelect
          value={authMode}
          onValueChange={(val) => patchPayload({ auth_mode: val as HttpToolPayload['auth_mode'] })}
          options={[
            { value: 'none', label: 'Nenhuma' },
            { value: 'bearer', label: 'Bearer Token' },
            { value: 'basic', label: 'Basic Auth' },
            { value: 'api_key_header', label: 'API Key — Header' },
            { value: 'api_key_query', label: 'API Key — Query' },
          ]}
          size="sm"
        />
      </div>

      {authMode === 'bearer' && (
        <div className={fieldCls}>
          <label className={labelCls}>Token</label>
          <input
            className={inputCls}
            type="password"
            placeholder="eyJ…"
            value={payload.auth_token ?? ''}
            onChange={(e) => patchPayload({ auth_token: e.target.value })}
          />
        </div>
      )}

      {authMode === 'basic' && (
        <>
          <div className={fieldCls}>
            <label className={labelCls}>Usuário</label>
            <input
              className={inputCls}
              type="text"
              placeholder="username"
              value={payload.auth_username ?? ''}
              onChange={(e) => patchPayload({ auth_username: e.target.value })}
            />
          </div>
          <div className={fieldCls}>
            <label className={labelCls}>Senha</label>
            <input
              className={inputCls}
              type="password"
              placeholder="••••••••"
              value={payload.auth_password ?? ''}
              onChange={(e) => patchPayload({ auth_password: e.target.value })}
            />
          </div>
        </>
      )}

      {(authMode === 'api_key_header' || authMode === 'api_key_query') && (
        <>
          <div className={fieldCls}>
            <label className={labelCls}>{authMode === 'api_key_query' ? 'Nome do parâmetro' : 'Nome do header'}</label>
            <input
              className={inputCls}
              type="text"
              placeholder={authMode === 'api_key_query' ? 'api_key' : 'X-API-Key'}
              value={payload.auth_key_name ?? ''}
              onChange={(e) => patchPayload({ auth_key_name: e.target.value })}
            />
          </div>
          <div className={fieldCls}>
            <label className={labelCls}>Valor</label>
            <input
              className={inputCls}
              type="password"
              placeholder="••••••••"
              value={payload.auth_key_value ?? ''}
              onChange={(e) => patchPayload({ auth_key_value: e.target.value })}
            />
          </div>
        </>
      )}

      {/* Avançado (params, headers, body) */}
      <div className="flex flex-col">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-700 py-1"
        >
          {advancedOpen ? <CaretDown size={13} /> : <CaretRight size={13} />}
          Query params, headers e body
        </button>

        {advancedOpen && (
          <div className="flex flex-col gap-3 pt-2 pl-2 border-l-2 border-slate-100">
            <div className={fieldCls}>
              <label className={labelCls}>Query Parameters (estáticos)</label>
              <KVEditor
                items={queryParams}
                onChange={(items) => patchPayload({ query_params: items })}
                keyPlaceholder="nome"
                valuePlaceholder="valor"
              />
            </div>

            <div className={fieldCls}>
              <label className={labelCls}>Headers</label>
              <KVEditor
                items={headersKv}
                onChange={(items) => patchPayload({ headers_kv: items })}
                keyPlaceholder="Content-Type"
                valuePlaceholder="application/json"
              />
            </div>

            {hasBody && (
              <>
                <div className={fieldCls}>
                  <label className={labelCls}>Tipo de Body</label>
                  <CustomSelect
                    value={bodyType}
                    onValueChange={(val) => patchPayload({ body_type: val as HttpToolPayload['body_type'] })}
                    options={[
                      { value: 'none', label: 'Nenhum (IA decide)' },
                      { value: 'json', label: 'JSON fixo' },
                      { value: 'form', label: 'Form Data fixo' },
                    ]}
                    size="sm"
                  />
                </div>

                {bodyType === 'json' && (
                  <div className={fieldCls}>
                    <label className={labelCls}>Body JSON (estático)</label>
                    <textarea
                      className={textareaCls}
                      rows={3}
                      placeholder={'{\n  "key": "value"\n}'}
                      value={payload.body_json ?? ''}
                      onChange={(e) => patchPayload({ body_json: e.target.value })}
                    />
                  </div>
                )}

                {bodyType === 'form' && (
                  <div className={fieldCls}>
                    <label className={labelCls}>Form Data</label>
                    <KVEditor
                      items={bodyForm}
                      onChange={(items) => patchPayload({ body_form: items })}
                      keyPlaceholder="campo"
                      valuePlaceholder="valor"
                    />
                  </div>
                )}
              </>
            )}

            <div className={fieldCls}>
              <label className={labelCls}>Timeout (1–30s)</label>
              <input
                className={inputCls}
                type="number"
                min={1}
                max={30}
                value={payload.timeout_sec ?? 10}
                onChange={(e) => patchPayload({ timeout_sec: Number(e.target.value) })}
              />
            </div>
          </div>
        )}
      </div>

      <p className="text-[11px] text-slate-400 bg-slate-50 rounded-lg px-3 py-2">
        A IA pode passar <strong>body</strong> e <strong>query params adicionais</strong> ao chamar esta ferramenta. Os valores estáticos acima são mesclados com os da IA.
      </p>
    </div>
  )
}
