// Busca de leads (IBGE autocomplete + raio visual, 2026-10-16): gera o JSON
// estático de municípios usado pela autocomplete de cidade e pelo mapa de
// raio. Roda como `prebuild` — zero chamada de rede em produção, o artefato
// é commitado e versionado.
//
// A API de localidades do IBGE (servicodados.ibge.gov.br) NÃO expõe lat/lng
// por município (confirmado ao vivo: /localidades/municipios/{id} só traz
// hierarquia administrativa — id, nome, UF via microrregiao.mesorregiao.UF).
// Por isso combinamos duas fontes pelo codigo_ibge: o IBGE pra nome/UF
// oficiais, e o dataset público kelvins/municipios-brasileiros (CSV,
// amplamente usado em projetos geo brasileiros) só pra latitude/longitude.
// População fica de fora de propósito (não é core pra autocomplete nem pro
// raio — ver ruling no plano desta feature).
//
// Idempotente: se o JSON já existe e tem menos de 30 dias, não refaz o
// fetch. Garante que o build nunca quebra por indisponibilidade de rede
// (CLAUDE.md: "IBGE API em build pode falhar").

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const OUTPUT_PATH = join(__dirname, '..', 'src', 'shared', 'data', 'ibge-municipios.json')
const IBGE_MUNICIPIOS_URL = 'https://servicodados.ibge.gov.br/api/v1/localidades/municipios'
const KELVINS_CSV_URL =
  'https://raw.githubusercontent.com/kelvins/municipios-brasileiros/main/csv/municipios.csv'
const MAX_AGE_DAYS = 30

// --- Funções puras (testadas em build-ibge-municipios.test.mjs) ---

export function parseIbgeMunicipiosResponse(raw) {
  return raw.map(item => {
    // Nem todo registro tem a hierarquia clássica microrregiao/mesorregiao
    // preenchida (confirmado ao vivo: Boa Esperança do Norte/MT, id
    // 5101837, vem com microrregiao: null) — nesses casos a UF só existe
    // via regiao-imediata.regiao-intermediaria.UF.
    const uf =
      item?.microrregiao?.mesorregiao?.UF?.sigla ??
      item?.['regiao-imediata']?.['regiao-intermediaria']?.UF?.sigla
    if (!uf) {
      throw new Error(
        `Registro do IBGE sem UF (id=${item?.id}, nome=${item?.nome}) — shape da API pode ter mudado`,
      )
    }
    return { codigoIbge: String(item.id), nome: item.nome, uf }
  })
}

export function parseKelvinsCsv(csvText) {
  const lines = csvText.split('\n').filter(line => line.trim().length > 0)
  const [, ...rows] = lines // descarta o header
  return rows.map(line => {
    const [codigoIbge, , latitude, longitude] = line.split(',')
    return { codigoIbge, lat: Number(latitude), lng: Number(longitude) }
  })
}

export function mergeMunicipios(ibgeList, coordsList) {
  const coordsByCode = new Map(coordsList.map(c => [c.codigoIbge, c]))
  const municipios = []
  const warnings = []
  for (const m of ibgeList) {
    const coords = coordsByCode.get(m.codigoIbge)
    if (!coords) {
      warnings.push(`${m.codigoIbge} (${m.nome}/${m.uf}) sem coordenada no CSV — pulado`)
      continue
    }
    municipios.push({ ...m, lat: coords.lat, lng: coords.lng })
  }
  return { municipios, warnings }
}

export function shouldSkipFetch(generatedAt, now, maxAgeDays) {
  if (!generatedAt) return false
  const ageMs = now.getTime() - new Date(generatedAt).getTime()
  const ageDays = ageMs / (1000 * 60 * 60 * 24)
  return ageDays < maxAgeDays
}

// --- Orquestração de I/O (não testada por unit test — thin wrapper) ---

async function main() {
  let existing = null
  if (existsSync(OUTPUT_PATH)) {
    try {
      existing = JSON.parse(readFileSync(OUTPUT_PATH, 'utf-8'))
    } catch {
      existing = null
    }
  }

  if (shouldSkipFetch(existing?.generatedAt ?? null, new Date(), MAX_AGE_DAYS)) {
    console.log(
      `[build-ibge-municipios] Usando cache existente (gerado em ${existing.generatedAt}, ` +
        `${existing.municipios.length} municípios). Pulando fetch.`,
    )
    return
  }

  console.log('[build-ibge-municipios] Baixando lista de municípios do IBGE...')
  let ibgeRaw
  try {
    const res = await fetch(IBGE_MUNICIPIOS_URL)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    ibgeRaw = await res.json()
  } catch (err) {
    if (existing) {
      console.warn(
        `[build-ibge-municipios] Fetch do IBGE falhou (${err.message}). Mantendo cache existente.`,
      )
      return
    }
    throw new Error(
      `[build-ibge-municipios] Fetch do IBGE falhou e não há cache prévio — build não pode continuar: ${err.message}`,
    )
  }

  console.log('[build-ibge-municipios] Baixando coordenadas (kelvins/municipios-brasileiros)...')
  let csvText
  try {
    const res = await fetch(KELVINS_CSV_URL)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    csvText = await res.text()
  } catch (err) {
    if (existing) {
      console.warn(
        `[build-ibge-municipios] Fetch das coordenadas falhou (${err.message}). Mantendo cache existente.`,
      )
      return
    }
    throw new Error(
      `[build-ibge-municipios] Fetch das coordenadas falhou e não há cache prévio — build não pode continuar: ${err.message}`,
    )
  }

  const ibgeList = parseIbgeMunicipiosResponse(ibgeRaw)
  const coordsList = parseKelvinsCsv(csvText)
  const { municipios, warnings } = mergeMunicipios(ibgeList, coordsList)

  if (warnings.length > 0) {
    console.warn(`[build-ibge-municipios] ${warnings.length} município(s) pulado(s) sem coordenada:`)
    warnings.slice(0, 10).forEach(w => console.warn(`  - ${w}`))
    if (warnings.length > 10) console.warn(`  ... e mais ${warnings.length - 10}`)
  }

  const output = { generatedAt: new Date().toISOString(), municipios }
  mkdirSync(dirname(OUTPUT_PATH), { recursive: true })
  writeFileSync(OUTPUT_PATH, JSON.stringify(output))
  console.log(`[build-ibge-municipios] ${municipios.length} municípios gravados em ${OUTPUT_PATH}`)
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url
if (isMain) {
  main().catch(err => {
    console.error(err)
    process.exit(1)
  })
}
