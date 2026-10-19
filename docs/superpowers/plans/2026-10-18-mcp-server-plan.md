# Servidor MCP da DizPara — Plano 1/N: Base de dados (conexões MCP) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Criar a camada de banco de dados da conexão MCP da DizPara — coluna discriminadora
`api_tokens.kind`, limite por plano, trigger de limite, interruptor global + por organização, e as
4 RPCs de usuário (`get_mcp_status`, `set_mcp_enabled`, `create_mcp_connection`,
`list_mcp_connections`) — sem tocar ainda no transporte MCP (JSON-RPC/gateway), no frontend ou nas
superfícies de plano, que são planos futuros desta mesma série ("Plano 2/N", "Plano 3/N"...).

**Architecture:** Uma única migration (`613_mcp_connections.sql`) estende tabelas e funções já
vivas da API pública (`api_tokens`, `plan_resource_limit`, `enforce_api_tokens_limit`,
`validate_api_token`) com um discriminador `kind IN ('api','mcp')`, e adiciona um par
tabela-singleton + função (`mcp_config`/`mcp_enabled_for`, no padrão exato de
`site_enrich_config`/`site_enrich_enabled_for`, migration 607) para o liga/desliga global.
`organizations.mcp_disabled_at` cobre o liga/desliga por org. Toda limitação de quantidade reusa
`get_org_resource_limit` sem modificá-la (o `CASE` genérico que ela já tem cobre qualquer recurso
não-override automaticamente). Um único arquivo de teste SQL autocontido
(`supabase/tests/mcp_connections_test.sql`) prova cada peça em transação `BEGIN;`/`ROLLBACK;`.

**Tech Stack:** PostgreSQL/PL-pgSQL (Supabase self-hosted), Deno (TypeScript) para o único ponto de
integração do gateway REST (`_shared/api/auth.ts`), Supabase CLI + Docker para o stack local de
dry-run.

**Spec:** `docs/superpowers/specs/2026-10-18-mcp-server-design.md`

## Global Constraints

- Planos internos: `basico`, `inicial` (nome de exibição "Starter"), `pro`, `business`.
- Limite de conexões MCP ativas por org (`mcp_connections`): `basico 0 / inicial 1 / pro 3 /
  business 10` — Básico fica em 0 (sem MCP), conforme decisão do dono. **Valores propostos por
  mim, pendentes de confirmação final do dono** (trocar é editar 4 números num `CASE` + 1 objeto
  TS, sem mais nenhuma mudança estrutural).
- Formato do token de conexão MCP: `'dzp_mcp_' || encode(gen_random_bytes(32),'hex')` (8 + 64 = 72
  chars) — distinto do token de API, `'dzp_live_' || ...` (9 + 64 = 73 chars). `token_prefix`
  armazenado = os primeiros 16 chars (`left(v_token, 16)`, cobre `dzp_mcp_` + 8 hex).
- Toda `CREATE OR REPLACE FUNCTION` sobre função já existente cola o corpo **vivo** inteiro (lido
  nesta sessão via `Read`, não reconstruído de memória) — nunca um trecho parcial. As definições
  vivas confirmadas nesta sessão (nenhuma migration entre 580–612 as tocou de novo): `
  plan_resource_limit` = migration 605; `enforce_api_tokens_limit` e `get_org_resource_limit` =
  migration 566; `validate_api_token` = migration 579.
- Toda função SQL nova: `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated;` (tabelas de
  config: `FROM PUBLIC, anon, authenticated, service_role` + `GRANT SELECT ... TO service_role`,
  igual à `site_enrich_config`) + `GRANT EXECUTE ... TO service_role` (+ `authenticated` nas 4 RPCs
  de usuário). A migration termina com `NOTIFY pgrst, 'reload schema';`.
- Contagem de linhas ativas em trigger usa `SELECT ... FOR UPDATE` na linha da org — **nunca** `FOR
  SHARE` (não serializa; CLAUDE.md).
- `create_mcp_connection` chama `PERFORM public.assert_org_payment_ok();` como a 2ª instrução do
  corpo (depois só do `IF v_uid IS NULL THEN RAISE...`), igual ao padrão da migration 593 para toda
  RPC `SECURITY DEFINER` que escreve dado da org em nome do usuário.
- Dry-run **local** (Supabase CLI + Docker, `supabase start`/`supabase db reset`), não contra
  produção — este ambiente não tem acesso SSH/credenciais da VPS. A aplicação real em produção
  (dry-run `BEGIN;`/`ROLLBACK;` via SSH, depois aplicação) é um passo humano, descrito na seção
  "Nota de deploy" ao final deste documento, fora da lista de tasks.

## Review Focus

1. **Contagem independente por `kind`:** uma org com tokens de API E conexões MCP — criar um não
   pode consumir a cota do outro, nem travar o outro por engano (um naive `COUNT(*)` sem filtro de
   `kind` conta os dois juntos). Task 3.
2. **Downgrade com os dois tipos presentes:** a regra "só os N mais antigos continuam válidos" deve
   aplicar o limite e a contagem **por kind** — um token de API antigo não pode "proteger" uma
   conexão MCP mais nova da revogação implícita, e vice-versa. Task 4.
3. **Plano com limite 0 (Básico) mesmo com interruptor global E da org ligados:** `mcp_enabled_for`
   precisa ser um **E** entre global, org e `get_org_resource_limit(...) > 0` — não um OU, nem
   esquecer o terceiro fator. Task 5/6.
4. **Linha revogada/expirada nunca conta pro limite:** mesmo filtro (`revoked_at IS NULL AND
   (expires_at IS NULL OR expires_at > now())`) que já existe para `api_tokens` tem que valer
   também para `mcp_connections`, nos dois lugares (trigger e `validate_api_token`). Task 3.
5. **Fronteira de autenticação entre API e MCP:** como as duas credenciais vivem na mesma tabela e
   passam pela mesma `validate_api_token`, um token de conexão MCP não pode autenticar com sucesso
   no gateway REST (`api.dizpara.com`) nem vice-versa (checagem futura, fora deste plano) — se
   `_shared/api/auth.ts` não checar `kind`, a API pública aceita silenciosamente uma credencial que
   deveria ser só do MCP. Task 4.

---

### Task 1: Stack local do Supabase para dry-run

**Files:** nenhum (infraestrutura local).

**Interfaces:**
- Produces: banco Postgres local acessível via `psql`/`supabase db` com as migrations 001–612 já
  aplicadas, usado como alvo de todos os dry-runs das tasks seguintes.

- [ ] **Step 1: Subir o stack**

Run: `supabase start` (na raiz do repo; primeira vez baixa imagens Docker, pode levar minutos).

- [ ] **Step 2: Confirmar que a cadeia de migrations inteira aplica limpa**

Run: `supabase migration list`
Expected: nenhuma migration marcada como pendente/fora de sincronia; a última listada é `612`.

- [ ] **Step 3: Confirmar acesso de leitura básico**

Run: `psql "$(supabase status -o env | grep DB_URL | cut -d= -f2)" -c "SELECT count(*) FROM public.api_tokens;"` (ou a connection string que `supabase status` imprimir)
Expected: retorna uma linha com um número (0 ou mais), sem erro.

---

### Task 2: `api_tokens.kind` + limite `mcp_connections` em `plan_resource_limit`

**Files:**
- Create: `supabase/migrations/613_mcp_connections.sql`
- Create: `supabase/tests/mcp_connections_test.sql`
- Modify: `supabase/functions/_shared/plan-limits.ts`

**Interfaces:**
- Produces: coluna `public.api_tokens.kind text NOT NULL DEFAULT 'api' CHECK (kind IN
  ('api','mcp'))`; `public.plan_resource_limit(p_plan, 'mcp_connections')` retornando
  `0/1/3/10` para `basico/inicial/pro/business` (e `0` para qualquer outro valor); constante TS
  `MCP_CONNECTIONS_LIMITS` em `_shared/plan-limits.ts`.

- [ ] **Step 1: Escrever o teste SQL (vai falhar)**

Criar `supabase/tests/mcp_connections_test.sql` com cabeçalho igual ao padrão de
`supabase/tests/whatsapp_lead_identities_test.sql` (comentário explicando o escopo, self-contido,
dentro de `BEGIN;`/`ROLLBACK;`, resultados numa `CREATE TEMP TABLE _r(check_name text, ok
boolean)` populada por `INSERT INTO _r VALUES ('nome do check', <condição boolean>);` e um `SELECT *
FROM _r ORDER BY check_name;` final). Primeira seção, `-- Seção 1: kind + plan_resource_limit`:

```sql
INSERT INTO _r VALUES ('L1 basico=0',   public.plan_resource_limit('basico','mcp_connections') = 0);
INSERT INTO _r VALUES ('L2 inicial=1',  public.plan_resource_limit('inicial','mcp_connections') = 1);
INSERT INTO _r VALUES ('L3 pro=3',      public.plan_resource_limit('pro','mcp_connections') = 3);
INSERT INTO _r VALUES ('L4 business=10',public.plan_resource_limit('business','mcp_connections') = 10);
INSERT INTO _r VALUES ('L5 plano_invalido=0', public.plan_resource_limit('nao_existe','mcp_connections') = 0);
```

E, usando uma org/perfil efêmeros criados no início do arquivo (mesmo padrão de
`wa_unrestricted_meta_gate_test.sql`: `INSERT INTO organizations(...) VALUES (...) RETURNING id INTO
v_org;`), um teste de `CHECK`:

```sql
-- K1: kind default 'api'
INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes)
  VALUES (v_org, v_user, 'k1', 'pfx_k1', 'hash_k1', ARRAY['leads:read']) RETURNING kind INTO v_kind;
INSERT INTO _r VALUES ('K1 kind default api', v_kind = 'api');

-- K2: kind inválido é rejeitado pelo CHECK
BEGIN
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_user, 'k2', 'pfx_k2', 'hash_k2', ARRAY['leads:read'], 'bogus');
  INSERT INTO _r VALUES ('K2 kind invalido rejeitado', false);
EXCEPTION WHEN check_violation THEN
  INSERT INTO _r VALUES ('K2 kind invalido rejeitado', true);
END;
```

- [ ] **Step 2: Rodar e confirmar que falha**

Run (dentro do stack local, em transação com rollback): `psql "<local>" -c "BEGIN;" -f
supabase/tests/mcp_connections_test.sql` (ou cole no `psql` interativo terminando em `ROLLBACK;`)
Expected: erro `column "kind" does not exist` ou função `plan_resource_limit(...)` com resultado
`0` para `mcp_connections` (ainda não implementado) — o teste não deve mostrar `_r` com tudo `t`.

- [ ] **Step 3: Escrever a migration**

Em `supabase/migrations/613_mcp_connections.sql`, seção 1:

```sql
-- Migration 613: conexões MCP da DizPara — coluna discriminadora em api_tokens, limite por plano,
-- liga/desliga global e por org, RPCs de gestão. Ver docs/superpowers/specs/2026-10-18-mcp-server-design.md.

ALTER TABLE public.api_tokens
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'api' CHECK (kind IN ('api','mcp'));

COMMENT ON COLUMN public.api_tokens.kind IS
  'Tipo de credencial: ''api'' (token REST, prefixo dzp_live_) ou ''mcp'' (conexão MCP, prefixo dzp_mcp_). Mesma tabela, quota/limite/escopo avaliados por kind.';
```

Depois, `CREATE OR REPLACE FUNCTION public.plan_resource_limit(p_plan text, p_resource text)`: colar
o corpo **vivo inteiro** da migration 605 (`supabase/migrations/605_lead_site_enrichment.sql:172-303`,
já lido nesta sessão) e inserir o branch novo logo após o branch `lead_enrichment_monthly` e antes do
`ELSE 0 END;` final:

```sql
    -- NOVO 613: conexões MCP ativas por org (servidor MCP da DizPara).
    WHEN p_resource = 'mcp_connections' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 10
        ELSE 0
      END
```

Seguido de:

```sql
REVOKE ALL ON FUNCTION public.plan_resource_limit(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.plan_resource_limit(text, text) TO authenticated, service_role;
```

- [ ] **Step 4: Aplicar e confirmar que passa**

Run: `supabase db reset` (reaplica TODAS as migrations do zero, incluindo a 613) e repetir o Step 2.
Expected: todas as linhas de `_r` da Seção 1 com `ok = t`.

- [ ] **Step 5: Constante TS espelho**

Em `supabase/functions/_shared/plan-limits.ts`, seguir o estilo exato das constantes vizinhas
(`WHATSAPP_INSTANCE_LIMITS`, `TEMPLATE_LIMITS`, etc. — usar o MESMO tipo/assinatura que elas já
usam no arquivo) para adicionar:

```ts
// Limite de conexões MCP ativas por org. Sincronizar com plan_resource_limit() (migration 613).
export const MCP_CONNECTIONS_LIMITS = {
  basico: 0,
  inicial: 1,
  pro: 3,
  business: 10,
}
```

- [ ] **Step 6: Checar tipos**

Run: `cd supabase/functions && deno check _shared/plan-limits.ts`
Expected: sem erro.

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations/613_mcp_connections.sql supabase/tests/mcp_connections_test.sql supabase/functions/_shared/plan-limits.ts
git commit -m "feat(mcp): coluna api_tokens.kind e limite de conexoes MCP por plano"
```

---

### Task 3: Trigger de limite por `kind` (`enforce_mcp_connections_limit` + ajuste em `enforce_api_tokens_limit`)

**Files:**
- Modify: `supabase/migrations/613_mcp_connections.sql` (append)
- Modify: `supabase/tests/mcp_connections_test.sql` (append, Seção 2)

**Interfaces:**
- Consumes: `public.get_org_resource_limit(org, 'mcp_connections')` — **já funciona sem
  modificação**: seu `CASE p_resource WHEN ... ELSE NULL END` interno não lista `mcp_connections`,
  então `v_override` fica `NULL` e a função cai no `COALESCE(NULL, plan_resource_limit(...))` da
  Task 2 automaticamente. Não editar `get_org_resource_limit` nesta task.
- Produces: `public.enforce_mcp_connections_limit()` (trigger function nova); trigger
  `trg_enforce_mcp_connections_limit` `BEFORE INSERT ON api_tokens FOR EACH ROW WHEN (NEW.kind =
  'mcp')`; `public.enforce_api_tokens_limit()` modificada para só contar `kind = 'api'`; trigger
  `trg_enforce_api_tokens_limit` recriada com `WHEN (NEW.kind = 'api')`.

- [ ] **Step 1: Escrever o teste (vai falhar)**

Seção 2 do arquivo de teste, usando uma org em plano `'inicial'` (limite mcp=1, limite api=2 —
valores DIFERENTES de propósito, para provar isolamento):

```sql
-- T1: 1ª conexão MCP passa, 2ª é bloqueada
INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
  VALUES (v_org, v_user, 'mcp-1', 'pfx_m1', 'hash_m1', ARRAY['leads:read'], 'mcp');
BEGIN
  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
    VALUES (v_org, v_user, 'mcp-2', 'pfx_m2', 'hash_m2', ARRAY['leads:read'], 'mcp');
  INSERT INTO _r VALUES ('T1 2a conexao mcp bloqueada', false);
EXCEPTION WHEN check_violation THEN
  INSERT INTO _r VALUES ('T1 2a conexao mcp bloqueada', true);
END;

-- T2: ter 1 conexão mcp não consome o limite de api_tokens (limite=2, 2 tokens de api devem caber)
INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
  VALUES (v_org, v_user, 'api-1', 'pfx_a1', 'hash_a1', ARRAY['leads:read'], 'api');
INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
  VALUES (v_org, v_user, 'api-2', 'pfx_a2', 'hash_a2', ARRAY['leads:read'], 'api');
INSERT INTO _r VALUES ('T2 2 tokens api cabem com 1 mcp presente',
  (SELECT count(*) FROM public.api_tokens WHERE org_id = v_org AND kind = 'api' AND revoked_at IS NULL) = 2);

-- T3: revogar a conexão mcp libera vaga pra uma nova
UPDATE public.api_tokens SET revoked_at = now() WHERE org_id = v_org AND kind = 'mcp' AND name = 'mcp-1';
INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
  VALUES (v_org, v_user, 'mcp-3', 'pfx_m3', 'hash_m3', ARRAY['leads:read'], 'mcp');
INSERT INTO _r VALUES ('T3 revogada nao conta, nova conexao passa', true); -- chega aqui = passou
```

- [ ] **Step 2: Rodar e confirmar que falha**

Expected: `T1` falso (sem trigger, a 2ª conexão mcp passaria sem erro).

- [ ] **Step 3: Escrever as funções/triggers**

Em `613_mcp_connections.sql`, `CREATE OR REPLACE FUNCTION public.enforce_api_tokens_limit()`:
colar o corpo **vivo inteiro** de `supabase/migrations/566_api_tokens_plan_limit.sql:232-268` e
adicionar `AND kind = 'api'` à query de contagem (depois de `AND revoked_at IS NULL`):

```sql
  SELECT count(*) INTO v_count
    FROM public.api_tokens
   WHERE org_id = NEW.org_id
     AND kind = 'api'
     AND revoked_at IS NULL
     AND (expires_at IS NULL OR expires_at > now());
```

Resto do corpo (mensagem de erro, `HINT`) idêntico ao vivo. Depois:

```sql
REVOKE ALL ON FUNCTION public.enforce_api_tokens_limit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_api_tokens_limit() TO service_role;

DROP TRIGGER IF EXISTS trg_enforce_api_tokens_limit ON public.api_tokens;
CREATE TRIGGER trg_enforce_api_tokens_limit
  BEFORE INSERT ON public.api_tokens
  FOR EACH ROW WHEN (NEW.kind = 'api') EXECUTE FUNCTION public.enforce_api_tokens_limit();
```

Nova função (mesma estrutura, outro recurso/mensagem):

```sql
CREATE OR REPLACE FUNCTION public.enforce_mcp_connections_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan  text;
  v_limit integer;
  v_count integer;
BEGIN
  SELECT plan INTO v_plan FROM public.organizations WHERE id = NEW.org_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  v_limit := public.get_org_resource_limit(NEW.org_id, 'mcp_connections');

  SELECT count(*) INTO v_count
    FROM public.api_tokens
   WHERE org_id = NEW.org_id
     AND kind = 'mcp'
     AND revoked_at IS NULL
     AND (expires_at IS NULL OR expires_at > now());

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % conexão(ões) MCP ativa(s) atingido para o plano %. Revogue uma conexão ou faça upgrade.', v_limit, v_plan
      USING ERRCODE = 'check_violation', HINT = 'plan_limit_exceeded:mcp_connections';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_mcp_connections_limit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_mcp_connections_limit() TO service_role;

DROP TRIGGER IF EXISTS trg_enforce_mcp_connections_limit ON public.api_tokens;
CREATE TRIGGER trg_enforce_mcp_connections_limit
  BEFORE INSERT ON public.api_tokens
  FOR EACH ROW WHEN (NEW.kind = 'mcp') EXECUTE FUNCTION public.enforce_mcp_connections_limit();
```

- [ ] **Step 4: Aplicar e confirmar que passa**

Run: `supabase db reset`, repetir o teste.
Expected: `T1`, `T2`, `T3` todos `t`.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/613_mcp_connections.sql supabase/tests/mcp_connections_test.sql
git commit -m "feat(mcp): trigger de limite de conexoes MCP, isolado do limite de tokens de API"
```

---

### Task 4: `validate_api_token` aceita `kind='mcp'` + fronteira de autenticação no gateway REST

**Files:**
- Modify: `supabase/migrations/613_mcp_connections.sql` (append)
- Modify: `supabase/tests/mcp_connections_test.sql` (append, Seção 3)
- Modify: `supabase/functions/_shared/api/auth.ts`
- Test: localizar (via `grep -rl "authenticateToken" supabase/functions/_shared/api/*.test.ts`) o
  arquivo de teste Deno existente que já cobre `authenticateToken`; se nenhum cobrir, criar
  `supabase/functions/_shared/api/auth.test.ts`.

**Interfaces:**
- Produces: `validate_api_token(text)` devolve `kind` no jsonb de sucesso; aceita prefixo
  `dzp_mcp_` (8 chars) além de `dzp_live_` (9 chars); a checagem de limite por downgrade usa
  `'mcp_connections'`+`kind='mcp'` quando a linha é `kind='mcp'`, senão `'api_tokens'`+`kind='api'`
  (como hoje). `authenticateToken()` em `_shared/api/auth.ts` passa a tratar `kind !== 'api'` como
  falha de autenticação (mesmo caminho/mensagem que token inválido — nunca revelar que o token
  existe mas é do tipo errado).

- [ ] **Step 1: Escrever o teste SQL (vai falhar)**

Seção 3, criando tokens manualmente (mesma técnica de hash usada pela própria função):

```sql
-- V1: token dzp_mcp_ válido devolve kind='mcp'
v_token := 'dzp_mcp_' || encode(extensions.gen_random_bytes(32), 'hex');
INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, kind)
  VALUES (v_org, v_user, 'v1', left(v_token,16), encode(sha256(convert_to(v_token,'UTF8')),'hex'), ARRAY['leads:read'], 'mcp');
INSERT INTO _r VALUES ('V1 kind mcp no retorno', (public.validate_api_token(v_token)->>'kind') = 'mcp');

-- V2: prefixo desconhecido nunca é válido
INSERT INTO _r VALUES ('V2 prefixo bogus invalido', (public.validate_api_token('dzp_bogus_' || repeat('a',64))->>'valid')::boolean IS NOT TRUE);
```

E um cenário de downgrade (org em `'pro'`, 3 conexões mcp ativas — já no limite — depois
`UPDATE organizations SET plan='inicial'`, limite cai pra 1): as 2 mais novas devolvem
`{valid:false, reason:'plan_token_limit', limit:1}`, a mais antiga continua `valid:true`.

- [ ] **Step 2: Rodar e confirmar que falha**

Expected: `V1` falso (prefixo `dzp_mcp_` rejeitado pelo formato atual, função devolve `valid:false`
sem `kind`).

- [ ] **Step 3: Reescrever `validate_api_token`**

Colar o corpo **vivo inteiro** de `supabase/migrations/579_api_leads_export_permission.sql:28-114` e
aplicar estas edições pontuais (resto idêntico, inclusive comentários):

1. Checagem de formato — aceitar os dois prefixos:
```sql
  IF p_token IS NULL OR length(p_token) < 20 OR length(p_token) > 200
     OR (left(p_token, 9) <> 'dzp_live_' AND left(p_token, 8) <> 'dzp_mcp_') THEN
    RETURN jsonb_build_object('valid', false);
  END IF;
```

2. `SELECT` que popula `v_row` — adicionar `t.kind`:
```sql
  SELECT t.id, t.org_id, t.created_by, t.kind, t.scopes, t.last_used_at, t.created_at,
         o.plan, pr.role, pr.permissions, pr.org_id AS profile_org_id
```

3. Bloco de limite por downgrade — trocar `'api_tokens'` fixo por um `CASE` sobre `v_row.kind` e
   filtrar a contagem por `kind`:
```sql
  v_limit := coalesce(public.get_org_resource_limit(v_row.org_id,
    CASE v_row.kind WHEN 'mcp' THEN 'mcp_connections' ELSE 'api_tokens' END), 2147483647);
  SELECT count(*) INTO v_older
    FROM public.api_tokens t2
   WHERE t2.org_id = v_row.org_id
     AND t2.kind = v_row.kind
     AND t2.revoked_at IS NULL
     AND (t2.expires_at IS NULL OR t2.expires_at > now())
     AND (t2.created_at, t2.id) < (v_row.created_at, v_row.id);
```

4. `jsonb_build_object` de sucesso — acrescentar `'kind', v_row.kind,`.

Resto (checagem de org, `can_manage_api_tokens`, interseção de escopo, throttle de
`last_used_at`) permanece exatamente igual ao corpo vivo. Fechar com:

```sql
REVOKE ALL ON FUNCTION public.validate_api_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_api_token(text) TO service_role;
```

- [ ] **Step 4: Aplicar e confirmar que passa**

Run: `supabase db reset`, repetir o teste.
Expected: `V1`, `V2` e o cenário de downgrade todos corretos.

- [ ] **Step 5: Fronteira de autenticação no gateway REST**

Em `supabase/functions/_shared/api/auth.ts`, dentro de `authenticateToken()`: logo depois de
confirmar `result.valid === true` (ou equivalente no fluxo atual da função) e antes de montar o
`AuthResult` de sucesso, adicionar a condição `result.kind !== 'api'` ao MESMO branch de falha que
hoje trata `!result.valid` — mesma mensagem/caminho de retorno, para não revelar que o token existe
mas é do tipo errado.

- [ ] **Step 6: Teste Deno da fronteira**

No arquivo localizado (ou criado) no Step "Files" acima, adicionar:

```ts
Deno.test("authenticateToken rejects a token of kind 'mcp'", async () => {
  // mock de validate_api_token devolvendo { valid: true, kind: 'mcp', ... }
  // assert: authenticateToken() devolve a MESMA falha que para { valid: false }
})
```

(nome exato do teste e estrutura do mock seguem o padrão já usado nos testes vizinhos deste mesmo
arquivo — localizar com `grep -n "Deno.test" supabase/functions/_shared/api/*.test.ts` antes de
escrever.)

- [ ] **Step 7: Rodar os testes Deno**

Run: `cd supabase/functions && deno test _shared/api/` (ou o arquivo específico)
Expected: todos passam, incluindo o novo.

- [ ] **Step 8: Commit**

```bash
git add supabase/migrations/613_mcp_connections.sql supabase/tests/mcp_connections_test.sql supabase/functions/_shared/api/auth.ts supabase/functions/_shared/api/*.test.ts
git commit -m "feat(mcp): validate_api_token devolve kind; gateway REST rejeita conexao MCP"
```

---

### Task 5: Interruptor global (`mcp_config`) + liga/desliga por org

**Files:**
- Modify: `supabase/migrations/613_mcp_connections.sql` (append)
- Modify: `supabase/tests/mcp_connections_test.sql` (append, Seção 4)

**Interfaces:**
- Produces: tabela `public.mcp_config` (singleton, padrão idêntico a `site_enrich_config`,
  migration `607_site_enrich_phase3.sql:23-30`): `id boolean PRIMARY KEY DEFAULT true CHECK (id)`,
  `enabled boolean NOT NULL DEFAULT false`, `effective_at timestamptz`, `early_org_ids uuid[] NOT
  NULL DEFAULT '{}'`, `updated_at timestamptz NOT NULL DEFAULT now()`; tabela append-only
  `public.mcp_config_events` (mesmo padrão de `site_enrich_config_events`); coluna
  `public.organizations.mcp_disabled_at timestamptz` (NULL = habilitado); função
  `public.mcp_enabled_for(p_org_id uuid) RETURNS boolean`; função `public.mcp_set_config(p_enabled
  boolean, p_effective_at timestamptz DEFAULT NULL, p_early_org_ids uuid[] DEFAULT NULL, p_open_now
  boolean DEFAULT false) RETURNS void` — **platform-admin only** (via `public.is_platform_admin()`,
  já usada por outras RPCs administrativas do projeto).

- [ ] **Step 1: Escrever o teste (vai falhar)**

Seção 4:

```sql
-- G1: 1 linha, desligado por padrão
INSERT INTO _r VALUES ('G1 config singleton 1 linha', (SELECT count(*) FROM public.mcp_config) = 1);
INSERT INTO _r VALUES ('G2 desligado por padrao', NOT public.mcp_enabled_for(v_org_pro));

-- ligar globalmente (v_admin = conta de teste de plataforma; checar como simular
-- is_platform_admin() via `grep -n "is_platform_admin" supabase/migrations/*.sql` antes de escrever)
SET LOCAL ROLE authenticated;
PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin)::text, true);
PERFORM public.mcp_set_config(true, NULL, NULL, true); -- p_open_now
RESET ROLE;

INSERT INTO _r VALUES ('G3 habilitado para org pro', public.mcp_enabled_for(v_org_pro));
INSERT INTO _r VALUES ('G4 bloqueado para org basico (limite 0)', NOT public.mcp_enabled_for(v_org_basico));

UPDATE public.organizations SET mcp_disabled_at = now() WHERE id = v_org_pro;
INSERT INTO _r VALUES ('G5 desligado por org vence o global', NOT public.mcp_enabled_for(v_org_pro));

-- G6: não-admin não pode mexer no interruptor global
SET LOCAL ROLE authenticated;
PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user)::text, true);
BEGIN
  PERFORM public.mcp_set_config(true);
  INSERT INTO _r VALUES ('G6 nao-admin bloqueado', false);
EXCEPTION WHEN insufficient_privilege THEN
  INSERT INTO _r VALUES ('G6 nao-admin bloqueado', true);
END;
RESET ROLE;
```

- [ ] **Step 2: Rodar e confirmar que falha**

Expected: erro `relation "mcp_config" does not exist`.

- [ ] **Step 3: Escrever o schema e as funções**

Em `613_mcp_connections.sql`, espelhando `607_site_enrich_phase3.sql:23-51` (tabelas + grants +
comentários, trocando `site_enrich` por `mcp`):

```sql
CREATE TABLE IF NOT EXISTS public.mcp_config (
  id            boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled       boolean NOT NULL DEFAULT false,
  effective_at  timestamptz,
  early_org_ids uuid[] NOT NULL DEFAULT '{}',
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.mcp_config (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.mcp_config_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enabled         boolean NOT NULL,
  effective_at    timestamptz,
  early_org_count integer NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mcp_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_config_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mcp_config FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.mcp_config_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.mcp_config TO service_role;
GRANT SELECT ON public.mcp_config_events TO service_role;

COMMENT ON TABLE public.mcp_config IS
  'Interruptor único do servidor MCP: enabled + vigência (effective_at) + organizações antecipadas. Só muda por mcp_set_config.';
COMMENT ON TABLE public.mcp_config_events IS 'Trilha append-only das mudanças do interruptor (estado, sem dado pessoal).';

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS mcp_disabled_at timestamptz;
COMMENT ON COLUMN public.organizations.mcp_disabled_at IS
  'Desligado explicitamente pelo owner/admin da org via set_mcp_enabled(false). NULL = habilitado (se o global e o plano permitirem).';

CREATE OR REPLACE FUNCTION public.mcp_enabled_for(p_org_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_global_ok boolean;
  v_plan      text;
  v_disabled  timestamptz;
BEGIN
  SELECT c.enabled AND p_org_id IS NOT NULL
         AND (p_org_id = ANY (c.early_org_ids) OR (c.effective_at IS NOT NULL AND now() >= c.effective_at))
    INTO v_global_ok
    FROM public.mcp_config c WHERE c.id;

  IF NOT COALESCE(v_global_ok, false) THEN
    RETURN false;
  END IF;

  SELECT plan, mcp_disabled_at INTO v_plan, v_disabled
    FROM public.organizations WHERE id = p_org_id;

  RETURN v_plan IS NOT NULL
     AND v_disabled IS NULL
     AND public.get_org_resource_limit(p_org_id, 'mcp_connections') > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_enabled_for(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_enabled_for(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.mcp_set_config(
  p_enabled boolean,
  p_effective_at timestamptz DEFAULT NULL,
  p_early_org_ids uuid[] DEFAULT NULL,
  p_open_now boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Apenas administradores da plataforma podem alterar o interruptor do MCP'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_effective_at IS NOT NULL AND p_effective_at < now() AND NOT p_open_now THEN
    RAISE EXCEPTION 'effective_at no passado exige p_open_now => true (confirma abrir imediatamente)';
  END IF;

  UPDATE public.mcp_config SET
    enabled = p_enabled,
    effective_at = COALESCE(p_effective_at, effective_at),
    early_org_ids = COALESCE(p_early_org_ids, early_org_ids),
    updated_at = now()
  WHERE id = true;

  INSERT INTO public.mcp_config_events (enabled, effective_at, early_org_count)
  SELECT enabled, effective_at, cardinality(early_org_ids) FROM public.mcp_config WHERE id = true;
END;
$$;

REVOKE ALL ON FUNCTION public.mcp_set_config(boolean, timestamptz, uuid[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mcp_set_config(boolean, timestamptz, uuid[], boolean) TO authenticated, service_role;
```

- [ ] **Step 4: Aplicar e confirmar que passa**

Run: `supabase db reset`, repetir o teste.
Expected: `G1`–`G6` todos `t`.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/613_mcp_connections.sql supabase/tests/mcp_connections_test.sql
git commit -m "feat(mcp): interruptor global e por organizacao do servidor MCP"
```

---

### Task 6: RPCs de usuário (`get_mcp_status`, `set_mcp_enabled`, `create_mcp_connection`, `list_mcp_connections`)

**Files:**
- Modify: `supabase/migrations/613_mcp_connections.sql` (append, seção final + `NOTIFY pgrst`)
- Modify: `supabase/tests/mcp_connections_test.sql` (append, Seção 5 + verificação de grants)

**Interfaces:**
- Consumes: `mcp_enabled_for`, `get_org_resource_limit`, `api_profile_has_permission`
  (`can_manage_api_tokens`), `api_token_allowed_scopes()`, `api_profile_can_scope()`,
  `log_org_event`, `assert_org_payment_ok()` — todas existentes, sem alteração.
- Produces:
  - `get_mcp_status() RETURNS jsonb` → `{enabled, limit, used, plan}` da org do chamador
    (`auth.uid()`).
  - `set_mcp_enabled(p_enabled boolean) RETURNS void` — exige `can_manage_api_tokens` (mesma
    permissão de gerenciar tokens, a aba vive na mesma tela); grava
    `organizations.mcp_disabled_at = CASE WHEN p_enabled THEN NULL ELSE now() END` na org do
    chamador.
  - `create_mcp_connection(p_name text, p_scopes text[], p_expires_in_days integer DEFAULT NULL)
    RETURNS jsonb` — espelha `create_api_token` (`supabase/migrations/567_api_token_rpcs.sql:52-148`,
    lido nesta sessão) na MESMA ordem de validação, com 3 diferenças: checa `mcp_enabled_for(v_org)`
    logo após a checagem de permissão; chama `assert_org_payment_ok()` como 2ª instrução do corpo;
    usa prefixo `'dzp_mcp_'`, `kind='mcp'` no INSERT, `token_prefix := left(v_token, 16)`, e
    `action='mcp_connection_created'` no `log_org_event`.
  - `list_mcp_connections(p_include_revoked boolean DEFAULT false) RETURNS TABLE(id uuid, name
    text, token_prefix text, scopes text[], status text, created_at timestamptz, expires_at
    timestamptz, last_used_at timestamptz)` — espelha `list_api_tokens`, filtrado `kind = 'mcp'`.
  - **Reaproveitadas sem alteração** (não criar função nova): `revoke_api_token(p_token_id)` já
    funciona para conexões MCP (opera por `id`, não filtra `kind`); `list_grantable_api_scopes()`
    já reflete o que o dono pode conceder hoje, independente do tipo de credencial.

- [ ] **Step 1: Escrever o teste (vai falhar)**

Seção 5, como `authenticated` com a org em plano `'pro'` (global já ligado pela Task 5):

```sql
SET LOCAL ROLE authenticated;
PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner)::text, true);

INSERT INTO _r VALUES ('S1 status inicial', (public.get_mcp_status() = jsonb_build_object('enabled', true, 'limit', 3, 'used', 0, 'plan', 'pro')));

v_result := public.create_mcp_connection('agente-1', ARRAY['leads:read']);
INSERT INTO _r VALUES ('C1 token comeca com dzp_mcp_', left(v_result->>'token', 8) = 'dzp_mcp_');
INSERT INTO _r VALUES ('C2 status used=1', (public.get_mcp_status()->>'used')::int = 1);

UPDATE public.organizations SET mcp_disabled_at = now() WHERE id = v_org_pro;
BEGIN
  PERFORM public.create_mcp_connection('agente-2', ARRAY['leads:read']);
  INSERT INTO _r VALUES ('C3 bloqueado com mcp desligado na org', false);
EXCEPTION WHEN OTHERS THEN
  INSERT INTO _r VALUES ('C3 bloqueado com mcp desligado na org', true);
END;
UPDATE public.organizations SET mcp_disabled_at = NULL WHERE id = v_org_pro;

INSERT INTO _r VALUES ('L1 lista so mcp',
  (SELECT count(*) FROM public.list_mcp_connections()) = 1
  AND NOT EXISTS (SELECT 1 FROM public.list_mcp_connections() WHERE name = 'api-1'));

PERFORM public.revoke_api_token((v_result->>'id')::uuid);
INSERT INTO _r VALUES ('R1 revoke_api_token funciona pra mcp', (public.get_mcp_status()->>'used')::int = 0);

-- E1: não-owner não pode mexer no toggle da própria org
PERFORM set_config('request.jwt.claims', json_build_object('sub', v_member_comum)::text, true);
BEGIN
  PERFORM public.set_mcp_enabled(false);
  INSERT INTO _r VALUES ('E1 membro comum bloqueado', false);
EXCEPTION WHEN insufficient_privilege THEN
  INSERT INTO _r VALUES ('E1 membro comum bloqueado', true);
END;
RESET ROLE;
```

(Localizar, via `grep -n "assert_org_payment_ok\|payment_gate" supabase/tests/*.sql
supabase/migrations/593*`, como um teste SQL existente simula uma org com assinatura
inadimplente/cancelada, e replicar o mesmo cenário aqui como um check adicional: `create_mcp_connection`
deve ser bloqueada do mesmo jeito que `create_api_token` já é.)

- [ ] **Step 2: Rodar e confirmar que falha**

Expected: `function public.get_mcp_status() does not exist`.

- [ ] **Step 3: Escrever as 4 funções**

Em `613_mcp_connections.sql`:

```sql
CREATE OR REPLACE FUNCTION public.get_mcp_status()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_org   uuid;
  v_plan  text;
  v_used  integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pr.org_id, o.plan INTO v_org, v_plan
    FROM public.profiles pr JOIN public.organizations o ON o.id = pr.org_id
   WHERE pr.id = v_uid;

  SELECT count(*) INTO v_used
    FROM public.api_tokens
   WHERE org_id = v_org AND kind = 'mcp' AND revoked_at IS NULL
     AND (expires_at IS NULL OR expires_at > now());

  RETURN jsonb_build_object(
    'enabled', public.mcp_enabled_for(v_org),
    'limit', public.get_org_resource_limit(v_org, 'mcp_connections'),
    'used', v_used,
    'plan', v_plan
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_mcp_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_mcp_status() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_mcp_enabled(p_enabled boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_org   uuid;
  v_role  text;
  v_perms jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pr.org_id, pr.role, pr.permissions INTO v_org, v_role, v_perms
    FROM public.profiles pr WHERE pr.id = v_uid;

  IF NOT public.api_profile_has_permission(v_role, v_perms, 'can_manage_api_tokens') THEN
    RAISE EXCEPTION 'Você não tem permissão para gerenciar a conexão MCP'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.organizations
     SET mcp_disabled_at = CASE WHEN p_enabled THEN NULL ELSE now() END
   WHERE id = v_org;
END;
$$;

REVOKE ALL ON FUNCTION public.set_mcp_enabled(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_mcp_enabled(boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_mcp_connection(
  p_name text,
  p_scopes text[],
  p_expires_in_days integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_org      uuid;
  v_role     text;
  v_perms    jsonb;
  v_name     text;
  v_scopes   text[];
  v_scope    text;
  v_expires  timestamptz;
  v_token    text;
  v_prefix   text;
  v_hash     text;
  v_id       uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.assert_org_payment_ok();

  SELECT pr.org_id, pr.role, pr.permissions INTO v_org, v_role, v_perms
    FROM public.profiles pr WHERE pr.id = v_uid;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado';
  END IF;

  IF NOT public.api_profile_has_permission(v_role, v_perms, 'can_manage_api_tokens') THEN
    RAISE EXCEPTION 'Você não tem permissão para gerenciar conexões MCP'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT public.mcp_enabled_for(v_org) THEN
    RAISE EXCEPTION 'Conexões MCP não estão disponíveis para esta organização no momento.';
  END IF;

  v_name := btrim(coalesce(p_name, ''));
  IF char_length(v_name) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Nome da conexão deve ter entre 1 e 100 caracteres';
  END IF;

  SELECT array_agg(DISTINCT s ORDER BY s) INTO v_scopes
    FROM unnest(coalesce(p_scopes, ARRAY[]::text[])) AS s;
  IF v_scopes IS NULL OR cardinality(v_scopes) = 0 THEN
    RAISE EXCEPTION 'Selecione ao menos um escopo';
  END IF;

  FOREACH v_scope IN ARRAY v_scopes LOOP
    IF NOT (v_scope = ANY (public.api_token_allowed_scopes())) THEN
      RAISE EXCEPTION 'Escopo inválido: %', v_scope;
    END IF;
    IF NOT public.api_profile_can_scope(v_role, v_perms, v_scope) THEN
      RAISE EXCEPTION 'Você não tem permissão para conceder o escopo %', v_scope
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;

  IF p_expires_in_days IS NOT NULL THEN
    IF p_expires_in_days < 1 OR p_expires_in_days > 3650 THEN
      RAISE EXCEPTION 'Expiração deve ser entre 1 e 3650 dias (ou sem expiração)';
    END IF;
    v_expires := now() + make_interval(days => p_expires_in_days);
  END IF;

  v_token  := 'dzp_mcp_' || encode(extensions.gen_random_bytes(32), 'hex');
  v_prefix := left(v_token, 16);
  v_hash   := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');

  INSERT INTO public.api_tokens (org_id, created_by, name, token_prefix, token_hash, scopes, expires_at, kind)
  VALUES (v_org, v_uid, v_name, v_prefix, v_hash, v_scopes, v_expires, 'mcp')
  RETURNING id INTO v_id;

  PERFORM public.log_org_event(
    v_org, v_uid, 'mcp_connection_created', v_name,
    jsonb_build_object('connection_id', v_id, 'token_prefix', v_prefix, 'scopes', v_scopes, 'expires_at', v_expires)
  );

  RETURN jsonb_build_object(
    'id', v_id,
    'token', v_token,
    'token_prefix', v_prefix,
    'name', v_name,
    'scopes', to_jsonb(v_scopes),
    'expires_at', v_expires,
    'organization_id', v_org
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_mcp_connection(text, text[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_mcp_connection(text, text[], integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_mcp_connections(p_include_revoked boolean DEFAULT false)
RETURNS TABLE(
  id uuid, name text, token_prefix text, scopes text[], status text,
  created_at timestamptz, expires_at timestamptz, last_used_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_org  uuid;
  v_role text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pr.org_id, pr.role INTO v_org, v_role FROM public.profiles pr WHERE pr.id = v_uid;

  RETURN QUERY
  SELECT t.id, t.name, t.token_prefix, t.scopes,
         CASE WHEN t.revoked_at IS NOT NULL THEN 'revoked'
              WHEN t.expires_at IS NOT NULL AND t.expires_at <= now() THEN 'expired'
              ELSE 'active' END,
         t.created_at, t.expires_at, t.last_used_at
    FROM public.api_tokens t
   WHERE t.org_id = v_org AND t.kind = 'mcp'
     AND (p_include_revoked OR t.revoked_at IS NULL)
     AND (v_role IN ('owner','admin') OR t.created_by = v_uid)
   ORDER BY t.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_mcp_connections(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_mcp_connections(boolean) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
```

- [ ] **Step 4: Aplicar e confirmar que passa**

Run: `supabase db reset`, repetir o teste.
Expected: `S1`, `C1`–`C3`, `L1`, `R1`, `E1` todos corretos.

- [ ] **Step 5: Verificação de grants (as 4 roles, todo objeto novo)**

Adicionar ao arquivo de teste uma seção final checando `has_function_privilege`/
`has_table_privilege` para `anon`, `authenticated`, `public` (PUBLIC) e `service_role` em: `mcp_config`,
`mcp_config_events`, `mcp_enabled_for`, `mcp_set_config`, `enforce_mcp_connections_limit`,
`get_mcp_status`, `set_mcp_enabled`, `create_mcp_connection`, `list_mcp_connections` — confirmando
que só `service_role` executa as internas, só `authenticated`+`service_role` executam as 4 RPCs de
usuário, e `anon`/`PUBLIC` não têm nada.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/613_mcp_connections.sql supabase/tests/mcp_connections_test.sql
git commit -m "feat(mcp): RPCs de conexao MCP (status, liga/desliga, criar, listar)"
```

---

## Nota de deploy (não é uma task — passo humano, fora deste ambiente)

Este ambiente de execução não tem acesso SSH/credenciais à VPS de produção. Depois que todas as
tasks acima estiverem verdes localmente (stack Docker + `supabase db reset` + suíte de teste SQL +
`deno test`), a aplicação real em produção segue o runbook existente
(`docs/runbooks/deploy-backend-vps.md`):

1. Copiar `613_mcp_connections.sql` pro servidor.
2. Dry-run: `psql <produção> -c "BEGIN;" ` + colar a migration + colar
   `supabase/tests/mcp_connections_test.sql` a partir do primeiro bloco de setup + `ROLLBACK;` —
   conferir que toda a tabela `_r` sai `t` contra o banco de produção real (não só o local).
3. Conferir `has_function_privilege`/`has_column_privilege` nas 4 roles, ao vivo, como o padrão do
   projeto exige — nunca confiar só no texto da migration.
4. Só então aplicar de verdade (`COMMIT`), e atualizar `_shared/api/auth.ts` no servidor (lembrando
   que `_shared/` precisa subir ANTES de qualquer `index.ts` que dependa dele — não é o caso aqui
   ainda, já que o transporte MCP em si é um plano futuro).

## Definition of Done

Esta task só fecha quando: (a) todos os Steps acima passam localmente; (b) um `security-reviewer` e
um `database-reviewer` rodarem sobre o diff (migration + `auth.ts`) e **todo achado MAJOR/MINOR**
for corrigido e confirmado numa nova rodada — nunca deixado como dívida técnica (regra do projeto,
`CLAUDE.md`).
