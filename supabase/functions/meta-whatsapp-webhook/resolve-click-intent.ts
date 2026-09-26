// Bloco 7 (Fase 3): resolução da intenção declarada (Camada 5) num clique --
// extraído pra fora de index.ts pelo MESMO motivo de account-update.ts/
// template-status-update.ts/handle-echo.ts/handle-contact-sync.ts/
// handle-history-sync.ts (ver comentário de cada um): index.ts chama
// `Deno.serve(...)` no escopo do módulo, e importar index.ts diretamente num
// teste exigiria `--allow-net` (permissão que o comando de teste padrão
// deste projeto não concede). Esta é a única parte de `handleMessages`
// (Bloco 7, Task 5) que é PURA o suficiente pra valer a pena extrair --
// o resto da cascata de resolução de origem depende de queries reais ao
// Supabase, não testável em isolamento sem um refactor bem maior de
// handleMessages (fora do escopo deste bloco).
import { resolveButtonIntent } from '../_shared/interactive-intent.ts'
import type { MetaInteractiveReply, DizparaPayload } from './extract-meta.ts'

// Bloco 7 (Fase 3): valida o `intent` decodificado de um payload `dzp1.`
// contra o enum conhecido -- ButtonBinding.intent
// (_shared/whatsapp/template-bindings.ts:24) é tipado como `string` solto,
// não uma union, então o payload cru (ecoado de volta pelo cliente da Meta
// no clique) não é uma fonte confiável de tipo sem essa validação explícita
// -- mesmo espírito de resolveButtonIntent (_shared/interactive-intent.ts),
// que valida o jsonb de interativa livre do mesmo jeito.
export const KNOWN_DECLARED_INTENTS = ['interessado', 'sem_interesse', 'talvez', 'falar_humano', 'parar'] as const
export type DeclaredIntent = typeof KNOWN_DECLARED_INTENTS[number]

export function asDeclaredIntent(v: string | null): DeclaredIntent | null {
  return v && (KNOWN_DECLARED_INTENTS as readonly string[]).includes(v) ? (v as DeclaredIntent) : null
}

/**
 * Camada 5 -- intenção declarada no clique. Pra clique em TEMPLATE
 * (dizparaPayload não-null), a intenção já vem DECODIFICADA no próprio
 * payload `dzp1.<idx>.<intent>` -- nunca usa resolveButtonIntent sobre
 * originInteractiveJson, que é pensado pro jsonb de INTERATIVA LIVRE, não de
 * template. Só cai em resolveButtonIntent quando dizparaPayload é null
 * (clique não veio de um botão de template gerado pelo DizPara).
 */
export function resolveClickDeclaredIntent(
  interactiveReply: MetaInteractiveReply | null,
  dizparaPayload: DizparaPayload | null,
  originInteractiveJson: unknown,
): DeclaredIntent | null {
  if (interactiveReply?.kind !== 'reply') return null
  return asDeclaredIntent(dizparaPayload?.intent ?? null) ?? resolveButtonIntent(originInteractiveJson, interactiveReply.id)
}
