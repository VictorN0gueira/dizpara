# Supabase Self-Hosted — Instalação no Easypanel

Guia completo para instalar o Supabase self-hosted no Easypanel via Docker Compose.

---

## Pré-requisitos

- Servidor VPS com Docker instalado
- Easypanel instalado e rodando
- Acesso SSH ao servidor
- Domínio configurado (ex: `supabase.seudominio.com`)

---

## 1. Instalar o template no Easypanel

1. Acesse seu projeto no Easypanel
2. Clique em **+ Serviço** → **Modelos** → pesquise **Supabase**
3. Clique em **Instalar**

O Easypanel vai criar o compose e iniciar automaticamente com as senhas padrão. **Não se preocupe ainda** — vamos corrigir isso.

---

## 2. Parar os containers

Assim que terminar de instalar, vá no serviço supabase e clique no ícone de **Stop (quadrado)** na barra de ferramentas.

Aguarde todos os containers pararem (CPU e Memória zerados).

---

## 3. Deletar o volume do Postgres

> **Por que isso é necessário?**
> O PostgreSQL grava a senha no disco na primeira inicialização. Mudar a variável `POSTGRES_PASSWORD` depois não altera a senha gravada. Deletar o volume força uma reinicialização limpa com a nova senha.

Acesse o servidor via SSH e rode:

```bash
# Confirmar que os containers estão parados
docker ps | grep supabase

# Descobrir onde está o diretório de dados do Postgres
docker inspect $(docker ps -a | grep -i postgres | awk '{print $1}' | head -1)
# Procure na saída por: "Source": "/etc/.../volumes/db/data"
```

O output de `docker inspect` vai ter uma seção `Mounts` com algo assim:

```json
{
  "Source": "/etc/easypanel/projects/SEU_PROJETO/supabase/code/supabase/code/volumes/db/data",
  "Destination": "/var/lib/postgresql/data"
}
```

Copie o caminho do `Source` e delete:

```bash
rm -rf /etc/easypanel/projects/SEU_PROJETO/supabase/code/supabase/code/volumes/db/data
```

---

## 4. Gerar os JWT Keys

Acesse **[https://jwt.io](https://jwt.io)** e clique na aba **JWT Encoder** (não JWT Decoder).

### ANON_KEY

Preencha os campos:

**Header:**
```json
{
  "alg": "HS256",
  "typ": "JWT"
}
```

**Payload:**
```json
{
  "role": "anon",
  "iss": "supabase",
  "iat": 1741769200,
  "exp": 1899535600
}
```

**Secret:** cole o valor que você definiu para `JWT_SECRET`

> Certifique-se que **"BASE64URL ENCODED"** está **desligado**.

Copie o token gerado — esse é o `ANON_KEY`.

### SERVICE_ROLE_KEY

Repita o processo mudando apenas o payload:

```json
{
  "role": "service_role",
  "iss": "supabase",
  "iat": 1741769200,
  "exp": 1899535600
}
```

Copie o token gerado — esse é o `SERVICE_ROLE_KEY`.

---

## 5. Configurar as variáveis de ambiente

No Easypanel, acesse: **seu projeto → supabase → Ambiente**.

Ative o toggle **"Criar arquivo .env"** e cole as variáveis abaixo substituindo todos os valores marcados com `<...>`:

```env
# ─────────────────────────────────────────────
# SECRETS — defina ANTES do primeiro deploy
# POSTGRES_PASSWORD nunca deve ser alterado após o primeiro start
# ─────────────────────────────────────────────
POSTGRES_PASSWORD=<senha-forte-minimo-20-chars>
JWT_SECRET=<string-aleatoria-minimo-32-chars>
ANON_KEY=<gerado-no-jwt.io-com-role-anon>
SERVICE_ROLE_KEY=<gerado-no-jwt.io-com-role-service_role>
SUPABASE_PUBLISHABLE_KEY=
SUPABASE_SECRET_KEY=
JWT_KEYS=
JWT_JWKS=

# Dashboard (login do Supabase Studio)
DASHBOARD_USERNAME=supabase
DASHBOARD_PASSWORD=<senha-forte>

# Chaves internas — mínimo 32 chars cada
SECRET_KEY_BASE=<string-aleatoria-64-chars>
VAULT_ENC_KEY=<string-exatamente-32-chars>
PG_META_CRYPTO_KEY=<string-minimo-32-chars>

# Logflare
LOGFLARE_PUBLIC_ACCESS_TOKEN=<string-aleatoria>
LOGFLARE_PRIVATE_ACCESS_TOKEN=<string-aleatoria>

# S3 Storage protocol
S3_PROTOCOL_ACCESS_KEY_ID=<hex-32-chars>
S3_PROTOCOL_ACCESS_KEY_SECRET=<hex-64-chars>

# ─────────────────────────────────────────────
# URLs — ajuste para seu domínio real
# ─────────────────────────────────────────────
SUPABASE_PUBLIC_URL=https://supabase.seudominio.com
API_EXTERNAL_URL=https://supabase.seudominio.com

# ─────────────────────────────────────────────
# Database
# ─────────────────────────────────────────────
POSTGRES_HOST=db
POSTGRES_DB=postgres
POSTGRES_PORT=5432

# ─────────────────────────────────────────────
# Supavisor (pooler)
# ─────────────────────────────────────────────
POOLER_PROXY_PORT_TRANSACTION=6543
POOLER_DEFAULT_POOL_SIZE=20
POOLER_MAX_CLIENT_CONN=100
POOLER_TENANT_ID=<nome-do-seu-projeto>
POOLER_DB_POOL_SIZE=5

# ─────────────────────────────────────────────
# Studio
# ─────────────────────────────────────────────
STUDIO_DEFAULT_ORGANIZATION=<Nome da Organização>
STUDIO_DEFAULT_PROJECT=<Nome do Projeto>
OPENAI_API_KEY=<sua-chave-openai>

# ─────────────────────────────────────────────
# Auth (GoTrue)
# ─────────────────────────────────────────────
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
SMTP_ADMIN_EMAIL=<email-remetente>
SMTP_HOST=smtp.hostinger.com
SMTP_PORT=465
SMTP_USER=<email-smtp>
SMTP_PASS=<senha-smtp>
SMTP_SENDER_NAME=<Nome do Remetente>
ENABLE_ANONYMOUS_USERS=false
ENABLE_PHONE_SIGNUP=true
ENABLE_PHONE_AUTOCONFIRM=true

# ─────────────────────────────────────────────
# Storage (MinIO)
# ─────────────────────────────────────────────
GLOBAL_S3_BUCKET=stub
REGION=stub
MINIO_ROOT_USER=supa-storage
MINIO_ROOT_PASSWORD=<senha-forte>
STORAGE_TENANT_ID=<nome-do-seu-projeto>

# ─────────────────────────────────────────────
# Functions
# ─────────────────────────────────────────────
FUNCTIONS_VERIFY_JWT=false

# ─────────────────────────────────────────────
# API (PostgREST)
# ─────────────────────────────────────────────
PGRST_DB_SCHEMAS=public,storage,graphql_public
PGRST_DB_MAX_ROWS=1000
PGRST_DB_EXTRA_SEARCH_PATH=public

# ─────────────────────────────────────────────
# Analytics / Docker
# ─────────────────────────────────────────────
DOCKER_SOCKET_LOCATION=/var/run/docker.sock
GOOGLE_PROJECT_ID=GOOGLE_PROJECT_ID
GOOGLE_PROJECT_NUMBER=GOOGLE_PROJECT_NUMBER
LOGFLARE_PUBLIC_ACCESS_TOKEN=<string-aleatoria>
LOGFLARE_PRIVATE_ACCESS_TOKEN=<string-aleatoria>

# ─────────────────────────────────────────────
# Kong (API Gateway)
# ─────────────────────────────────────────────
KONG_HTTP_PORT=8000
KONG_HTTPS_PORT=8443
ANON_KEY_ASYMMETRIC=
SERVICE_ROLE_KEY_ASYMMETRIC=

# ─────────────────────────────────────────────
# imgproxy
# ─────────────────────────────────────────────
IMGPROXY_AUTO_WEBP=true

# ─────────────────────────────────────────────
# TLS / Certbot
# ─────────────────────────────────────────────
PROXY_DOMAIN=supabase.seudominio.com
CERTBOT_EMAIL=<seu-email>
```

Clique em **Salvar**.

---

## 6. Configurar o domínio no DNS

No painel de DNS do seu provedor, crie um registro apontando para o IP do servidor:

```
Tipo: A
Nome: supabase
Valor: <IP do servidor>
TTL: 300
```

No Easypanel, no serviço **kong** dentro do compose, configure o domínio `supabase.seudominio.com` apontando para a porta **8000**.

---

## 7. Fazer o deploy

Com as envs salvas e o volume deletado, clique em **Implantar**.

O Postgres vai inicializar do zero com a senha correta. O processo completo leva ~2–3 minutos.

Acesse o Supabase Studio em `https://supabase.seudominio.com` com:
- **Usuário:** o valor de `DASHBOARD_USERNAME` (padrão: `supabase`)
- **Senha:** o valor de `DASHBOARD_PASSWORD`

---

## Regras críticas

| Regra | Motivo |
|---|---|
| **Nunca altere `POSTGRES_PASSWORD` após o primeiro deploy** | A senha fica gravada no volume. Mudar a env não atualiza o banco. |
| **Para mudar a senha do Postgres:** rode `ALTER USER postgres WITH PASSWORD 'nova'` no banco ANTES de alterar a env | Sincroniza banco e env ao mesmo tempo |
| **`VAULT_ENC_KEY` deve ter exatamente 32 caracteres** | Requisito do pgsodium para criptografia AES-256 |
| **`JWT_SECRET`, `ANON_KEY` e `SERVICE_ROLE_KEY` devem ser consistentes** | O frontend, GoTrue e PostgREST usam o mesmo secret para verificar JWTs |
| **Webhooks externos (Stripe, WhatsApp) precisam de `FUNCTIONS_VERIFY_JWT=false`** | Com `true`, o gateway Kong bloqueia a request antes de chegar na função |

---

## Problemas comuns

### Postgres não sobe / erro de autenticação após mudar a senha

O volume não foi deletado antes do deploy com a nova senha. Solução:

```bash
# 1. Parar todos os containers no Easypanel (botão Stop)
# 2. Via SSH, deletar o diretório de dados:
rm -rf /etc/easypanel/projects/<projeto>/supabase/code/supabase/code/volumes/db/data
# 3. Reimplantar no Easypanel
```

### Container analytics falha no healthcheck na primeira vez

O Logflare demora ~60s para inicializar na primeira subida. Aguarde e o container deve estabilizar sozinho.

### JWT inválido / 401 em todas as requests da API

`ANON_KEY` ou `SERVICE_ROLE_KEY` não foram gerados com o mesmo `JWT_SECRET` configurado. Regenere os tokens no [jwt.io](https://jwt.io) usando o `JWT_SECRET` atual e atualize as envs.

### Storage retorna 403 / `ERR_JWS_SIGNATURE_VERIFICATION_FAILED` em todas as requests

**Sintoma:** O Storage API retorna `403 Forbidden` ou o log do container `storage` mostra `ERR_JWS_SIGNATURE_VERIFICATION_FAILED`.

**Causa raiz:** O `SERVICE_ROLE_KEY` foi gerado com um `JWT_SECRET` diferente do que está na env. Acontece quando você troca o `JWT_SECRET` por um valor customizado, regenera o `ANON_KEY` no jwt.io, mas **esquece de regenerar o `SERVICE_ROLE_KEY`**.

**Como diagnosticar:** Via SSH, rode este script Python para verificar qual chave está com assinatura errada:

```python
import hmac, hashlib, base64

jwt_secret  = "SEU_JWT_SECRET_AQUI"
anon_key    = "SEU_ANON_KEY_AQUI"
service_key = "SEU_SERVICE_ROLE_KEY_AQUI"

def verify(token, secret):
    parts = token.split('.')
    msg = (parts[0] + '.' + parts[1]).encode()
    expected = base64.urlsafe_b64encode(
        hmac.new(secret.encode(), msg, hashlib.sha256).digest()
    ).rstrip(b'=').decode()
    return parts[2] == expected

print(f"ANON_KEY Match:         {verify(anon_key, jwt_secret)}")
print(f"SERVICE_ROLE_KEY Match: {verify(service_key, jwt_secret)}")
```

Se `SERVICE_ROLE_KEY Match: False`, o token está com assinatura errada.

**Solução:** Regenere o `SERVICE_ROLE_KEY` no [jwt.io](https://jwt.io) usando o `JWT_SECRET` atual (veja a seção 4 deste guia) e atualize em dois lugares:

1. No arquivo `.env` do servidor (`/etc/easypanel/projects/<projeto>/supabase/code/supabase/code/.env`)
2. **Na aba Ambiente do Easypanel** — se não atualizar aqui, o próximo clique em "Implementar" vai reverter para o valor quebrado

Após atualizar, reinicie os containers `kong`, `storage` e `studio`:

```bash
docker compose -p <nome_projeto> up -d kong storage studio
```

### Email de auth não chega

Verifique se as variáveis `SMTP_*` estão corretas. O GoTrue usa essas variáveis para enviar emails de confirmação e reset de senha. Teste a conexão SMTP separadamente antes.

### Studio abre mas mostra erro de conexão com o banco

Verifique se `SUPABASE_PUBLIC_URL` e `API_EXTERNAL_URL` apontam para o domínio correto com HTTPS. O Studio faz requests para essa URL.
