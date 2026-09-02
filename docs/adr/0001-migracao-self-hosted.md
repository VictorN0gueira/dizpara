# 0001 — Migração de Supabase Cloud pra self-hosted

**Status:** Aceito, implementado.

## Contexto

O projeto nasceu em Supabase Cloud (projeto `ekexwfgkvimblauzuybn`). Custo e limites de um SaaS em early-stage/pré-lançamento motivaram avaliar hospedagem própria.

## Decisão

Migrar todo o backend (Postgres, GoTrue, PostgREST, Realtime, Storage, Edge Functions) pra self-hosted, rodando em Docker/Easypanel num VPS próprio, atrás de Cloudflare.

## Consequências

- **Positivo:** custo fixo previsível, controle total sobre configuração e limites.
- **Negativo:** perde-se o pipeline `supabase db push`/`supabase functions deploy` (não conectado a este servidor) — todo deploy de banco/function virou manual via SSH (ver [ADR 0002](./0002-deploy-manual.md)). Responsabilidade operacional (backup, monitoramento, incidente de infra) que antes era do provedor agora é do time.
- URLs de referência ao projeto Cloud antigo (`ekexwfgkvimblauzuybn.supabase.co`) sobrevivem em migrations históricas — não removidas, são registro do estado da época; corrigidas onde apareciam em documentação viva (README).
