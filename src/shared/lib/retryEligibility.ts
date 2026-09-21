// Espelha supabase/functions/_shared/retry-policy.ts (PERMANENT_ERRORS) — mesmo
// padrão de src/shared/lib/interactive/fallback.ts, que espelha _shared/interactive-fallback.ts.
// O frontend não pode importar direto de supabase/functions/_shared (fora do
// `include` de tsconfig.app.json, que é um projeto TS separado dos Edge
// Functions em Deno). Manter os dois em sync manualmente.
//
// Fase 2.3 da auditoria completa (2026-07-28): esta lista tinha só 7 dos 12
// itens reais — CampaignDetail.tsx tratava instance_unauthorized, auth_failure,
// lead_deleted, lead_discarded e invalid_phone como "retentáveis", reenviando
// pro botão "Reenviar falhas" contatos que na verdade nunca deveriam ser
// retentados (lead apagado/descartado, instância banida, telefone inválido).
export const PERMANENT_ERROR_KINDS = new Set([
  'invalid_number',
  'invalid_format',
  'missing_phone',
  'missing_email',
  'recipient_invalid',
  'recipient_inexistent',
  'recipient_blocked',
  'instance_unauthorized',
  'auth_failure',
  'lead_deleted',
  'lead_discarded',
  'invalid_phone',
  'group_unavailable',
  'unsupported_by_provider',
  // Bloco F (Task 4): os 5 abaixo já eram tratados como PERMANENT_ERRORS em
  // _shared/retry-policy.ts desde os Blocos B/C/E, mas nunca tinham sido
  // espelhados aqui -- sem isso, "Reenviar falhas" (retry em lote) incluía
  // esses destinatários no `.or(...)` de reenvio (CampaignDetail.tsx) mesmo
  // sabendo que vão falhar de novo pelo mesmo motivo permanente (fora da
  // janela de 24h, template inválido, qualidade RED, bloqueio administrativo
  // ou plano inelegível) -- retry inútil, não duplicação de envio (nenhum
  // desses chegou a ser entregue).
  'outside_24h_window',
  'template_invalid',
  'meta_quality_red',
  'meta_org_blocked',
  'meta_plan_ineligible',
])

// 'send_timeout' não é permanente (pode ter sido entregue) nem seguro pra
// reenvio em massa (pode duplicar a mensagem se foi entregue) — é "entrega
// desconhecida", tratamento manual caso a caso. O botão "Reenviar falhas"
// (ação em lote) usa este set mais amplo pra não arriscar duplicar envios;
// PERMANENT_ERROR_KINDS sozinho segue usado onde a semântica é
// "contato inválido" (ex.: marcar lead pra revisão).
export const NOT_SAFE_FOR_BULK_RETRY_KINDS = new Set([...PERMANENT_ERROR_KINDS, 'send_timeout'])
