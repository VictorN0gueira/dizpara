# WhatsApp API Oficial — Fase 0 (Fundação de Dados e Credenciais) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Criar a fundação de schema e credenciais para o segundo provedor de WhatsApp (API oficial da Meta) sem tocar em nenhum código que já roda em produção — puramente aditivo.

**Architecture:** Ver `docs/superpowers/specs/2026-09-17-whatsapp-api-oficial-design.md` (spec completa). Resumo: `whatsapp_instances` ganha `provider` + colunas da Meta; token da Meta segue o mesmo padrão de Vault de `evolution_key` (migration 085); 3 tabelas novas (`whatsapp_templates`, `whatsapp_official_usage_log`, `whatsapp_conversation_prices`); segredos globais da plataforma são env vars (não Vault), documentados em `docs/ENV.md`.

**Tech Stack:** PostgreSQL (Supabase self-hosted) via migrations SQL; Deno Edge Functions (nenhuma nova nesta fase); documentação em Markdown.

---

### Task 1: Migration 515 — `whatsapp_instances` ganha `provider` + colunas da Meta + Vault do token

**Files:**
- Create: `supabase/migrations/515_whatsapp_instances_meta_official_provider.sql`

**Contexto:** `whatsapp_instances` foi criada em `001_initial.sql:73-85` com `evolution_url text not null` e `evolution_key text not null`. A migration 085 (`supabase/migrations/085_vault_credentials.sql`) já implementa o padrão de Vault pra `evolution_key`: trigger `BEFORE INSERT OR UPDATE OF evolution_key` que move o valor pra `vault.secrets` e zera a coluna, RPC `get_evolution_key(p_instance_id)` que lê `vault.decrypted_secrets` com fallback pro valor bruto. Vamos replicar esse padrão EXATAMENTE para um token da Meta, com uma correção deliberada nos grants (ver Step 3).

- [x] **Step 1: Escrever o `ALTER TABLE` com as colunas novas e o `DROP NOT NULL`**

Conteúdo do arquivo `supabase/migrations/515_whatsapp_instances_meta_official_provider.sql`:

```sql
-- Migration 515 — Fase 0 da integração com a API oficial do WhatsApp (Meta
-- Cloud API via Embedded Signup, modelo Tech Provider). Ver
-- docs/superpowers/specs/2026-09-17-whatsapp-api-oficial-design.md.
--
-- whatsapp_instances ganha um segundo provedor possível. `provider` default
-- 'evolution' garante que toda linha existente continua correta sem
-- backfill nenhum. evolution_url/evolution_key eram NOT NULL desde
-- 001_initial.sql (só existia Evolution) -- uma instância oficial não tem
-- nenhum dos dois, então o DROP NOT NULL é obrigatório: sem ele o INSERT de
-- uma instância oficial falha.
ALTER TABLE public.whatsapp_instances
  ADD COLUMN provider text NOT NULL DEFAULT 'evolution'
    CHECK (provider IN ('evolution', 'meta_official')),
  ADD COLUMN waba_id text,
  ADD COLUMN phone_number_id text,
  ADD COLUMN display_phone_number text,
  ADD COLUMN meta_access_token text,
  ADD COLUMN meta_token_vault_id uuid,
  ADD COLUMN meta_token_expires_at timestamptz,
  ADD COLUMN quality_rating text,
  ADD COLUMN messaging_limit_tier text,
  ALTER COLUMN evolution_url DROP NOT NULL,
  ALTER COLUMN evolution_key DROP NOT NULL;

COMMENT ON COLUMN public.whatsapp_instances.provider IS
  'evolution = WhatsApp Web automatizado (self-hosted); meta_official = API oficial da Meta via Embedded Signup (Tech Provider, cliente é dono da WABA)';
COMMENT ON COLUMN public.whatsapp_instances.meta_access_token IS
  'Efêmero -- trigger whatsapp_instance_meta_token_vault_sync move pro Vault e zera esta coluna, igual evolution_key (migration 085)';
```

- [x] **Step 2: Adicionar o trigger de Vault pro token da Meta**

Adicionar ao MESMO arquivo, logo após o `ALTER TABLE`:

```sql
-- Réplica exata do padrão de trg_whatsapp_instance_vault_sync (085) pro
-- token da Meta -- mesma mecânica: intercepta o valor em texto puro, cria
-- ou atualiza o secret no Vault, zera a coluna.
CREATE OR REPLACE FUNCTION public.trg_whatsapp_instance_meta_token_vault_sync()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.meta_access_token IS NOT NULL AND NEW.meta_access_token != '' THEN
    IF TG_OP = 'UPDATE' AND OLD.meta_token_vault_id IS NOT NULL THEN
      PERFORM vault.update_secret(OLD.meta_token_vault_id, NEW.meta_access_token, NULL, NULL, NULL);
      NEW.meta_token_vault_id := OLD.meta_token_vault_id;
    ELSE
      NEW.meta_token_vault_id := vault.create_secret(
        NEW.meta_access_token,
        'meta_token_' || NEW.id::text,
        'Meta WhatsApp access token -- instance ' || NEW.id::text
      );
    END IF;
    NEW.meta_access_token := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS whatsapp_instance_meta_token_vault_sync ON public.whatsapp_instances;
CREATE TRIGGER whatsapp_instance_meta_token_vault_sync
BEFORE INSERT OR UPDATE OF meta_access_token ON public.whatsapp_instances
FOR EACH ROW EXECUTE FUNCTION public.trg_whatsapp_instance_meta_token_vault_sync();
```

- [x] **Step 3: Adicionar a RPC de leitura do token, com grants CORRIGIDOS (não copiar o `REVOKE` antigo)**

Adicionar ao MESMO arquivo:

```sql
-- Retorna o token da Meta desencriptado -- só pra Edge Functions via
-- service_role (nunca chamado com JWT de usuário comum). Mesma forma de
-- get_evolution_key (085), MAS o REVOKE abaixo nomeia PUBLIC, anon e
-- authenticated explicitamente -- get_evolution_key/get_smtp_password
-- originais só faziam "REVOKE ALL ... FROM PUBLIC", e o CLAUDE.md deste
-- projeto documenta que isso já foi um no-op real (ALTER DEFAULT PRIVILEGES
-- concede EXECUTE direto pra anon/authenticated, não via o pseudo-role
-- PUBLIC). Esta função nova já nasce com a forma corrigida -- não repetir
-- o gap antigo.
CREATE OR REPLACE FUNCTION public.get_meta_token(p_instance_id UUID)
RETURNS TEXT
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT decrypted_secret::TEXT
  FROM vault.decrypted_secrets
  WHERE id = (
    SELECT meta_token_vault_id FROM public.whatsapp_instances WHERE id = p_instance_id
  );
$$;

REVOKE ALL ON FUNCTION public.get_meta_token(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_meta_token(UUID) TO service_role;
```

- [x] **Step 4: Dry-run local (sem produção ainda) e commit**

Este projeto não tem banco local de desenvolvimento configurado neste plano — a validação de sintaxe/lógica acontece via dry-run em produção na Task 4 (gated). Por enquanto, revisar o SQL visualmente contra os 3 checkpoints: (a) toda coluna nova tem tipo e, quando fizer sentido, `CHECK`; (b) o trigger só dispara `BEFORE INSERT OR UPDATE OF meta_access_token` (não em todo UPDATE da tabela); (c) o `REVOKE` nomeia as 3 roles.

```bash
git add supabase/migrations/515_whatsapp_instances_meta_official_provider.sql
git commit -m "$(cat <<'EOF'
feat(whatsapp): adiciona provider e colunas da API oficial em whatsapp_instances

Fase 0 da integracao com a API oficial do WhatsApp (Meta Cloud API via
Embedded Signup, modelo Tech Provider). whatsapp_instances ganha
provider (default 'evolution', sem backfill necessario), colunas de
WABA/telefone/qualidade, e um token de acesso seguindo o mesmo padrao
de Vault ja usado por evolution_key (migration 085) -- com o REVOKE da
RPC de leitura ja nascendo na forma corrigida (nomeando PUBLIC, anon e
authenticated), nao repetindo o gap documentado no CLAUDE.md do projeto.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Migration 516 — 3 tabelas novas (`whatsapp_templates`, `whatsapp_official_usage_log`, `whatsapp_conversation_prices`)

**Files:**
- Create: `supabase/migrations/516_whatsapp_official_tables.sql`

**Contexto:** Padrão de RLS de `whatsapp_instances` confirmado em `145_whatsapp_instances_messages_campaign_steps_admin_write.sql:30-61`: leitura por `org_id = public.my_org_id()`, escrita restrita por `public.my_org_role() IN ('owner', 'admin')`. Padrão de log de custo confirmado em `464_ai_usage_monitoring.sql`: `SECURITY DEFINER`/`is_platform_admin()` pra função agregadora, `GRANT INSERT ... TO service_role` na tabela (só Edge Function grava).

- [x] **Step 1: `whatsapp_templates`**

```sql
-- Migration 516 — 3 tabelas novas da Fase 0 (WhatsApp API Oficial). Ver
-- docs/superpowers/specs/2026-09-17-whatsapp-api-oficial-design.md.
--
-- Estúdio de templates -- o corpo funcional (submissão pra Meta, mapeamento
-- de variável) é construído na Fase 4; aqui só o schema, seguindo o mesmo
-- padrão de RLS de whatsapp_instances (org lê os próprios, só owner/admin
-- escreve).
CREATE TABLE public.whatsapp_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
  meta_template_id text,
  name text NOT NULL,
  language text NOT NULL DEFAULT 'pt_BR',
  category text NOT NULL CHECK (category IN ('MARKETING', 'UTILITY', 'AUTHENTICATION')),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending', 'approved', 'rejected', 'paused', 'disabled')),
  rejection_reason text,
  components jsonb NOT NULL DEFAULT '[]'::jsonb,
  variable_map jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  synced_at timestamptz
);
CREATE INDEX idx_whatsapp_templates_org ON public.whatsapp_templates (org_id);
CREATE INDEX idx_whatsapp_templates_instance ON public.whatsapp_templates (instance_id);

ALTER TABLE public.whatsapp_templates ENABLE ROW LEVEL SECURITY;

CREATE POLICY "whatsapp_templates_read_org" ON public.whatsapp_templates
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id());

CREATE POLICY "whatsapp_templates_insert_admin" ON public.whatsapp_templates
  FOR INSERT TO authenticated
  WITH CHECK (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));

CREATE POLICY "whatsapp_templates_update_admin" ON public.whatsapp_templates
  FOR UPDATE TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'))
  WITH CHECK (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));

CREATE POLICY "whatsapp_templates_delete_admin" ON public.whatsapp_templates
  FOR DELETE TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));

REVOKE ALL ON public.whatsapp_templates FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_templates TO authenticated;
GRANT ALL ON public.whatsapp_templates TO service_role;
```

- [x] **Step 2: `whatsapp_official_usage_log`**

Adicionar ao MESMO arquivo:

```sql
-- Metering de custo real da API oficial -- espelha ai_usage_log (migration
-- 464), MAS com uma diferença deliberada: ai_usage_log é ferramenta
-- interna só-admin; aqui a própria org precisa ver quanto está gastando
-- (decisão de produto da Fase 5, "cliente ciente de quanto vai pagar"),
-- então a policy de leitura inclui a própria org, não só is_platform_admin().
CREATE TABLE public.whatsapp_official_usage_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  instance_id uuid REFERENCES public.whatsapp_instances(id) ON DELETE SET NULL,
  conversation_id text,
  category text NOT NULL CHECK (category IN ('MARKETING', 'UTILITY', 'AUTHENTICATION', 'SERVICE')),
  country text,
  cost_usd numeric(14, 8) NOT NULL DEFAULT 0,
  billable boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_whatsapp_official_usage_log_created ON public.whatsapp_official_usage_log (created_at DESC);
CREATE INDEX idx_whatsapp_official_usage_log_org ON public.whatsapp_official_usage_log (org_id, created_at DESC);

ALTER TABLE public.whatsapp_official_usage_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "whatsapp_official_usage_log_read_org_or_admin" ON public.whatsapp_official_usage_log
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id() OR public.is_platform_admin());

REVOKE ALL ON public.whatsapp_official_usage_log FROM anon;
GRANT SELECT ON public.whatsapp_official_usage_log TO authenticated;
GRANT INSERT ON public.whatsapp_official_usage_log TO service_role;
```

- [x] **Step 3: `whatsapp_conversation_prices`**

Adicionar ao MESMO arquivo:

```sql
-- Tabela de preço por categoria de conversa/país, importada à mão -- a
-- Meta não expõe API de cotação em tempo real. Só-admin (configuração
-- global da plataforma, não por-org).
CREATE TABLE public.whatsapp_conversation_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country text NOT NULL,
  category text NOT NULL CHECK (category IN ('MARKETING', 'UTILITY', 'AUTHENTICATION', 'SERVICE')),
  price_usd numeric(10, 6) NOT NULL,
  effective_from date NOT NULL DEFAULT CURRENT_DATE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (country, category, effective_from)
);

ALTER TABLE public.whatsapp_conversation_prices ENABLE ROW LEVEL SECURITY;

CREATE POLICY "whatsapp_conversation_prices_read_authenticated" ON public.whatsapp_conversation_prices
  FOR SELECT TO authenticated
  USING (true);

REVOKE ALL ON public.whatsapp_conversation_prices FROM anon;
GRANT SELECT ON public.whatsapp_conversation_prices TO authenticated;
GRANT ALL ON public.whatsapp_conversation_prices TO service_role;
```

**Nota:** leitura liberada pra todo `authenticated` (não filtrado por org) porque é tabela de preço público da Meta, igual pra todo mundo — não é dado de nenhuma org específica. Confirmar esse raciocínio no self-review antes de aplicar.

- [x] **Step 4: Verificar e commitar**

Revisar visualmente: as 3 tabelas têm RLS habilitada, nenhuma tem policy de `INSERT`/`UPDATE`/`DELETE` liberada pra `authenticated` além do que a Task exige (`whatsapp_templates` é a única com escrita de usuário, restrita a owner/admin).

```bash
git add supabase/migrations/516_whatsapp_official_tables.sql
git commit -m "$(cat <<'EOF'
feat(whatsapp): cria tabelas de templates, metering e precos da API oficial

Fase 0 da integracao com a API oficial do WhatsApp. 3 tabelas novas:
whatsapp_templates (estudio de templates, RLS igual whatsapp_instances),
whatsapp_official_usage_log (metering de custo real, espelha
ai_usage_log mas com leitura liberada pra propria org -- decisao de
produto de transparencia de custo), whatsapp_conversation_prices
(tabela de preco publico da Meta, importada a mao, leitura liberada
pra qualquer authenticated).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Documentar as novas variáveis de ambiente

**Files:**
- Modify: `docs/ENV.md`

**Contexto:** `docs/ENV.md:41-45` já documenta o padrão pra segredo global de integração externa (`EVOLUTION_API_URL`/`EVOLUTION_API_KEY`, `OPENAI_API_KEY`) — variável de ambiente do runtime Deno, nunca em `.env.example`, configurada direto no Docker/Easypanel. As variáveis da Meta seguem o mesmo padrão. Esta tarefa é só documentação — nenhuma variável é configurada de verdade no servidor ainda (isso acontece na Fase 1, quando o código que as usa existir).

- [x] **Step 1: Adicionar a seção de variáveis da Meta em `docs/ENV.md`**

Localizar a tabela "### Integrações externas" (linha ~41-45 do arquivo atual) e adicionar logo abaixo da linha de `EVOLUTION_API_URL`/`EVOLUTION_API_KEY`:

```markdown
| `META_APP_ID` | `meta-embedded-signup-callback` (Fase 1) | Não é segredo -- o SDK JS da Meta expõe isso no navegador de qualquer forma. Espelhado no frontend como `VITE_META_APP_ID` |
| `META_APP_SECRET` | `meta-embedded-signup-callback`, `meta-whatsapp-webhook`, `meta-token-refresh` (Fase 1/2/3) | **Segredo real** -- troca `code` por token do Embedded Signup e valida a assinatura HMAC do webhook. Nunca no frontend |
| `META_WEBHOOK_VERIFY_TOKEN` | `meta-whatsapp-webhook` (Fase 3) | Segredo escolhido por nós, usado só no handshake `GET` de verificação do webhook |
| `META_GRAPH_VERSION` | Todo código que chama a Graph API (Fase 2+) | Ex. `v21.0` -- não é segredo, só fixa a versão da API pra evitar quebra por mudança de default |
```

E na tabela do Frontend (`### Frontend`, topo do arquivo, logo abaixo de `VITE_SENTRY_DSN`/`VITE_APP_VERSION`):

```markdown
| `VITE_META_APP_ID` | Não* | Botão "Conectar WhatsApp Oficial" (Fase 6) | Espelho público de `META_APP_ID` -- inicializa o SDK JS da Meta no navegador |
| `VITE_META_EMBEDDED_SIGNUP_CONFIG_ID` | Não* | Botão "Conectar WhatsApp Oficial" (Fase 6) | `1088441526919816` -- Configuration ID do Embedded Signup, criado no painel da Meta em 2026-09-17 |
```

(`Não*` = não obrigatória enquanto a Fase 6 não existir; passa a ser obrigatória quando o botão de conectar for construído.)

- [x] **Step 2: Commitar**

```bash
git add docs/ENV.md
git commit -m "$(cat <<'EOF'
docs: documenta variaveis de ambiente da integracao com a API oficial do WhatsApp

Fase 0 -- variaveis ainda nao configuradas no servidor (nenhum codigo
as usa ainda), documentadas com a fase em que cada uma passa a ser
necessaria, seguindo o mesmo padrao ja usado por EVOLUTION_API_URL/
EVOLUTION_API_KEY em docs/ENV.md.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Aplicação em produção

**Files:** nenhum arquivo novo — só aplicação das migrations 515/516 e verificação.

- [x] **Step 1: Travar e pedir confirmação explícita do usuário**

Antes de qualquer ação real em produção, perguntar ao usuário nesta conversa e aguardar confirmação explícita (ex. "pode") — mesmo padrão de gate usado em todos os blocos anteriores desta sessão. Não prosseguir por conta própria.

- [x] **Step 2: Dry-run das duas migrations via SSH**

`BEGIN;` + colar o conteúdo de `515_whatsapp_instances_meta_official_provider.sql` + `516_whatsapp_official_tables.sql` + `ROLLBACK;` — confirmar que ambas aplicam sem erro antes de qualquer aplicação real. Prestar atenção especial ao `ALTER COLUMN ... DROP NOT NULL` (não deveria falhar nunca, mas confirmar mesmo assim) e ao `CREATE POLICY` (nomes de policy não podem colidir com nada existente).

- [x] **Step 3: Aplicar de verdade**

Antes do `ALTER TABLE` de verdade em produção, rodar na mesma sessão/transação:

```sql
SET lock_timeout = '5s';
```

O `ADD COLUMN provider ... DEFAULT` sozinho é metadata-only, mas o `CHECK` colado na mesma cláusula do `ALTER TABLE` (migration 515) exige varredura de validação sob lock `ACCESS EXCLUSIVE` — se alguma transação já segurar lock na tabela (comum aqui, com os motores de disparo tocando `whatsapp_instances` o tempo todo), toda query nova (inclusive um SELECT simples) entra na fila atrás do `ALTER TABLE`. Com `lock_timeout` baixo, o `ALTER TABLE` falha rápido (e pode ser tentado de novo) em vez de enfileirar tudo atrás dele indefinidamente.

Aplicar as duas migrations em sequência (515 antes de 516 — 516 não depende de 515, mas seguir a ordem numérica é mais simples de rastrear).

- [x] **Step 4: Verificar grants ao vivo**

```sql
SELECT has_function_privilege('anon', 'get_meta_token(uuid)', 'execute');          -- esperado: false
SELECT has_function_privilege('authenticated', 'get_meta_token(uuid)', 'execute'); -- esperado: false
SELECT has_function_privilege('service_role', 'get_meta_token(uuid)', 'execute');  -- esperado: true
```

- [x] **Step 5: Teste funcional do trigger de Vault (org de teste, nunca org real)**

Usando a org `1ebf2337-4e4e-4180-839b-3da2a7218f77` ("DizPara Admin"):

```sql
-- Simula o JWT de um usuário da org de teste (padrão já usado nesta sessão inteira)
BEGIN;
SET LOCAL role authenticated;
SET LOCAL request.jwt.claim.sub = '<algum user_id membro de 1ebf2337-4e4e-4180-839b-3da2a7218f77>';

INSERT INTO whatsapp_instances (org_id, instance_name, provider, meta_access_token)
VALUES ('1ebf2337-4e4e-4180-839b-3da2a7218f77', 'teste-fase0-deletar', 'meta_official', 'token-de-teste-123')
RETURNING id, meta_access_token, meta_token_vault_id;
-- esperado: meta_access_token = NULL, meta_token_vault_id preenchido

SELECT get_meta_token('<id retornado acima>');
-- esperado: 'token-de-teste-123'

ROLLBACK; -- nunca deixar a linha de teste em produção
```

- [x] **Step 6: Confirmar que instâncias Evolution existentes não foram afetadas**

```sql
SELECT provider, count(*) FROM whatsapp_instances GROUP BY provider;
-- esperado: só 'evolution', com a contagem total igual à que existia antes
```

- [x] **Step 7: `pnpm build` local limpo**

Confirmar que nada no frontend quebrou (nenhum código toca as tabelas/colunas novas ainda, mas o build precisa continuar limpo).

- [x] **Step 8: Marcar o plano como concluído**

```bash
git add docs/superpowers/plans/2026-09-17-whatsapp-api-oficial-fase0-plan.md
git commit -m "$(cat <<'EOF'
docs: marca a Fase 0 (fundacao) da API oficial do WhatsApp como concluida

Migrations 515/516 aplicadas e verificadas em producao: grants do
get_meta_token corretos nas 3 roles, trigger de Vault testado
funcionalmente na org de teste, instancias Evolution existentes
intactas. Fase 1 (conexao via Embedded Signup) fica pra proximo plano.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
git push
```
