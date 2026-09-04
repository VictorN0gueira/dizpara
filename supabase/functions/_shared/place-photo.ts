// Assinatura de 10 anos (em segundos) pra URL de foto — ver comentário abaixo
// sobre por que o bucket é privado mas a URL continua "efetivamente pública"
// pela vida útil do lead.
const PHOTO_SIGNED_URL_TTL_SECONDS = 315_360_000

// Achado da revisão de segurança (2026-09-04): resolvePhotosForPlaces()
// chama esta função em lotes de até 25 requisições CONCORRENTES, sem
// nenhuma coordenação entre orgs buscando ao mesmo tempo — a mesma classe
// de rajada descoordenada que causou o 403 intermitente resolvido pra
// search_text/geocode via fila (migration 460). Reusa o mesmo
// check_rate_limit atômico (migration 116) em vez de mover Photos API pra
// dentro da fila (o resultado é binário, não cabe bem no formato jsonb).
const PHOTO_RATE_LIMIT_KEY = 'google-photos-api'
const PHOTO_RATE_LIMIT_MAX_PER_WINDOW = 5
const PHOTO_RATE_LIMIT_WINDOW_SECONDS = 1
const PHOTO_RATE_LIMIT_POLL_MS = 100
const PHOTO_RATE_LIMIT_MAX_WAIT_MS = 5_000

// deno-lint-ignore no-explicit-any
async function waitForPhotoSlot(svcClient: any): Promise<void> {
  const deadline = Date.now() + PHOTO_RATE_LIMIT_MAX_WAIT_MS
  while (Date.now() < deadline) {
    const { data: withinLimit, error } = await svcClient.rpc('check_rate_limit', {
      p_key: PHOTO_RATE_LIMIT_KEY, p_max: PHOTO_RATE_LIMIT_MAX_PER_WINDOW, p_window_seconds: PHOTO_RATE_LIMIT_WINDOW_SECONDS,
    })
    if (error) {
      // Rate limiter indisponível não deve travar a resolução de foto pra
      // sempre — segue sem o ritmo global só desta vez.
      console.error('[place-photo] check_rate_limit falhou, seguindo sem ritmo:', error.message)
      return
    }
    if (withinLimit) return
    await new Promise(r => setTimeout(r, PHOTO_RATE_LIMIT_POLL_MS))
  }
}

// Resolve photo_reference → URL permanente no Supabase Storage.
// As URLs do Google CDN (lh3.googleusercontent.com) expiram em horas.
// Estratégia: baixar a imagem e fazer upload no bucket lead-photos.
//
// Fase 5.4 da auditoria de veracidade/LGPD (2026-07-30): o bucket era
// PÚBLICO — qualquer um com a URL (nome de arquivo derivado do
// photo_reference do Google, não um segredo) acessava a foto de QUALQUER
// lead de QUALQUER organização, contradizendo a afirmação de isolamento por
// org da Privacidade.tsx. Agora: (1) o caminho no bucket é escopado por
// orgId; (2) o bucket ficou privado (migration 344); (3) em vez de
// getPublicUrl(), gera uma URL ASSINADA de longuíssima duração — o titular
// da foto é um ESTABELECIMENTO (dado já público no Google Maps, não uma
// pessoa física), então o risco de uma URL "efetivamente permanente" é baixo.
//
// Extraído de collect-leads/index.ts na Fase 14 da auditoria (achado 14.3) —
// resolve-lead-photos precisa da MESMA lógica pra baixar a foto sob demanda,
// no momento em que o cliente aceita a oportunidade, não na varredura.
export async function resolvePhotoUrl(
  photoRef: string,
  mapsKey: string,
  // any: evita acoplar o tipo do client resolvido em CADA arquivo chamador —
  // a versão do @supabase/supabase-js resolvida pelo esm.sh pode variar
  // sutilmente entre imports "@2" em arquivos diferentes, e essa função só
  // usa métodos genéricos de Storage (upload/createSignedUrl).
  // deno-lint-ignore no-explicit-any
  svcClient: any,
  orgId: string,
  supabasePublicUrl: string,
): Promise<string | null> {
  // Fase 14 da auditoria (achado 14.A): desde a migração pra Places API
  // (New), textSearch() grava photo_reference no formato NOVO
  // ("places/PLACE_ID/photos/PHOTO_ID"). Leads capturados ANTES da migração
  // (ainda pendentes no Radar, foto não resolvida por serem "sob demanda" —
  // achado 14.3) podem ter o formato LEGADO (um token opaco sem "/"). Os
  // dois formatos usam endpoints de Photo diferentes — detecta pelo prefixo.
  const isNewFormat = photoRef.startsWith('places/')
  // photoRef no formato novo é um PATH ("places/PLACE_ID/photos/PHOTO_ID") —
  // encodeURIComponent na string inteira escaparia as barras (%2F) e
  // quebraria a rota. Codifica cada segmento separadamente (defesa em
  // profundidade contra caractere especial tipo &/#/? dentro de um
  // segmento, ex.: injeção de parâmetro de query) e rejunta com "/".
  // photoRef vem da própria resposta do Google, não é input direto do
  // usuário, mas passa por serialização JSON/armazenamento no banco antes
  // de chegar aqui — o ramo legado já fazia esse cuidado, o "New" ficou sem.
  const encodedPhotoRef = photoRef.split('/').map(encodeURIComponent).join('/')
  const photoApiUrl = isNewFormat
    ? `https://places.googleapis.com/v1/${encodedPhotoRef}/media?maxWidthPx=400&key=${mapsKey}`
    : `https://maps.googleapis.com/maps/api/place/photo?maxwidth=200&photoreference=${encodeURIComponent(photoRef)}&key=${mapsKey}`
  try {
    await waitForPhotoSlot(svcClient)
    const res = await fetch(photoApiUrl, { redirect: 'follow' })
    if (!res.ok) return null

    const contentType = res.headers.get('content-type') ?? 'image/jpeg'
    const ext = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg'
    const fileName = `${photoRef.replace(/[^a-zA-Z0-9_-]/g, '').substring(0, 60)}.${ext}`
    const path = `${orgId}/${fileName}`

    const imageBytes = await res.arrayBuffer()
    if (imageBytes.byteLength === 0) return null

    const { error: uploadErr } = await svcClient.storage
      .from('lead-photos')
      .upload(path, imageBytes, { contentType, upsert: true })

    if (uploadErr) return null

    const { data: signedData, error: signErr } = await svcClient.storage
      .from('lead-photos')
      .createSignedUrl(path, PHOTO_SIGNED_URL_TTL_SECONDS)

    if (signErr || !signedData?.signedUrl) return null

    // createSignedUrl() do SDK, como getPublicUrl(), constrói a URL a partir
    // do SUPABASE_URL do client — aqui é a URL INTERNA (kong:8000). Extrai só
    // o path+query (a partir de "/storage/") e prefixa com o domínio público.
    const publicBase = supabasePublicUrl.replace(/\/$/, '')
    const pathAndQuery = signedData.signedUrl.replace(/^https?:\/\/[^/]+/, '')
    return `${publicBase}${pathAndQuery}`
  } catch {
    return null
  }
}
