# Fase 2 do WhatsApp Oficial — Bloco 1: Limites por Plano — Plano de Implementação

> **Para quem for executar:** USE o skill `superpowers:subagent-driven-development` para implementar este plano tarefa por tarefa. Passos usam `- [ ]` para rastreamento.

**Goal:** Adicionar 3 limites por plano que não existem hoje (templates do WhatsApp oficial, sub-limite de conexões oficiais dentro do total de instâncias, e automações/flows que usam conexão oficial), liberar o canal oficial pro plano Starter (`inicial`), e subir o total de conexões WhatsApp do Starter de 1 para 2.

**Arquitetura:** Uma migration só (todas as mudanças tocam a mesma função `plan_resource_limit()`), 3 triggers `BEFORE INSERT`/`BEFORE INSERT OR UPDATE` seguindo o padrão exato de `enforce_whatsapp_instance_limit()` já em produção, e os espelhos manuais de sempre no frontend/backend Deno (não existe fonte única de limite neste projeto).

**Tech Stack:** PostgreSQL (self-hosted Supabase), Deno Edge Functions, React/TypeScript.

**Contexto que o implementador PRECISA saber antes de começar (não redescobrir):**

- `plan_resource_limit(p_plan text, p_resource text)` é a função canônica de limite, hoje com 6 recursos, definida pela última vez em `supabase/migrations/452_campaign_schedules_plan_limit.sql:9-66`. **Já foi reescrita perdendo recursos 2 vezes** (migrations 230 e 417 apagaram `radar_monitors` por engano ao colar um `CASE` incompleto). **Regra inegociável: sempre ler `pg_get_functiondef` ao vivo antes de reescrever, e colar o `CASE` inteiro, nunca reescrever de memória.** A definição viva foi confirmada nesta sessão (ver Task 1) e está colada abaixo — mas confirme de novo antes de aplicar, porque outra migration pode ter mexido nela entre o momento desta escrita e a execução.
- Os triggers de enforcement seguem um padrão rígido, também confirmado ao vivo: `SECURITY DEFINER SET search_path = public`, `SELECT plan FROM organizations WHERE id = NEW.org_id FOR UPDATE` (nunca `FOR SHARE` — não serializa, já causou incidente real, ver CLAUDE.md), `RAISE EXCEPTION` com `ERRCODE = 'check_violation'` e `HINT = 'plan_limit_exceeded:<recurso>'`.
- **`triggers.action_payload->>'instance_id'` e `triggers.actions[].action_payload->>'instance_id'`** (dois formatos coexistindo — legado de ação única + array moderno de múltiplas ações, ver `trigger-processor/index.ts:399,697,747-786`) e **`flow_automations.nodes[].data.payload.instance_id`** (`flow-editor/FlowConfigPanel.tsx:1328-1329`, `nodeValidation.ts:20`) são os caminhos REAIS onde a instância WhatsApp fica referenciada dentro do JSON — confirmados por leitura de código nesta sessão, não são suposição.
- **Armadilha nova, achada nesta sessão, não redescobrir:** o valor de `instance_id` dentro desses JSONs pode ser **string vazia** (`''`) enquanto a automação está em rascunho/mal configurada (`nodeValidation.ts:20` testa exatamente esse caso). Fazer `(payload->>'instance_id')::uuid` faz o Postgres lançar `invalid input syntax for type uuid` e quebra QUALQUER insert/update de automação com esse campo vazio — inclusive automações que não usam WhatsApp nenhum, se o JSON tiver a chave com string vazia por acidente de serialização. **Nunca fazer cast pra uuid dentro do trigger — comparar como texto** (`wi.id::text = elem->>'instance_id'`), que simplesmente não bate (sem erro) quando o valor é `''` ou inválido.
- Production hoje tem **zero** automações/flows configurados com instância `meta_official` (confirmado por query — só existem 2 instâncias reais no banco, uma Meta e uma Evolution, ambas na org "DizPara Admin"). Os triggers novos, portanto, não vão bloquear nada existente ao serem criados — mas TESTE MESMO ASSIM criando uma automação de teste antes de considerar pronto.
- Org de teste: **"DizPara Admin"** (`1ebf2337-4e4e-4180-839b-3da2a7218f77`) — nunca em org de cliente real (`Josiane`, `a3d37c1b-2b0a-43b0-b7fe-6f68048fce2a`).

---

### Task 1: Migration — estender `plan_resource_limit()` e subir limite de conexões do Starter

**Files:**
- Create: `supabase/migrations/524_official_whatsapp_plan_limits.sql`

- [x] **Step 1: Confirmar ao vivo a definição atual de `plan_resource_limit()` via SSH**

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname = 'plan_resource_limit';"
```

Confirmada nesta sessão (2026-09-21), 6 recursos, sem `basico` explícito em `email_configs`/`whatsapp_instances` (caem no `ELSE`):

```sql
CREATE OR REPLACE FUNCTION public.plan_resource_limit(p_plan text, p_resource text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT CASE
    WHEN p_resource = 'email_configs' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 10
        ELSE 1
      END
    WHEN p_resource = 'whatsapp_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 5
        ELSE 0
      END
    WHEN p_resource = 'flow_automations' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    WHEN p_resource = 'triggers' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    WHEN p_resource = 'radar_monitors' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 9999
        ELSE 1
      END
    WHEN p_resource = 'campaign_schedules' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    ELSE 0
  END;
$function$
```

Se o que vier do `pg_get_functiondef` ao vivo for DIFERENTE do texto acima, **pare e avise** — não prossiga com o texto desta plan, use o que veio do banco.

- [x] **Step 2: Escrever a migration completa**

```sql
-- 524_official_whatsapp_plan_limits.sql
--
-- Fase 2 do WhatsApp Oficial, Bloco 1: limites por plano que não existiam --
-- templates, sub-limite de conexões oficiais, e automações/flows usando
-- conexão oficial. Também libera o canal oficial pro plano Starter
-- (inicial) e sobe o total de conexões WhatsApp dele de 1 para 2 (pra não
-- forçar escolher entre Evolution OU Meta com uma única vaga).
--
-- Decisão de produto confirmada em 2026-09-21 (ver
-- ~/.claude/plans/eventual-toasting-diffie.md, Fase 2 / Bloco 1):
--   templates:            inicial=10, pro=30, business=100
--   conexões oficiais:    inicial=1,  pro=2,  business=3   (sub-limite de whatsapp_instances)
--   automações oficiais:  inicial=2,  pro=5,  business=15  (aplicado igual a triggers e flow_automations,
--                                                            cada um com seu próprio contador)
--
-- CASE colado INTEIRO da versão viva confirmada em 2026-09-21 (452:9-66) --
-- CLAUDE.md documenta 2 incidentes reais de recurso apagado por reescrever
-- sem colar o CASE inteiro (migrations 230, 417). A ÚNICA mudança nos 6
-- recursos existentes é whatsapp_instances/inicial: 1 -> 2.
CREATE OR REPLACE FUNCTION public.plan_resource_limit(p_plan text, p_resource text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT CASE
    WHEN p_resource = 'email_configs' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 10
        ELSE 1
      END
    WHEN p_resource = 'whatsapp_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2  -- era 1; sobe pra caber 1 Evolution + 1 Meta
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 5
        ELSE 0
      END
    WHEN p_resource = 'flow_automations' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    WHEN p_resource = 'triggers' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    WHEN p_resource = 'radar_monitors' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 9999
        ELSE 1
      END
    WHEN p_resource = 'campaign_schedules' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    -- Recursos novos (Fase 2, Bloco 1, 2026-09-21) --------------------------
    WHEN p_resource = 'whatsapp_templates' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 10
        WHEN 'pro'      THEN 30
        WHEN 'business' THEN 100
        ELSE 0
      END
    WHEN p_resource = 'whatsapp_official_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 2
        WHEN 'business' THEN 3
        ELSE 0
      END
    WHEN p_resource = 'official_automations' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 15
        ELSE 0
      END
    ELSE 0
  END;
$function$;

GRANT EXECUTE ON FUNCTION public.plan_resource_limit(text, text) TO authenticated, service_role;

-- ── Trigger 1: limite de templates do WhatsApp oficial ──────────────────────
-- Mesmo padrão de enforce_whatsapp_instance_limit (493:81-119): SECURITY
-- DEFINER, FOR UPDATE na linha da org (nunca FOR SHARE -- não serializa,
-- ver CLAUDE.md), HINT com o prefixo que o frontend/Edge Functions
-- reconhecem (plan_limit_exceeded:<recurso>).
CREATE OR REPLACE FUNCTION public.enforce_whatsapp_templates_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_plan  text;
  v_limit integer;
  v_count integer;
begin
  select plan into v_plan
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := public.plan_resource_limit(v_plan, 'whatsapp_templates');

  select count(*) into v_count
  from public.whatsapp_templates
  where org_id = NEW.org_id;

  if v_count >= v_limit then
    raise exception 'Limite de % template(s) de WhatsApp atingido para o plano %. Exclua um existente ou faca upgrade.',
      v_limit, v_plan
      using errcode = 'check_violation',
            hint = 'plan_limit_exceeded:whatsapp_templates';
  end if;

  return NEW;
end;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_whatsapp_templates_limit ON public.whatsapp_templates;
CREATE TRIGGER trg_enforce_whatsapp_templates_limit
  BEFORE INSERT ON public.whatsapp_templates
  FOR EACH ROW EXECUTE FUNCTION public.enforce_whatsapp_templates_limit();

-- ── Trigger 2: sub-limite de conexões oficiais dentro do total ─────────────
-- Só age quando a instância nova é meta_official -- o trigger existente
-- (trg_enforce_whatsapp_instance_limit) continua checando o TOTAL
-- independente de provider; este aqui é um segundo teto, mais apertado,
-- só pra instâncias oficiais.
CREATE OR REPLACE FUNCTION public.enforce_official_instance_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_plan  text;
  v_limit integer;
  v_count integer;
begin
  if NEW.provider <> 'meta_official' then
    return NEW;
  end if;

  select plan into v_plan
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := public.plan_resource_limit(v_plan, 'whatsapp_official_instances');

  select count(*) into v_count
  from public.whatsapp_instances
  where org_id = NEW.org_id
    and provider = 'meta_official';

  if v_count >= v_limit then
    raise exception 'Limite de % conexao(oes) do WhatsApp API Meta atingido para o plano %. Remova uma existente ou faca upgrade.',
      v_limit, v_plan
      using errcode = 'check_violation',
            hint = 'plan_limit_exceeded:whatsapp_official_instances';
  end if;

  return NEW;
end;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_official_instance_limit ON public.whatsapp_instances;
CREATE TRIGGER trg_enforce_official_instance_limit
  BEFORE INSERT ON public.whatsapp_instances
  FOR EACH ROW EXECUTE FUNCTION public.enforce_official_instance_limit();

-- ── Trigger 3a: automações clássicas (triggers) usando conexão oficial ─────
-- Formato real do JSON confirmado em trigger-processor/index.ts:399,697,747-786:
-- ação legada em NEW.action_type/NEW.action_payload, ações modernas (múltiplas)
-- em NEW.actions (array de {action_type, action_payload}). Os dois formatos
-- coexistem hoje -- checar os dois.
--
-- ARMADILHA: NUNCA fazer (payload->>'instance_id')::uuid -- esse campo pode
-- ser string vazia '' numa automação em rascunho (nodeValidation.ts:20 testa
-- exatamente isso), e o cast pra uuid lança "invalid input syntax for type
-- uuid", quebrando QUALQUER insert/update de automação com esse campo vazio,
-- inclusive as que não usam WhatsApp. Comparar como TEXTO
-- (wi.id::text = ...->>'instance_id') em vez de castar o lado do JSON.
CREATE OR REPLACE FUNCTION public.enforce_official_automations_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_plan      text;
  v_limit     integer;
  v_count     integer;
  v_uses_meta boolean;
begin
  select exists (
    select 1
    from public.whatsapp_instances wi
    where wi.org_id = NEW.org_id
      and wi.provider = 'meta_official'
      and (
        (NEW.action_type = 'send_whatsapp' and NEW.action_payload->>'instance_id' = wi.id::text)
        or exists (
          select 1
          from jsonb_array_elements(coalesce(NEW.actions, '[]'::jsonb)) elem
          where elem->>'action_type' = 'send_whatsapp'
            and elem->'action_payload'->>'instance_id' = wi.id::text
        )
      )
  ) into v_uses_meta;

  if not v_uses_meta then
    return NEW;
  end if;

  select plan into v_plan
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := public.plan_resource_limit(v_plan, 'official_automations');

  select count(*) into v_count
  from public.triggers t
  where t.org_id = NEW.org_id
    and t.id <> coalesce(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid)
    and exists (
      select 1
      from public.whatsapp_instances wi
      where wi.org_id = t.org_id
        and wi.provider = 'meta_official'
        and (
          (t.action_type = 'send_whatsapp' and t.action_payload->>'instance_id' = wi.id::text)
          or exists (
            select 1
            from jsonb_array_elements(coalesce(t.actions, '[]'::jsonb)) elem
            where elem->>'action_type' = 'send_whatsapp'
              and elem->'action_payload'->>'instance_id' = wi.id::text
          )
        )
    );

  if v_count >= v_limit then
    raise exception 'Limite de % automacao(oes) usando o WhatsApp API Meta atingido para o plano %. Desative uma existente ou faca upgrade.',
      v_limit, v_plan
      using errcode = 'check_violation',
            hint = 'plan_limit_exceeded:official_automations';
  end if;

  return NEW;
end;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_official_automations_limit ON public.triggers;
CREATE TRIGGER trg_enforce_official_automations_limit
  BEFORE INSERT OR UPDATE ON public.triggers
  FOR EACH ROW EXECUTE FUNCTION public.enforce_official_automations_limit();

-- ── Trigger 3b: Fluxos PLUS (flow_automations) usando conexão oficial ──────
-- Formato real confirmado em flow-editor/FlowConfigPanel.tsx:1328-1329 e
-- nodeValidation.ts:20: cada elemento de `nodes` guarda a instância em
-- data.payload.instance_id. Mesma armadilha do cast pra uuid evitada aqui.
CREATE OR REPLACE FUNCTION public.enforce_official_flow_automations_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_plan      text;
  v_limit     integer;
  v_count     integer;
  v_uses_meta boolean;
begin
  select exists (
    select 1
    from jsonb_array_elements(coalesce(NEW.nodes, '[]'::jsonb)) elem
    join public.whatsapp_instances wi
      on wi.org_id = NEW.org_id
     and wi.provider = 'meta_official'
     and wi.id::text = elem->'data'->'payload'->>'instance_id'
  ) into v_uses_meta;

  if not v_uses_meta then
    return NEW;
  end if;

  select plan into v_plan
  from public.organizations
  where id = NEW.org_id
  for update;

  if v_plan is null then
    raise exception 'Organizacao nao encontrada (org_id=%)', NEW.org_id
      using errcode = 'foreign_key_violation';
  end if;

  v_limit := public.plan_resource_limit(v_plan, 'official_automations');

  select count(*) into v_count
  from public.flow_automations f
  where f.org_id = NEW.org_id
    and f.id <> coalesce(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid)
    and exists (
      select 1
      from jsonb_array_elements(coalesce(f.nodes, '[]'::jsonb)) elem
      join public.whatsapp_instances wi
        on wi.org_id = f.org_id
       and wi.provider = 'meta_official'
       and wi.id::text = elem->'data'->'payload'->>'instance_id'
    );

  if v_count >= v_limit then
    raise exception 'Limite de % fluxo(s) PLUS usando o WhatsApp API Meta atingido para o plano %. Desative um existente ou faca upgrade.',
      v_limit, v_plan
      using errcode = 'check_violation',
            hint = 'plan_limit_exceeded:official_automations';
  end if;

  return NEW;
end;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_official_flow_automations_limit ON public.flow_automations;
CREATE TRIGGER trg_enforce_official_flow_automations_limit
  BEFORE INSERT OR UPDATE ON public.flow_automations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_official_flow_automations_limit();

COMMENT ON FUNCTION public.plan_resource_limit(text, text) IS
  'Limite numerico de recursos por plano. Recursos: email_configs, whatsapp_instances, '
  'flow_automations, triggers, radar_monitors, campaign_schedules, whatsapp_templates, '
  'whatsapp_official_instances (sub-limite de whatsapp_instances p/ provider=meta_official), '
  'official_automations (aplicado igual a triggers e flow_automations, cada um com seu proprio contador). '
  'SEMPRE ler pg_get_functiondef ao vivo e colar o CASE inteiro antes de reescrever -- ja perdeu recursos 2x '
  '(migrations 230, 417).';
```

- [x] **Step 3: Dry-run via SSH em transação `BEGIN;`/`ROLLBACK;`**

Ler o arquivo local e enviar o texto completo via stdin pro `psql` dentro do container (NUNCA `\i /caminho/remoto` — resolve o caminho dentro do container, não do host). Envolver em `BEGIN;` + o SQL da migration + queries de verificação + `ROLLBACK;`, tudo na mesma transação:

```sql
BEGIN;
-- (colar aqui o corpo INTEIRO da migration)

-- Verificações dentro da transação, antes do ROLLBACK:
SELECT plan_resource_limit('inicial', 'whatsapp_templates');   -- esperado: 10
SELECT plan_resource_limit('pro', 'whatsapp_templates');       -- esperado: 30
SELECT plan_resource_limit('business', 'whatsapp_templates');  -- esperado: 100
SELECT plan_resource_limit('basico', 'whatsapp_templates');    -- esperado: 0
SELECT plan_resource_limit('inicial', 'whatsapp_official_instances'); -- esperado: 1
SELECT plan_resource_limit('pro', 'whatsapp_official_instances');     -- esperado: 2
SELECT plan_resource_limit('business', 'whatsapp_official_instances');-- esperado: 3
SELECT plan_resource_limit('inicial', 'official_automations'); -- esperado: 2
SELECT plan_resource_limit('pro', 'official_automations');     -- esperado: 5
SELECT plan_resource_limit('business', 'official_automations');-- esperado: 15
SELECT plan_resource_limit('inicial', 'whatsapp_instances');   -- esperado: 2 (era 1)
SELECT plan_resource_limit('pro', 'whatsapp_instances');       -- esperado: 3 (inalterado)
SELECT plan_resource_limit('business', 'whatsapp_instances');  -- esperado: 5 (inalterado)
-- Recursos antigos intactos (regressão):
SELECT plan_resource_limit('pro', 'radar_monitors');           -- esperado: 10
SELECT plan_resource_limit('business', 'radar_monitors');      -- esperado: 9999
SELECT plan_resource_limit('inicial', 'campaign_schedules');   -- esperado: 3

ROLLBACK;
```

Confirmar TODOS os valores batem antes de prosseguir.

- [x] **Step 4: Autocommit / self-review**

Verificar: (a) o `CASE` colado bate 100% com o texto do Step 1 exceto o `1 → 2` documentado; (b) nenhum `::uuid` cast em cima de valor vindo de JSON; (c) todos os 3 triggers novos têm `DROP TRIGGER IF EXISTS` antes do `CREATE`; (d) os 3 `HINT` seguem o padrão `plan_limit_exceeded:<recurso>` idêntico ao nome usado em `plan_resource_limit`.

- [x] **Step 5: Aguardar confirmação explícita do usuário antes de aplicar em produção**

- [x] **Step 6: Aplicar de verdade** (script Python com paramiko, mesmo padrão de sessões anteriores: SFTP do arquivo, `docker exec -i ... psql -U postgres -d postgres < /caminho/no/host`)

- [x] **Step 7: Verificar grants ao vivo pras 3 roles**

```sql
SELECT has_function_privilege('anon', 'plan_resource_limit(text,text)', 'EXECUTE');          -- esperado: false (não tem grant explícito nem herda de PUBLIC aqui)
SELECT has_function_privilege('authenticated', 'plan_resource_limit(text,text)', 'EXECUTE'); -- esperado: true
SELECT has_function_privilege('service_role', 'plan_resource_limit(text,text)', 'EXECUTE');  -- esperado: true
```

- [x] **Step 8: Teste funcional real na org "DizPara Admin"**

Tentar criar um 11º template (deve já ter ao menos 1 da Fase anterior) até estourar o limite de 10 caso a org esteja em `inicial`, OU simplesmente confirmar os limites por plano com `UPDATE organizations SET plan = 'inicial' WHERE id = '1ebf2337-...'` dentro de uma transação de teste (`BEGIN`/`ROLLBACK`) e checar `plan_resource_limit` — não é necessário criar 10 templates reais de verdade, os testes numéricos do Step 3 já provam a função. O teste funcional real deve ser: **tentar inserir uma automação de teste com `action_type='send_whatsapp'` e `action_payload->>'instance_id'` apontando pra uma instância `meta_official`, confirmando que o trigger novo não quebra o insert normal** (dado que o limite de `inicial`/`pro`/`business` é ≥2, um insert único nunca deve falhar) — é o teste que garante que a comparação por texto funciona e não lança erro de cast.

- [x] **Step 9: Commit**

```bash
git add supabase/migrations/524_official_whatsapp_plan_limits.sql
git commit -m "$(cat <<'EOF'
feat(whatsapp): limites por plano do canal oficial (templates, conexoes, automacoes)

Adiciona 3 recursos novos a plan_resource_limit() -- whatsapp_templates
(10/30/100), whatsapp_official_instances (1/2/3, sub-limite dentro do
total de conexoes) e official_automations (2/5/15, aplicado a triggers
e flow_automations). Sobe o total de conexoes WhatsApp do Starter de 1
para 2, para caber 1 Evolution + 1 Meta simultaneas.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Frontend — liberar Starter e adicionar as 3 linhas novas na matriz de features

**Files:**
- Modify: `src/shared/lib/planFeatures.ts`

- [x] **Step 1: Ler o arquivo inteiro antes de editar** (99 linhas — confirmar que a linha 57 e a estrutura da matriz batem com o esperado antes de editar, já que outra tarefa pode ter mexido nele entre a exploração e a execução)

- [x] **Step 2: Liberar `inicial` no canal oficial**

Em `PLAN_FEATURE_MATRIX` (linha ~57), mudar:
```ts
{ label: 'WhatsApp API Oficial (Meta Cloud API)', basico: false, inicial: false, pro: true, business: true },
```
para:
```ts
{ label: 'WhatsApp API Oficial (Meta Cloud API)', basico: false, inicial: true, pro: true, business: true },
```

- [x] **Step 3: Adicionar as 3 linhas novas**, logo depois da linha do canal oficial:

```ts
{ label: 'Templates de mensagem (WhatsApp Oficial)', basico: '—', inicial: '10', pro: '30', business: '100' },
{ label: 'Conexões WhatsApp Oficial (Meta)', basico: '—', inicial: '1', pro: '2', business: '3' },
{ label: 'Automações usando WhatsApp Oficial', basico: '—', inicial: '2', pro: '5', business: '15' },
```

> **Nota YAGNI:** não adicionar funções `whatsappTemplateLimit`/`officialInstanceLimit`/`officialAutomationLimit` aqui — nenhuma tarefa deste Bloco as consome (a Task 6 usa o valor já derivado em `OrgContext`, Task 4). As 3 linhas novas na matriz já bastam pra alimentar a tabela comparativa de `Billing.tsx`/`Landing.tsx`, que renderiza `PLAN_FEATURE_MATRIX` diretamente. Se o Bloco 8 (landing/e-mails) precisar de um valor numérico a partir do plano em algum ponto que não tenha acesso ao `useOrg()`, criar o helper ali, quando o uso real existir.

- [x] **Step 4: `pnpm build` limpo** (não `npx tsc --noEmit -p .`, que é no-op neste projeto — CLAUDE.md)

- [x] **Step 5: Commit**

```bash
git add src/shared/lib/planFeatures.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): libera Starter no canal oficial e expoe limites na matriz

inicial passa de false para true na linha do WhatsApp API Oficial, e 3
linhas novas (templates, conexoes oficiais, automacoes oficiais) entram
na PLAN_FEATURE_MATRIX -- alimentam automaticamente Billing.tsx e
Landing.tsx (fonte compartilhada), e o diff de upgrade/downgrade.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Backend Deno — incluir `inicial` na elegibilidade do canal oficial

**Files:**
- Modify: `supabase/functions/_shared/plan-features.ts`

- [x] **Step 1: Ler o arquivo inteiro** (confirmar a linha do `ELIGIBLE_PLANS` antes de editar)

- [x] **Step 2: Editar**

```ts
const ELIGIBLE_PLANS = new Set(['pro', 'business'])
```
para:
```ts
const ELIGIBLE_PLANS = new Set(['inicial', 'pro', 'business'])
```

- [x] **Step 3: `deno check` comparado ao baseline** via `git stash`/`git stash pop` (arquivo em `_shared/`, provável que já tenha erros baseline pré-existentes — o que importa é NENHUM erro NOVO)

- [x] **Step 4: Commit**

```bash
git add supabase/functions/_shared/plan-features.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): inclui plano Starter na elegibilidade backend do canal oficial

Espelho manual de canUseOfficialWhatsApp -- ELIGIBLE_PLANS precisa bater
com PLAN_FEATURE_MATRIX (planFeatures.ts) senao o backend continua
bloqueando Starter mesmo com o frontend ja liberado.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
)"
```

**IMPORTANTE — lembrar no deploy (Task 8):** `_shared/` é versionado à mão no servidor (CLAUDE.md) e **não acompanha** o deploy de `index.ts` de nenhuma função. Toda Edge Function que importa `plan-features.ts` (`meta-embedded-signup-callback`, e qualquer outra que grep confirmar) precisa ter esse arquivo re-enviado junto, com `md5sum` comparado antes/depois.

---

### Task 4: Frontend — 3 mapas novos de limite no `OrgContext`

**Files:**
- Modify: `src/app/providers/OrgContext.tsx`

- [x] **Step 1: Ler o arquivo inteiro nas regiões relevantes** — linhas 1-45 (mapas), 70-110 (interface do contexto), 380-435 (derivação de whatsapp/campanhas), 515-580 (derivação de flows/triggers/schedules e exposição final)

- [x] **Step 2: Adicionar os 3 mapas novos**, no mesmo padrão de `WHATSAPP_LIMITS`/`FLOW_AUTOMATIONS_LIMITS` (linhas ~26-37):

```ts
export const TEMPLATE_LIMITS: Record<Plan, number> = { basico: 0, inicial: 10, pro: 30, business: 100 }
export const OFFICIAL_INSTANCE_LIMITS: Record<Plan, number> = { basico: 0, inicial: 1, pro: 2, business: 3 }
export const OFFICIAL_AUTOMATION_LIMITS: Record<Plan, number> = { basico: 0, inicial: 2, pro: 5, business: 15 }
```

- [x] **Step 3: Atualizar `WHATSAPP_LIMITS`** (Starter 1 → 2, espelhando a migration):

```ts
export const WHATSAPP_LIMITS: Record<Plan, number> = { basico: 0, inicial: 2, pro: 3, business: 5 }
```

- [x] **Step 4: Derivar e expor os 3 valores novos**, no mesmo padrão de `flowAutomationsLimit`/`triggersLimit` (linhas ~521-524 e exposição em ~72-106):

```ts
const templateLimit = TEMPLATE_LIMITS[plan]
const officialInstanceLimit = OFFICIAL_INSTANCE_LIMITS[plan]
const officialAutomationLimit = OFFICIAL_AUTOMATION_LIMITS[plan]
```

Adicionar `templateLimit`, `officialInstanceLimit`, `officialAutomationLimit` à interface do contexto e ao objeto retornado, no mesmo local onde `flowAutomationsLimit`/`triggersLimit`/`campaignSchedulesLimit` já são expostos.

- [x] **Step 5: `pnpm build` limpo**

- [x] **Step 6: Commit**

```bash
git add src/app/providers/OrgContext.tsx
git commit -m "$(cat <<'EOF'
feat(whatsapp): expoe limites de template/conexao/automacao oficial no OrgContext

3 mapas novos (TEMPLATE_LIMITS, OFFICIAL_INSTANCE_LIMITS,
OFFICIAL_AUTOMATION_LIMITS) no mesmo padrao dos mapas existentes, e
WHATSAPP_LIMITS.inicial sobe de 1 para 2 -- espelho manual da migration
524, unica forma de o frontend saber o teto sem consultar o banco toda hora.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Teste de paridade — estender `planLimits.test.ts`

**Files:**
- Modify: `src/app/providers/__tests__/planLimits.test.ts`

- [x] **Step 1: Ler o arquivo inteiro** (63 linhas)

- [x] **Step 2: Estender `SQL_PLAN_RESOURCE_LIMIT` com os 3 recursos novos, preservando os 6 existentes exatamente como estão no arquivo real** (o Step 1 já leu o arquivo — copie a sintaxe/formatação real do objeto que você acabou de ler, só adicionando estas 3 chaves novas com os valores já confirmados ao vivo nesta sessão contra `plan_resource_limit()`):

```ts
whatsapp_templates: { basico: 0, inicial: 10, pro: 30, business: 100 },
whatsapp_official_instances: { basico: 0, inicial: 1, pro: 2, business: 3 },
official_automations: { basico: 0, inicial: 2, pro: 5, business: 15 },
```

Também atualizar a entrada `whatsapp_instances` existente pra refletir `inicial: 2` (era 1), e estender o `toEqual` que compara `SQL_PLAN_RESOURCE_LIMIT` contra os mapas exportados do `OrgContext` (padrão já existente no arquivo) para cobrir `TEMPLATE_LIMITS`, `OFFICIAL_INSTANCE_LIMITS`, `OFFICIAL_AUTOMATION_LIMITS` e o `WHATSAPP_LIMITS` atualizado — sem remover nenhuma asserção que já existe pros 6 recursos antigos.

- [x] **Step 3: Rodar e confirmar que passa** (já que Task 4 implementou os mapas antes deste teste — nesta ordem específica o teste nasce verde; tudo bem, o objetivo aqui é o teste de PARIDADE entre camadas, não TDD de uma feature nova)

```bash
pnpm test src/app/providers/__tests__/planLimits.test.ts
```

- [x] **Step 4: Commit**

```bash
git add src/app/providers/__tests__/planLimits.test.ts
git commit -m "$(cat <<'EOF'
test(whatsapp): estende teste de paridade com os 3 recursos oficiais novos

Cobre whatsapp_templates, whatsapp_official_instances e
official_automations no mesmo teste que ja compara os 6 recursos
existentes contra o SQL de plan_resource_limit -- pega drift futuro
entre banco e frontend antes de virar bug em producao.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: UI — contador de limite no estúdio de templates

**Files:**
- Modify: `src/features/whatsapp/WhatsAppTemplates.tsx`

- [x] **Step 1: Ler o arquivo inteiro** (369 linhas — confirmar onde `useOrg()` é chamado e onde fica o botão "+ Novo template")

- [x] **Step 2: Consumir `templateLimit` do `useOrg()`** e contar os templates atuais (a query já existe, paginada — usar a contagem total, não só a página atual; se a query não expuser `count`, adicionar `{ count: 'exact' }` no `.select()`)

- [x] **Step 3: Exibir "X/Y templates"** ao lado do título, no mesmo padrão visual de `Connections.tsx:1642` (`{instances?.length}/{whatsappLimit} número(s)`)

- [x] **Step 4: Desabilitar o botão "+ Novo template"** quando `count >= templateLimit`, com `title` explicando o limite do plano, no mesmo padrão de `Connections.tsx:1652-1653`

- [x] **Step 5: Teste visual** — abrir `/connections/templates` na org "DizPara Admin" e confirmar que o contador aparece e bate com a quantidade real de templates

- [x] **Step 6: `pnpm build` limpo**

- [x] **Step 7: Commit**

```bash
git add src/features/whatsapp/WhatsAppTemplates.tsx
git commit -m "$(cat <<'EOF'
feat(whatsapp): mostra limite de templates por plano no estudio

Contador X/Y no header e botao "+ Novo template" desabilitado no teto,
mesmo padrao visual ja usado em Connections.tsx pro limite de conexoes.
A UI e so conveniencia -- o trigger de banco (migration 524) e quem
garante de verdade.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: Deploy e verificação final

> **PARAR aqui e pedir confirmação explícita do usuário antes de prosseguir.**

> **STATUS: CONCLUÍDO em 2026-09-21.** Migration 524 aplicada em produção via SSH/psql (dry-run `BEGIN;`/`ROLLBACK;` repetido antes, 19/19 valores batendo, incluindo regressão dos 6 recursos antigos). Achado real durante a verificação de grants: `has_function_privilege('anon', 'plan_resource_limit(text,text)', 'EXECUTE')` retornou `true` (o plano original esperava `false`) — investigado e confirmado **pré-existente** (PUBLIC já tinha `GRANT EXECUTE` na função antes desta migration, herdado por `anon`) e **não é risco de segurança**: a função só calcula constantes a partir do nome do plano/recurso, sem acessar tabela nenhuma, e os mesmos limites já são públicos na página de planos. `plan-features.ts`/`whatsapp/eligibility.ts`/`send-errors.ts` sincronizados no volume (`md5sum` idêntico antes/depois) e container `functions` reiniciado; boot-health-check das 4 Edge Functions dependentes (`meta-embedded-signup-callback`, `send-whatsapp`, `trigger-processor`, `flow-processor`) + `send-email` (importa `send-errors.ts` também) retornou 401 em todas, nunca 500. Deploy do `dizpara-front` confirmado via `services.app.inspectService` com o commit real (`4219d73`), e por STRING LITERAL real no chunk publicado (`WhatsAppTemplates-DWwD8XvH.js` contém `"API oficial do WhatsApp (Meta)"`, `"Novo template"`, etc.), não só hash do `index-*.js`. Teste funcional real na org "DizPara Admin" (plano `business`): contador exibiu `2/100 templates` corretamente: criado o template de teste `teste_deploy_bloco1` via UI (rascunho, sem submeter à Meta), contador foi para `3/100`, template excluído em seguida e contador voltou para `2/100` — zero lixo deixado em produção.

**Files:** nenhum arquivo novo.

- [x] **Step 1: Confirmar `git push` feito**
- [x] **Step 2: Confirmar que a migration 524 já foi aplicada em produção** (Task 1, Step 6 — se ainda não, aplicar agora com confirmação)
- [x] **Step 3: Deploy da Edge Function `_shared/plan-features.ts`** — junto de QUALQUER função que a importe (grep `_shared/` antes de subir, comparar `md5sum`)
- [x] **Step 4: Disparar o build do `dizpara-front`**, aguardar confirmação do commit via `services.app.inspectService`
- [x] **Step 5: Verificar por STRING LITERAL real no chunk publicado** (o contador "X/Y templates" ou texto do limite, não só hash do `index-*.js`)
- [x] **Step 6: Teste funcional real na org "DizPara Admin"**: confirmar que ela aparece como plano elegível se estiver em `inicial`/`pro`/`business`; criar um template de teste e confirmar que o contador atualiza
- [x] **Step 7: Marcar todos os checkboxes deste plano como `[x]`** e commitar a atualização
- [x] **Step 8: Atualizar o plano macro** (`~/.claude/plans/eventual-toasting-diffie.md`) marcando o Bloco 1 como concluído, com um resumo do que foi feito e quaisquer achados reais (mesmo padrão dos Blocos anteriores desta integração)

---

## Notas para quem for executar

- Idioma: português brasileiro em código, comentários e commits.
- Atribuição: `Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>`.
- **Regressão obrigatória**: depois da migration, confirmar que os 6 recursos ANTIGOS de `plan_resource_limit()` continuam com os mesmos valores (Step 3 da Task 1 já cobre isso) — é o teste mais importante desta tarefa inteira, dado o histórico de recurso apagado por engano.
- Task 3 é standalone e pode ser feita em paralelo conceitual com Tasks 2/4, mas siga a ordem sequencial do plano por simplicidade de revisão.
- Task 6 depende de Tasks 2 e 4 (usa `templateLimit` do `useOrg()`, que só existe depois da Task 4).
