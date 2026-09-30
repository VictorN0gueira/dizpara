# Plano Business como "sob medida" — Design

## Contexto

O plano Business, hoje, é apresentado com números fixos (15.000 leads/mês, 25.000 de base, 5 conexões WhatsApp, 25 Fluxos PLUS, etc.), lado a lado com Básico/Starter/Pro na tabela de comparação pública e no checkout self-service. Na prática, cada cliente Business negocia um pacote diferente por fora — a tabela nunca refletiu isso de verdade, e o checkout automático não faz sentido pra um plano que é, por natureza, personalizado.

Pedido do usuário (verbatim): *"vamos colocar o business como plano a parte, personalizavel e sob-medidada, nao liste quantidade neles e nem nada... vamos ajustar isso na landing page, tela de planos, emails, avisos de downgrade, upgrades e onde mais precisar"* + *"isso tambem vai impactar no superadmin, que ao configurar uma conta business, ele precisa configurar tudo que ela vai ter acesso e quantos vai ter, tudo calculado"*.

## Decisões confirmadas com o usuário (2026-09-30)

1. **Fluxo de compra**: Business vira "Fale conosco" — sem checkout Stripe self-service. O superadmin continua colocando uma org em Business manualmente (fluxo já existente, `update_org_plan`), sem passar pelo Stripe Checkout.
2. **Preço exibido**: some da tela. Business não mostra nenhum valor em R$ — nem na Landing, nem em Billing.
3. **Limites reais**: viram **configuráveis por organização**, não mais fixos no `CASE` de `plan_resource_limit()`. O superadmin define, org a org, quanto cada recurso vai ter.
4. **Downgrade**: se uma org Business trocar de plano, os limites personalizados são apagados automaticamente (mesmo padrão já usado por `leads_storage_cap` hoje) — evita configuração órfã vazando pro comportamento de outro plano.

## Abordagem escolhida (vs. alternativa descartada)

O projeto já tem esse exato padrão pra 3 outros eixos (`organizations.leads_limit`, `leads_storage_cap`, `whatsapp_campaign_limit`): coluna nullable, valor calculado do plano por padrão, sobrescrevível por org via ação dedicada em `admin-actions`. **Esta spec replica esse padrão** pros 8 recursos hoje cobertos por `plan_resource_limit()`.

Alternativa descartada: um único JSONB (`organizations.custom_resource_limits`) guardando só os overrides definidos. Mais compacto (1 coluna em vez de 8), mas quebra a consistência com o padrão já estabelecido no projeto (colunas simples, leitura direta em SQL sem parse de JSON dentro de trigger) e dificulta a leitura/auditoria via `\d organizations`. Descartado em favor de manter um padrão único no código.

## Escopo

**Achado importante ao investigar o código (revisão desta spec após leitura completa)**: boa parte do "Business vira Fale conosco / sob consulta" **já está implementada** em `Billing.tsx` e `Landing.tsx` — não foi pedido do zero, é um ajuste do que falta. Confirmado ao vivo:
- `Billing.tsx`: `plans[].find(business)` já tem `price: 'Sob consulta'`, `priceId: ''` (checkout bloqueado por `redirectToCheckout` quando vazio), `cta: 'Falar com vendas'`, e já é excluído do grid principal (`plans.filter(p => p.key !== 'business')`) e mostrado num banner à parte com link `wa.me` pro número `5581984451243` (mesmo número que o usuário confirmou).
- `Landing.tsx`: mesmo padrão — Business não está no array `plans` (só Básico/Starter/Pro), aparece num banner separado "Business / Enterprise" com o mesmo link de WhatsApp.
- `create-checkout-session`/`SUBSCRIPTION_PRICES` (`_shared/stripe-prices.ts`): só existe 1 Price ID de Business, marcado "antigo" (retrocompat de assinante legado) — não há price atual ofertável, checkout self-service pra Business novo já não existe na prática.
- `transactional-templates.ts`: `PLAN_PRICES.business = 'sob consulta'` e `PLAN_LEADS.business = 'customizado'` já não citam número.

**O que REALMENTE falta** (o "não liste quantidade neles e nem nada" ainda não está 100%):
- `Billing.tsx`, bullets do card Business (`features[]`, ~linha 233-252): 4 itens ainda citam número fixo — "15.000 leads/mês (ajustável)", "Base de até 25.000 leads guardados", "250 campanhas de WhatsApp/mês", "25 Fluxos PLUS".
- `Landing.tsx`, banner Business (~linha 1314): "+10.000 leads · múltiplas instâncias WhatsApp (até 100 templates)" ainda cita 2 números.
- `PLAN_FEATURE_MATRIX` (`planFeatures.ts`): 9 linhas numéricas ainda mostram o valor fixo de Business na tabela de comparação detalhada (usada tanto em Landing quanto Billing).
- `transactional-templates.ts`: `PLAN_FLOW_LIMITS`, `PLAN_WHATSAPP_LIMITS`, `PLAN_WHATSAPP_CAMPAIGNS`, `PLAN_STORAGE_CAP`, `PLAN_TEMPLATE_LIMITS` ainda têm um número fixo pra `business` (usados em `purchaseTemplate`/`renewalTemplate`/`planChangeTemplate`) — passam a citar texto genérico quando o plano é business, mesmo padrão já usado por `PLAN_PRICES`/`PLAN_LEADS`.
- Código morto encontrado em `Landing.tsx`: o branch `isBusiness` dentro do `.map()` dos 3 cards (`plans.map`) nunca executa (Business não está nesse array) — candidato a limpeza, baixa prioridade.

**Dentro do escopo:**
- 8 colunas novas em `organizations` (uma por recurso de `plan_resource_limit()`), nullable, `NULL` = usa o padrão do plano.
- Função nova `get_org_resource_limit(org_id, resource)` — usada só pelas Edge Functions via RPC (`manage-whatsapp-templates`); os 9 triggers de enforcement fazem o `COALESCE` inline a partir do mesmo `SELECT ... FOR UPDATE` que já travam (sem query extra).
- Correção de bug pré-existente encontrado no levantamento: `enforce_campaign_schedules_limit` lê o plano de `subscriptions`, não de `organizations` (inconsistente com os outros 8 triggers) — corrigido na mesma migration, já que o trigger precisa ser reescrito de qualquer forma.
- Limpeza automática dos overrides em `_sync_leads_storage_cap()` (o trigger que já reseta `leads_storage_cap`/`whatsapp_campaign_limit` na troca de plano — confirmado ao vivo via `pg_get_functiondef`).
- Seção nova "Limites personalizados" em `AdminOrgDetail.tsx` (componente novo `OrgResourceLimitsCard.tsx`), visível só quando `org.plan === 'business'`.
- Ação nova `update_org_resource_limits` em `admin-actions/index.ts`, mesmo esqueleto de `updateOrgStorageCap`.
- `manage-whatsapp-templates/index.ts`: `getOrgTemplateLimit()` passa a chamar `get_org_resource_limit` via RPC — e corrige de carona o comentário desatualizado que diz "não existe trigger de banco" (existe, `enforce_whatsapp_templates_limit`, migration 524, confirmado vivo).
- `OrgContext.tsx` + `DbOrganization` (`database.ts`): os 8 limites derivados passam a ser `org?.<coluna> ?? CONSTANTE[plan]`.
- `PLAN_FEATURE_MATRIX`: as 9 linhas numéricas trocam Business por `'Sob consulta'` (mesma string já usada em `Billing.tsx`, pra manter um termo único).
- Limpeza dos 6 números fixos remanescentes (4 em Billing.tsx, 2 em Landing.tsx) + `transactional-templates.ts`.

**Fora do escopo:**
- Qualquer mudança no eixo de leads (`leads_limit`/`leads_storage_cap`) — já são configuráveis por org, nenhuma mudança necessária ali.
- Interface pro CLIENTE ver/editar seus próprios limites customizados (isso é decisão comercial, só o superadmin mexe).
- Automatizar o "Fale conosco" além do link `wa.me` já existente (CRM, formulário estruturado) — já está no padrão certo, não precisa de mudança.
- Migrar/tocar a assinatura Stripe legada de Business já existente (`price_1TY6XHDEIM6JilOtpAQy6e0S`) — fica como está, retrocompat.
- Reescrever a lógica de upgrade/downgrade pra Business em `Billing.tsx` (linha ~1095-1105, "Pro → Business: não tem checkout público") — já funciona como deveria.

## Arquitetura

### Banco de dados

8 colunas novas em `organizations`, nullable, sem default (NULL = não customizado):
- `email_configs_limit`
- `whatsapp_instances_limit`
- `flow_automations_limit`
- `triggers_limit`
- `radar_monitors_limit`
- `campaign_schedules_limit`
- `whatsapp_templates_limit`
- `official_automations_limit`

Nova função:
```sql
CREATE OR REPLACE FUNCTION public.get_org_resource_limit(p_org_id uuid, p_resource text)
  RETURNS integer
  LANGUAGE plpgsql
  STABLE
AS $function$
DECLARE
  v_plan text;
  v_override integer;
BEGIN
  SELECT plan, CASE p_resource
    WHEN 'email_configs' THEN email_configs_limit
    WHEN 'whatsapp_instances' THEN whatsapp_instances_limit
    WHEN 'flow_automations' THEN flow_automations_limit
    WHEN 'triggers' THEN triggers_limit
    WHEN 'radar_monitors' THEN radar_monitors_limit
    WHEN 'campaign_schedules' THEN campaign_schedules_limit
    WHEN 'whatsapp_templates' THEN whatsapp_templates_limit
    WHEN 'official_automations' THEN official_automations_limit
    ELSE NULL
  END
  INTO v_plan, v_override
  FROM organizations WHERE id = p_org_id;

  RETURN COALESCE(v_override, plan_resource_limit(v_plan, p_resource));
END;
$function$;
```
(Não pode ser `IMMUTABLE` como `plan_resource_limit()` — lê a tabela `organizations`, então é `STABLE`.)

Os ~9 triggers de enforcement (listados no levantamento: `enforce_email_config_limit`, `enforce_whatsapp_instance_limit`, `enforce_radar_monitor_limit`, `enforce_triggers_limit`, `enforce_campaign_schedules_limit`, `enforce_flow_automations_limit`, `enforce_whatsapp_templates_limit`, `enforce_official_automations_limit`, `enforce_official_flow_automations_limit`) trocam a chamada `plan_resource_limit(v_plan, 'recurso')` por `get_org_resource_limit(NEW.org_id, 'recurso')` — como todos já fazem `SELECT ... FOR UPDATE FROM organizations WHERE id = NEW.org_id` pra travar a linha (lição do CLAUDE.md sobre corrida em contagem), a leitura das colunas de override pode entrar nesse MESMO select, sem query extra.

`enforce_campaign_schedules_limit` corrige de carona a leitura de plano: hoje lê de `subscriptions.plan`, passa a ler de `organizations.plan` (mesma fonte que os outros 8), já que o trigger precisa ser recolado de qualquer forma pra usar `get_org_resource_limit`.

Trigger de sincronização de troca de plano (o mesmo que já reseta `leads_storage_cap` — a localizar exatamente na fase de plano) ganha um `UPDATE organizations SET email_configs_limit = NULL, whatsapp_instances_limit = NULL, ... WHERE id = NEW.id` quando o plano muda (pra QUALQUER plano novo, não só saindo de business — mais simples e sempre correto: override só faz sentido enquanto a org está no plano em que foi definido).

### Backend (Edge Functions)

- **`admin-actions/index.ts`**: ação `update_org_resource_limits` — recebe `{ org_id, overrides: { [recurso]: number | null } }`, valida que `org.plan === 'business'` antes de aplicar (não faz sentido customizar limite de org em outro plano), atualiza as colunas correspondentes, grava audit log com before/after.
- **`manage-whatsapp-templates/index.ts`**: `getOrgTemplateLimit()` vira uma chamada a `supabase.rpc('get_org_resource_limit', { p_org_id, p_resource: 'whatsapp_templates' })` em vez de `TEMPLATE_LIMITS[plan]`.
- **`_shared/plan-limits.ts`**: as funções `disableExcess*` (rodadas em downgrade) continuam lendo o limite do PLANO NOVO normalmente — como os overrides já foram zerados pelo trigger de troca de plano (ver acima) antes dessas funções rodarem, elas não precisam de nenhuma mudança.

### Frontend (superadmin)

`AdminOrgDetail.tsx` ganha uma seção nova "Limites personalizados", inserida perto do card "Plano e limites" já existente, **visível só quando `org.plan === 'business'`**. Um campo por recurso (8 campos), cada um mostrando o valor customizado atual (ou vazio/placeholder "padrão do plano" quando NULL), com um botão de aplicar por campo ou um "Salvar" único pro bloco inteiro (decisão de UX na fase de plano — provavelmente um único "Salvar" pra não gerar 8 chamadas separadas). Mutation chama `update_org_resource_limits`.

### Frontend (cliente)

- **`OrgContext.tsx`**: a query que já carrega a org passa a selecionar as 8 colunas novas. Os limites expostos pelo contexto (`WHATSAPP_LIMITS[plan]`, etc.) continuam existindo como fallback, mas o valor EFETIVO usado pela UI (contadores, botões desabilitados) vira `org.whatsapp_instances_limit ?? WHATSAPP_LIMITS[org.plan]` — mesma lógica de `COALESCE` do backend, espelhada em JS.
- **`planFeatures.ts` (`PLAN_FEATURE_MATRIX`)**: as 9 linhas numéricas trocam o valor da coluna `business` de um número fixo pra `'Sob consulta'` (mesma string já usada em `Billing.tsx`). Linhas booleanas não mudam.
- **`Billing.tsx`**: 4 bullets do card Business trocam de número fixo pra texto sem quantidade. Preço/CTA/exclusão do checkout já estão corretos, não mexer.
- **`Landing.tsx`**: banner Business troca os 2 números remanescentes por texto sem quantidade. Cleanup opcional: remover o branch `isBusiness` morto dentro do `.map()` dos 3 cards (nunca executa, Business não está nesse array).
- **`create-checkout-session`/`stripe-webhook`**: nenhuma mudança necessária — confirmado que não há Price ID atual de Business no allowlist self-service (só 1 legado, retrocompat).

### E-mails

`transactional-templates.ts` — os 5 mapas que ainda citam número fixo pra `business` (`PLAN_FLOW_LIMITS`, `PLAN_WHATSAPP_LIMITS`, `PLAN_WHATSAPP_CAMPAIGNS`, `PLAN_STORAGE_CAP`, `PLAN_TEMPLATE_LIMITS`) passam a ter um valor de texto genérico, mesmo padrão já usado por `PLAN_PRICES.business` e `PLAN_LEADS.business`.

## Segurança / validação

- `update_org_resource_limits` só aplica se `org.plan === 'business'` no momento da chamada — evita definir override "adormecido" numa org que não está nesse plano (ficaria sem efeito até uma troca futura, gerando confusão).
- Mesma auditoria já usada em toda ação de `admin-actions` (before/after, actor).
- Nenhuma mudança de RLS necessária — as colunas novas seguem a mesma policy de leitura/escrita que o resto de `organizations` (leitura pelo dono da org via contexto normal, escrita só via `admin-actions`/service_role).

## Testes e verificação

- `planLimits.test.ts` (frontend) e `plan-limits.test.ts` (backend) — paridade entre as constantes e `plan_resource_limit()` continua igual pros planos não-business; adicionar teste novo confirmando que `get_org_resource_limit` prioriza o override quando presente.
- Dry-run obrigatório da migration (`BEGIN`/`ROLLBACK`), com verificação ao vivo de `pg_get_functiondef` antes de reescrever qualquer um dos 9 triggers (disciplina já documentada no CLAUDE.md pra essa família de função).
- Teste funcional ao vivo na org de teste: definir um override customizado num recurso, confirmar que o trigger de enforcement respeita o valor novo (não o do plano), depois trocar o plano da org e confirmar que o override some.
