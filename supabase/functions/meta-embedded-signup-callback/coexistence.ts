// Lógica pura do Bloco D (coexistência do WhatsApp oficial) extraída de
// index.ts pelo mesmo motivo de meta-whatsapp-webhook/extract-meta.ts e
// account-update.ts: index.ts chama `Deno.serve(...)` no escopo do módulo, e
// importar esse arquivo num teste exigiria `--allow-net` (Deno.serve tenta
// abrir a porta assim que o módulo é importado) -- permissão que o comando
// de teste padrão deste projeto não concede. Mantendo a lógica testável
// separada, `deno test --allow-env --allow-read` (sem --allow-net) continua
// funcionando, igual ao padrão já usado por account-update.test.ts.
//
// Ver docs/superpowers/plans/2026-09-21-whatsapp-oficial-bloco-d-coexistencia.md,
// Task 2.

import { phoneFingerprint } from '../_shared/wa-duplicate-phone.ts'

// ---------------------------------------------------------------------------
// Step 2: validação de pertencimento via GET /debug_token
// ---------------------------------------------------------------------------
//
// Sem isso, um cliente mal-intencionado poderia mandar o waba_id de OUTRA
// empresa no body do callback e a função aceitaria -- hoje só o FORMATO
// numérico é validado (/^\d+$/ em index.ts), nunca pertencimento. Shape da
// resposta da Meta (data.granular_scopes[] com scope/target_ids) NÃO foi
// confirmado contra uma resposta real nesta sessão -- baseado na doc oficial
// de "Debugging access tokens" (Graph API). Todo acesso a campo é tolerante
// (optional chaining), nunca lança se o formato divergir.

export interface DebugTokenResponse {
  data?: {
    is_valid?: boolean
    granular_scopes?: Array<{ scope?: string; target_ids?: string[] }>
  }
}

// Extrai os waba_id (WhatsApp Business Account IDs) que o token trocado
// realmente tem permissão de gerenciar, a partir do escopo granular
// 'whatsapp_business_management'. Retorna lista vazia (nunca lança) se o
// shape não bater com o esperado.
export function parseGrantedWabaIds(debugTokenJson: unknown): string[] {
  const scopes = (debugTokenJson as DebugTokenResponse)?.data?.granular_scopes
  // Tolerante a shape inesperado (ex.: granular_scopes não ser array) --
  // nunca lança, só retorna vazio (o que faz o waba_id falhar a checagem de
  // pertencimento chamadora, o lado seguro).
  if (!Array.isArray(scopes)) return []
  return scopes
    .filter((s) => s?.scope === 'whatsapp_business_management')
    .flatMap((s) => s?.target_ids ?? [])
}

// is_valid é opcional na resposta -- ausência não bloqueia sozinha (a
// checagem real de pertencimento é parseGrantedWabaIds); só bloqueia quando
// a Meta afirma explicitamente is_valid=false.
export function isDebugTokenValid(debugTokenJson: unknown): boolean {
  return (debugTokenJson as DebugTokenResponse)?.data?.is_valid !== false
}

export type WabaOwnershipFailureReason = 'fetch_failed' | 'http_error' | 'invalid_token' | 'waba_not_granted'

export interface WabaOwnershipResult {
  ok: boolean
  reason?: WabaOwnershipFailureReason
}

// Confirma que `wabaId` está de fato entre os escopos concedidos ao
// `accessToken` que acabamos de trocar, consultando GET /debug_token com o
// App Access Token (formato padrão da Meta pra chamadas server-a-servidor:
// "{app-id}|{app-secret}" -- não precisa de env var nova, META_APP_ID e
// META_APP_SECRET já existem desde a Fase 1).
export async function validateWabaOwnership(
  graphBase: string,
  accessToken: string,
  appAccessToken: string,
  wabaId: string,
): Promise<WabaOwnershipResult> {
  let res: Response
  try {
    res = await fetch(
      `${graphBase}/debug_token?input_token=${encodeURIComponent(accessToken)}&access_token=${encodeURIComponent(appAccessToken)}`,
      { signal: AbortSignal.timeout(10_000) },
    )
  } catch {
    return { ok: false, reason: 'fetch_failed' }
  }
  if (!res.ok) return { ok: false, reason: 'http_error' }
  const json = await res.json().catch(() => null)
  if (!isDebugTokenValid(json)) return { ok: false, reason: 'invalid_token' }
  const grantedWabaIds = parseGrantedWabaIds(json)
  if (!grantedWabaIds.includes(wabaId)) {
    // Bloco D: essa validação gate TODA conexão Meta (não só coexistência),
    // e o shape de debug_token.data.granular_scopes[] nunca foi confirmado
    // contra uma resposta real da Meta nesta sessão (mesma classe de
    // incerteza documentada no cabeçalho do plano do Bloco D pra
    // smb_message_echoes/smb_app_state_sync/history). Se a suposição de
    // shape estiver errada, TODO cliente passaria a ver "waba_id não
    // corresponde ao token autenticado" mesmo em conexões legítimas -- logar
    // o payload cru na primeira execução real é o que permite diagnosticar
    // isso rápido em vez de um outage silencioso da feature inteira.
    console.warn('[meta-embedded-signup-callback] waba_not_granted -- payload real de debug_token:', JSON.stringify(json).slice(0, 1000))
    return { ok: false, reason: 'waba_not_granted' }
  }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Step 3: registro condicional tri-state
// ---------------------------------------------------------------------------
//
// is_on_biz_app (coluna nova de whatsapp_instances, migration 523) é
// tri-state: true=coexistência confirmada com a Meta (NUNCA chamar
// /register nesse número -- isso desconecta o WhatsApp do celular do
// cliente), false=Cloud API pura confirmada (registra normalmente,
// comportamento idêntico ao pré-Bloco-D), null=ainda não determinado
// (primeira conexão, ou uma tentativa anterior nunca chegou a persistir --
// consulta a Meta antes de decidir).

export type IsOnBizApp = boolean | null

// Só false explícito pula a decisão de registrar; null (ainda não resolvido)
// nunca deveria chegar aqui -- a chamadora resolve o null com
// resolveIsOnBizApp ANTES de checar isto, mas o fail-safe abaixo (!== true)
// garante que um null residual ainda registra (Cloud API pura é o
// comportamento seguro por padrão, igual ao pré-Bloco-D) em vez de travar o
// número sem registro por engano.
export function shouldCallRegister(isOnBizApp: IsOnBizApp): boolean {
  return isOnBizApp !== true
}

export interface IsOnBizAppResult {
  isOnBizApp: boolean
  platformType: string | null
}

// Consulta GET /{phone_number_id}?fields=is_on_biz_app,platform_type pra
// resolver o tri-state quando ainda é null. Fail-safe deliberado: qualquer
// falha (rede ou HTTP não-ok) assume isOnBizApp=false -- um falso `false`
// na pior das hipóteses tenta registrar um número que já está em
// coexistência, e a Meta rejeita com "already registered" (tratado como
// não-erro em index.ts); um falso `true` pularia o /register de um número
// que precisava dele, deixando-o sem funcionar via Cloud API. Entre os dois
// riscos, `false` é sempre o lado seguro.
export async function resolveIsOnBizApp(
  graphBase: string,
  phoneNumberId: string,
  accessToken: string,
): Promise<IsOnBizAppResult> {
  try {
    const res = await fetch(
      `${graphBase}/${encodeURIComponent(phoneNumberId)}?fields=is_on_biz_app,platform_type`,
      { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000) },
    )
    if (!res.ok) {
      console.warn('[meta-embedded-signup-callback] falha ao consultar is_on_biz_app -- assumindo Cloud API pura (fail-safe, Bloco D)')
      return { isOnBizApp: false, platformType: null }
    }
    const json = await res.json() as { is_on_biz_app?: boolean; platform_type?: string }
    return { isOnBizApp: json?.is_on_biz_app ?? false, platformType: json?.platform_type ?? null }
  } catch (e) {
    console.warn('[meta-embedded-signup-callback] erro de rede ao consultar is_on_biz_app -- assumindo Cloud API pura (fail-safe, Bloco D):', e instanceof Error ? e.message : String(e))
    return { isOnBizApp: false, platformType: null }
  }
}

// ---------------------------------------------------------------------------
// Task 3, Step 3: resolver phone_number_id quando o frontend só manda
// waba_id (fluxo de coexistência -- o evento FINISH_WHATSAPP_BUSINESS_APP_
// ONBOARDING do postMessage da Meta nunca inclui phone_number_id, diferente
// do FINISH normal).
// ---------------------------------------------------------------------------
//
// Payload real de GET /{waba_id}/phone_numbers nunca foi visto ao vivo neste
// projeto (mesma incerteza documentada no cabeçalho do plano do Bloco D) --
// tolerante a shape inesperado, nunca lança.

export interface PhoneNumberCandidate {
  id?: string
  status?: string
}

// Pura: escolhe o phone_number_id certo a partir da lista de números da
// WABA -- o único, ou o primeiro com status=CONNECTED se houver mais de um.
// Ambiguidade real (múltiplos números) NUNCA trava o fluxo aqui -- é
// responsabilidade da chamadora (resolveCoexistencePhoneNumberId) logar o
// aviso antes de chamar esta função.
export function pickCoexistencePhoneNumber(numbers: PhoneNumberCandidate[]): string | null {
  if (numbers.length === 0) return null
  const connected = numbers.find((n) => n.status === 'CONNECTED')
  return (connected ?? numbers[0])?.id ?? null
}

export type CoexistencePhoneResolutionFailureReason = 'fetch_failed' | 'http_error' | 'no_numbers' | 'invalid_id'

export interface CoexistencePhoneResolutionResult {
  ok: boolean
  phoneNumberId?: string
  reason?: CoexistencePhoneResolutionFailureReason
}

// Consulta GET /{waba_id}/phone_numbers com o access_token já validado
// (validateWabaOwnership confirmou que este token gerencia esta WABA) e
// resolve o phone_number_id pra coexistência. Nunca lança -- toda falha vira
// um `reason` pra chamadora decidir a mensagem/status HTTP certos.
export async function resolveCoexistencePhoneNumberId(
  graphBase: string,
  wabaId: string,
  accessToken: string,
): Promise<CoexistencePhoneResolutionResult> {
  let res: Response
  try {
    res = await fetch(
      `${graphBase}/${encodeURIComponent(wabaId)}/phone_numbers?fields=id,status`,
      { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(15_000) },
    )
  } catch (e) {
    console.error('[meta-embedded-signup-callback] erro de rede ao resolver phone_number_id da coexistência:', e instanceof Error ? e.message : String(e))
    return { ok: false, reason: 'fetch_failed' }
  }
  if (!res.ok) {
    console.error('[meta-embedded-signup-callback] falha ao consultar phone_numbers da WABA (coexistência):', await res.text())
    return { ok: false, reason: 'http_error' }
  }
  const json = await res.json().catch(() => null) as { data?: PhoneNumberCandidate[] } | null
  const numbers = json?.data ?? []
  if (numbers.length === 0) return { ok: false, reason: 'no_numbers' }
  if (numbers.length > 1) {
    console.warn(`[meta-embedded-signup-callback] WABA ${wabaId} tem ${numbers.length} números -- ambiguidade real na resolução de coexistência, preferindo o primeiro com status=CONNECTED (Bloco D)`)
  }
  const phoneNumberId = pickCoexistencePhoneNumber(numbers)
  if (!phoneNumberId || !/^\d+$/.test(phoneNumberId)) {
    console.error('[meta-embedded-signup-callback] phone_number_id resolvido da coexistência veio ausente/inválido -- payload real:', JSON.stringify(json).slice(0, 500))
    return { ok: false, reason: 'invalid_id' }
  }
  return { ok: true, phoneNumberId }
}

// ---------------------------------------------------------------------------
// Step 6: duplicate-phone -- distinguir reconexão de duplicata real
// ---------------------------------------------------------------------------

export interface DuplicateInstanceCandidate {
  id: string
  org_id: string
  provider: string | null
  phone_number: string | null
  display_phone_number: string | null
}

// Encontra uma instância 'connected' (candidatos já filtrados por status
// antes desta chamada, ver index.ts) cujo fingerprint de telefone bate com
// o número que está sendo conectado agora. `excludeId` é o id da própria
// instância existente (existing?.id, whatsapp_instances.phone_number_id ==
// phone_number_id) -- excluí-la é o que faz uma RECONEXÃO do mesmo número
// não ser tratada como duplicata: ela sempre aparece nos candidatos
// (já está 'connected' com o mesmo fingerprint), mas não é uma duplicata de
// verdade, é a própria conexão sendo renovada.
export function findDuplicateCandidate(
  candidates: DuplicateInstanceCandidate[],
  targetFingerprint: string,
  excludeId: string | undefined,
): DuplicateInstanceCandidate | undefined {
  return candidates.find((c) =>
    c.id !== excludeId && phoneFingerprint(c.phone_number ?? c.display_phone_number ?? '') === targetFingerprint,
  )
}

export interface DuplicatePhoneClassification {
  message: string
}

// Constrói a mensagem de duplicata real -- só é chamada quando
// findDuplicateCandidate já confirmou que NÃO é uma reconexão. Distingue
// Evolution (o cliente pode resolver sozinho desconectando em Conexões) de
// meta_official em outra organização (não pode resolver sozinho, é dado de
// outra conta) de meta_official NESTA MESMA organização (achado ao vivo em
// 2026-09-23: o ramo `else` sempre dizia "outra organização" mesmo quando
// `dup.org_id === currentOrgId` -- na prática é quase sempre uma instância
// Meta órfã/desatualizada da PRÓPRIA org, ex. o número foi apagado direto no
// WhatsApp Manager e o `status` local nunca foi revalidado; agora que
// `manage-whatsapp-instance` sabe desconectar uma instância meta_official
// -- ver ação `logout` -- a mensagem já indica o caminho real de resolver).
export function classifyDuplicateInstance(
  dup: DuplicateInstanceCandidate,
  displayPhoneNumber: string,
  currentOrgId: string,
): DuplicatePhoneClassification {
  const viaEvolution = dup.provider === 'evolution'
  const sameOrg = dup.org_id === currentOrgId
  if (viaEvolution) {
    return {
      message: sameOrg
        ? `O número ${displayPhoneNumber} já está conectado via WhatsApp Web (Evolution) nesta organização. Desconecte-o primeiro em Conexões antes de usar o canal oficial da Meta no mesmo número.`
        : `O número ${displayPhoneNumber} já está conectado via WhatsApp Web (Evolution) em outra organização da plataforma.`,
    }
  }
  if (sameOrg) {
    return {
      message: `O número ${displayPhoneNumber} já aparece conectado (API oficial da Meta) nesta organização, mas a conexão pode estar desatualizada. Desconecte a instância antiga em Conexões antes de reconectar.`,
    }
  }
  return {
    message: `O número ${displayPhoneNumber} já está conectado em outra organização da plataforma.`,
  }
}

// ---------------------------------------------------------------------------
// Task 5, Step 1: disparo dos 2 syncs iniciais (contatos + histórico)
// ---------------------------------------------------------------------------
//
// POST /{phone_number_id}/smb_app_data com sync_type='smb_app_state_sync'
// (contatos, tratado pela Task 5) e sync_type='history' (mensagens,
// processado em 3 fases assíncronas pela Task 6). Cada sync só pode ser
// pedido UMA VEZ dentro de 24h (documentação oficial da Meta) -- por isso a
// chamadora (index.ts) só invoca isto quando isOnBizApp===true && !isReconnect
// (nunca redispara numa reconexão/renovação de onboarding).
//
// whatsapp_history_sync_log (migration 523) é gravado ANTES da chamada de
// rede (status='in_progress') pra existir um rastro mesmo se a chamada travar
// -- e atualizado pra 'failed' só se a chamada de fato falhar (rede ou
// HTTP não-ok). Nunca marca 'completed' aqui: a confirmação real de sucesso
// só chega depois, de forma assíncrona, via webhook (Task 6 pro sync de
// histórico; o sync de contatos em si não tem uma confirmação de conclusão
// documentada -- fica 'in_progress' até o primeiro item chegar em
// handleContactSync).
//
// Payload de resposta de POST /smb_app_data nunca foi visto ao vivo neste
// projeto (mesma incerteza documentada no cabeçalho do plano do Bloco D) --
// esta função só olha `res.ok`, nunca interpreta o corpo de uma resposta de
// sucesso.

export type InitialSyncType = 'smb_app_state_sync' | 'history'

export interface TriggerSyncResult {
  syncType: InitialSyncType
  ok: boolean
}

// Dispara UM sync (log + chamada de rede) -- extraída de triggerInitialSync
// pra ficar testável isoladamente e pra o loop da chamadora não duplicar
// try/catch. Nunca lança: toda falha (insert do log, rede, ou HTTP não-ok)
// vira `ok: false` mais um log de erro, e NUNCA aborta a tentativa do sync
// irmão (um dos dois falhar não deveria impedir o outro).
export async function triggerSingleSync(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  graphBase: string,
  instanceId: string,
  orgId: string,
  phoneNumberId: string,
  accessToken: string,
  syncType: InitialSyncType,
): Promise<TriggerSyncResult> {
  const { error: insertErr } = await supabase.from('whatsapp_history_sync_log').insert({
    instance_id: instanceId, org_id: orgId, sync_type: syncType, phase: 0, status: 'in_progress',
  })
  if (insertErr) {
    // Sem log persistido, não dá pra saber depois que o disparo já foi
    // tentado -- mas ainda tentamos a chamada de rede (best-effort: melhor
    // arriscar duplicar do que nunca disparar por causa de uma falha
    // transitória de escrita no log em si).
    console.error(`[triggerInitialSync] falha ao registrar log de ${syncType} (Bloco D):`, insertErr.message)
    return { syncType, ok: false }
  }
  try {
    const res = await fetch(`${graphBase}/${encodeURIComponent(phoneNumberId)}/smb_app_data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: syncType }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) {
      const errBody = await res.text()
      console.error(`[triggerInitialSync] falha ao disparar sync ${syncType} (Bloco D):`, errBody)
      await supabase.from('whatsapp_history_sync_log')
        .update({ status: 'failed', error_message: errBody.slice(0, 500) })
        .eq('instance_id', instanceId).eq('sync_type', syncType).eq('phase', 0)
      return { syncType, ok: false }
    }
    return { syncType, ok: true }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    console.error(`[triggerInitialSync] erro de rede ao disparar sync ${syncType} (Bloco D):`, message)
    await supabase.from('whatsapp_history_sync_log')
      .update({ status: 'failed', error_message: message.slice(0, 500) })
      .eq('instance_id', instanceId).eq('sync_type', syncType).eq('phase', 0)
    return { syncType, ok: false }
  }
}

// Dispara os 2 syncs iniciais em sequência -- smb_app_state_sync (contatos)
// primeiro, history (mensagens) depois, mesma ordem do esqueleto do plano.
// Cada um passa por triggerSingleSync isoladamente: a falha de um NUNCA
// impede a tentativa do outro. A chamadora (index.ts) não precisa checar o
// retorno -- é aceitável que só um dos dois tenha sido pedido com sucesso; a
// UI (Task 7) mostra o status de cada `sync_type` separadamente lendo
// whatsapp_history_sync_log.
export async function triggerInitialSync(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  graphBase: string,
  instanceId: string,
  orgId: string,
  phoneNumberId: string,
  accessToken: string,
): Promise<TriggerSyncResult[]> {
  const syncTypes: InitialSyncType[] = ['smb_app_state_sync', 'history']
  const results: TriggerSyncResult[] = []
  for (const syncType of syncTypes) {
    results.push(await triggerSingleSync(supabase, graphBase, instanceId, orgId, phoneNumberId, accessToken, syncType))
  }
  return results
}
