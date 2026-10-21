import type { Plan } from '@/shared/types/database'
import { SITE_ENRICH_LIMITS, siteEnrichMatrixLabel } from '@/shared/lib/siteEnrichment'

// Fase 5.4 do plano original (destravado 2026-07-30): Landing.tsx e Billing.tsx
// mantinham DUAS tabelas comparativas de plano separadas (`tableFeatures` e
// `tableRows`) — mesma estrutura, dados digitados à mão duas vezes. Já tinham
// divergido de verdade antes desta correção: Billing.tsx não tinha NENHUMA
// linha sobre "Mensagens com botões" (a feature existe pra Starter/Pro/
// Business desde a Fase 5.3/migration 319, mas o comparativo do Billing
// nunca foi atualizado pra mencionar); Landing.tsx não tinha a linha
// "Onboarding dedicado" (só Business). Fonte única aqui — os dois arquivos
// importam o mesmo array, então uma mudança de plano nunca mais diverge
// entre as duas telas.
//
// Escopo desta consolidação: as DUAS TABELAS comparativas (mesma forma nos
// dois arquivos, risco baixo de unificar). As listas de bullets dos CARDS de
// plano (Landing `plans[].features` e Billing `plans[].features`) continuam
// separadas — têm formas diferentes (ícone + destaques curados em ordem
// específica vs. texto+included simples) e consolidá-las exigiria um
// redesenho maior, fora do escopo de "parar de divergir no que já existe".

// Achado real do dono (2026-10-02): o slug interno do banco ('inicial')
// não é o nome que o sistema mostra pro cliente ('Starter') -- CLAUDE.md já
// documenta essa armadilha ("Não confundir inicial com Starter"). AdminOrgs.tsx
// renderizava `{o.plan}` cru com CSS capitalize, mostrando "Inicial" em vez
// de "Starter" -- único ponto achado fazendo isso (o filtro de plano da
// MESMA tela já usava o label certo, só o badge por linha não). Fonte única
// aqui pra qualquer tela que precise do nome de EXIBIÇÃO a partir do slug.
export const PLAN_DISPLAY_NAMES: Record<Plan, string> = {
  basico: 'Básico',
  inicial: 'Starter',
  pro: 'Pro',
  business: 'Business',
}

export type PlanFeatureValue = string | boolean

export interface PlanFeatureRow {
  label: string
  basico: PlanFeatureValue
  inicial: PlanFeatureValue
  pro: PlanFeatureValue
  business: PlanFeatureValue
}

export const PLAN_FEATURE_MATRIX: PlanFeatureRow[] = [
  { label: 'Leads capturados/mês via Google Maps', basico: '200', inicial: '450', pro: '1.300', business: 'Sob consulta' },
  { label: 'Base de leads (capacidade total)', basico: '1.500', inicial: '3.500', pro: '10.000', business: 'Sob consulta' },
  // Enriquecimento pelo site do lead (migrations 605–608): cota mensal REAL por plano, inclusive Business (30.000, sem ajuste por
  // organização). O recurso abre para os clientes em 12/11/2026: até lá o rótulo traz a data (siteEnrichMatrixLabel).
  {
    label: siteEnrichMatrixLabel(),
    basico: SITE_ENRICH_LIMITS.basico.toLocaleString('pt-BR'),
    inicial: SITE_ENRICH_LIMITS.inicial.toLocaleString('pt-BR'),
    pro: SITE_ENRICH_LIMITS.pro.toLocaleString('pt-BR'),
    business: SITE_ENRICH_LIMITS.business.toLocaleString('pt-BR'),
  },
  { label: 'Radar de Oportunidades (monitores)', basico: '1', inicial: '3', pro: '10', business: 'Sob consulta' },
  { label: 'Fluxos PLUS (automações visuais)', basico: '1', inicial: '5', pro: '10', business: 'Sob consulta' },
  { label: 'Conexões WhatsApp', basico: '—', inicial: '2', pro: '5', business: 'Sob consulta' },
  { label: 'Aquecimento automático do número', basico: false, inicial: true, pro: true, business: true },
  { label: 'Campanhas de WhatsApp/mês', basico: '—', inicial: '50', pro: '150', business: 'Sob consulta' },
  { label: 'Campanhas para grupos de WhatsApp', basico: false, inicial: true, pro: true, business: true },
  { label: 'Mensagens com botões no WhatsApp (após aquecimento)', basico: false, inicial: true, pro: true, business: true },
  { label: 'Contas de e-mail SMTP', basico: '1', inicial: '2', pro: '5', business: 'Sob consulta' },
  { label: 'Créditos de IA por semana (cota compartilhada)', basico: '—', inicial: '100', pro: '500', business: 'Sob consulta' },
  { label: 'Qualificação automática por IA', basico: false, inicial: true, pro: true, business: true },
  { label: 'Transcrição de áudio (WhatsApp)', basico: false, inicial: true, pro: true, business: true },
  { label: 'Campanhas de e-mail', basico: 'Ilimitadas', inicial: 'Ilimitadas', pro: 'Ilimitadas', business: 'Ilimitadas' },
  { label: 'Formulários de captura', basico: '1', inicial: '5', pro: '25', business: 'Ilimitados' },
  { label: 'Smart Lists (segmentos)', basico: false, inicial: true, pro: true, business: true },
  { label: 'Pipeline Kanban', basico: true, inicial: true, pro: true, business: true },
  { label: 'Export CSV de leads', basico: true, inicial: true, pro: true, business: true },
  { label: 'Agendamento de campanhas', basico: true, inicial: true, pro: true, business: true },
  { label: 'Gerar mensagens com IA', basico: false, inicial: true, pro: true, business: true },
  { label: 'Dedup inteligente', basico: true, inicial: true, pro: true, business: true },
  { label: 'Analytics', basico: true, inicial: true, pro: true, business: true },
  { label: 'Membros da equipe', basico: '1', inicial: '3', pro: '10', business: 'Ilimitados' },
  // API pública disponível em TODOS os planos; o que diferencia é a quantidade
  // de tokens/endpoints (plan_resource_limit 'api_tokens' e 'api_webhook_endpoints',
  // migration 566) -- cada ação via API consome a mesma cota da tela equivalente.
  { label: 'Tokens de API (integrações)', basico: '1', inicial: '2', pro: '5', business: '20' },
  { label: 'Webhooks de saída (endpoints)', basico: '1', inicial: '3', pro: '10', business: '25' },
  // Conexões MCP (Plano 3/N, migration 613): servidor MCP reaproveita os mesmos escopos da API
  // pública, por isso o limite vive junto das outras linhas de API/integrações. plan_resource_limit
  // ('mcp_connections') devolve 0 pro Básico -- '—' segue a mesma convenção das demais linhas
  // numéricas sem suporte no plano (ex. "Conexões WhatsApp").
  { label: 'Conexões MCP (assistentes de IA)', basico: '—', inicial: '1', pro: '3', business: '10' },
  { label: 'Onboarding dedicado', basico: false, inicial: false, pro: false, business: true },
  { label: 'Suporte (e-mail e WhatsApp, resposta em até 24h úteis)', basico: true, inicial: true, pro: true, business: true },
  { label: 'WhatsApp API Oficial (Meta Cloud API)', basico: false, inicial: true, pro: true, business: true },
  { label: 'Templates de mensagem (WhatsApp Oficial)', basico: '—', inicial: '10', pro: '30', business: 'Sob consulta' },
  { label: 'Automações usando WhatsApp Oficial', basico: '—', inicial: '2', pro: '5', business: 'Sob consulta' },
]

export interface PlanFeatureDiff {
  label: string
  from: PlanFeatureValue
  to: PlanFeatureValue
}

/**
 * Compara duas colunas da PLAN_FEATURE_MATRIX e retorna só as linhas onde
 * o valor muda entre os dois planos — funciona pra qualquer par, incluindo
 * pulando tiers (ex.: business -> basico pula inicial e pro).
 */
export function diffPlanFeatures(from: Plan, to: Plan): PlanFeatureDiff[] {
  return PLAN_FEATURE_MATRIX
    .filter(row => row[from] !== row[to])
    .map(row => ({ label: row.label, from: row[from], to: row[to] }))
}

// Achado urgente (2026-08-03): o botão "Qualificar por IA" (LeadDetailModal
// e ação em massa de Leads.tsx) não checava plano nenhum — ficava visível e
// clicável pra orgs Básico, que segundo esta mesma matriz não têm a feature.
// O backend (ai_quota_limit_for_plan, migration 101) já bloqueia a escrita
// de verdade pra basico, mas o botão não deveria nem aparecer. Único ponto
// de checagem — qualquer novo gate de "Qualificação automática por IA" usa
// esta função, nunca um `plan === 'inicial' || ...` duplicado à mão.
export function canUseAiQualify(plan: Plan): boolean {
  return PLAN_FEATURE_MATRIX.find(r => r.label === 'Qualificação automática por IA')?.[plan] === true
}

// Bloco E (2026-09-20): canal WhatsApp API Oficial (Meta Cloud API) era
// reservado a Pro/Business (DIVERGIA do padrão de canUseAiQualify, que já
// liberava a partir do Inicial). Bloco 1 da Fase 2 (2026-09-21, Task 2 do
// plano docs/superpowers/plans/2026-09-21-whatsapp-oficial-fase2-bloco1-limites.md)
// liberou o Starter/Inicial também -- agora só bloqueia Básico, igual ao
// padrão de canUseAiQualify. O backend (ELIGIBLE_PLANS em
// supabase/functions/_shared/plan-features.ts, Task 3 do mesmo plano)
// precisa espelhar esta função manualmente -- se divergirem, o Starter
// fica liberado no frontend mas bloqueado na escrita real (ou vice-versa).
export function canUseOfficialWhatsApp(plan: Plan): boolean {
  return PLAN_FEATURE_MATRIX.find(r => r.label === 'WhatsApp API Oficial (Meta Cloud API)')?.[plan] === true
}
