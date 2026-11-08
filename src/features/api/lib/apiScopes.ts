// Catálogo dos escopos de token da API pública, com rótulos em português.
//
// FONTE ÚNICA da regra de escopos é o banco: `api_token_allowed_scopes()`. Esta
// lista é o ESPELHO de apresentação -- e, como todo espelho manual neste projeto
// (CLAUDE.md: error_kind, PermissionKey...), ela tem teste de paridade
// (__tests__/parity.test.ts) que lê a migration MAIS RECENTE que toca a função e
// falha se divergir. NÃO cite um número de migration fixo aqui: a função já foi
// reescrita várias vezes (571, 624, 626, 627...) e um número citado num comentário
// vira a armadilha de `CREATE OR REPLACE FUNCTION` já documentada no CLAUDE.md --
// leia a definição VIVA no banco (`pg_get_functiondef`) ou o teste de paridade pra
// saber qual migration é a vigente agora. Quem PODE conceder cada escopo não é
// decidido aqui: vem de `list_grantable_api_scopes()` (autoridade no banco, sem
// espelho de permissão).

export type ApiScopeGroupId =
  | 'leads'
  | 'campaigns'
  | 'forms'
  | 'pipeline'
  | 'automations'
  | 'groups'
  | 'smartlists'
  | 'tags'
  | 'whatsapp'
  | 'email'
  | 'org'
  | 'analytics'
  | 'webhooks'

/**
 * read   -> só consulta.
 * write  -> altera dados da organização (sem custo de cota além da base de leads).
 * action -> dispara uma ação de negócio (pode consumir cota do plano).
 * danger -> destrutivo/irreversível.
 * admin  -> gerencia a própria integração (webhooks).
 */
export type ApiScopeKind = 'read' | 'write' | 'action' | 'danger' | 'admin'

export interface ApiScopeDef {
  readonly id: string
  readonly group: ApiScopeGroupId
  readonly label: string
  readonly description: string
  readonly kind: ApiScopeKind
  /** Texto do selo "consome cota do plano" (ausente = não consome nada além do normal). */
  readonly consumesQuota?: string
}

export interface ApiScopeGroupDef {
  readonly id: ApiScopeGroupId
  readonly label: string
  readonly description: string
}

export const API_SCOPE_GROUPS: readonly ApiScopeGroupDef[] = [
  { id: 'leads', label: 'Leads', description: 'Base de leads e captura pelo Google Maps' },
  { id: 'campaigns', label: 'Campanhas', description: 'Disparos de WhatsApp e e-mail' },
  { id: 'forms', label: 'Formulários', description: 'Formulários de captura e respostas' },
  { id: 'pipeline', label: 'Pipeline', description: 'Funil de vendas (Kanban)' },
  { id: 'automations', label: 'Automações', description: 'Gatilhos clássicos de automação (evento → ação) sobre leads' },
  { id: 'groups', label: 'Grupos de leads', description: 'Listas manuais de leads' },
  { id: 'smartlists', label: 'Smart Lists', description: 'Segmentos dinâmicos' },
  { id: 'tags', label: 'Tags', description: 'Etiquetas da organização' },
  { id: 'whatsapp', label: 'WhatsApp', description: 'Conexões e templates oficiais' },
  { id: 'email', label: 'E-mail', description: 'Conexões de e-mail (SMTP)' },
  { id: 'org', label: 'Organização', description: 'Dados e cotas da conta' },
  { id: 'analytics', label: 'Métricas', description: 'Estatísticas agregadas do dashboard' },
  { id: 'webhooks', label: 'Webhooks', description: 'Endpoints de saída pela API' },
]

const QUOTA_BASE = 'Cada lead criado conta na base de leads do plano, igual à tela de Leads.'

export const API_SCOPE_DEFS: readonly ApiScopeDef[] = [
  { id: 'leads:read', group: 'leads', kind: 'read', label: 'Ler leads', description: 'Listar, filtrar e consultar leads. Listar em massa exige que você possa exportar leads. Também é exigido para listar leads por grupos, Smart Lists, formulários e campanhas, e para assinar webhooks com dados de pessoas.' },
  {
    id: 'leads:write', group: 'leads', kind: 'write', label: 'Criar e editar leads',
    description: 'Criar leads e alterar dados, tags, notas e score.', consumesQuota: QUOTA_BASE,
  },
  {
    id: 'leads:delete', group: 'leads', kind: 'danger', label: 'Excluir leads',
    description: 'Apagar leads de forma definitiva. Exige a permissão de excluir leads.',
  },
  {
    id: 'leads:capture', group: 'leads', kind: 'action', label: 'Buscar leads no Google Maps',
    description: 'Dispara a busca por categoria e cidade e salva os resultados na base.',
    consumesQuota: 'Consome a cota mensal de captura de leads, a mesma da tela de Busca.',
  },
  { id: 'campaigns:read', group: 'campaigns', kind: 'read', label: 'Ler campanhas', description: 'Consultar campanhas, status e destinatários (a lista de destinatários exige poder exportar leads e também o escopo Ler leads).' },
  {
    id: 'campaigns:write', group: 'campaigns', kind: 'write', label: 'Criar e editar campanhas',
    description: 'Criar campanhas de WhatsApp e e-mail como rascunho ou agendadas. Disparar continua exigindo o escopo Disparar e controlar campanhas.',
  },
  {
    id: 'campaigns:send', group: 'campaigns', kind: 'action', label: 'Disparar e controlar campanhas',
    description: 'Disparar, pausar, retomar e reiniciar campanhas.',
    consumesQuota: 'Cada campanha de WhatsApp disparada debita a cota de campanhas do plano (e-mail é ilimitado).',
  },
  { id: 'forms:read', group: 'forms', kind: 'read', label: 'Ler formulários', description: 'Consultar formulários e as respostas recebidas (as respostas exigem poder exportar leads e também o escopo Ler leads).' },
  { id: 'forms:write', group: 'forms', kind: 'write', label: 'Criar e editar formulários', description: 'Criar, alterar e excluir formulários de captura.' },
  {
    id: 'forms:submit', group: 'forms', kind: 'action', label: 'Enviar respostas de formulário',
    description: 'Registrar uma resposta como se o visitante a tivesse enviado no formulário.',
    consumesQuota: 'Cada resposta que gera um lead novo conta na base de leads do plano.',
  },
  { id: 'pipeline:read', group: 'pipeline', kind: 'read', label: 'Ler o pipeline', description: 'Consultar etapas e a contagem de leads por etapa.' },
  { id: 'pipeline:write', group: 'pipeline', kind: 'write', label: 'Mover leads no pipeline', description: 'Mudar o lead de etapa, como arrastar no Kanban.' },
  {
    id: 'automations:read', group: 'automations', kind: 'read', label: 'Ler automações',
    description: 'Consultar gatilhos de automação, condições, ações e status (inclui a automação de qualificação por IA do próprio sistema, que é somente leitura por esta API). Somente owner/admin.',
  },
  {
    id: 'automations:write', group: 'automations', kind: 'write', label: 'Gerenciar automações',
    description: 'Criar, alterar, pausar e excluir gatilhos de automação (somente owner/admin). Habilitar a ação de qualificar lead por IA exige plano Starter, Pro ou Business (não Básico). Ao criar ou alterar uma ação de enviar webhook, também exige o escopo Ler leads e a permissão de exportar leads.',
  },
  { id: 'groups:read', group: 'groups', kind: 'read', label: 'Ler grupos', description: 'Consultar grupos de leads e seus membros (listar os membros exige poder exportar leads e também o escopo Ler leads).' },
  { id: 'groups:write', group: 'groups', kind: 'write', label: 'Gerenciar grupos', description: 'Criar, alterar e excluir grupos; adicionar e remover leads.' },
  { id: 'smartlists:read', group: 'smartlists', kind: 'read', label: 'Ler Smart Lists', description: 'Consultar segmentos e os leads que casam com eles (listar os leads exige poder exportar leads e também o escopo Ler leads).' },
  { id: 'smartlists:write', group: 'smartlists', kind: 'write', label: 'Gerenciar Smart Lists', description: 'Criar, alterar e excluir smart lists.' },
  { id: 'tags:read', group: 'tags', kind: 'read', label: 'Ler tags', description: 'Listar as tags da organização.' },
  { id: 'tags:write', group: 'tags', kind: 'write', label: 'Gerenciar tags', description: 'Cadastrar e remover tags da organização (somente owner/admin).' },
  { id: 'whatsapp:read', group: 'whatsapp', kind: 'read', label: 'Ler conexões de WhatsApp', description: 'Consultar status e qualidade das conexões, sem credenciais.' },
  { id: 'email:read', group: 'email', kind: 'read', label: 'Ler conexões de e-mail', description: 'Consultar as conexões de e-mail (SMTP) da organização, sem credenciais.' },
  { id: 'templates:read', group: 'whatsapp', kind: 'read', label: 'Ler templates oficiais', description: 'Consultar templates do WhatsApp oficial e suas variáveis.' },
  { id: 'org:read', group: 'org', kind: 'read', label: 'Ler dados da organização', description: 'Consultar a organização, as cotas restantes e os limites de uso.' },
  { id: 'analytics:read', group: 'analytics', kind: 'read', label: 'Ler métricas do dashboard', description: 'Consultar estatísticas agregadas de campanhas, leads e score da organização.' },
  {
    id: 'webhooks:manage', group: 'webhooks', kind: 'admin', label: 'Gerenciar webhooks',
    description: 'Registrar, alterar e remover endpoints de webhook (somente owner/admin). Eventos com dados de pessoas (todos, menos campanha concluída) exigem também o escopo Ler leads.',
  },
]

/** IDs na ordem do catálogo. O teste de paridade compara este conjunto com o do banco. */
export const API_SCOPE_IDS: readonly string[] = API_SCOPE_DEFS.map((s) => s.id)

const SCOPE_BY_ID: ReadonlyMap<string, ApiScopeDef> = new Map(API_SCOPE_DEFS.map((s) => [s.id, s]))

export function getScopeDef(id: string): ApiScopeDef | undefined {
  return SCOPE_BY_ID.get(id)
}

/** Rótulo curto pra chip na lista de tokens; escopo desconhecido (futuro) cai no id cru. */
export function scopeLabel(id: string): string {
  return SCOPE_BY_ID.get(id)?.label ?? id
}

export type ScopePreset = 'read' | 'readwrite' | 'all'

export const SCOPE_PRESETS: ReadonlyArray<{ id: ScopePreset; label: string; hint: string }> = [
  { id: 'read', label: 'Somente leitura', hint: 'Só consulta dados. Nenhuma alteração, nenhum consumo de cota.' },
  { id: 'readwrite', label: 'Leitura e escrita', hint: 'Consulta e altera dados (inclui editar e remover formulários, grupos, smart lists e tags). Não inclui disparos, captura nem exclusão de leads.' },
  { id: 'all', label: 'Selecionar tudo permitido', hint: 'Todos os escopos que o seu perfil pode conceder hoje.' },
]

/**
 * Escopos de um atalho, restritos ao que o usuário PODE conceder. Ordem do catálogo
 * (estável pra teste e pra exibição).
 */
export function scopesForPreset(preset: ScopePreset, grantable: ReadonlySet<string>): string[] {
  return API_SCOPE_DEFS.filter((def) => {
    if (!grantable.has(def.id)) return false
    if (preset === 'all') return true
    if (preset === 'read') return def.kind === 'read'
    return def.kind === 'read' || def.kind === 'write'
  }).map((def) => def.id)
}

export interface ScopeGroupView {
  readonly group: ApiScopeGroupDef
  readonly scopes: ReadonlyArray<{ readonly def: ApiScopeDef; readonly grantable: boolean }>
}

/** Catálogo agrupado por recurso, marcando o que o usuário não pode conceder (aparece desabilitado). */
export function groupScopes(grantable: ReadonlySet<string>): ScopeGroupView[] {
  return API_SCOPE_GROUPS.map((group) => ({
    group,
    scopes: API_SCOPE_DEFS.filter((def) => def.group === group.id).map((def) => ({
      def,
      grantable: grantable.has(def.id),
    })),
  })).filter((view) => view.scopes.length > 0)
}

/** Liga/desliga um escopo sem mutar a seleção. Escopo não concedível é ignorado. */
export function toggleScope(selected: readonly string[], scope: string, grantable: ReadonlySet<string>): string[] {
  if (!grantable.has(scope)) return [...selected]
  return selected.includes(scope) ? selected.filter((s) => s !== scope) : [...selected, scope]
}

/** Remove da seleção o que deixou de ser concedível (ex.: a lista de escopos recarregou). */
export function sanitizeSelection(selected: readonly string[], grantable: ReadonlySet<string>): string[] {
  return selected.filter((s) => grantable.has(s))
}

/** Escopos da seleção que consomem cota (alimenta o aviso do diálogo de criação). */
export function quotaScopesIn(selected: readonly string[]): ApiScopeDef[] {
  return selected.map((id) => SCOPE_BY_ID.get(id)).filter((d): d is ApiScopeDef => !!d && !!d.consumesQuota)
}
