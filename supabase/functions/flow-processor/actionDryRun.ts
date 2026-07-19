const REAL_EFFECT_RESOURCES = new Set(['lead', 'tag', 'group', 'campaign', 'whatsapp', 'email'])

// resource === 'http' sempre executa de verdade (única forma de validar a integração);
// os demais recursos com efeito externo real são pulados quando isRealExecution é false.
export function shouldSkipRealEffect(resource: string, isRealExecution: boolean): boolean {
  if (isRealExecution) return false
  return REAL_EFFECT_RESOURCES.has(resource)
}
