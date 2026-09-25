// src/features/campaigns/components/preview/formatWhatsAppText.tsx
//
// Interpreta a sintaxe de formatação de texto do WhatsApp -- negrito
// *texto*, itálico _texto_, tachado ~texto~, monoespaçado ```texto``` --
// pra exibir no preview exatamente como o destinatário veria. NÃO existia
// nenhum utilitário equivalente no projeto antes deste bloco (confirmado
// por grep amplo em src/features/whatsapp e src/features/campaigns) --
// WhatsAppPhonePreview.tsx mostrava "*negrito*" como texto cru.
//
// Implementado como parser de token + componente React puro -- NUNCA
// dangerouslySetInnerHTML (regra de segurança React do projeto). Não
// suporta aninhamento (o próprio WhatsApp também não garante isso de
// forma confiável).

export type FormatToken =
  | { type: 'text'; text: string }
  | { type: 'bold' | 'italic' | 'strike' | 'mono'; text: string }

const FORMAT_REGEX = /```([^`\n]+)```|\*([^*\n]+)\*|_([^_\n]+)_|~([^~\n]+)~/g

export function tokenizeWhatsAppText(text: string): FormatToken[] {
  const tokens: FormatToken[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  FORMAT_REGEX.lastIndex = 0
  while ((match = FORMAT_REGEX.exec(text))) {
    if (match.index > lastIndex) tokens.push({ type: 'text', text: text.slice(lastIndex, match.index) })
    if (match[1] !== undefined) tokens.push({ type: 'mono', text: match[1] })
    else if (match[2] !== undefined) tokens.push({ type: 'bold', text: match[2] })
    else if (match[3] !== undefined) tokens.push({ type: 'italic', text: match[3] })
    else if (match[4] !== undefined) tokens.push({ type: 'strike', text: match[4] })
    lastIndex = FORMAT_REGEX.lastIndex
  }
  if (lastIndex < text.length) tokens.push({ type: 'text', text: text.slice(lastIndex) })
  return tokens
}

export function WhatsAppFormattedText({ text }: { text: string }) {
  const tokens = tokenizeWhatsAppText(text)
  return (
    <>
      {tokens.map((token, i) => {
        if (token.type === 'text') return <span key={i}>{token.text}</span>
        if (token.type === 'bold') return <strong key={i}>{token.text}</strong>
        if (token.type === 'italic') return <em key={i}>{token.text}</em>
        if (token.type === 'strike') return <s key={i}>{token.text}</s>
        return <code key={i} className="bg-black/5 rounded px-0.5">{token.text}</code>
      })}
    </>
  )
}
