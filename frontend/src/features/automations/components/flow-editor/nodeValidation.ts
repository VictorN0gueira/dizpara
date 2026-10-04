import type { FlowNode, FlowEdge, ActionResource } from './types'
import { ALIAS_ELIGIBLE_TYPES } from './nodeDefaults'

// ============================================================
// Validação de campos obrigatórios por tipo de node / resource / operation
// (não depende do grafo — só do próprio node)
// ============================================================

export function getNodeFieldIssues(node: FlowNode): string[] {
  const issues: string[] = []
  const data = node.data as Record<string, unknown>
  const payload = (data?.payload ?? {}) as Record<string, unknown>

  if (node.type === 'action') {
    const resource = data?.resource as ActionResource | undefined
    const operation = String(data?.operation ?? '')

    if (resource === 'whatsapp' && operation === 'send_message') {
      const mode = payload.message_mode as string | undefined
      if (!String(payload.instance_id ?? '').trim()) issues.push('Instância do WhatsApp não selecionada')
      if (mode === 'template') {
        if (!String(payload.whatsapp_template_id ?? '').trim()) issues.push('Template não selecionado')
      } else if (!String(payload.message ?? '').trim()) {
        // texto só é obrigatório em modo free/combined/legado (sem
        // message_mode definido) -- em modo 'template' puro a mensagem vem
        // do template, o campo de texto livre nem aparece na UI (Task 2).
        issues.push('Mensagem não configurada')
      }
    }

    if (resource === 'email' && operation === 'send_email') {
      if (!String(payload.email_config_id ?? '').trim()) issues.push('Configuração de email não selecionada')
      if (!String(payload.subject ?? '').trim()) issues.push('Assunto do email não configurado')
    }

    if (resource === 'lead') {
      if (operation === 'update_field' && !String(payload.field ?? '').trim()) {
        issues.push('Campo do lead não selecionado')
      }
      if (operation === 'change_status' && !String(payload.status ?? '').trim()) {
        issues.push('Status não selecionado')
      }
      if ((operation === 'add_tag' || operation === 'remove_tag') && !String(payload.tag ?? '').trim()) {
        issues.push('Tag não configurada')
      }
      if ((operation === 'assign_to_group' || operation === 'remove_from_group') && !String(payload.group_id ?? '').trim()) {
        issues.push('Grupo não selecionado')
      }
    }

    // Fase 4b da mega-auditoria (ALTO): 'create' escreve em payload.name
    // (FlowConfigPanel.tsx, bloco "tag + create") e é isso que o backend lê
    // (flow-processor/index.ts) — a checagem antiga lia payload.tag, que
    // nunca existe nesse caminho, bloqueando a ativação de TODO nó "Criar
    // tag" mesmo corretamente preenchido. 'delete'/'add_to_lead'/
    // 'remove_from_lead' escrevem em payload.tag (bloco separado do painel) —
    // add_to_lead/remove_from_lead nunca eram validados antes.
    if (resource === 'tag' && operation === 'create' && !String(payload.name ?? '').trim()) {
      issues.push('Nome da tag não configurado')
    }
    if (
      resource === 'tag' &&
      (operation === 'delete' || operation === 'add_to_lead' || operation === 'remove_from_lead') &&
      !String(payload.tag ?? '').trim()
    ) {
      issues.push('Nome da tag não configurado')
    }

    if (resource === 'group' && operation === 'create' && !String(payload.name ?? '').trim()) {
      issues.push('Nome do grupo não configurado')
    }

    if (resource === 'campaign' && operation === 'start_for_lead' && !String(payload.campaign_id ?? '').trim()) {
      issues.push('Campanha não selecionada')
    }

    if (resource === 'http' && operation === 'request' && !String(payload.url ?? '').trim()) {
      issues.push('URL não configurada')
    }
  }

  if (node.type === 'http_tool') {
    if (!String(payload.url ?? '').trim()) issues.push('URL não configurada')
  }

  if (node.type === 'logic_if') {
    const field = String(data?.field ?? '').trim()
    const operator = String(data?.operator ?? '').trim()
    if (!field || !operator) issues.push('Campo ou operador da condição não definidos')
  }

  if (node.type === 'logic_switch') {
    const cases = data?.cases as Array<{ value?: unknown }> | undefined
    if (!cases || cases.length === 0) {
      issues.push('Nenhum caso configurado')
    } else if (cases.some(c => !String(c?.value ?? '').trim())) {
      // Fase 4b da mega-auditoria (MÉDIO): caso com value vazio nunca casa
      // com nenhum dado real (evaluateSwitchNode compara String(actual) ===
      // String(c.value)) — o ramo conectado fica morto silenciosamente.
      issues.push('Existe um caso sem valor configurado')
    }
  }

  if (node.type === 'ai_agent') {
    if (!String(payload.system_prompt ?? '').trim()) issues.push('Prompt de sistema vazio')
    // Fase 4b da mega-auditoria (ALTO): executeAiAgentNode lança exceção em
    // runtime se user_message estiver vazio (flow-processor/index.ts) — não
    // era validado no editor, então o fluxo ativava e falhava em 100% das
    // execuções sem nenhum aviso prévio.
    if (!String(payload.user_message ?? '').trim()) issues.push('Mensagem do usuário não configurada')
  }

  if (node.type === 'llm_model') {
    if (!String(payload.credential_id ?? '').trim()) issues.push('Credencial não selecionada')
    // Fase 4b da mega-auditoria (ALTO): model_id nunca era validado — um nó
    // com credencial selecionada mas sem modelo escolhido passava e o
    // agente de IA falhava em toda execução (flow-processor/index.ts lança
    // "Modelo de IA não selecionado").
    if (!String(payload.model_id ?? '').trim()) issues.push('Modelo de IA não selecionado')
  }

  // Fase 4b da mega-auditoria (ALTO): mcp_tool/knowledge_base_tool nunca
  // tinham validação de campo nenhuma — um nó sem servidor/credencial
  // selecionado ativava normalmente e falhava silenciosamente em runtime
  // (o erro vira conteúdo da tool call, não uma exceção — o run termina
  // com status 'success' e ninguém é avisado que a ferramenta nunca funcionou).
  if (node.type === 'mcp_tool') {
    if (!String(payload.mcp_server_id ?? '').trim()) issues.push('Servidor MCP não selecionado')
    if (!String(payload.mcp_tool_name ?? '').trim()) issues.push('Ferramenta MCP não selecionada')
  }

  if (node.type === 'knowledge_base_tool') {
    if (!String(payload.credential_id ?? '').trim()) issues.push('Credencial da base de conhecimento não selecionada')
  }

  return issues
}

// ============================================================
// Validação completa de um node: campos + conectividade
// ============================================================

export function getNodeIssues(node: FlowNode, edges: FlowEdge[], nodes: FlowNode[] = []): string[] {
  const issues = getNodeFieldIssues(node)
  const isTrigger = typeof node.type === 'string' && node.type.startsWith('trigger_')

  if (isTrigger) {
    const hasOutgoing = edges.some(e => e.source === node.id)
    if (!hasOutgoing) issues.push('Gatilho não está conectado a nenhum nó')
  } else {
    const connected = edges.some(e => e.source === node.id || e.target === node.id)
    if (!connected) issues.push('Nó sem conexões (órfão)')
  }

  // getNodeFieldIssues só checa system_prompt (não tem acesso ao grafo) — um
  // ai_agent sem nenhum llm_model conectado passava validação e só falhava em
  // runtime com "Credencial de IA não configurada" (mensagem que nem aponta
  // pro problema real: falta a edge, não a credencial).
  if (node.type === 'ai_agent') {
    const modelEdge = edges.find(e => e.target === node.id && e.targetHandle === 'model')
    const modelNode = modelEdge ? nodes.find(n => n.id === modelEdge.source) : undefined
    if (!modelNode || modelNode.type !== 'llm_model') {
      issues.push('Nenhum nó "Modelo de IA" conectado')
    }
  }

  // Fase 26.5 (ALTO): generateNodeAlias só garante unicidade no MOMENTO da
  // criação — nada impedia apagar o apelido depois (o token {no:agente.x}
  // que outro nó já usa vira literal no texto enviado ao lead, sem
  // pendência visível) ou renomear pra um apelido já usado por outro nó
  // (todos os tokens que referenciam esse alias resolvem pro nó errado).
  if (ALIAS_ELIGIBLE_TYPES.has(node.type)) {
    const alias = String((node.data as Record<string, unknown>)?.alias ?? '').trim()
    if (!alias) {
      issues.push('Apelido do nó está vazio — tokens {no:alias.campo} que apontam pra ele vão parar de funcionar')
    } else {
      const duplicate = nodes.some(n =>
        n.id !== node.id &&
        ALIAS_ELIGIBLE_TYPES.has(n.type) &&
        String((n.data as Record<string, unknown>)?.alias ?? '').trim() === alias,
      )
      if (duplicate) {
        issues.push(`Apelido "${alias}" duplicado — outro nó usa o mesmo alias, tokens {no:${alias}.campo} vão resolver pro nó errado`)
      }
    }
  }

  return issues
}
