# Instruções operacionais — DizPara

Pasta **versionada** (vai pro commit) com o passo a passo de operações recorrentes de infraestrutura: deploy do frontend, deploy do backend (migrations/Edge Functions), Stripe e Google Places API.

**Por que isso existe separado de `Acessos/`:** `Acessos/` está no `.gitignore` de propósito — guarda credenciais reais (senhas, tokens, chaves de API) e nunca deve ir pro Git. Esta pasta (`instrucoes/`) guarda o **processo** (o que clicar, o que rodar, em que ordem) sem nenhum valor secreto — assim, se você (ou outra instância do Claude, em outra máquina) clonar o repo, o passo a passo já está disponível; só falta abrir `Acessos/` localmente pra pegar os valores reais.

**Regra de ouro pra quem for editar/usar estes arquivos:** nunca colar senha, token, chave de API ou IP real aqui. Sempre referenciar "ver `Acessos/<arquivo>.md`" pro valor de verdade.

## Índice

- [`deploy-frontend-easypanel.md`](./deploy-frontend-easypanel.md) — como publicar uma mudança de frontend (`git push` + trigger do build no Easypanel)
- [`deploy-backend-vps.md`](./deploy-backend-vps.md) — como aplicar uma migration SQL nova ou atualizar uma Edge Function no servidor self-hosted
- [`stripe.md`](./stripe.md) — como gerenciar chaves, webhook e testar pagamentos da Stripe
- [`google-places-api.md`](./google-places-api.md) — como criar/gerenciar o projeto no Google Cloud Console, habilitar a Places API (legada e "New") e obter/rotacionar a chave usada pelo Radar/captura de leads
- [`backup-banco-r2.md`](./backup-banco-r2.md) — como funciona o backup diário do banco (pg_dump → Cloudflare R2) e como restaurar
- [`diagnostico-cpu-alta-vps.md`](./diagnostico-cpu-alta-vps.md) — como diagnosticar e mitigar CPU alta repentina na VPS (causa recorrente conhecida: vazamento de recursos no `dockerd`)

## Contexto do projeto

O DizPara é um SaaS self-hosted: **não usa Supabase Cloud** (o pipeline `supabase db push`/`supabase functions deploy` não está conectado). Todo deploy de banco/Edge Function é manual via SSH. O frontend é publicado via Easypanel (Docker Swarm), disparado por uma URL de deploy própria do serviço.

Antes de tocar em deploy de banco ou Edge Function pela primeira vez, leia `Acessos/Servidor VPS.md` inteiro — tem o histórico de incidentes reais (containers em crash-loop, vazamento de domínio interno, regra de nunca clicar "Implantar" no serviço `supabase` pela UI) que já causaram problema real neste projeto.
