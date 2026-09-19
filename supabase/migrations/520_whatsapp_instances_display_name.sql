-- Nome de exibicao puramente visual pra instancia WhatsApp, independente do
-- instance_name tecnico (que segue o padrao da Evolution ou da Meta, ex.:
-- "meta-1333247149872650"). Pedido do usuario (2026-09-19): nomes tecnicos
-- longos/feios na tela de Conexoes e no seletor de campanha; a solucao e um
-- apelido opcional que nunca e usado em nenhuma chamada de API (Evolution ou
-- Meta continuam recebendo sempre o instance_name real).
--
-- Nullable: quando NULL, a UI cai de volta pro instance_name (ver
-- getWaInstanceDisplayName no frontend). Sem UNIQUE/CHECK -- e so um rotulo,
-- duplicar entre instancias da mesma org nao quebra nada tecnicamente, so
-- confunde visualmente (o usuario decide o proprio nome).
ALTER TABLE whatsapp_instances
  ADD COLUMN display_name text;

COMMENT ON COLUMN whatsapp_instances.display_name IS
  'Apelido puramente visual (Conexoes + seletor de campanha). Nunca usado em chamada de API -- instance_name continua sendo o nome tecnico real.';
