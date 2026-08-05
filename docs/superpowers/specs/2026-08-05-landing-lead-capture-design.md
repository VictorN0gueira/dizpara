# Captura de Lead na Landing — Design (Frente 1 de 3)

**Contexto:** o usuário quer uma forma de capturar o email de visitantes da Landing que ainda não estão prontos pra criar conta, mandando um e-mail de boas-vindas/apresentação do sistema. Essa é a primeira de três frentes relacionadas — as outras duas (preferência de e-mail marketing dentro do app logado, e um sistema de templates de campanha por categoria — promoções/novidades/atualizações) ficam documentadas como próximas fases, cada uma com seu próprio brainstorm quando chegar a vez.

**Fora de escopo deste spec:** toggle de preferência em Configurações (Frente 2), sistema de templates/composição de campanhas (Frente 3), qualquer UI de admin pra ler/gerenciar a lista capturada (fica pra quando a Frente 3 justificar isso).

## UI (Landing.tsx)

- Nova `<section>` entre o CTA final (`Comece a transformar sua prospecção hoje.`) e o `<footer>`.
- Visual mais discreto que o CTA principal (que usa fundo navy sólido) — pensado como convite alternativo pra quem não quer criar conta ainda.
- Conteúdo: título curto (algo como "Quer saber mais antes de começar?"), subtítulo breve, `<input type="email">` + botão de envio na mesma linha (responsivo: empilha no mobile).
- Estado de sucesso: substitui o formulário por uma mensagem de confirmação inline (ex: "Enviamos um e-mail pra você!"), sem reload de página.
- Estado de erro: mensagem inline abaixo do campo (email inválido, domínio inexistente, rate limit atingido — mensagens diferentes por caso).
- Honeypot: campo de texto extra, visualmente escondido (`position: absolute; left: -9999px` ou `opacity:0` fora da tela, nunca `display:none` puro pra não ser ignorado por todo bot), sem `label` visível, `tabIndex={-1}`, `autoComplete="off"`. Se vier preenchido no submit, a function trata como bot e responde `{ok:true}` silenciosamente (sem salvar nada, sem revelar ao bot que foi bloqueado).

## Migration nova

```sql
CREATE TABLE public.landing_leads (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                 text NOT NULL UNIQUE,
  captured_at           timestamptz NOT NULL DEFAULT now(),
  subscribed_newsletter boolean NOT NULL DEFAULT true,
  unsubscribed          boolean NOT NULL DEFAULT false,
  source                text NOT NULL DEFAULT 'landing_footer'
);
-- Sem RLS de leitura pública (tabela só é escrita pela Edge Function via
-- service_role); leitura fica de fora de escopo até a Frente 3 precisar.
ALTER TABLE public.landing_leads ENABLE ROW LEVEL SECURITY;
```

`subscribed_newsletter` já nasce pensando na Frente 2 (mesmo conceito lá vai virar uma coluna em `profiles` pra quem já é cliente) — aqui é o equivalente pra quem ainda não criou conta.

## Edge Function `capture-landing-lead`

Pública (`--no-verify-jwt`, igual `subscribe-blog`). `POST { email: string, hp?: string }` (`hp` = honeypot).

1. Se `hp` vier preenchido → responde `{ ok: true }` sem tocar no banco (bot).
2. Valida formato: mesma regex já usada em `subscribe-blog` (`/^[^\s@]+@[^\s@]+\.[^\s@]+$/`).
3. Valida domínio real: `Deno.resolveDns(domain, "MX")` (mesmo padrão já usado com sucesso em `test-smtp`/SSRF-check deste projeto) — se não resolver nenhum registro MX, erro 400 "domínio de e-mail não existe".
4. Rate limit: `check_rate_limit` RPC, `p_key: 'landing_lead:' + ip`, `p_max: 10`, `p_window_seconds: 60` (idêntico a `subscribe-blog`).
5. Upsert em `landing_leads` (`onConflict: 'email'`, sem sobrescrever `subscribed_newsletter`/`unsubscribed` se já existir — pessoa que já preencheu antes não é resetada).
6. Envia e-mail via SMTP Hostinger (mesmas credenciais/env vars de `subscribe-blog`: `SMTP_HOST`/`SMTP_USER`/`SMTP_PASSWORD`/`FROM_EMAIL`, `FROM_NAME = 'DizPara'`). Falha de SMTP não derruba a resposta de sucesso pro visitante (mesmo tratamento de `subscribe-blog`: loga erro, não falha a captura).
7. Link de descadastro: mesmo padrão one-click sem token de `subscribe-blog` (`GET ?unsubscribe=<email>` → marca `unsubscribed=true`).

## Conteúdo do e-mail

HTML no mesmo estilo visual de `subscribe-blog` (barra gradiente `#0A0A93→#09C0E0→#BCE34F`, cabeçalho brand-navy) mas copy nova, curta, direta:
- Título: algo como "Obrigado pelo interesse no DizPara!"
- 2-3 frases sobre o que o sistema faz (captura de leads do Google Maps + disparo de campanhas por e-mail/WhatsApp) — mesma linguagem já usada na Landing, sem reescrever posicionamento.
- Contatos: `contato@vnone.com.br` e `(81) 98445-1243` (mesmos já exibidos no rodapé).
- CTA: link "Criar conta grátis" apontando pra `/auth?tab=signup`.
- Rodapé com link de descadastro de 1 clique.

## LGPD (Privacidade.tsx)

Adiciona a nova finalidade de coleta na lista de processadores/finalidades já existente (mesmo parágrafo que hoje menciona "newsletter do blog" via Hostinger) — deixa explícito que o formulário da Landing coleta e-mail pra contato comercial e newsletter, com opção de descadastro a qualquer momento.

## Testes

- Função pura de validação de honeypot/formato (se extraída) testável isoladamente, mesmo padrão dos testes Deno já existentes em `_shared`.
- Verificação ao vivo: submissão real (email de teste), confirmação de chegada do e-mail, teste de rate limit (10+ requisições rápidas), teste de honeypot preenchido (não deve salvar nem enviar e-mail), teste de domínio inexistente.
