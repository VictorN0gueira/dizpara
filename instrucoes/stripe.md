# Stripe — chaves, webhook e testes

> Chaves reais estão em `Acessos/Stripe.md`. Este arquivo nunca terá esses valores — só o processo.

## Onde as chaves são usadas

- **Chave publicável** (`pk_live_...`): vai pro frontend como `VITE_STRIPE_PUBLISHABLE_KEY` (env do serviço `dizpara-front` no Easypanel — não é secreta por design, aparece no bundle do browser).
- **Chave secreta** (`sk_live_...`): usada pelas Edge Functions (`stripe-webhook`, `cancel-subscription`, checkout, etc.) — env do serviço `supabase`/`functions` no Easypanel, dentro do `docker-compose.dizpara-secrets.yml`.
- **Chave restrita** (`rk_live_...`): existe como alternativa de menor privilégio; confirmar em qual função é usada antes de rotacionar qualquer uma das três — rotacionar a errada quebra o fluxo de pagamento sem aviso.

## Webhook

O endpoint de webhook (`stripe-webhook`) é registrado no painel da Stripe (Developers → Webhooks) apontando pra `https://api.dizpara.com/functions/v1/stripe-webhook`.

**Ao trocar a URL de um endpoint existente**: usar `POST /v1/webhook_endpoints/:id` com o novo `url`. Isso **não** rotaciona o `STRIPE_WEBHOOK_SECRET` — o secret só muda se o endpoint for deletado e recriado do zero. Depois de trocar a URL, confirmar que o endpoint continua `enabled` e com a mesma lista de eventos assinados.

**`STRIPE_WEBHOOK_SECRET`** vive como env das Edge Functions (mesmo arquivo de secrets do backend) — se o endpoint for recriado (não só editado), esse valor precisa ser atualizado junto, senão toda assinatura de webhook falha e nenhum evento é processado (silencioso — a Stripe mostra "falhou" no dashboard dela, mas nada aparece do lado do app sem checar lá).

## Ambiente de teste vs produção

As chaves em `Acessos/Stripe.md` são **live** (produção real, cobra cartão de verdade). Pra testar qualquer fluxo novo de pagamento sem cobrar ninguém:
1. Trocar temporariamente pra chaves de teste (`pk_test_...`/`sk_test_...`) do mesmo dashboard da Stripe (toggle "Test mode").
2. Usar os cartões de teste documentados pela própria Stripe (ex.: `4242 4242 4242 4242` aprova sempre).
3. **Nunca deixar chave de teste em produção** nem chave live num ambiente de teste — checar a env var antes de considerar um teste válido.

## Verificação antes de considerar uma mudança de billing "pronta"

- Rodar o fluxo completo (checkout → webhook recebido → assinatura/plano atualizado no banco) pelo menos uma vez com evidência real (linha no banco, log do webhook), nunca só "parece que funcionou" pela UI.
- Testar o caminho de erro também: cartão recusado, assinatura cancelada, downgrade de plano — cada um tem uma consequência diferente no banco (`organizations.plan`, `subscriptions.status`) que precisa bater com o que a Stripe realmente reportou.
