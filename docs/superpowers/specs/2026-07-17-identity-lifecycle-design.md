# Ciclo de vida de identidade: convite, remoção e sessão

**Data:** 2026-07-17
**Status:** Aprovado para implementação
**Contexto:** Auditoria QA identificou que uma conta removida/deletada mantém acesso à ferramenta (sessão JWT continua "funcionando" até expirar), além de lacunas no fluxo de convite de equipe (sem bloqueio de duplicata, sem reenvio/cópia de link).

## Problema

1. **Sessão não revogada:** JWTs do Supabase Auth são autocontidos (validados só por assinatura). Quando uma conta é deletada (`delete_operator_account`) ou um membro é removido (`remove_org_member`), o token de acesso já emitido continua válido até expirar (`jwt_expiry = 3600`, 1h). O usuário removido continua vendo a interface — inclusive o modal de Termos de Uso reaparecendo, como se fosse uma conta nova.
2. **Convite duplicado permitido:** nada impede convidar o mesmo e-mail duas vezes para a mesma organização enquanto o primeiro convite ainda está pendente.
3. **Sem reenvio/cópia de link:** o link de convite só é exibido uma vez, no momento da criação. Se o destinatário não recebeu o e-mail ou o link se perdeu, não há como recuperá-lo.
4. **Re-convite após remoção:** precisa continuar funcionando (já funciona hoje, ver Verificação).

## Fora de escopo

- Push em tempo real (WebSocket/Realtime) para forçar logout instantâneo com a aba em segundo plano — desproporcional ao problema; resolvido via checagem reativa (ver Decisão 1).
- Qualquer mudança em `delete_operator_account` ou `remove_org_member` além do necessário para os itens acima — ambas já deletam `auth.users` corretamente.
- Multi-org por usuário (o sistema é um perfil = uma org; fora de escopo mudar isso).

## Decisão 1 — Revogação de sessão (checagem reativa)

**Regra central:** distinguir "perfil ainda não existe porque acabou de criar conta" de "perfil sumiu porque a conta foi removida enquanto a sessão estava ativa".

- **Carregamento inicial da sessão** (`AuthContext`, primeira busca do perfil após obter o usuário autenticado): se a busca não retornar perfil, tenta novamente com um curto intervalo (cobre o delay do trigger que cria o perfil no cadastro). Se, após as tentativas, ainda não houver perfil → sessão tratada como inválida, `supabase.auth.signOut()` + redireciona para `/auth`.
- **Sessão já estabelecida** (o app já carregou um perfil com sucesso nesta sessão — `org`/`profile` presentes no `OrgContext`) **e uma refetch subsequente retorna vazio** → é inequívoco: a conta foi removida. Ação: logout imediato (`signOut()` do `AuthContext`, que já limpa React Query cache + canais Realtime) + toast/mensagem explícita: *"Sua conta foi removida desta organização. Você pode criar sua própria conta a qualquer momento."* + redireciona para `/auth?mode=signup` (ou equivalente, convidando ao cadastro, não ao login).
- **Revalidação em foco:** listener de `visibilitychange` (ou equivalente) na raiz autenticada do app dispara uma refetch do perfil sempre que a aba volta ao foco — cobre quem estava com o app aberto no momento da remoção.
- **E-mail nunca bloqueado:** confirmado que `remove_org_member` e `delete_operator_account` deletam `auth.users` por completo (ver Verificação) — um cadastro novo com o mesmo e-mail, como conta própria, funciona sem alteração de código.

## Decisão 2 — Bloquear convite duplicado

- Nova migration: índice único parcial em `org_invites`:
  ```sql
  CREATE UNIQUE INDEX org_invites_org_email_pending_uidx
    ON public.org_invites (org_id, lower(email))
    WHERE accepted_at IS NULL;
  ```
- `invite-member`: antes do insert, checar se já existe convite pendente (mesmo e-mail, mesma org, `accepted_at IS NULL`). Se existir, retornar erro específico (`{ error: 'already_pending', message: '...' }`) em vez de deixar a constraint estourar — a UI usa isso para oferecer "Reenviar" / "Copiar link" no lugar do formulário de convite.
- Mantém a checagem já existente (`check_email_in_org`) para e-mails que já são membros ativos.

## Decisão 3 — Reenviar convite / copiar link

Duas ações novas, ambas restritas a `owner`/`admin` da própria organização (mesma validação de `invite-member`):

- **Copiar link:** retorna a URL do convite pendente existente, construída a partir do `token` já salvo (`{SITE_URL}/accept-invite?token=...`). Não gera novo token, não reenvia e-mail, não custa nada em termos de estado.
- **Reenviar e-mail:**
  - Se o convite **não expirou** (`expires_at > now()`): reenvia o e-mail com o **mesmo** link (não invalida um link que a pessoa já possa ter aberto em outra aba).
  - Se o convite **expirou**: gera novo `token` + reinicia `expires_at` (mais 48h) — equivale a um convite novo, mas preserva o `id`/histórico do registro original.

Implementação: nova ação na Edge Function `invite-member` (ou uma função dedicada `resend-invite`, a definir na fase de plano) que recebe `invite_id`, valida ownership da org, e executa a lógica acima.

## Verificação (não é mudança de código — teste de regressão)

Confirmar explicitamente, como parte da implementação:
1. `remove_org_member` deleta `auth.users` (migration 245) e limpa convites pendentes daquele e-mail na mesma org — re-convidar após remoção deve funcionar sem alteração.
2. `check_email_in_org` só considera membros **atuais** da org (join `profiles`+`auth.users`), não histórico — não deve bloquear re-convite após remoção.
3. Uma pessoa removida de uma org consegue se cadastrar como conta própria (nova org) com o mesmo e-mail, sem qualquer bloqueio residual.

## Arquivos afetados (mapa preliminar — detalhar no plano)

- `src/contexts/AuthContext.tsx` — lógica de detecção de perfil ausente pós-sessão-ativa + logout forçado com mensagem.
- `src/contexts/OrgContext.tsx` — expõe estado necessário para o AuthContext saber se um perfil "já existiu" nesta sessão.
- Novo listener de `visibilitychange` (local a definir — provavelmente `AppLayout.tsx` ou o `AuthContext`).
- `supabase/functions/invite-member/index.ts` — checagem de duplicata pré-insert.
- Nova migration (`org_invites` índice único).
- `src/components/features/settings/TeamSection.tsx` — UI para "Reenviar" / "Copiar link" em convites pendentes.
- Nova ação de resend (Edge Function, arquivo a definir no plano).

## Critérios de sucesso

- Conta removida com sessão ativa é deslogada com mensagem clara, não vê mais dados da organização.
- Cadastro novo com o mesmo e-mail de uma conta removida funciona sem fricção.
- Convidar um e-mail já pendente é bloqueado com mensagem clara, oferecendo reenviar/copiar em vez de erro genérico.
- Link de convite pode ser recuperado (copiado) e reenviado a qualquer momento enquanto pendente.
