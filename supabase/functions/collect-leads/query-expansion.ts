// Autocomplete de cidades + raio visual (2026-10-16): extraído da lógica
// inline de index.ts que já existia pra `niches`/`cities`. Documenta e
// protege um comportamento que a feature de raio passou a depender: quando
// `location` traz 2+ cidades separadas por vírgula (a lista de "cidade
// escolhida + vizinhas dentro do raio", calculada no frontend via Haversine
// — ver src/shared/lib/haversine.ts), isso já cai no modo multi-cidade
// (cities.length > 1) do loop principal, que NÃO roda buildExpansionPool
// (expansão por string "e região"/zonas) — distribui cota por cidade real
// em vez disso. Ou seja: a feature de raio não precisou de NENHUMA mudança
// no mecanismo de busca em si, só do frontend mandar a lista certa.
export function parseCommaList(value: string | undefined, max: number): string[] {
  return (value ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, max)
}

const CODIGO_IBGE_RE = /^[1-5][0-9]{6}$/

// Achado real de 3 revisores independentes (2026-10-16): codigoIbge do
// payload (preenchido pelo frontend quando o usuário escolhe uma cidade na
// autocomplete) nunca era validado. Um payload malformado -- não-array,
// item fora do formato, ou um array gigante -- fazia o loop de incremento
// em index.ts lançar exceção ou travar o worker; a exceção caía no catch
// externo, que estorna a RESERVA INTEIRA mesmo com os leads já inseridos na
// base (fraude de cota real e repetível). Filtra em vez de lançar: nenhum
// valor inválido aqui deve impedir a busca de prosseguir, já que o contador
// de popularidade é best-effort por natureza.
export function sanitizeCodigoIbgeList(input: unknown, max: number): string[] {
  if (!Array.isArray(input)) return []
  const valid = input.filter((c): c is string => typeof c === 'string' && CODIGO_IBGE_RE.test(c))
  return [...new Set(valid)].slice(0, max)
}
