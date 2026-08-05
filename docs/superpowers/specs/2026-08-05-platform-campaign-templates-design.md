# Templates + Envio de Campanha pelo Superadmin (Frente 3 de 3) — Design

**Contexto:** terceira e última frente do trio de e-mail/newsletter (ver [[project_landing_lead_capture_fase1]] e [[project_email_marketing_pref_fase2]] pra Frentes 1/2, já entregues). Esta é a que efetivamente CONSOME as duas preferências construídas antes (`landing_leads.subscribed_newsletter`/`unsubscribed` e `profiles.email_marketing_opt_in`) pra permitir que o superadmin componha e dispare campanhas de novidades/promoções/atualizações da própria DizPara.

## Áudiencia

Uma função só (`platform_campaign_audience()`), reaproveitada em qualquer lugar que precise da lista de destinatários. Regra: `landing_leads` com `subscribed_newsletter=true AND unsubscribed=false`, UNION com `profiles` com `email_marketing_opt_in=true` (e-mail resolvido via `auth.users`, já que `profiles` não guarda e-mail diretamente), deduplicado por e-mail (se a mesma pessoa aparecer nos dois, conta uma vez só, preferindo a origem `profile` pra fins de link de descadastro). O corpo SQL exato vai na migration da Task 1 do plano.

## Templates

Nova tabela `platform_campaign_templates`:

```sql
CREATE TABLE public.platform_campaign_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category    text NOT NULL CHECK (category IN ('promocao', 'novidade', 'atualizacao', 'outro')),
  subject     text NOT NULL,
  html_body   text NOT NULL,
  created_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
```

Superadmin cria/edita/apaga (CRUD simples) — uma biblioteca reutilizável, sem precisar recompor do zero a cada envio.

## Envio

Nova Edge Function `send-platform-campaign` (só superadmin, `is_platform_admin()`):
- `POST { template_id }` — monta a audiência (função acima), envia em lotes pequenos, mesmo espírito de circuit-breaker/rate-limit já usado em `send-email` (dos clientes), mas sem a complexidade de SMTP por-org — usa a mesma credencial Hostinger já usada por `subscribe-blog`/`capture-landing-lead`.
- Acrescenta rodapé de descadastro de 1 clique em cada e-mail: se a origem é `landing_lead`, reusa o endpoint já existente (`capture-landing-lead?unsubscribe=<email>`); se é `profile`, novo endpoint equivalente (mesma function ou uma nova, mesmo padrão sem token) que seta `email_marketing_opt_in=false`.
- `GET ?count=true` (ou endpoint irmão) retorna só a contagem da audiência, sem enviar nada — usado pela UI pra mostrar "isso vai pra N pessoas" antes de confirmar.
- Registra o resultado em nova tabela `platform_campaign_sends` (id, template_id, sent_by, sent_at, recipient_count, success_count, failure_count).

**Fora de escopo:** agendamento (só envio manual/imediato), segmentação além de "todo mundo opt-in", estatísticas de abertura/clique, fila/cron de processamento em segundo plano (volume atual é pequeno — evolui pra isso só se a base crescer a ponto de justificar).

## UI

Nova página `AdminCampaigns.tsx`, ao lado de `AdminDashboard`/`AdminOrgs`/`AdminUsers`/`AdminSystem` já existentes (mesmo menu do superadmin). Lista de templates com criar/editar/apagar; em cada template, botão "Ver quantos vão receber" (chama o endpoint de contagem) e "Enviar agora" (confirmação mostrando o número real, depois dispara e mostra o resultado: sucesso/falha por destinatário).

## Retenção de `landing_leads` (achado do usuário durante o brainstorming)

A tabela cresce indefinidamente enquanto visitantes deixam e-mail — sem limpeza, acumula leads que nunca vão converter, inchando a tabela que a própria função de audiência acima consulta a cada envio.

Dois gatilhos de limpeza, não só idade — o usuário pediu explicitamente que o sistema identifique quando o e-mail da Landing é o MESMO usado depois pra criar conta de verdade:

1. **Convertido (prioridade):** se o e-mail de uma linha de `landing_leads` já existe em `auth.users`, ela é redundante — a preferência da pessoa já vive em `profiles.email_marketing_opt_in` dali pra frente. Apagada imediatamente na limpeza diária (sem esperar os 12 meses), o que já reduz a maior parte do acúmulo sozinho.
2. **Nunca convertido:** mantido por até 12 meses (decisão do usuário), depois apagado — dá tempo de a pessoa eventualmente converter ou responder a uma campanha, sem virar acúmulo permanente.

Nova função + cron independente (mesmo padrão de `check_wa_reconcile_cron_health`/`dizpara-wa-connection-reconcile`, adicionados nesta mesma sessão — cron simples e isolado, não emenda na já complexa `cleanup_old_data()` por-org, que tem uma estrutura totalmente diferente pensada pra loop de organizações):

```sql
CREATE OR REPLACE FUNCTION public.cleanup_old_landing_leads()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_converted INTEGER := 0;
  v_expired   INTEGER := 0;
BEGIN
  -- Convertido: mesmo e-mail já tem conta de verdade (auth.users) — redundante,
  -- a preferência já vive em profiles.email_marketing_opt_in.
  DELETE FROM public.landing_leads ll
  WHERE EXISTS (
    SELECT 1 FROM auth.users u WHERE u.email = ll.email
  );
  GET DIAGNOSTICS v_converted = ROW_COUNT;

  -- Nunca convertido: expira depois de 12 meses.
  DELETE FROM public.landing_leads
  WHERE captured_at < now() - interval '12 months';
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  RETURN jsonb_build_object('converted_removed', v_converted, 'expired_removed', v_expired, 'ran_at', now());
END;
$$;
```

Cron roda 1x/dia (mesmo horário-base já usado por outras rotinas de limpeza deste projeto).

## Testes

- Função pura de dedup/merge da audiência (se extraída como lógica isolada) — testável sem banco.
- Verificação ao vivo: criar um template de teste, ver contagem da audiência bater com o esperado, enviar de verdade pra um e-mail próprio, confirmar chegada + descadastro funcionando nos dois casos (landing_lead e profile), confirmar `platform_campaign_sends` registrado, rodar a limpeza de retenção manualmente e confirmar os dois gatilhos: um e-mail de `landing_leads` que também existe em `auth.users` some na hora (convertido), e um e-mail só em `landing_leads` com mais de 12 meses some, mas um recente não.
