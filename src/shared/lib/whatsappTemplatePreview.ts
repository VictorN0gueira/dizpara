// src/shared/lib/whatsappTemplatePreview.ts
//
// Leitura/preview de template da API oficial do WhatsApp. Consolidado aqui
// em 2026-09-23 porque `extractTemplateBodyText` já existia duplicada em
// CampaignDetail.tsx e CampaignCreateModal.tsx, e `resolvePreviewText` vivia
// isolada em TemplateEditorModal.tsx -- o wizard passou a precisar das duas
// (coerência mensagem/template), e uma 4a cópia manual repetiria a classe de
// bug de "espelho dessincronizado" já documentada no CLAUDE.md deste projeto.

/** Componente BODY do shape bruto de template da Graph API da Meta. */
interface MetaBodyComponent {
  type: 'BODY'
  text: string
  example?: { body_text?: string[][] }
}

function isBodyComponent(c: unknown): c is MetaBodyComponent {
  return typeof c === 'object' && c !== null
    && (c as Record<string, unknown>).type === 'BODY'
    && typeof (c as Record<string, unknown>).text === 'string'
}

// `components` é o shape bruto de template da Graph API (array de objetos
// {type, text, example?, ...}), não um contrato nosso. `type === 'BODY'`
// confirmado via SQL ao vivo contra templates reais do banco (2 templates,
// teste_bloco_c_final/teste_validacao_01, 2026-09-22) -- literal maiúsculo,
// igual documentado no comentário de DbWhatsAppTemplate em database.ts.
/** Corpo cru do template, com os placeholders ainda no formato da Meta. */
export function extractTemplateBodyText(components: unknown[]): string {
  return components.find(isBodyComponent)?.text ?? ''
}

/** Valores de exemplo que a Meta exige em template com variável (usado na
 * revisão humana) -- dobra como valor de fallback pro preview local. */
export function extractTemplateExampleValues(components: unknown[]): string[] {
  return components.find(isBodyComponent)?.example?.body_text?.[0] ?? []
}

// Resolve tanto {{1}},{{2}}... (POSITIONAL, o único formato que o editor de
// templates CRIA) quanto {{nome}},{{empresa}}... (NAMED) -- achado ao vivo
// testando contra dado real de produção (2026-09-21): o template
// "teste_bloco_c_final" (criado num teste manual do Bloco C, ANTES do editor
// existir) usa parameter_format='NAMED' com placeholder `{{nome}}` no corpo.
// Sem o segundo `.split()` abaixo, esse `{{nome}}` sobrevive intacto até
// chegar em WhatsAppPhonePreview, que faz sua PRÓPRIA substituição de
// `{nome}` (chave simples) -- e `{{nome}}` contém `{nome}` como substring,
// then o preview substituía só o miolo e deixava um artefato visual tipo
// "{João Silva}" (chaves externas sobrando). Resolver os dois formatos aqui,
// ANTES de entregar o texto pro preview, evita essa colisão pra qualquer
// template, independente de quando/como ele foi criado.
export function resolveTemplatePreviewText(
  bodyText: string,
  variableMap: string[],
  exampleValues: string[],
): string {
  let result = bodyText
  variableMap.forEach((varName, i) => {
    const n = i + 1
    const value = exampleValues[i]?.trim() || `[exemplo ${n}]`
    result = result.split(`{{${n}}}`).join(value)
    result = result.split(`{{${varName}}}`).join(value)
  })
  return result
}
