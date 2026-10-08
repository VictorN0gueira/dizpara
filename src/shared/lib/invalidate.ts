import type { QueryClient } from '@tanstack/react-query'

// Centraliza as invalidações entre páginas para que toda mutação dispare update
// em TODAS as queries afetadas — não só na queryKey local.
// React Query faz match por prefixo: ['campaigns'] invalida ['campaigns', orgId, page]
// MAS NÃO invalida ['campaigns-stats', ...] (key string diferente).

export function invalidateCampaigns(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['campaigns'] })               // lista (Campaigns.tsx)
  qc.invalidateQueries({ queryKey: ['campaigns-stats'] })         // stats no header (Campaigns.tsx)
  qc.invalidateQueries({ queryKey: ['campaigns-recent'] })        // Dashboard — recentes
  qc.invalidateQueries({ queryKey: ['campaigns-alltime-stats'] }) // Dashboard — totais
  qc.invalidateQueries({ queryKey: ['campaigns-calendar'] })      // Calendário
  qc.invalidateQueries({ queryKey: ['campaign'] })                // detalhe de campanha individual
  qc.invalidateQueries({ queryKey: ['campaign-recipients'] })     // destinatários da campanha
}

export function invalidateLeads(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['leads'] })                   // lista paginada
  qc.invalidateQueries({ queryKey: ['leads-tags'] })              // dropdown de tags
  qc.invalidateQueries({ queryKey: ['leads-categories'] })        // dropdown de categorias
  qc.invalidateQueries({ queryKey: ['leads-by-day'] })            // Dashboard — gráfico 30d
  qc.invalidateQueries({ queryKey: ['leads-by-state'] })          // Dashboard — por estado
  qc.invalidateQueries({ queryKey: ['leads-score-distribution'] }) // Dashboard — distribuição de score
  qc.invalidateQueries({ queryKey: ['dashboard-top-favorites'] }) // Dashboard — favoritos
  qc.invalidateQueries({ queryKey: ['hot-leads-recent'] })        // Dashboard — card leads quentes
  qc.invalidateQueries({ queryKey: ['leads-all'] })               // picker da CampaignCreateModal
  qc.invalidateQueries({ queryKey: ['available-leads'] })         // picker do LeadGroupDetail
  qc.invalidateQueries({ queryKey: ['group-members'] })           // leads dentro de grupos
  qc.invalidateQueries({ queryKey: ['smart-list-count'] })        // contadores de smart lists
  qc.invalidateQueries({ queryKey: ['form-responses'] })          // respostas de formulários
  qc.invalidateQueries({ queryKey: ['pipeline'] })                // Pipeline Kanban — todas as colunas
  qc.invalidateQueries({ queryKey: ['pipeline-mobile'] })         // Pipeline Kanban — colunas mobile
  qc.invalidateQueries({ queryKey: ['lead-site-data'] })          // bloco "Enriquecer pelo site" do modal do lead (redes sociais, última leitura)
}

export function invalidateGroups(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['lead-groups'] })             // lista de grupos
  qc.invalidateQueries({ queryKey: ['lead-group'] })              // detalhe individual
  qc.invalidateQueries({ queryKey: ['group-members'] })           // membros do grupo
  qc.invalidateQueries({ queryKey: ['available-leads'] })         // picker (leads ainda não no grupo)
  qc.invalidateQueries({ queryKey: ['all-group-members-brief'] }) // filtro de vínculo no AddLeadsDialog
  qc.invalidateQueries({ queryKey: ['all-groups-brief'] })        // opções de grupos no AddLeadsDialog
  qc.invalidateQueries({ queryKey: ['lead-groups-of'] })          // seção "Grupos" do detalhe do lead (staleTime 5 min)
  qc.invalidateQueries({ queryKey: ['lead-groups-picker'] })      // seletor "adicionar ao grupo" de Leads
}

export function invalidateCaptureForms(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['capture-forms'] })           // Forms.tsx + Leads.tsx dropdown
}

export function invalidateSmartLists(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['smart-lists'] })             // lista de smart lists
  qc.invalidateQueries({ queryKey: ['smart-list-count'] })        // contadores
}

export function invalidateConnections(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['email-configs'] })           // Connections.tsx + CampaignCreateModal
  invalidateWhatsappInstances(qc)
}

// 'whatsapp-instances' (lista completa, Connections.tsx/WhatsAppGroups.tsx) e
// 'whatsapp-instances-connected' (lista filtrada, CampaignCreateModal) são chaves
// DIFERENTES de propósito — nunca deveriam ter compartilhado uma só (ver comentário em
// CampaignCreateModal.tsx). Toda mutação que muda o status/existência de uma
// instância precisa invalidar as duas.
export function invalidateWhatsappInstances(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['whatsapp-instances'] })
  qc.invalidateQueries({ queryKey: ['whatsapp-instances-connected'] })
}

export function invalidatePipeline(qc: QueryClient, orgId?: string, status?: string) {
  if (orgId && status) {
    qc.invalidateQueries({ queryKey: ['pipeline', orgId, status] })
  } else {
    qc.invalidateQueries({ queryKey: ['pipeline'] })              // todas as colunas
  }
  qc.invalidateQueries({ queryKey: ['pipeline-stages'] })         // configuração de colunas
}
