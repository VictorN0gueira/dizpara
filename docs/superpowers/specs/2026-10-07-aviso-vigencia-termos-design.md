# Aviso de 30 dias e data de vigência dos Termos/Política — design

> Status: **spec para revisão do dono** (2026-10-07). Nada disto está implementado. Origem: parecer jurídico de 07/10/2026 (item 4.2, passo 3) e diff das versões
> (`docs/compliance/2026-10-07-diff-versoes-politica.md`, não versionado).

## 1. Problema

A seção 10 da Política promete: para mudança **relevante**, "avisamos por e-mail com 30 dias de antecedência da data em que ela passa a valer e, a partir dessa data,
pedimos o seu novo aceite no primeiro acesso". O produto faz outra coisa: publica a versão e **bloqueia no mesmo dia** com o modal de aceite, sem e-mail. Não existe
rotina de e-mail nem a noção de "data de vigência" separada da "data de publicação". Isso vale para as versões de 03/10, 05/10 e 07/10/2026.

**Objetivo:** fazer o código cumprir o texto que já está publicado (sem mudar a seção 10) e dar prova de que o aviso foi enviado.

## 2. Decisões (já aprovadas na conversa)

1. Duas datas por versão: **publicação** (o texto fica visível) e **vigência** (o modal passa a bloquear). Para mudança relevante, vigência ≥ envio do e-mail + 30 dias.
2. Dois tipos de versão: `relevante` (e-mail + 30 dias) e `informativa` (hoje: vigência = publicação, sem e-mail; aviso só no modal, como a seção 10 já permite).
3. **Não mudar a seção 10.** Com este mecanismo o produto passa a fazer exatamente o que ela diz (alterar a seção 10 seria, ela mesma, uma mudança relevante).

## 3. Visão geral

```
termsVersion.ts (TERMS_RELEASE)  ──►  termsGate.ts (função pura)  ──►  OrgContext  ──►  AppLayout
   version, kind,                      ok | notice | blocking           termsState      banner (notice)
   publishedAt, effectiveAt                                                              TermsGate (blocking)

send-terms-notice (Edge Function, token interno) ──► send-transactional-email (tipo novo `terms_update_notice`)
        │                                                     │
        └─► terms_notices (prova do aviso, 1 linha/usuário/versão)    └─► transactional_send_log (já existe)
```

## 4. Dados e constantes (frontend)

`src/shared/lib/termsVersion.ts` ganha, ao lado de `TERMS_VERSION`:

```ts
export type TermsReleaseKind = 'relevante' | 'informativa'
export const TERMS_RELEASE = {
  kind: 'relevante' as TermsReleaseKind,
  publishedAt: '2026-10-07T00:00:00-03:00',   // ISO com fuso de Brasília
  effectiveAt: '2026-11-06T00:00:00-03:00',   // publicação + 30 dias para `relevante`; = publishedAt para `informativa`
}
```

Regras guardadas por teste: `effectiveAt >= publishedAt`; se `kind === 'relevante'`, `effectiveAt - publishedAt >= 30 dias`; se `informativa`, `effectiveAt === publishedAt`.
`TERMS_PUBLISHED_AT` (dd/mm/aaaa, usado no modal) passa a ser derivado de `TERMS_RELEASE.publishedAt` (uma fonte só).

## 5. Estado do gate — `src/shared/lib/termsGate.ts` (função pura, com teste)

Entrada: `acceptedVersion`, `hasEverAccepted` (`profile.accepted_terms_at`), `now`, `release`. Saída: `'ok' | 'notice' | 'blocking'`.

| Situação | Estado |
|---|---|
| Versão aceita é a atual ou mais nova (regra de `isTermsVersionAccepted`) | `ok` |
| Nunca aceitou nada (`accepted_terms_at` nulo: convidado novo) | `blocking` (primeiro aceite é sempre bloqueante) |
| Versão aceita sem `-accept` (backfill da migration 093) | `blocking` (como hoje) |
| Aceitou uma versão anterior reconhecível e `now < effectiveAt` | `notice` |
| Aceitou uma versão anterior reconhecível e `now >= effectiveAt` | `blocking` |

Relógio: o do navegador. O gate de termos é **UX, não segurança** (o banco não bloqueia por termos); uma diferença de relógio de horas é irrelevante para um prazo de 30 dias.
`OrgContext` expõe `termsState` e `termsEffectiveAt` e mantém `termsAccepted` (compatibilidade com `Auth.tsx` e testes existentes).

## 6. Telas

- **`TermsGate`** ganha o modo `blocking` (hoje, sem mudança de aparência) e o modo `optional` (usado em `notice`): com botão de fechar, **sem travar a rolagem do body**, mesmo conteúdo ("O que mudou", checkbox, "Aceitar"). A regra de que o modal rola e mostra o botão Aceitar em tela pequena vale para os dois modos.
- **Aviso não bloqueante** (`notice`), no topo do `AppLayout`: "Atualizamos os Termos de Uso e a Política de Privacidade. Valem a partir de DD/MM/AAAA. [Ver o que mudou e aceitar]" — abre o `TermsGate` em modo `optional`. Pode ser dispensado na sessão; volta no próximo carregamento até aceitar ou até a vigência.
- **Páginas públicas** (`Termos`, `Privacidade`, `LGPD`): abaixo de "Última atualização", a linha "Em vigor a partir de DD/MM/AAAA" (vinda de `TERMS_RELEASE`), só quando `effectiveAt > publishedAt`.

## 7. Banco — migration 604 (nome sugerido `604_terms_notices.sql`)

Tabela de **prova do aviso**:

```
terms_notices
  id            uuid pk default gen_random_uuid()
  user_id       uuid not null references profiles(id) on delete cascade
  version       text not null              -- check: ^\d{4}-\d{2}[a-z]?-accept$
  effective_at  timestamptz not null
  sent_at       timestamptz not null default now()
  status        text not null check (status in ('sending','sent','failed'))   -- 'sending' = reserva ANTES de enviar (R4 do plano)
  message_id    text
  error         text
  unique index (user_id, version) where status in ('sending','sent')   -- 1 aviso por usuário e versão; falha libera nova tentativa
```

Segurança (armadilhas do CLAUDE.md): `ENABLE ROW LEVEL SECURITY` sem política; `REVOKE ALL ... FROM PUBLIC, anon, authenticated` **nomeando as três**; `GRANT SELECT, INSERT, UPDATE ... TO service_role`; verificação final com `has_table_privilege` nas 4 roles. Nada de `FOR SHARE`/locks; sem trigger que levante exceção em `DELETE` (a exclusão de conta em cascata precisa continuar funcionando — teste de exclusão de org inteira).
Retenção: enquanto a conta existir (cascata). **Decisão em aberto** (seção 11).

## 8. Edge Functions

**`send-terms-notice`** (nova; `X-Internal-Token`, falha fechada; `check_rate_limit` como as demais; não exposta ao navegador):

- Entrada: `{ version, effective_at, changes: string[], dry_run?: boolean, test_recipient?: string }`.
- **Guardas:** `version` no formato `AAAA-MM[letra]-accept`; `effective_at` ≥ **agora (relógio do servidor) + 30 dias** (recusa com 422 e mensagem clara); `changes` não vazio.
- **Destinatários:** todo usuário com perfil cuja `terms_version` seja anterior a `version` (ordenação bit a bit, igual ao servidor) e que ainda não tenha linha `sent` em `terms_notices` para essa `version`. E-mail obtido de `auth.users`; usuário sem e-mail é registrado como `failed`.
- **Envio:** chama `send-transactional-email` (tipo `terms_update_notice`, `to_email`, `user_name`, `version`, `effective_at`, `changes`) um a um, com orçamento de tempo de 50 s (o runtime mata aos 60 s) — se o orçamento acabar, devolve `pending: N` e **uma nova chamada continua de onde parou** (idempotente pela unique).
- `dry_run`: devolve só contagens e e-mails **mascarados** (`j***@dominio.com`); nada é enviado nem gravado.
- `test_recipient`: envia **uma** mensagem de teste para esse endereço, rotulada "[TESTE]", sem gravar em `terms_notices` e sem tocar em usuários reais.
- Nunca imprime endereço completo nem token em log.

**`send-transactional-email`**: tipo novo `terms_update_notice` (aceita `to_email` sem `org_id`, como `platform_admin_change`), adicionado à lista `EMAIL_TYPES`, ao `switch` e ao template em `_shared/transactional-templates.ts` (`wrap()` existente). Conteúdo: o que mudou (lista), **data de vigência em horário de Brasília** (`_shared/brt-time.ts`), links para `/termos` e `/privacidade`, como discordar (cancelar a assinatura, exportar ou excluir os dados antes da vigência — texto da seção 10) e o contato. **O texto do e-mail precisa de aprovação de advogado humano antes do primeiro envio real.**

## 9. Procedimento de lançamento (runbook `docs/runbooks/aviso-mudanca-termos.md`)

1. Classificar a mudança com o checklist (nova espécie de dado / nova finalidade / novo subprocessador / reduz direito / aumenta retenção → `relevante`; senão `informativa`).
2. Preparar a nova versão (texto, `TERMS_VERSION`, `TERMS_CHANGES` com `since`, `TERMS_RELEASE`). Para `relevante`, `effectiveAt` = data prevista do envio do e-mail + 30 dias **+ 1 dia de folga** (a constante vai no deploy, antes do e-mail), e o e-mail sai **no mesmo dia do deploy**; a guarda da função (seção 8) recusa o envio se a folga não bastar, e então o `effectiveAt` é corrigido e o frontend é reimplantado antes de enviar.
3. Deploy do frontend (o texto fica visível; usuários antigos veem só o aviso não bloqueante).
4. `send-terms-notice` com `dry_run`, depois `test_recipient`, depois o envio real.
5. **Regra de produto, não de código:** uma funcionalidade que depende do texto novo (ex.: nova coleta de dado) só é ligada na **data de vigência**, não na publicação.
6. Na vigência, o modal passa a bloquear sozinho (sem novo deploy).

## 10. Testes e verificação

- **Unitário:** `termsGate.test.ts` (tabela de verdade acima, com datas simuladas); invariantes de `TERMS_RELEASE`; `TermsGate.test.tsx` (modo `optional` não trava o body e fecha; modo `blocking` igual ao atual); banner (aparece só em `notice`); linha "Em vigor a partir de".
- **Deno:** `send-terms-notice` (recusa vigência < 30 dias; dedup; dry_run sem efeito; continuação por `pending`; mascaramento; sem token → 401); template do e-mail.
- **SQL:** `supabase/tests/terms_notices_test.sql` (privilégios nas 4 roles, unique parcial, exclusão de org em cascata) + dry-run da migration em transação com `ROLLBACK`.
- **Navegador real:** `e2e/prod/terms-gate-layout.spec.ts` ganha o caso `optional`; medir o modal e o banner em 1366×600 e 375×667.
- **Produção, sem tocar em cliente:** `dry_run` (contagem) e `test_recipient` apontando para o endereço do dono; **nunca** envio real durante os testes.

## 11. Decisões em aberto (do dono)

1. **Aplicar à versão atual `2026-10d` agora?** Marcar a `10d` como `relevante` com vigência 30 dias após o envio do comunicado, e mandar o e-mail aos usuários que ainda não aceitaram (hoje há 3 perfis, 2 ainda não aceitaram a `10d`; entre os 3 há 1 cliente pagante). Quem já aceitou não recebe. Alternativa: deixar a `10d` como está e usar o mecanismo só nas próximas versões.
2. **Retenção da prova do aviso:** enquanto a conta existir (proposta; some junto na exclusão da conta) ou por prazo fixo (ex.: 5 anos) numa tabela sem vínculo com a conta — esta segunda exige base legal e entrada na Política.
3. **Destinatários:** todo usuário com login (proposta, é o que o texto "avisamos você por e-mail" sugere) ou só donos/administradores.

## 12. Fora de escopo

Histórico de versões do texto (guardar e exibir o texto anterior durante o prazo); agendamento automático de flags por data de vigência; e-mail para mudanças `informativas`; opt-out do aviso (é comunicação de serviço, não marketing); tradução.

## 13. Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Relógio errado do navegador antecipa/atrasa o bloqueio | O gate é UX; o aceite e o registro (data, IP, versão) são do servidor; diferença irrelevante frente a 30 dias |
| Falha de SMTP durante o envio | Linha `failed` + reenvio idempotente; log em `transactional_send_log` |
| Texto novo público antes da vigência confundir | Linha "Em vigor a partir de" nas páginas e aviso no produto |
| Esquecer de ligar a mudança só na vigência | Passo 5 do runbook; ficou fora do código de propósito |
| Primeiro envio real com texto não aprovado | Guarda de processo: `test_recipient` primeiro; aprovação de advogado humano do texto do e-mail |
