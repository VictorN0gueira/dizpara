# ---- Build stage ----
FROM node:22-alpine AS builder
WORKDIR /app

# pnpm v9: compatível com Node 22 e sem a política agressiva de bloquear build
# scripts de deps nativas (esbuild, @swc/core) que o pnpm v11 introduziu.
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .

# As variáveis VITE_* precisam estar disponíveis no momento do build (Vite faz inline
# no bundle). EasyPanel pode entregá-las de duas formas: criando .env no root quando
# o toggle "Criar arquivo .env" está ligado, OU via --build-arg. Aceitamos ambas:
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ARG VITE_STRIPE_PUBLISHABLE_KEY
ARG VITE_APP_AUTH_SECRET
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL
ENV VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY
ENV VITE_STRIPE_PUBLISHABLE_KEY=$VITE_STRIPE_PUBLISHABLE_KEY
ENV VITE_APP_AUTH_SECRET=$VITE_APP_AUTH_SECRET

RUN pnpm build

# ---- Serve stage ----
FROM nginx:alpine
COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
