// src/features/whatsapp/components/TemplateEditorModal.tsx
//
// Editor de template da API oficial do WhatsApp (Bloco F, Task 1). Só cobre
// o componente BODY (texto) -- header/footer/botões de template ficam fora
// do escopo desta task (YAGNI: nenhum consumidor pediu ainda, e o CRUD do
// Bloco C já aceita `components` como array livre, então dá pra estender
// depois sem quebrar nada aqui).
//
// `components`/`variable_map` seguem o contrato REAL confirmado lendo
// supabase/functions/manage-whatsapp-templates/index.ts e
// supabase/functions/_shared/whatsapp/template-params.ts:
//   - `components` é o formato de template da Graph API da Meta --
//     [{ type: 'BODY', text: '...{{1}}...', example: { body_text: [[...]] } }].
//     O `example.body_text` é exigido pela Meta pra template com variável
//     (usado na revisão humana) -- dobra como valor de fallback pro preview
//     local aqui no modal.
//   - `variable_map` é um array de nomes do MESMO vocabulário de
//     src/shared/lib/messageVariables.ts (CAMPAIGN_BODY_VARIABLES), na ordem
//     dos placeholders {{1}},{{2}}... -- é isso que
//     supabase/functions/_shared/whatsapp/template-params.ts usa pra resolver
//     o valor real do lead no momento do ENVIO (não da criação do template).
//
// Sempre POSITIONAL (nunca expõe NAMED nesta v1) -- é o default mais seguro
// do próprio backend (comentário em manage-whatsapp-templates/index.ts:166-171
// sobre a Meta interpretar `{{nome}}` como posicional se `parameter_format`
// não vier explícito), e reduz a superfície de erro do editor sem tirar
// nenhuma capacidade que o backend já suporte via NAMED depois.
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Plus, Trash, CircleNotch, PaperPlaneTilt, FloppyDisk } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/shared/ui/dialog'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CustomSelect } from '@/shared/ui/custom-select'
import { cn } from '@/shared/lib/utils'
import { CAMPAIGN_BODY_VARIABLES } from '@/shared/lib/messageVariables'
import { PhoneFrame } from '@/features/campaigns/components/preview/PhoneFrame'
import { MessagePreview } from '@/features/campaigns/components/preview/MessagePreview'
import { fromTemplate } from '@/features/campaigns/components/preview/previewAdapters'
import { parseTemplateComponents } from '@/shared/lib/whatsappTemplate/parse'
import { callTemplatesEdge } from '../lib/templatesEdgeClient'
import { resolvePrice } from '@/shared/lib/whatsappConversationPrice'
import { extractTemplateBodyText, extractTemplateExampleValues, resolveTemplatePreviewText } from '@/shared/lib/whatsappTemplatePreview'
import type {
  DbWhatsAppTemplate, DbWhatsAppInstance, DbWhatsAppConversationPrice, WhatsAppTemplateCategory,
} from '@/shared/types/database'

const NAME_PATTERN = /^[a-z][a-z0-9_]{0,511}$/
// Limite de corpo de template da Meta. Sem isso, o usuario so descobria que
// passou do limite quando a Meta rejeitava -- horas ou ate 24h depois.
const BODY_MAX_LENGTH = 1024
const LANGUAGE_OPTIONS = [
  { value: 'pt_BR', label: 'Português (Brasil)' },
  { value: 'en_US', label: 'Inglês (EUA)' },
  { value: 'es_ES', label: 'Espanhol (Espanha)' },
  { value: 'es_MX', label: 'Espanhol (México)' },
]
const CATEGORY_OPTIONS: { value: WhatsAppTemplateCategory; label: string }[] = [
  { value: 'MARKETING', label: 'Marketing' },
  { value: 'UTILITY', label: 'Utilidade' },
  { value: 'AUTHENTICATION', label: 'Autenticação' },
]

function sanitizeName(raw: string): string {
  return raw.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '')
}

// Espelha extractPositionalPlaceholderNumbers de
// supabase/functions/_shared/whatsapp/template-params.ts:60-65 -- não importa
// o arquivo direto (é código-alvo Deno do lado do backend, sem ponte com o
// bundle Vite do frontend, mesmo padrão de separação deliberada já usado
// entre _shared/message-vars.ts e src/shared/lib/messageVariables.ts).
function extractPlaceholderNumbers(text: string): number[] {
  const numbers = new Set<number>()
  for (const m of text.matchAll(/\{\{(\d+)\}\}/g)) numbers.add(Number(m[1]))
  return Array.from(numbers).sort((a, b) => a - b)
}

function suggestDuplicateName(original: string): string {
  return sanitizeName(`${original}_copia`).slice(0, 512) || 'template_copia'
}

interface TemplateEditorModalProps {
  open: boolean
  onClose: () => void
  onSaved: () => void
  instances: DbWhatsAppInstance[]           // já filtradas provider='meta_official'
  prices: DbWhatsAppConversationPrice[]     // whatsapp_conversation_prices, country='BR'
  template: DbWhatsAppTemplate | null       // null = criar novo
  readOnly: boolean                         // true = só visualizar (ação "preview" da lista)
}

export function TemplateEditorModal({ open, onClose, onSaved, instances, prices, template, readOnly }: TemplateEditorModalProps) {
  const [name, setName] = useState('')
  const [language, setLanguage] = useState('pt_BR')
  const [category, setCategory] = useState<WhatsAppTemplateCategory>('MARKETING')
  const [instanceId, setInstanceId] = useState('')
  const [bodyText, setBodyText] = useState('')
  const [variableMap, setVariableMap] = useState<string[]>([])
  const [exampleValues, setExampleValues] = useState<string[]>([])
  // Ids estáveis por slot (não reaproveita o índice do array como key) --
  // achado de revisão (react-reviewer): usar `key={i}` faz o React reciclar a
  // identidade do DOM/foco de uma linha pra outra depois de removeVariable()
  // deslocar os índices seguintes.
  const [variableIds, setVariableIds] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // Rascunho/rejeitado continuam sendo editados localmente (UPDATE direto, sem
  // tocar a Meta -- rascunho nunca foi submetido, rejeitado precisa de um
  // `submit` novo). Aprovado/pausado passam a poder ser editados NA META via a
  // ação 'edit' (Task 8, 2026-09-23), que dispara reavaliação automática.
  // Nome e idioma ficam travados nesse modo: a Meta não permite alterar
  // nenhum dos dois depois da submissão. Pendente/desativado continuam sem
  // caminho de edição in-place -- só "duplicar" (cria rascunho novo).
  const isEditableInPlace = !!template && (template.status === 'draft' || template.status === 'rejected')
  const isMetaEditable = !!template && (template.status === 'approved' || template.status === 'paused')
  const isDuplicate = !!template && !isEditableInPlace && !isMetaEditable
  const isCreate = !template

  useEffect(() => {
    if (!open) return
    if (template) {
      setName(isDuplicate ? suggestDuplicateName(template.name) : template.name)
      setLanguage(template.language)
      setCategory(template.category)
      setInstanceId(template.instance_id)
      setBodyText(extractTemplateBodyText(template.components))
      const map = template.variable_map ?? []
      setVariableMap(map)
      const examples = extractTemplateExampleValues(template.components)
      setExampleValues(map.map((_, i) => examples[i] ?? ''))
      setVariableIds(map.map(() => crypto.randomUUID()))
    } else {
      setName('')
      setLanguage('pt_BR')
      setCategory('MARKETING')
      setInstanceId(instances[0]?.id ?? '')
      setBodyText('')
      setVariableMap([])
      setExampleValues([])
      setVariableIds([])
    }
    // Efeito de "resetar o formulário quando o modal abre pra um template
    // diferente". `isDuplicate`/`isCreate` são DERIVADOS de `template` (não
    // têm estado próprio) e `instances` só é lido no branch de criação, onde
    // o botão "Novo template" já fica desabilitado até a lista carregar (ver
    // WhatsAppTemplates.tsx) -- incluir esses dois na dep list re-rodaria o
    // reset toda vez que `instances` revalida em background (Realtime/refetch),
    // apagando o que o usuário já tinha digitado no formulário aberto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, template])

  function insertVariable(tag: string) {
    if (readOnly) return
    const varName = tag.replace(/[{}]/g, '')
    const nextNumber = variableMap.length + 1
    const placeholder = `{{${nextNumber}}}`
    const el = textareaRef.current
    const start = el?.selectionStart ?? bodyText.length
    const end = el?.selectionEnd ?? bodyText.length
    const newText = bodyText.slice(0, start) + placeholder + bodyText.slice(end)
    setBodyText(newText)
    setVariableMap(prev => [...prev, varName])
    setExampleValues(prev => [...prev, ''])
    setVariableIds(prev => [...prev, crypto.randomUUID()])
    requestAnimationFrame(() => {
      el?.focus()
      const pos = start + placeholder.length
      el?.setSelectionRange(pos, pos)
    })
  }

  function removeVariable(index: number) {
    const removedNumber = index + 1
    let newText = bodyText.split(`{{${removedNumber}}}`).join('')
    for (let n = removedNumber + 1; n <= variableMap.length; n++) {
      newText = newText.split(`{{${n}}}`).join(`{{${n - 1}}}`)
    }
    setBodyText(newText)
    setVariableMap(prev => prev.filter((_, i) => i !== index))
    setExampleValues(prev => prev.filter((_, i) => i !== index))
    setVariableIds(prev => prev.filter((_, i) => i !== index))
  }

  function validate(): string | null {
    const trimmedName = name.trim()
    if (!trimmedName || !NAME_PATTERN.test(trimmedName)) {
      return 'Nome inválido -- use apenas letras minúsculas, números e underscore, começando com letra'
    }
    if (!language) return 'Selecione o idioma'
    if (isCreate || isDuplicate) {
      if (!instanceId) return 'Selecione a conexão (instância) da API oficial'
    }
    if (!bodyText.trim()) return 'O corpo do template não pode ficar vazio'
    if (bodyText.trim().length > BODY_MAX_LENGTH) {
      return `O corpo passa do limite da Meta: ${bodyText.trim().length} de ${BODY_MAX_LENGTH} caracteres`
    }
    const expected = variableMap.map((_, i) => i + 1)
    const found = extractPlaceholderNumbers(bodyText)
    const sequentialOk = found.length === expected.length && found.every((n, i) => n === expected[i])
    if (!sequentialOk) {
      return 'As variáveis do corpo precisam ser {{1}}, {{2}}... em ordem -- use os botões de variável em vez de editar as chaves manualmente'
    }
    if (exampleValues.some(v => !v.trim())) {
      return 'Preencha um valor de exemplo pra cada variável -- a Meta rejeita template com variável sem exemplo'
    }
    return null
  }

  function buildComponents(): Record<string, unknown>[] {
    const bodyComponent: Record<string, unknown> = { type: 'BODY', text: bodyText.trim() }
    if (variableMap.length > 0) {
      bodyComponent.example = { body_text: [exampleValues.map(v => v.trim())] }
    }
    return [bodyComponent]
  }

  // Grava o rascunho (INSERT via ação 'create' do backend, ou UPDATE direto
  // na linha existente quando editável in-place -- não existe ação 'update'
  // no backend, então a edição de rascunho/rejeitado usa o client do
  // Supabase direto, amparada pela mesma RLS que o backend usaria
  // (whatsapp_templates_update_admin, migration 516) -- confirmado lendo o
  // schema real antes de escrever este código.
  async function persist(): Promise<string> {
    const components = buildComponents()
    if (isEditableInPlace && template) {
      const { error } = await supabase.from('whatsapp_templates').update({
        name: name.trim(), language, category, components, variable_map: variableMap,
      }).eq('id', template.id)
      if (error) throw error
      return template.id
    }
    // Aprovado/pausado: edição de verdade NA META (action 'edit'), que
    // substitui o `components` do template já existente e dispara
    // reavaliação automática -- nunca cria uma linha nova, por isso não
    // precisa (nem pode) checar o limite de plano de templates aqui.
    if (isMetaEditable && template) {
      await callTemplatesEdge({
        action: 'edit',
        template_id: template.id,
        components,
        variable_map: variableMap,
        category,
      })
      return template.id
    }
    const result = await callTemplatesEdge({
      action: 'create',
      instance_id: instanceId,
      name: name.trim(),
      language,
      category,
      parameter_format: 'POSITIONAL',
      components,
      variable_map: variableMap,
    })
    // Não confia cegamente no shape da resposta (achado de revisão,
    // typescript-reviewer) -- se o backend um dia mudar o campo de retorno de
    // handleCreate, isso falha aqui com uma mensagem clara em vez de mandar
    // um template_id undefined pra ação 'submit' logo em seguida.
    if (typeof result.id !== 'string' || !result.id) {
      throw new Error('Resposta inesperada do servidor -- id do template ausente')
    }
    return result.id
  }

  async function handleSaveDraft() {
    const err = validate()
    if (err) { toast.error(err); return }
    setSaving(true)
    try {
      await persist()
      toast.success('Rascunho salvo')
      onSaved()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao salvar rascunho')
    } finally {
      setSaving(false)
    }
  }

  async function handleSubmitForApproval() {
    const err = validate()
    if (err) { toast.error(err); return }
    setSubmitting(true)
    try {
      const id = await persist()
      // Em modo isMetaEditable, `persist()` já chamou action:'edit', que por
      // si só dispara a reavaliação da Meta -- um 'submit' extra aqui criaria
      // um SEGUNDO template na WABA (submit sempre faz POST num endpoint de
      // criação), duplicando o template na Meta. Só os modos rascunho/
      // duplicar (que ainda não têm meta_template_id ou estão criando um novo)
      // precisam do submit separado.
      if (!isMetaEditable) {
        await callTemplatesEdge({ action: 'submit', template_id: id })
      }
      toast.success(
        isMetaEditable
          ? 'Template atualizado -- a Meta vai reavaliar e o status volta pra "Em análise".'
          : 'Template enviado pra Meta -- a aprovação costuma levar de minutos a 24h.'
      )
      onSaved()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao enviar template pra aprovação')
    } finally {
      setSubmitting(false)
    }
  }

  const price = resolvePrice(category, prices)
  const previewText = resolveTemplatePreviewText(bodyText, variableMap, exampleValues) || 'Corpo do template aparecerá aqui...'
  // Preview mostra header/footer/botões/carrossel do template ORIGINAL (se
  // for edição de um template já rico) -- este editor ainda não tem UI pra
  // criar/editar essas partes (Bloco 4, "Estúdio"), só sobrepõe o corpo com
  // o texto sendo editado ao vivo.
  const parsedTemplate = useMemo(() => parseTemplateComponents((template?.components as unknown[]) ?? []), [template])
  const previewMessage = useMemo(() => fromTemplate(parsedTemplate, previewText), [parsedTemplate, previewText])
  const busy = saving || submitting
  const instanceOptions = instances.map(i => ({
    value: i.id,
    label: i.display_name ?? i.display_phone_number ?? i.instance_name,
  }))

  let title = 'Novo template'
  if (readOnly) title = 'Visualizar template'
  else if (isDuplicate) title = 'Duplicar como novo rascunho'
  else if (template?.status === 'rejected') title = 'Corrigir e reenviar'
  else if (isEditableInPlace) title = 'Editar rascunho'
  else if (isMetaEditable) title = 'Editar template aprovado'

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>

        {isDuplicate && !readOnly && (
          <p className="text-xs text-muted-foreground bg-muted/50 rounded-lg px-3 py-2">
            Editar um template {template?.status === 'approved' ? 'aprovado' : 'já submetido'} cria um novo
            rascunho com outro nome -- o original (&quot;{template?.name}&quot;) permanece intacto até você decidir excluí-lo.
          </p>
        )}

        {isMetaEditable && !readOnly && (
          <p className="text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 rounded-lg px-3 py-2">
            Ao salvar, a Meta reavalia o template automaticamente — ele volta para <strong>Em análise</strong> e
            pode ser aprovado ou reprovado. A Meta permite <strong>1 edição a cada 24h</strong> (máx. 10 por mês)
            em template aprovado. O nome e o idioma não podem mudar.
          </p>
        )}

        {!readOnly && template?.parameter_format === 'NAMED' && (
          <p className="text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 rounded-lg px-3 py-2">
            Este template foi criado com parâmetros NAMED (placeholders com nome, tipo <code>{'{{nome}}'}</code>) --
            este editor só monta templates POSITIONAL (<code>{'{{1}}'}</code>, <code>{'{{2}}'}</code>...). Pra
            corrigir e reenviar, remova as variáveis existentes e reinsira com os botões abaixo antes de salvar.
          </p>
        )}

        <div className="grid grid-cols-1 md:grid-cols-[1fr_220px] gap-5">
          <div className="space-y-3 min-w-0">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="tpl-name" className="text-xs font-semibold">Nome (identificador)</label>
                <Input
                  id="tpl-name"
                  value={name}
                  onChange={e => setName(sanitizeName(e.target.value))}
                  placeholder="ex: confirmacao_agendamento"
                  disabled={readOnly || busy || isMetaEditable}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold">Idioma</label>
                <CustomSelect
                  value={language}
                  onValueChange={setLanguage}
                  options={LANGUAGE_OPTIONS}
                  disabled={readOnly || busy || isMetaEditable}
                />
              </div>
            </div>
            {isMetaEditable && !readOnly && (
              <p className="text-[11px] text-muted-foreground">
                Nome e idioma não podem ser alterados depois que o template já foi enviado à Meta.
              </p>
            )}

            <div className="space-y-1">
              <label className="text-xs font-semibold">Categoria</label>
              <CustomSelect
                value={category}
                onValueChange={v => setCategory(v as WhatsAppTemplateCategory)}
                options={CATEGORY_OPTIONS}
                disabled={readOnly || busy}
              />
              <p className="text-[11px] text-muted-foreground">
                {price !== null
                  ? `≈ US$ ${price.toFixed(4)}/mensagem faturável (preço de referência, Brasil -- ver estimativa em whatsapp_conversation_prices)`
                  : 'Sem preço de referência cadastrado pra essa categoria ainda'}
              </p>
            </div>

            {!readOnly && (isCreate || isDuplicate) && (
              <div className="space-y-1">
                {/* CustomSelect (Radix Select) não expõe id/aria-labelledby pra
                    associação programática -- mesmo padrão "label visual solto"
                    já usado em todo o resto do projeto onde CustomSelect aparece
                    (ex.: AdminBlog.tsx:147-157); mudar isso é decisão de
                    componente compartilhado, fora do escopo desta task. */}
                <label className="text-xs font-semibold">Conexão (instância)</label>
                <CustomSelect
                  value={instanceId}
                  onValueChange={setInstanceId}
                  options={instanceOptions}
                  placeholder="Selecione a conexão..."
                  disabled={busy || instanceOptions.length === 0}
                />
              </div>
            )}

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label htmlFor="tpl-body" className="text-xs font-semibold">
                  Corpo da mensagem
                  <span className={cn(
                    'ml-2 font-normal tabular-nums',
                    bodyText.length > BODY_MAX_LENGTH ? 'text-destructive' : 'text-muted-foreground',
                  )}>
                    {bodyText.length}/{BODY_MAX_LENGTH}
                  </span>
                </label>
                {!readOnly && (
                  <div className="flex flex-wrap gap-1 justify-end">
                    {CAMPAIGN_BODY_VARIABLES.map(v => (
                      <button
                        key={v.tag}
                        type="button"
                        onClick={() => insertVariable(v.tag)}
                        disabled={busy}
                        title={v.desc}
                        className="text-[10px] px-1.5 py-0.5 rounded-md border bg-muted/40 hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <Plus size={9} className="inline -mt-0.5" /> {v.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <textarea
                id="tpl-body"
                ref={textareaRef}
                value={bodyText}
                onChange={e => setBodyText(e.target.value)}
                rows={5}
                disabled={readOnly || busy}
                placeholder="Ex: Olá {{1}}, sua consulta na {{2}} está confirmada."
                className="w-full rounded-lg border bg-background px-3 py-2 text-xs resize-y disabled:opacity-60"
              />
              <p className="text-[10px] text-muted-foreground">
                Clique numa variável acima pra inserir o próximo placeholder ({'{{'}N{'}}'})  no corpo -- a Meta exige
                que o texto final use exatamente esse formato numerado, em ordem.
              </p>
            </div>

            {variableMap.length > 0 && (
              <div className="space-y-1.5">
                <label className="text-xs font-semibold">Valores de exemplo (obrigatório p/ cada variável)</label>
                {variableMap.map((varName, i) => {
                  const varDef = CAMPAIGN_BODY_VARIABLES.find(v => v.tag === `{${varName}}`)
                  const inputId = `tpl-example-${variableIds[i] ?? i}`
                  return (
                    <div key={variableIds[i] ?? i} className="flex items-center gap-2">
                      <label htmlFor={inputId} className="text-[10px] font-mono text-muted-foreground w-10 flex-shrink-0">{`{{${i + 1}}}`}</label>
                      <Input
                        id={inputId}
                        value={exampleValues[i] ?? ''}
                        onChange={e => setExampleValues(prev => prev.map((v, idx) => idx === i ? e.target.value : v))}
                        placeholder={`Exemplo pra ${varDef?.label ?? varName}`}
                        disabled={readOnly || busy}
                        className="flex-1"
                      />
                      {!readOnly && (
                        <button
                          type="button"
                          onClick={() => removeVariable(i)}
                          disabled={busy}
                          className="p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-red-500 transition-colors flex-shrink-0"
                          title="Remover variável"
                          aria-label={`Remover variável ${varDef?.label ?? varName}`}
                        >
                          <Trash size={12} />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            {/* Mesmo bloco destacado de WhatsAppTemplates.tsx (Task 6,
                2026-09-23), versao compacta pro espaco do modal -- a Meta nao
                expoe endpoint de apelacao, so a UI do WhatsApp Manager
                (Solicitar revisao -> justificar -> resposta em 24-48h, sem
                prazo garantido). Condicao e so `status === 'rejected'`, sem
                exigir rejection_reason, pelo mesmo motivo do bloco da lista. */}
            {template?.status === 'rejected' && (
              <div className="rounded-lg border border-red-300/70 bg-red-50 dark:bg-red-950/30 dark:border-red-900/50 px-3 py-2 space-y-1">
                <p className="text-[11px] text-red-700 dark:text-red-400">
                  <strong>Rejeitado pela Meta{template.rejection_reason ? `: ${template.rejection_reason}` : ''}.</strong>{' '}
                  Corrija o texto acima e reenvie para nova análise, ou conteste a decisão — a contestação só existe
                  no WhatsApp Manager da Meta (abra o template lá → "Solicitar revisão" → justifique; resposta em
                  24-48h, sem prazo garantido).
                </p>
                <a
                  href="https://business.facebook.com/wa/manage/message-templates/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] font-medium text-red-700 dark:text-red-400 underline inline-block"
                >
                  Abrir o WhatsApp Manager →
                </a>
              </div>
            )}
          </div>

          <div className={cn('flex-shrink-0', readOnly && 'md:col-span-1')}>
            <PhoneFrame>
              <MessagePreview message={previewMessage} />
            </PhoneFrame>
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>{readOnly ? 'Fechar' : 'Cancelar'}</Button>
          {!readOnly && (
            <>
              {/* Em modo isMetaEditable não existe "rascunho" -- o template já
                  está na Meta. Mostrar os dois botões faria os dois disparar a
                  MESMA ação ('edit', via persist()) com rótulos diferentes,
                  arriscando um duplo clique gastar as 1/24h da Meta à toa. */}
              {!isMetaEditable && (
                <Button variant="outline" onClick={handleSaveDraft} disabled={busy}>
                  {saving ? <CircleNotch size={14} className="animate-spin" /> : <FloppyDisk size={14} />}
                  Salvar rascunho
                </Button>
              )}
              <Button onClick={handleSubmitForApproval} disabled={busy}>
                {submitting ? <CircleNotch size={14} className="animate-spin" /> : <PaperPlaneTilt size={14} />}
                {isMetaEditable ? 'Salvar e reenviar pra análise' : 'Enviar para aprovação'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
