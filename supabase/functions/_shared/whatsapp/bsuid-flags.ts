// Interruptores de segurança do suporte a BSUID (Task 3 do plano
// docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md; regra de ouro na
// §2b do spec).
//
// Todo código NOVO de runtime do BSUID (busca de lead por identidade, vínculo
// de pares, ramo de envio por BSUID, tratamento de mensagem `system`) precisa
// consultar um destes interruptores antes de fazer qualquer coisa. Desligado
// -- que é o PADRÃO -- o comportamento em produção é idêntico ao de antes do
// BSUID, inclusive em custo (zero consultas novas).
//
// Regras:
//  - Só o valor exato 'on' liga. Ausente, vazio, 'off', 'true', 'ON'... =
//    desligado. Um valor ambíguo nunca liga nada por acidente.
//  - BSUID_SUPPORT desligado desliga TUDO, inclusive a captura por status:
//    BSUID_CAPTURE_STATUSES sozinho não faz nada.
//  - Falha ao ler o ambiente conta como desligado (fail-closed para o
//    comportamento de hoje).
//  - Lê o ambiente a CADA chamada, não no escopo do módulo: o valor do
//    container só muda recriando-o (`docker compose up -d --no-deps
//    functions`; `restart` NÃO relê variável de ambiente), e ler na hora
//    mantém os testes simples.

function envIsOn(name: string): boolean {
  try {
    return Deno.env.get(name) === 'on'
  } catch {
    return false
  }
}

/** Liga o suporte a BSUID (busca por identidade, vínculo, envio, mensagem `system`). */
export function bsuidSupportEnabled(): boolean {
  return envIsOn('BSUID_SUPPORT')
}

/**
 * Liga a captura de pares BSUID↔telefone pelos webhooks de status (o caminho
 * de maior volume). Só vale com BSUID_SUPPORT também ligado.
 */
export function bsuidCaptureStatusesEnabled(): boolean {
  return bsuidSupportEnabled() && envIsOn('BSUID_CAPTURE_STATUSES')
}
