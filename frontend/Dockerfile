# ---- Build stage ----
# debian-slim (não alpine) porque o Chromium do Playwright, usado pela
# pré-renderização de SEO no postbuild (scripts/generate-seo.mjs), depende de
# glibc — o musl do Alpine não é suportado pelo binário que o Playwright baixa.
FROM node:22-bookworm-slim AS builder
WORKDIR /app

# pnpm v9: compatível com Node 22 e sem a política agressiva de bloquear build
# scripts de deps nativas (esbuild, @swc/core) que o pnpm v11 introduziu.
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
RUN npx playwright install --with-deps chromium

COPY . .

# As variáveis VITE_* precisam estar disponíveis no momento do build (Vite faz inline
# no bundle). EasyPanel pode entregá-las de duas formas: criando .env no root quando
# o toggle "Criar arquivo .env" está ligado, OU via --build-arg. Aceitamos ambas:
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ARG VITE_STRIPE_PUBLISHABLE_KEY
ARG VITE_APP_AUTH_SECRET
# Fase 18.1 (ALTO): estes 4 nunca estiveram na lista de ARGs — o build nunca
# recebia o DSN nem a versão, então initSentry() (src/lib/sentry.ts) fazia
# no-op completo em produção (`if (!dsn) return`). Nenhum erro de produção
# foi capturado até esta correção. SENTRY_AUTH_TOKEN habilita upload de
# source maps pro Sentry no build (vite.config.ts já checa a env var) —
# sem ele, sourcemap fica desligado e nada muda pra quem não configurar.
ARG VITE_SENTRY_DSN
ARG VITE_APP_VERSION
ARG SENTRY_AUTH_TOKEN
ARG SENTRY_ORG
ARG SENTRY_PROJECT
# WhatsApp API Oficial (Fase 1, Embedded Signup) -- mesma armadilha da Fase
# 18.1 acima (Sentry): sem ARG+ENV aqui, o --build-arg do Easypanel é
# silenciosamente ignorado pelo Docker e import.meta.env.VITE_META_* fica
# undefined no bundle, mesmo com a env var configurada no painel do Easypanel.
ARG VITE_META_APP_ID
ARG VITE_META_EMBEDDED_SIGNUP_CONFIG_ID
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL
ENV VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY
ENV VITE_STRIPE_PUBLISHABLE_KEY=$VITE_STRIPE_PUBLISHABLE_KEY
ENV VITE_APP_AUTH_SECRET=$VITE_APP_AUTH_SECRET
ENV VITE_SENTRY_DSN=$VITE_SENTRY_DSN
ENV VITE_APP_VERSION=$VITE_APP_VERSION
ENV SENTRY_AUTH_TOKEN=$SENTRY_AUTH_TOKEN
ENV SENTRY_ORG=$SENTRY_ORG
ENV SENTRY_PROJECT=$SENTRY_PROJECT
ENV VITE_META_APP_ID=$VITE_META_APP_ID
ENV VITE_META_EMBEDDED_SIGNUP_CONFIG_ID=$VITE_META_EMBEDDED_SIGNUP_CONFIG_ID

RUN pnpm build

# Fase 18.2 (ALTO): sourcemap:true fica ligado quando SENTRY_AUTH_TOKEN
# existe (vite.config.ts) pra permitir o plugin fazer upload pro Sentry —
# mas sem filesToDeleteAfterUpload configurado no plugin, os .map ficam em
# dist/ e o COPY abaixo os publicaria junto com o site. Apaga aqui, depois
# do upload (que já rodou dentro do `pnpm build`) e antes do COPY pro stage
# final — nunca chegam a ser servidos.
RUN find /app/dist -name "*.map" -delete

# ---- Serve stage ----
FROM nginx:alpine
COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
# Fase 19.4 (MÉDIO): sem HEALTHCHECK, o Docker nunca sabia se o processo
# nginx estava servindo de verdade (só se o processo continuava vivo) — usa
# o endpoint /health que o próprio nginx.conf já expõe.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --quiet --spider http://127.0.0.1/health || exit 1
CMD ["nginx", "-g", "daemon off;"]
