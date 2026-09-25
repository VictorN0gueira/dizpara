// supabase/functions/_shared/whatsapp/template-params.ts
//
// Mapeia as variáveis de lead (mesmo vocabulário de _shared/message-vars.ts:
// {nome} {email} {telefone} {cidade} {empresa} {data} {hora}) para o
// formato components[].parameters[] que a Graph API de ENVIO de template
// exige -- dois modos, dependendo de whatsapp_templates.parameter_format:
//
//   NAMED:      { type: 'text', parameter_name: 'nome', text: 'João' }
//   POSITIONAL: { type: 'text', text: 'João' }  (ordem no array = {{1}},{{2}}...)
//
// `variable_map` (jsonb em whatsapp_templates) é um array de nomes de
// variável NA ORDEM que o template espera -- ex.: ['nome', 'empresa'] pra
// um template com body "Olá {{1}}, aqui é da {{2}}". Pra NAMED, o próprio
// nome dentro de cada {{...}} já É o parameter_name.

import { interpolateVars, type MessageVarsLead } from '../message-vars.ts'

export interface MetaTemplateTextParameter {
  type: 'text'
  parameter_name?: string
  text: string
  // Fase 3 (Bloco 2a): índice de assinatura adicionado pra manter
  // MetaTemplateTextParameter estruturalmente atribuível a
  // MetaTemplateAnyParameter (abaixo) sem cast em nenhum call site
  // existente -- sem isso, o TypeScript exige o índice de assinatura
  // explícito em QUALQUER tipo nomeado (não-literal) atribuído a um tipo
  // com índice de assinatura, mesmo quando todas as propriedades batem
  // estruturalmente (achado ao vivo checando provider.test.ts, que já
  // passava um MetaTemplateTextParameter[] pronto pra
  // MetaTemplateComponent.parameters).
  [key: string]: unknown
}

/** Resolve o valor de uma variável nomeada (vocabulário de message-vars.ts) contra um lead. */
function resolveVariable(varName: string, lead: MessageVarsLead): string {
  const placeholder = `{${varName}}`
  const resolved = interpolateVars(placeholder, lead, false)
  // interpolateVars não reconhece a variável -> devolve o {texto} intacto
  // (nenhum .replace() bateu) -- fallback pra string vazia em vez de
  // mandar a chave literal "{variavel}" pra Meta.
  return resolved === placeholder ? '' : resolved
}

/** parameter_format='NAMED' -- um objeto por variável, com parameter_name explícito. */
export function buildNamedParameters(variableMap: string[], lead: MessageVarsLead): MetaTemplateTextParameter[] {
  return variableMap.map(varName => ({
    type: 'text' as const,
    parameter_name: varName,
    // Meta rejeita parâmetro vazio -- espaço é o fallback mínimo válido
    // quando a variável não resolve pra nada (ex.: lead sem e-mail).
    text: resolveVariable(varName, lead) || ' ',
  }))
}

/** parameter_format='POSITIONAL' -- array na ordem exata de variableMap (1º elemento = {{1}}). */
export function buildPositionalParameters(variableMap: string[], lead: MessageVarsLead): MetaTemplateTextParameter[] {
  return variableMap.map(varName => ({
    type: 'text' as const,
    text: resolveVariable(varName, lead) || ' ',
  }))
}

/**
 * Extrai os números de placeholder {{N}} presentes num texto de template,
 * em ordem NUMÉRICA -- nunca lexicográfica. Achado documentado no plano
 * macro (referência: Chatwoot template_processor_service.rb:83): ordenar
 * as chaves como STRING faz "{{10}}" vir antes de "{{2}}", e a Meta aceita
 * isso sem erro, entregando texto com os parâmetros trocados em silêncio.
 */
export function extractPositionalPlaceholderNumbers(templateText: string): number[] {
  const matches = templateText.matchAll(/\{\{(\d+)\}\}/g)
  const numbers = new Set<number>()
  for (const m of matches) numbers.add(Number(m[1]))
  return Array.from(numbers).sort((a, b) => a - b)
}

const HAS_NEWLINE_OR_TAB = /[\n\t]/
const HAS_4_PLUS_SPACES = / {4,}/

export interface TemplateValidationResult {
  valid: boolean
  errors: string[]
}

export interface MetaTemplateAnyParameter {
  type: string
  text?: string
  [key: string]: unknown
}

/**
 * Valida os parâmetros de um componente de template ANTES de submeter pra
 * Meta -- ela rejeita parâmetro vazio, com newline/tab, ou 4+ espaços
 * seguidos (achado do plano macro, mesma classe de validação do Chatwoot
 * populate_template_parameters_service.rb). Roda sobre o valor FINAL já
 * interpolado, como defesa em profundidade além do fallback de espaço em
 * buildNamedParameters/buildPositionalParameters.
 */
export function validateTemplateParameters(parameters: MetaTemplateAnyParameter[]): TemplateValidationResult {
  const errors: string[] = []
  parameters.forEach((p, i) => {
    // Fase 3 (Bloco 2a): só parâmetros de TEXTO passam pelas 3 regras
    // abaixo (vazio/newline-tab/4+ espaços) -- um parâmetro de mídia
    // ({type:'image'|'video'|'document'}), payload de botão
    // ({type:'payload'}) ou cupom ({type:'coupon_code'}) não tem `.text`
    // e sempre passava por aqui achando que era string vazia, ou pior,
    // lançava TypeError se `p.text` fosse `undefined` -- achado ao vivo
    // na exploração do Bloco 2a (2026-09-25): nenhum teste existente
    // cobria um MetaTemplateComponent com parâmetro não-texto.
    if (p.type !== 'text') return
    const text = p.text ?? ''
    const label = (p as { parameter_name?: string }).parameter_name ?? `#${i + 1}`
    if (text.trim().length === 0) {
      errors.push(`Parâmetro "${label}" está vazio`)
      return
    }
    if (HAS_NEWLINE_OR_TAB.test(text)) {
      errors.push(`Parâmetro "${label}" contém newline ou tab, não permitido pela Meta`)
      return
    }
    if (HAS_4_PLUS_SPACES.test(text)) {
      errors.push(`Parâmetro "${label}" contém 4 ou mais espaços seguidos, não permitido pela Meta`)
    }
  })
  return { valid: errors.length === 0, errors }
}
