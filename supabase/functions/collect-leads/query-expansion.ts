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
