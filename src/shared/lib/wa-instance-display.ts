// Apelido puramente visual pra instância WhatsApp (migration 520) -- nunca
// enviado pra Evolution/Meta, só usado pra exibição (Conexões + seletor de
// campanha). Cai de volta pro instance_name técnico quando não definido.
export function getWaInstanceDisplayName(inst: { display_name?: string | null; instance_name: string }): string {
  return inst.display_name?.trim() || inst.instance_name
}
