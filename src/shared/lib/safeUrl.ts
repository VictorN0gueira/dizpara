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
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    // `https://paypal.com@evil.com` aparece na tela como "paypal.com@evil.com" e leva a evil.com (phishing visual); a API pública e o
    // guard de mídia das Edge Functions já recusam credenciais embutidas, então a tela segue a mesma regra.
    if (url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}

// Controle ASCII (NUL a US e DEL) escondido num valor: `java<TAB>script:` e `/<TAB>/host` viram outra coisa depois que o navegador os
// descarta. Montado por código (como BIDI mais abaixo) porque `no-control-regex` recusa controle em literal de regex e aqui ele é o alvo.
const CONTROL_RANGE = String.fromCharCode(0x00) + '-' + String.fromCharCode(0x1f) + String.fromCharCode(0x7f)
const CONTROL_CHARS = new RegExp('[' + CONTROL_RANGE + ']')
const CONTROL_OR_BACKSLASH = new RegExp('[' + CONTROL_RANGE + '\\\\]')

/**
 * Site digitado ou importado (formulário do lead, CSV, Google Sheets), pronto para GRAVAR em `leads.website`: devolve o texto cortado,
 * sempre começando com `http://` ou `https://`, ou `null` quando não dá para confiar nele. A migration 633 recusa no banco o que não
 * começar assim, então todo escritor da tela passa por aqui (senão o lead entra e o site é descartado, ou a linha falha na importação).
 * - já com http(s): mantém como veio, se `new URL` aceitar;
 * - sem esquema (`www.loja.com.br`, `loja.com.br/contato`, `loja.com.br:8080`): assume https;
 * - qualquer outro esquema (`javascript:`, `data:`, `ftp:`, `file:`): `null`; controle escondido no meio (`java<TAB>script:`) também.
 */
export function normalizeWebsiteInput(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const texto = raw.trim()
  if (!texto) return null
  if (CONTROL_CHARS.test(texto)) return null
  if (/^https?:\/\//i.test(texto)) return safeHttpUrl(texto) ? texto : null
  // `loja.com.br:8080/x` é host:porta sem esquema; `javascript:alert(1)` e `ftp://x` têm esquema e saem.
  if (/^[a-z][a-z0-9+.-]*:/i.test(texto) && !/^[^/?#:]+:\d+(?:[/?#]|$)/.test(texto)) return null
  const semBarras = texto.replace(/^\/+/, '')
  // Sem esquema o texto tem de PARECER um endereço (`loja.com.br`): `n/a`, `-`, `0`, `nao`, `@loja` e `4.5` virariam `https://n/a`,
  // `https://0` (o parser converte para o IP 0.0.0.0) etc. e entrariam como "site" (chip na lista, fila de enriquecimento, dedupe). O
  // anfitrião tem de terminar em rótulo que começa com letra (`.com`, `.br`, IDN), então um IPv4 solto também fica de fora.
  const anfitriao = (semBarras.split(/[/?#]/)[0] ?? '').replace(/:\d+$/, '')
  if (!/[^.]\.[a-z\u00a1-\uffff][a-z0-9\u00a1-\uffff-]*\.?$/i.test(anfitriao)) return null
  const candidato = `https://${semBarras}`
  return safeHttpUrl(candidato) ? candidato : null
}

/**
 * Caminho INTERNO do app vindo de dado gravado (link de notificação): devolve o texto se ele começar com UMA barra só. Recusa `//host`
 * e `/\host` (o navegador trata `\` como `/` e leva para outro domínio) e qualquer controle escondido (`/<TAB>/host`, que o navegador
 * reduz a `//host`): sem isso o "caminho interno" vira redirecionamento aberto para um domínio de terceiro.
 */
export function safeInternalPath(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  if (!raw.startsWith('/') || raw.startsWith('//')) return null
  if (CONTROL_OR_BACKSLASH.test(raw)) return null
  return raw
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
