-- Refinamento pós-Frente-3 (editor estruturado de template) — troca html_body
-- livre por campos estruturados, pra um superadmin leigo poder editar sem
-- saber HTML e sem risco de quebrar a marca (gradiente/logo/cores fixos,
-- montados por renderCampaignEmailHtml em vez de HTML digitado à mão).
-- subject (assunto do e-mail) continua intacto e independente do novo title
-- (h2 dentro do corpo) — os dois podem ter textos diferentes.
ALTER TABLE public.platform_campaign_templates
  ADD COLUMN title       text,
  ADD COLUMN badge_text  text,
  ADD COLUMN body_text   text,
  ADD COLUMN cta_label   text,
  ADD COLUMN cta_url     text;

-- Backfill dos 5 templates reais já em produção (criados na verificação da
-- Frente 3, ver docs/superpowers/plans/2026-08-05-platform-campaign-templates-plan.md).
UPDATE public.platform_campaign_templates SET
  title = 'Modo escuro chegou! 🌙',
  body_text = $body$Agora você pode alternar entre tema claro e escuro direto no DizPara — fica no botão do topo da tela, ao lado do seu perfil. A escolha fica salva na sua conta, então não precisa configurar de novo a cada login.

Experimente e veja qual combina mais com o seu jeito de trabalhar.$body$,
  cta_label = 'Experimentar agora →',
  cta_url = 'https://dizpara.com/dashboard'
WHERE subject = 'Modo escuro chegou ao DizPara 🌙';

UPDATE public.platform_campaign_templates SET
  title = 'Suas campanhas agora ganham um resumo completo',
  body_text = $body$Toda campanha finalizada no DizPara agora conta com um **Resumo Pós-Campanha**: nota de saúde do envio, curva de respostas ao longo do tempo, as tags mais usadas, exportação em CSV e uma versão pronta pra imprimir.

Dá uma olhada na sua última campanha e veja o resumo na prática.$body$,
  cta_label = 'Ver minhas campanhas →',
  cta_url = 'https://dizpara.com/campaigns'
WHERE subject = 'Novo: Resumo Pós-Campanha com nota de saúde e exportação';

UPDATE public.platform_campaign_templates SET
  title = '20% de desconto pra fazer upgrade de plano',
  badge_text = 'OFERTA POR TEMPO LIMITADO',
  body_text = $body$Até **[DATA]**, use o cupom **[CODIGO]** pra ganhar 20% de desconto ao fazer upgrade do seu plano no DizPara — mais leads, mais campanhas, mais automações.

Oferta válida só pra quem já é cliente. Aproveite antes que acabe.$body$,
  cta_label = 'Ver planos →',
  cta_url = 'https://dizpara.com/billing'
WHERE subject = 'Oferta especial: 20% de desconto no upgrade do seu plano';

UPDATE public.platform_campaign_templates SET
  title = 'Suas campanhas de WhatsApp ficaram mais interativas',
  body_text = $body$Agora dá pra montar campanhas de WhatsApp com botões de resposta rápida, listas de opções e carrossel de imagens — direto do construtor de campanhas do DizPara, sem precisar de nenhuma ferramenta externa.

Ideal pra pesquisas rápidas, menus de atendimento e ofertas com várias opções.$body$,
  cta_label = 'Criar campanha →',
  cta_url = 'https://dizpara.com/campaigns'
WHERE subject = 'Novo no WhatsApp: botões, listas e carrossel nas suas campanhas';

UPDATE public.platform_campaign_templates SET
  title = '5 dicas pra aproveitar melhor o DizPara',
  body_text = $body$- **Radar:** deixe monitores rodando pra capturar leads novos automaticamente todo dia.
- **Smart Lists:** monte segmentos dinâmicos pra disparar campanhas certeiras.
- **Tags:** organize seus leads por interesse, cidade ou etapa de negociação.
- **Formulários:** capture leads direto do seu site sem digitar nada manualmente.
- **Automações:** configure fluxos que respondem e qualificam leads sozinhos.$body$,
  cta_label = 'Explorar o DizPara →',
  cta_url = 'https://dizpara.com/dashboard'
WHERE subject = '5 dicas para tirar mais proveito do DizPara';

-- Rede de segurança: qualquer linha que não bateu com nenhum dos 5 subjects
-- acima (ex.: template criado manualmente entre a Frente 3 e este deploy)
-- ganha um valor mínimo válido em vez de travar o NOT NULL abaixo.
UPDATE public.platform_campaign_templates
SET title = subject, body_text = 'Conteúdo pendente de revisão — editar antes de enviar.'
WHERE title IS NULL;

ALTER TABLE public.platform_campaign_templates
  ALTER COLUMN title SET NOT NULL,
  ALTER COLUMN body_text SET NOT NULL,
  ADD CONSTRAINT platform_campaign_templates_cta_pair
    CHECK ((cta_label IS NULL) = (cta_url IS NULL)),
  DROP COLUMN html_body;
