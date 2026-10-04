# Instalação — do zero

Guia completo pra subir uma instância nova do DizPara: Supabase self-hosted, as migrations, os 5 buckets de Storage, as Edge Functions e o frontend. Pensado tanto pra reproduzir produção (Easypanel) quanto pra rodar localmente via Docker Compose puro.

Pra **operar** uma instância já existente (deploy incremental, backup, incidente), use os runbooks em [docs/runbooks/](./runbooks/) — este documento é só o bootstrap inicial.

---

## 1. Supabase self-hosted

### 1.1 Pré-requisitos

- Servidor com Docker (ou Easypanel, que empacota isso)
- Domínio próprio (ex: `api.seudominio.com`) se for expor publicamente
- Acesso SSH ao servidor

### 1.2 Instalar o template

No Easypanel: **+ Serviço → Modelos → Supabase → Instalar**. Isso cria o `docker-compose` com Postgres, GoTrue (Auth), PostgREST, Realtime, Storage (MinIO), Kong (gateway), Studio e Edge Functions — e sobe tudo com senhas padrão, que você vai substituir no próximo passo.

Fora do Easypanel: use o [docker-compose oficial do Supabase self-hosted](https://github.com/supabase/supabase/tree/master/docker) como base.

### 1.3 Parar os containers e limpar o volume do Postgres

> **Por quê:** o Postgres grava a senha no disco na primeira inicialização. Mudar `POSTGRES_PASSWORD` depois não atualiza a senha já gravada — o container fica com uma senha e a env com outra.

```bash
docker ps | grep supabase   # confirmar que pararam

# Achar o volume de dados do Postgres
docker inspect $(docker ps -a | grep -i postgres | awk '{print $1}' | head -1)
# procure "Source": ".../volumes/db/data" na saída

rm -rf <caminho-do-Source-acima>
```

### 1.4 Gerar as chaves JWT

Em [jwt.io](https://jwt.io), aba **JWT Encoder**:

**ANON_KEY** — Header `{"alg":"HS256","typ":"JWT"}`, Payload:
```json
{ "role": "anon", "iss": "supabase", "iat": 1741769200, "exp": 1899535600 }
```
Secret: o valor que você vai usar em `JWT_SECRET`. **"BASE64URL ENCODED" desligado.**

**SERVICE_ROLE_KEY** — mesmo processo, `"role": "service_role"`.

> ⚠️ As duas chaves precisam nascer do **mesmo** `JWT_SECRET`. Trocar o secret e regenerar só uma delas quebra a outra silenciosamente (ver seção de troubleshooting).

### 1.5 Variáveis de ambiente do Supabase

No Easypanel: **projeto → supabase → Ambiente**, ativar "Criar arquivo .env":

```env
# Secrets — definir ANTES do primeiro deploy. POSTGRES_PASSWORD nunca muda depois.
POSTGRES_PASSWORD=<senha forte, min 20 chars>
JWT_SECRET=<string aleatória, min 32 chars>
ANON_KEY=<gerado no passo 1.4>
SERVICE_ROLE_KEY=<gerado no passo 1.4>

DASHBOARD_USERNAME=supabase
DASHBOARD_PASSWORD=<senha forte>

SECRET_KEY_BASE=<string aleatória, 64 chars>
VAULT_ENC_KEY=<exatamente 32 chars>          # pgsodium exige esse tamanho
PG_META_CRYPTO_KEY=<string, min 32 chars>

LOGFLARE_PUBLIC_ACCESS_TOKEN=<string aleatória>
LOGFLARE_PRIVATE_ACCESS_TOKEN=<string aleatória>

S3_PROTOCOL_ACCESS_KEY_ID=<hex, 32 chars>
S3_PROTOCOL_ACCESS_KEY_SECRET=<hex, 64 chars>

# URLs — seu domínio real
SUPABASE_PUBLIC_URL=https://api.seudominio.com
API_EXTERNAL_URL=https://api.seudominio.com

POSTGRES_HOST=db
POSTGRES_DB=postgres
POSTGRES_PORT=5432

POOLER_PROXY_PORT_TRANSACTION=6543
POOLER_DEFAULT_POOL_SIZE=20
POOLER_MAX_CLIENT_CONN=100
POOLER_TENANT_ID=<nome do projeto>
POOLER_DB_POOL_SIZE=5

STUDIO_DEFAULT_ORGANIZATION=<sua org>
STUDIO_DEFAULT_PROJECT=<seu projeto>

# Auth (GoTrue)
SITE_URL=https://seuapp.com
ADDITIONAL_REDIRECT_URLS=https://seuapp.com/**
JWT_EXPIRY=3600
DISABLE_SIGNUP=false
MAILER_URLPATHS_CONFIRMATION=/auth/v1/verify
MAILER_URLPATHS_INVITE=/auth/v1/verify
MAILER_URLPATHS_RECOVERY=/auth/v1/verify
MAILER_URLPATHS_EMAIL_CHANGE=/auth/v1/verify
ENABLE_EMAIL_SIGNUP=true
ENABLE_EMAIL_AUTOCONFIRM=false
SMTP_ADMIN_EMAIL=<remetente>
SMTP_HOST=<host smtp>
SMTP_PORT=465
SMTP_USER=<usuário smtp>
SMTP_PASS=<senha smtp>
SMTP_SENDER_NAME=<nome do remetente>
ENABLE_ANONYMOUS_USERS=false

# Storage (MinIO)
GLOBAL_S3_BUCKET=stub
REGION=stub
MINIO_ROOT_USER=supa-storage
MINIO_ROOT_PASSWORD=<senha forte>
STORAGE_TENANT_ID=<nome do projeto>

# Edge Functions — webhooks externos (Stripe, Evolution) exigem isto
FUNCTIONS_VERIFY_JWT=false

# API (PostgREST)
PGRST_DB_SCHEMAS=public,storage,graphql_public
PGRST_DB_MAX_ROWS=1000
PGRST_DB_EXTRA_SEARCH_PATH=public

# Kong
KONG_HTTP_PORT=8000
KONG_HTTPS_PORT=8443

PROXY_DOMAIN=api.seudominio.com
CERTBOT_EMAIL=<seu e-mail>
```

Deploy inicial. O Postgres inicializa do zero (~2-3 min). Acesse o Studio em `https://api.seudominio.com` com `DASHBOARD_USERNAME`/`DASHBOARD_PASSWORD`.

---

## 2. As migrations

Não existe pipeline `supabase db push` conectado a este projeto — toda aplicação de migration é manual (ver [docs/runbooks/deploy-backend-vps.md](./runbooks/deploy-backend-vps.md) pro fluxo do dia a dia, uma migration nova por vez). Pra um bootstrap do zero, aplique **todas em ordem numérica**, numa transação por arquivo:

```bash
# Copie supabase/migrations/*.sql pro servidor primeiro (scp/sftp)

for f in $(ls /caminho/migrations/*.sql | sort -V); do
  echo "== aplicando $f =="
  docker exec -i <container-postgres> psql -U postgres -d postgres \
    -v ON_ERROR_STOP=1 -f /dev/stdin < "$f" || { echo "FALHOU em $f"; break; }
done
```

`ON_ERROR_STOP=1` interrompe no primeiro erro — não continue pra frente com uma migration quebrada, elas dependem umas das outras sequencialmente.

**Duas irregularidades conhecidas no histórico** (documentadas, não corrigidas por serem inofensivas depois de já aplicadas): existem dois arquivos `230_*.sql` com o mesmo prefixo numérico (`230_fix_self_hosted_urls.sql` e `230_flow_automations_plan_limit.sql`) — ambos precisam rodar, a ordem entre eles não importa. Ver [supabase/migrations/README.md](../supabase/migrations/README.md) pra convenção de numeração daqui pra frente.

**Tempo estimado:** rodar as centenas de migrations sequenciais leva alguns minutos — a maioria é `ALTER TABLE`/`CREATE FUNCTION` instantâneo, sem dado legado pra migrar (projeto nasceu já nesse esquema incremental).

---

## 3. Buckets de Storage

Cada bucket já é criado por uma migration (`INSERT INTO storage.buckets` dentro do loop acima), então tecnicamente não precisa de passo manual — mas confira o resultado:

```sql
SELECT id, public, file_size_limit, allowed_mime_types FROM storage.buckets ORDER BY id;
```

Esperado:

| Bucket | `public` | Limite |
|---|---|---|
| `avatars` | `true` | 10 MB |
| `campaign-media` | `false` | 50 MB |
| `lead-photos` | `false` | 5 MB |
| `platform-campaign-media` | `false` | 50 MB |
| `knowledge-base-files` | `false` | 5 MB |

Se algum bucket privado aparecer com `public=true`, **pare e investigue antes de seguir** — já aconteceu de um bucket ficar marcado privado mas manter uma policy de `SELECT` antiga sem escopo de org (ver migrations 344/355), o que vaza dado de tenant pra qualquer usuário autenticado. Detalhe completo: [docs/ARQUITETURA.md](./ARQUITETURA.md#storage--buckets).

---

## 4. Edge Functions

Dezenas de functions em `supabase/functions/` (uma pasta por function), todas em Deno, cada uma com um `index.ts` próprio (mais um `_shared/` com código comum).

### Variáveis de ambiente

Configure todas as variáveis relevantes **antes** do primeiro deploy — várias functions falham silenciosamente ou lançam erro de "env var ausente" sem isso. Lista completa: [docs/ENV.md](./ENV.md).

### Deploy

Sem pipeline automático — cada function é copiada pro servidor e o container de functions é reiniciado. Passo a passo detalhado (incluindo a peculiaridade de path duplicado deste servidor Easypanel específico): [docs/runbooks/deploy-backend-vps.md](./runbooks/deploy-backend-vps.md).

Pra uma instalação nova, o caminho mais simples é apontar o volume de functions do compose direto pra pasta `supabase/functions/` do repo (bind mount), evitando o passo de cópia manual arquivo por arquivo.

### Crons

40 jobs `pg_cron` (ver [docs/ARQUITETURA.md](./ARQUITETURA.md#os-motores-de-disparo)) chamam essas functions via `pg_net`, autenticados por `INTERNAL_FUNCTION_TOKEN`/`CRON_SECRET`. Eles já vêm definidos nas migrations — nada a configurar manualmente além das env vars que eles esperam.

---

## 5. Frontend

```bash
cd frontend
pnpm install
cp .env.example .env   # ver docs/ENV.md
pnpm build              # tsc -b && vite build + postbuild (SEO)
```

`dist/` é servido por nginx (ver `frontend/Dockerfile` e `frontend/nginx.conf`; no Easypanel o Caminho de Build é `/frontend`) — qualquer servidor de estático serve. Deploy de produção real (Easypanel, sem `autoDeploy`): [docs/runbooks/deploy-frontend-easypanel.md](./runbooks/deploy-frontend-easypanel.md).

---

## Regras críticas

| Regra | Motivo |
|---|---|
| Nunca altere `POSTGRES_PASSWORD` após o primeiro deploy | Fica gravada no volume; mudar a env não sincroniza |
| Pra trocar a senha do Postgres: `ALTER USER postgres WITH PASSWORD '...'` no banco **antes** de mudar a env | Sincroniza os dois lados ao mesmo tempo |
| `VAULT_ENC_KEY` precisa ter **exatamente** 32 caracteres | Requisito do pgsodium (AES-256) |
| `JWT_SECRET`, `ANON_KEY` e `SERVICE_ROLE_KEY` devem ser gerados juntos, do mesmo secret | Frontend, GoTrue e PostgREST validam JWT com o mesmo segredo |
| Webhook externo (Stripe, Evolution) exige `FUNCTIONS_VERIFY_JWT=false` | Com `true`, o Kong bloqueia a request antes dela chegar na function |

## Problemas comuns

**Postgres não sobe / erro de autenticação após trocar senha** — o volume não foi apagado antes do redeploy com a senha nova. Pare os containers, delete o diretório de dados (seção 1.3), reimplante.

**`analytics` falha no healthcheck na primeira subida** — o Logflare demora ~60s pra inicializar. Normal, estabiliza sozinho.

**401 em toda request / JWT inválido** — `ANON_KEY`/`SERVICE_ROLE_KEY` não foram gerados com o `JWT_SECRET` atual. Regenere os dois juntos.

**Storage retorna 403 / `ERR_JWS_SIGNATURE_VERIFICATION_FAILED`** — sintoma específico de regenerar só o `ANON_KEY` e esquecer o `SERVICE_ROLE_KEY` (ou vice-versa) depois de trocar o `JWT_SECRET`. Diagnóstico rápido:

```python
import hmac, hashlib, base64

def verify(token, secret):
    h, p, s = token.split('.')
    expected = base64.urlsafe_b64encode(
        hmac.new(secret.encode(), f'{h}.{p}'.encode(), hashlib.sha256).digest()
    ).rstrip(b'=').decode()
    return s == expected

print("ANON:", verify(ANON_KEY, JWT_SECRET))
print("SERVICE_ROLE:", verify(SERVICE_ROLE_KEY, JWT_SECRET))
```

Regenere a que falhar, atualize no `.env` do servidor **e** na aba Ambiente do Easypanel (senão o próximo deploy reverte pro valor quebrado), reinicie `kong`, `storage` e `studio`.

**E-mail de auth não chega** — confira as `SMTP_*` do GoTrue (seção 1.5) separadamente das SMTP da aplicação (ver [docs/ENV.md](./ENV.md#smtp--4-conjuntos-independentes-propositalmente-separados)) — são conjuntos diferentes.

**Studio conecta mas mostra erro de banco** — `SUPABASE_PUBLIC_URL`/`API_EXTERNAL_URL` não apontam pro domínio HTTPS correto.
