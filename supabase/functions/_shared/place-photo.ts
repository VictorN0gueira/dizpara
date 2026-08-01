// Assinatura de 10 anos (em segundos) pra URL de foto — ver comentário abaixo
// sobre por que o bucket é privado mas a URL continua "efetivamente pública"
// pela vida útil do lead.
const PHOTO_SIGNED_URL_TTL_SECONDS = 315_360_000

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
  const photoApiUrl = isNewFormat
    ? `https://places.googleapis.com/v1/${photoRef}/media?maxWidthPx=400&key=${mapsKey}`
    : `https://maps.googleapis.com/maps/api/place/photo?maxwidth=200&photoreference=${encodeURIComponent(photoRef)}&key=${mapsKey}`
  try {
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
