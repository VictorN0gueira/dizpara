// URL vinda de dado do tenant (mídia de campanha, por exemplo) só pode virar `href`, `src` ou nome de arquivo na tela depois de passar por aqui.
//
// Por quê: o React 18 NÃO bloqueia `javascript:` em `href`, e o CSP do site tem `script-src 'unsafe-inline'`. Sem esta checagem, um
// membro que cria campanha grava `javascript:...` como mídia e, quando o dono abre a campanha e clica em "Baixar", o script roda com a
// sessão do dono. Só http e https passam. O banco também recusa o resto (migration 632), mas a tela não depende disso.

/** Devolve a URL normalizada se for http(s); `null` para qualquer outra coisa (javascript:, data:, vbscript:, file:, texto solto, vazio). */
export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const texto = raw.trim()
  if (!texto) return null
  try {
    // `new URL` já descarta tabulação/quebra de linha escondidas (`java\tscript:`) e normaliza maiúsculas antes de olhar o esquema.
    const url = new URL(texto)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

// Controle bidirecional (U+200E, U+200F, U+202A a U+202E, U+2066 a U+2069) inverte a ordem do texto na tela: `foto<RLO>gpj.exe` aparece
// como `fotoexe.jpg`. Montado por código para o arquivo-fonte não conter nenhum desses caracteres de forma literal.
const BIDI_CODES = [0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]
const BIDI = new RegExp('[' + BIDI_CODES.map((c) => String.fromCharCode(c)).join('') + ']', 'g')

/** Nome do arquivo para EXIBIR (último trecho do caminho). Nunca lança: `%` malformado cai no texto cru. Sem controle bidirecional, até 80 caracteres. */
export function safeFileLabel(url: string | null | undefined): string {
  let caminho = ''
  try {
    caminho = new URL(String(url ?? '')).pathname
  } catch {
    caminho = String(url ?? '').split('?')[0].split('#')[0]
  }
  const ultimo = caminho.split('/').pop() ?? ''
  let nome = ultimo
  try {
    nome = decodeURIComponent(ultimo)
  } catch {
    nome = ultimo // `%E0%A4%A` e afins: mostra como veio em vez de derrubar a tela
  }
  const limpo = nome.replace(BIDI, '').trim().slice(0, 80)
  return limpo || 'arquivo'
}
