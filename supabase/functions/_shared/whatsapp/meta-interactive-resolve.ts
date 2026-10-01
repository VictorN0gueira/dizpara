// supabase/functions/_shared/whatsapp/meta-interactive-resolve.ts
//
// Decide SE uma InteractiveMessage deve ser enviada numa mensagem LIVRE da
// Meta (fora de template) e valida contra os limites da Meta -- extrai a
// lógica que os 3 call sites reais de dispatchMetaMessage precisam repetir
// (send-whatsapp/index.ts x2, flow-processor/index.ts x1). Antes desta task
// NENHUM deles populava o campo `interactive` de dispatchMetaMessage, mesmo
// a camada de baixo (sendFree, meta-dispatch.ts) já sabendo montar o
// payload via buildMetaInteractiveMessage -- o gap era só de "fiação" nos
// call sites, nunca de capacidade.
//
// NUNCA em modo 'template': template usa botões/header de TEMPLATE (payload
// completamente diferente -- buildMetaInteractiveMessage não entende esse
// formato, e uma interativa vazando pro envio de template corromperia a
// mensagem). 'free'/'combined' são os únicos modos onde uma interativa
// LIVRE faz sentido -- quando 'combined' cai pro template por corrida de
// janela de 24h (ver dispatchMetaMessage em meta-dispatch.ts), a interativa
// já nem é usada nesse segundo envio (sendTemplate ignora p.interactive),
// então resolver aqui ANTES do dispatch já cobre os dois casos.

import type { InteractiveMessage } from '../interactive-types.ts'
import type { ValidationIssue } from '../interactive-validate.ts'
import type { MessageMode } from './message-mode.ts'
import { validateInteractiveForMeta } from './meta-interactive-validate.ts'

export interface ResolvedMetaInteractive {
  /** Mensagem a repassar pra dispatchMetaMessage -- null quando o modo é
   * 'template' ou quando a campanha/step/nó não tem interativa configurada. */
  interactive: InteractiveMessage | null
  /** Problemas de validação contra os limites da Meta. Vazio = ok pra
   * enviar. Não-vazio (com `interactive` não-null ao mesmo tempo) significa
   * "não despachar -- tratar como falha de configuração", mesmo padrão já
   * usado pra template_bindings inválido (ver templateBindingIssuesMsg em
   * send-whatsapp/index.ts). */
  issues: ValidationIssue[]
}

export function resolveMetaInteractive(
  mode: MessageMode,
  interactive: InteractiveMessage | null,
): ResolvedMetaInteractive {
  if (mode === 'template' || !interactive) {
    return { interactive: null, issues: [] }
  }
  return { interactive, issues: validateInteractiveForMeta(interactive) }
}
