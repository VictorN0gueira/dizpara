import type { QueryClient } from '@tanstack/react-query'

// Centraliza as invalidações entre páginas para que toda mutação dispare update
// em TODAS as queries afetadas — não só na queryKey local.
// React Query faz match por prefixo: ['campaigns'] invalida ['campaigns', orgId, page]
// MAS NÃO invalida ['campaigns-stats', ...] (key string diferente).

export function invalidateCampaigns(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['campaigns'] })             // lista (Campaigns.tsx)
  qc.invalidateQueries({ queryKey: ['campaigns-stats'] })       // stats no header (Campaigns.tsx)
  qc.invalidateQueries({ queryKey: ['campaigns-recent'] })      // Dashboard — recentes
  qc.invalidateQueries({ queryKey: ['campaigns-alltime-stats'] }) // Dashboard — totais
  qc.invalidateQueries({ queryKey: ['campaigns-calendar'] })    // Calendário
  qc.invalidateQueries({ queryKey: ['campaign'] })              // detalhe de campanha individual
  qc.invalidateQueries({ queryKey: ['campaign-recipients'] })   // destinatários da campanha
}

export function invalidateLeads(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['leads'] })                 // lista paginada
  qc.invalidateQueries({ queryKey: ['leads-tags'] })            // dropdown de tags
  qc.invalidateQueries({ queryKey: ['leads-by-day'] })          // Dashboard — gráfico 30d
  qc.invalidateQueries({ queryKey: ['leads-by-state'] })        // Dashboard — por estado
  qc.invalidateQueries({ queryKey: ['leads-all'] })             // picker da CampaignCreateModal
  qc.invalidateQueries({ queryKey: ['available-leads'] })       // picker do LeadGroupDetail
  qc.invalidateQueries({ queryKey: ['group-members'] })         // leads dentro de grupos
}

export function invalidateGroups(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['lead-groups'] })           // lista de grupos (catches lead-groups-campaign)
  qc.invalidateQueries({ queryKey: ['lead-group'] })            // detalhe individual
  qc.invalidateQueries({ queryKey: ['group-members'] })         // membros do grupo
  qc.invalidateQueries({ queryKey: ['available-leads'] })       // picker (leads ainda não no grupo)
}

export function invalidateConnections(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['email-configs'] })         // Connections.tsx + CampaignCreateModal
  qc.invalidateQueries({ queryKey: ['whatsapp-instances'] })    // Connections.tsx + CampaignCreateModal
}
