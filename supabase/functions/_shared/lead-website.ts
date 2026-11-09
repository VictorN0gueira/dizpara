// `website` de um lugar do Google Maps, pronto para gravar em `leads.website`: http(s) sem credenciais, senão `null`.
//
// Por quê: a migration 633 criou o CHECK `website ~* '^https?://'` em `leads`. O `collect-leads` insere os leads EM LOTE, então UMA linha com
// site fora dessa forma faria o lote inteiro falhar com 23514 (e a mesma busca falharia de novo a cada tentativa). O Places devolve
// sempre `https://...`, mas o valor também passa pelo `places_cache` e a captura não pode depender disso: o que não for http(s) vira
// `null` e o lead entra sem site. Devolve o texto cortado, como veio (o dedup por domínio lê o texto, não a URL normalizada).

// Controle ASCII escondido no valor (`java<TAB>script:`): montado por código porque `no-control-regex` recusa controle em literal.
const CONTROLE = new RegExp('[' + String.fromCharCode(0x00) + '-' + String.fromCharCode(0x1f) + String.fromCharCode(0x7f) + ']')

export function leadWebsiteOrNull(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const texto = raw.trim()
  if (!/^https?:\/\//i.test(texto) || CONTROLE.test(texto)) return null
  try {
    const url = new URL(texto)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null
  } catch {
    return null
  }
  return texto
}
