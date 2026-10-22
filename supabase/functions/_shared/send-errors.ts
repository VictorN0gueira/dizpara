// Traduz erros crus do Evolution API (WhatsApp) e do SMTP (email) em
// mensagens amigaveis em pt-BR + categoria pra UI exibir bonito.
//
// Usado por send-whatsapp e send-email pra preencher os campos
// campaign_recipients.error_msg (mensagem amigavel) e error_kind (categoria).

export type WhatsAppErrorKind =
  | 'invalid_number'         // numero nao tem WhatsApp ou eh invalido
  | 'invalid_format'         // telefone com formato errado
  | 'instance_disconnected'  // instancia caiu / 401
  | 'instance_unauthorized'  // API key errada / 403
  | 'rate_limited'           // 429
  | 'server_error'           // 5xx
  | 'network'                // ECONNREFUSED, ENOTFOUND, fetch failed
  | 'send_timeout'           // AbortSignal.timeout() do nosso lado — NAO sabemos se chegou
  | 'interactive_degraded'   // interativa não pôde ser enviada e caiu pro texto equivalente (não é falha de entrega)
  | 'missing_phone'          // lead sem telefone
  | 'group_unavailable'      // grupo removeu o número ou deixou de existir — permanente, não adianta reenviar
  | 'outside_24h_window'     // API oficial da Meta: fora da janela de 24h, precisa de template aprovado
  | 'template_invalid'       // API oficial da Meta: template rejeitado, pausado ou com parâmetro inválido
  | 'billing_not_configured' // API oficial da Meta: cliente não configurou cartão na própria WABA
  | 'unsupported_by_provider' // recurso pedido (ex.: grupo) não existe nesse provedor — permanente, nunca adianta reenviar
  | 'meta_quality_red'        // Bloco E: instância com quality_rating=RED na Meta — bloqueado preventivamente, não é falha de envio real
  | 'meta_org_blocked'        // Bloco E: kill-switch administrativo (organizations.official_whatsapp_blocked) ativo
  | 'meta_plan_ineligible'    // Bloco E: plano da org não inclui o canal oficial (ver ELIGIBLE_PLANS em _shared/plan-features.ts)
  | 'media_unavailable'       // Fase 3: mídia de header/carrossel inválida ou expirada na Meta (132007/131008/131009)
  | 'meta_marketing_limited'  // Fase 3: limite de mensagens de marketing da conta atingido (131049)
  | 'marketing_opted_out'     // Fase 3: destinatário optou por não receber mensagens de marketing (131050)
  | 'bsuid_unsupported'       // BSUID: este tipo de mensagem (ex.: template de autenticação) não pode ir para contato sem telefone visível (131062) — permanente
  | 'self_send_blocked'       // destinatário é o mesmo número conectado à instância remetente — a Meta não processa isso como conversa válida, devolve só "(#100) Invalid parameter" genérico; detectado ANTES do envio em meta-dispatch.ts
  | 'unknown'

export type EmailErrorKind =
  | 'recipient_invalid'      // 550, 553 - sintaxe ou formato
  | 'recipient_inexistent'   // 5.1.1, 5.4.1 - mailbox nao existe
  | 'recipient_blocked'      // 5.7.x - blacklist/spam
  | 'auth_failure'           // 535, 530 - login/senha rejeitados
  | 'rate_limited'           // 421, 4.7.0 - rate limit
  | 'quota_exceeded'         // 4.4.5, 5.4.5 - quota
  | 'connection'             // timeout, refused
  | 'tls_error'              // SSL/TLS handshake
  | 'relay_denied'           // 550 5.7.1 - relay nao permitido
  | 'missing_email'          // lead sem email
  | 'unknown'

export interface ClassifiedError {
  kind: WhatsAppErrorKind | EmailErrorKind | 'missing_phone' | 'missing_email'
  message: string
}

// ─── WhatsApp / Evolution API ────────────────────────────────────────────

// Fase 8.4 (Ultimate Code Review, ALTO): `status` é o HTTP status real da
// resposta da Evolution, quando o chamador tiver como capturá-lo. Os
// branches `e.startsWith('429'|'401'|'403'|'500'...)` abaixo são código
// morto na prática — `rawError` é o CORPO da resposta (contrato inegociável
// de `_shared/evolution.ts`, testado em `evolution.test.ts:85`), nunca
// prefixado com o status. Sem o status separado, 429/401/403/5xx nunca
// batiam nesses branches — rate_limited nunca pausava 30min, e erros
// realmente transitórios (5xx/429) eram tratados como 'unknown' e
// retentados sem o backoff correto.
export function classifyWhatsAppError(rawError: string, status?: number): ClassifiedError {
  const e = (rawError || '').toLowerCase()

  // AbortSignal.timeout() do NOSSO lado (não resposta da Evolution) — confirmado em
  // runtime real (Deno): `TimeoutError: The operation was aborted due to timeout`.
  // Precisa vir ANTES do branch genérico de rede/timeout (mais abaixo): aquele trata
  // "não sabemos se a Evolution recebeu ou não" como transitório e reenvia até 3x —
  // o que é seguro para texto simples, mas some com uma mensagem interativa que
  // degrada para texto: se o POST na verdade chegou, o retry manda o mesmo conteúdo
  // de novo, e um fallback-por-cima dobraria isso. `send_timeout` fica FORA de
  // TRANSIENT_ERRORS (retry-policy.ts) de propósito — não sabemos se entregou, então
  // não reenviamos automaticamente; fica para o usuário decidir via "Reenviar falhas".
  if (e.includes('aborted due to timeout')) {
    return {
      kind: 'send_timeout',
      message: 'Não recebemos confirmação de entrega a tempo — não sabemos se a mensagem chegou. Use "Reenviar falhas" se necessário.',
    }
  }

  // Evolution retorna JSON dentro do body de erro:
  //   {"status":400,"error":"Bad Request","response":{"message":[{"jid":"...","exists":false,"number":"..."}]}}
  // exists:false eh o sinal mais comum — numero nao tem WhatsApp.
  if (e.includes('"exists":false') || e.includes("'exists':false") || e.includes('exists:false') || e.includes('exists" : false')) {
    return {
      kind: 'invalid_number',
      message: 'Número não possui conta no WhatsApp.',
    }
  }

  // Formato invalido — Evolution aceita E.164 com DDI
  if (e.includes('invalid number') || e.includes('invalid phone') || e.includes('number format') || e.includes('jid invalid')) {
    return {
      kind: 'invalid_format',
      message: 'Formato de telefone inválido. Confirme se o número tem DDD e está completo.',
    }
  }

  // "Connection Closed" — Evolution retorna ISSO quando a instancia caiu OU
  // quando o WhatsApp baniu o numero por 24h (anti-spam da Meta). Atencao:
  // o status HTTP pode vir como 500 com message='Connection Closed', mas a
  // categoria correta eh instance_disconnected (NAO server_error generico) —
  // continuar disparando vai gerar mais 91 erros iguais.
  if (e.includes('connection closed')) {
    return {
      kind: 'instance_disconnected',
      message: 'Conexão com o WhatsApp foi encerrada. Isso pode ser desconexão temporária OU banimento de 24h por anti-spam da Meta. Verifique o WhatsApp no celular do número — se aparecer "Sua conta está restringida no momento", aguarde as 24h.',
    }
  }

  // Outras formas de instancia caida ou inexistente
  if (e.includes('not logged') || e.includes('instance not found') ||
      e.includes('instance does not exist') ||
      e.includes('disconnect') || e.includes('not connected') || e.startsWith('401') ||
      status === 401 ||
      (e.includes('unauthorized') && e.includes('instance'))) {
    return {
      kind: 'instance_disconnected',
      message: 'Instância do WhatsApp não encontrada ou desconectada. Verifique em "Conexões" se a instância existe e está conectada.',
    }
  }

  // API key errada
  if (e.startsWith('403') || status === 403 || (e.includes('forbidden') && !e.includes('blocked'))) {
    return {
      kind: 'instance_unauthorized',
      message: 'API do WhatsApp recusou a credencial. Verifique a configuração em "Conexões".',
    }
  }

  // Rate limit
  if (e.startsWith('429') || status === 429 || e.includes('too many requests') || e.includes('rate limit')) {
    return {
      kind: 'rate_limited',
      message: 'WhatsApp está limitando o ritmo de envio. Espere alguns minutos antes de reenviar.',
    }
  }

  // 5xx do servidor (sem "connection closed" — já tratado acima)
  if (e.startsWith('500') || e.startsWith('502') || e.startsWith('503') || e.startsWith('504') ||
      (typeof status === 'number' && status >= 500) ||
      e.includes('internal server error') || e.includes('bad gateway') || e.includes('gateway timeout')) {
    return {
      kind: 'server_error',
      message: 'Servidor do WhatsApp respondeu com erro. Aguarde e use "Reenviar falhas".',
    }
  }

  // Rede / timeout
  if (e.includes('econnrefused') || e.includes('etimedout') || e.includes('enotfound') ||
      e.includes('timeout') || e.includes('fetch failed') || e.includes('network')) {
    return {
      kind: 'network',
      message: 'Falha de conexão com o servidor do WhatsApp.',
    }
  }

  // Grupo removeu o número (ou nunca foi membro) / grupo deixou de existir —
  // sinais de erro do protocolo WhatsApp (via Baileys, que a Evolution API usa
  // por baixo): "not-authorized" quando o número não é mais participante do
  // grupo, "item-not-found" quando o JID do grupo não existe mais. Sem essa
  // classificação, caía em 'unknown' (transitório) e era retentado 3x antes de
  // falhar com mensagem genérica — nunca ia funcionar, o problema é permanente.
  if (e.includes('not-authorized') || e.includes('item-not-found') ||
      (e.includes('group') && (e.includes('not found') || e.includes('not exist')))) {
    return {
      kind: 'group_unavailable',
      message: 'O número foi removido deste grupo ou o grupo deixou de existir. Remova-o da lista de destinatários.',
    }
  }

  // Catch-all
  return {
    kind: 'unknown',
    message: 'Erro inesperado no WhatsApp. Tente "Reenviar falhas".',
  }
}

// ─── Email / SMTP ────────────────────────────────────────────────────────

export function classifyEmailError(rawError: string): ClassifiedError {
  const e = (rawError || '').toLowerCase()

  // ─ Códigos enhanced (RFC 3463): 5.x.x ou 4.x.x ───────────────────────

  // IMPORTANTE: Auth ANTES de blocked. O código 535 5.7.8 traz "5.7.x" no
  // status estendido mas é falha de autenticação (não bloqueio do destinatário).
  // Checar status base primeiro: 535/530 = auth.
  if (/\b53[05]\b/.test(e) || e.includes('authentication') || e.includes('invalid login') ||
      e.includes('username and password') || e.includes('auth failed') ||
      e.includes('credentials')) {
    return {
      kind: 'auth_failure',
      message: 'Servidor SMTP rejeitou login/senha. Verifique em "Conexões → SMTP".',
    }
  }

  // Mailbox não existe
  if (/\b5\.1\.[01]\b/.test(e) || /\b5\.4\.1\b/.test(e) ||
      e.includes('user unknown') || e.includes('no such user') ||
      e.includes('recipient address rejected') || e.includes('mailbox unavailable') ||
      e.includes('does not exist')) {
    return {
      kind: 'recipient_inexistent',
      message: 'Endereço de e-mail não existe (caixa postal não encontrada).',
    }
  }

  // Blocked / spam / blacklist
  if (/\b5\.7\.[0-9]\b/.test(e) ||
      e.includes('blocked') || e.includes('blacklist') || e.includes('spam') ||
      e.includes('reputation') || e.includes('policy violation')) {
    // 5.7.1 também pode ser relay denied — distinguir
    if (e.includes('relay') || e.includes('not allowed to send')) {
      return {
        kind: 'relay_denied',
        message: 'Servidor SMTP recusou enviar pra este destinatário (relay não permitido).',
      }
    }
    return {
      kind: 'recipient_blocked',
      message: 'E-mail rejeitado pelo destinatário (anti-spam ou lista negra).',
    }
  }

  // Quota
  if (/\b[45]\.4\.5\b/.test(e) || e.includes('quota') || e.includes('mailbox full') ||
      e.includes('storage full') || e.includes('over limit')) {
    return {
      kind: 'quota_exceeded',
      message: 'Caixa do destinatário cheia (quota excedida).',
    }
  }

  // Rate limit
  if (/\b421\b/.test(e) || /\b4\.7\.[0-9]\b/.test(e) ||
      e.includes('too many') || e.includes('rate limit') || e.includes('throttle') ||
      e.includes('try later')) {
    return {
      kind: 'rate_limited',
      message: 'Servidor SMTP limitou o envio. Aguarde e use "Reenviar falhas".',
    }
  }

  // TLS
  if (e.includes('tls') || e.includes('ssl') || e.includes('certificate') ||
      e.includes('handshake')) {
    return {
      kind: 'tls_error',
      message: 'Erro de TLS/SSL ao conectar com o servidor SMTP.',
    }
  }

  // Conexão
  if (e.includes('econnrefused') || e.includes('etimedout') || e.includes('enotfound') ||
      e.includes('timeout') || e.includes('connect') || e.includes('host')) {
    return {
      kind: 'connection',
      message: 'Não conseguimos conectar ao servidor SMTP. Confirme host e porta.',
    }
  }

  // Sintaxe / formato do email
  if (/\b550\b/.test(e) || /\b553\b/.test(e) || e.includes('invalid address') ||
      e.includes('malformed') || e.includes('invalid recipient')) {
    return {
      kind: 'recipient_invalid',
      message: 'Endereço de e-mail inválido.',
    }
  }

  return {
    kind: 'unknown',
    message: 'Erro inesperado no envio de e-mail.',
  }
}

// ─── Labels pt-BR pra UI ─────────────────────────────────────────────────

export const ERROR_KIND_LABEL: Record<string, string> = {
  // WhatsApp
  invalid_number:         'Número sem WhatsApp',
  invalid_format:         'Telefone com formato inválido',
  instance_disconnected:  'WhatsApp desconectado',
  instance_unauthorized:  'Credencial do WhatsApp inválida',
  outside_24h_window:     'Fora da janela de 24h (precisa de template)',
  template_invalid:       'Template rejeitado ou inválido',
  billing_not_configured: 'Pagamento não configurado na Meta',
  unsupported_by_provider: 'Recurso não suportado pelo provedor',
  meta_quality_red:       'Instância com qualidade Baixa na Meta',
  meta_org_blocked:       'Canal oficial bloqueado administrativamente',
  meta_plan_ineligible:   'Plano não inclui o canal oficial da Meta',
  bsuid_unsupported:      'Contato sem telefone visível: este tipo de mensagem não pode ser enviado a ele',
  self_send_blocked:      'Destinatário é o próprio número da instância',
  // Email
  recipient_invalid:      'E-mail inválido',
  recipient_inexistent:   'E-mail inexistente',
  recipient_blocked:      'E-mail bloqueado / spam',
  auth_failure:           'Login SMTP rejeitado',
  quota_exceeded:         'Caixa cheia',
  connection:             'Falha de conexão SMTP',
  tls_error:              'Erro TLS/SSL',
  relay_denied:           'Relay não permitido',
  // Compartilhados
  rate_limited:           'Limite de envios',
  server_error:           'Erro do servidor',
  network:                'Falha de rede',
  send_timeout:           'Tempo esgotado — entrega incerta',
  interactive_degraded:   'Enviado como texto (interativa indisponível)',
  group_unavailable:      'Removido do grupo / grupo não existe mais',
  missing_phone:          'Lead sem telefone',
  missing_email:          'Lead sem e-mail',
  unknown:                'Erro desconhecido',
}
