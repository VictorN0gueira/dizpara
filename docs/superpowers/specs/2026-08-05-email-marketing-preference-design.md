# Preferência de E-mail Marketing (Frente 2 de 3) — Design

**Contexto:** segunda de três frentes relacionadas a e-mail/newsletter. A Frente 1 (captura de lead na Landing, já entregue) trata visitantes que ainda não são clientes. Esta frente trata o lado oposto: usuários que JÁ são clientes da plataforma, dando a eles um controle explícito sobre receber ou não e-mails de novidades/promoções da própria DizPara (não confundir com e-mails transacionais da conta, nem com as campanhas que o cliente monta para os próprios leads dele — isso nunca é afetado).

**Fora de escopo:** qualquer mecanismo que efetivamente ENVIE um e-mail de marketing consultando essa preferência — isso é a Frente 3 (sistema de templates/campanhas), que ainda não existe. Esta frente só entrega o controle e o dado armazenado.

## Migration

```sql
ALTER TABLE public.profiles
  ADD COLUMN email_marketing_opt_in boolean NOT NULL DEFAULT true;
```

Diferente de `theme_preference` (migration 436, nullable — "ainda não escolheu" é um estado válido), aqui sempre existe um valor: todo perfil (existente ou novo) nasce com `true` (decisão do usuário: opt-in por padrão, mesmo espírito de "captação ampla + opt-out fácil" já usado no blog e na Landing).

## Tipo (`src/types/database.ts`)

Adicionar `email_marketing_opt_in: boolean` em `DbProfile`, e registrar em `Database.public.Tables.profiles` (mesmo padrão de `theme_preference`).

## UI (`src/pages/Settings.tsx`)

Novo componente local `EmailPreferencesSection` (sibling de `PrivacyConsentSection`, que já existe no mesmo arquivo, linha ~551) — mesma estrutura de card (`bg-card border rounded-2xl`, cabeçalho com título em uppercase, um `SettingRow`), renderizado logo após `<PrivacyConsentSection />` na árvore da página.

Conteúdo do `SettingRow`:
- Label: "Comunicações por e-mail"
- Description: explica que é sobre novidades/promoções da DizPara, não sobre e-mails da própria conta (confirmação, faturas, alertas) nem sobre as campanhas que o cliente dispara pros próprios leads.
- Controle: badge "Recebendo" (verde/cyan) ou "Não recebendo" (cinza) + botão "Não quero mais receber" / "Quero voltar a receber" — mesmo par visual de `PrivacyConsentSection` (Conceder/Revogar consentimento).
- Salva direto no clique (sem formulário), mesmo padrão de `saveNiche` já existente na mesma página: `supabase.from('profiles').update({ email_marketing_opt_in: novoValor }).eq('id', user.id)`, com toast de sucesso/erro e `qc.invalidateQueries` pra refletir em qualquer outro lugar que leia o profile.

Visível para todos os membros da organização (é preferência pessoal, como o tema — não é configuração de org, não precisa checar `currentRole`).

## Testes

Mudança é puramente de UI + coluna de banco, sem lógica de negócio nova pra testar isoladamente (nenhuma function pura nova). Verificação ao vivo cobre: toggle liga/desliga e persiste após reload, valor correto no banco, badge/texto reflete o estado real.
