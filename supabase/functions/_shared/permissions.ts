// Réplica exata de OrgContext.hasPermission() (src/app/providers/OrgContext.tsx:480-494)
// e de public.has_permission() (migration 366), para Edge Functions que já
// checam `role IN ('owner','admin')` mas nunca checavam a flag granular —
// um admin com a flag explicitamente negada pelo owner continuava passando.
//
// Mantenha as três cópias (frontend, SQL, aqui) em sincronia se a regra mudar.

export type PermissionKey =
  | 'can_access_connections'
  | 'can_access_billing'
  | 'can_access_automations'
  | 'can_manage_campaigns'
  | 'can_manage_forms'
  | 'can_access_radar'
  | 'can_access_pipeline'
  | 'can_access_calendar'
  | 'can_access_smart_lists'
  | 'can_export_leads'
  | 'can_delete_leads'
  | 'can_manage_api_tokens'
  | 'can_enrich_leads'

// Lista em runtime das mesmas 13 chaves do union acima -- necessária pra
// código que recebe `permissions` como JSON não confiável (ex.: payload de
// admin-actions/index.ts) e precisa filtrar chaves desconhecidas antes de
// gravar no banco, já que um `type` não existe em tempo de execução.
export const PERMISSION_KEYS: readonly PermissionKey[] = [
  'can_access_connections',
  'can_access_billing',
  'can_access_automations',
  'can_manage_campaigns',
  'can_manage_forms',
  'can_access_radar',
  'can_access_pipeline',
  'can_access_calendar',
  'can_access_smart_lists',
  'can_export_leads',
  'can_delete_leads',
  'can_manage_api_tokens',
  'can_enrich_leads',
]

const MEMBER_DEFAULT_TRUE: ReadonlySet<PermissionKey> = new Set([
  'can_manage_campaigns',
  'can_manage_forms',
  'can_access_radar',
  'can_access_pipeline',
  'can_access_calendar',
  'can_access_smart_lists',
  'can_enrich_leads',
])

export function hasPermission(
  profile: { role: string; permissions: Partial<Record<PermissionKey, boolean>> | null },
  key: PermissionKey
): boolean {
  if (profile.role === 'owner') return true
  const explicit = profile.permissions?.[key]
  if (explicit !== undefined && explicit !== null) return explicit
  if (profile.role === 'admin') return true
  return MEMBER_DEFAULT_TRUE.has(key)
}
