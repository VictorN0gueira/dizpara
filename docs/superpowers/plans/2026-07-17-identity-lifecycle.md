# Ciclo de Vida de Identidade — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Revogar sessão de contas removidas/deletadas em tempo real (checagem reativa), bloquear convite duplicado, e permitir reenviar/copiar link de convite pendente.

**Architecture:** Migration SQL para constraint + nova ação na Edge Function `invite-member` para dedup/resend/copy-link + frontend (`AuthContext`/`OrgContext`) detecta perda de perfil pós-sessão-ativa e força logout + UI nova em `TeamSection.tsx`.

**Tech Stack:** Postgres/Supabase (migrations), Deno Edge Functions, React + TanStack Query, TypeScript.

**Spec:** `docs/superpowers/specs/2026-07-17-identity-lifecycle-design.md`

---

### Task 1: Migration — bloquear convite duplicado no banco

**Files:**
- Create: `supabase/migrations/250_org_invites_dedup.sql`

- [ ] **Step 1: Escrever a migration**

```sql
-- Migration 250: impede convite duplicado pendente pro mesmo e-mail na mesma org
CREATE UNIQUE INDEX IF NOT EXISTS org_invites_org_email_pending_uidx
  ON public.org_invites (org_id, lower(email))
  WHERE accepted_at IS NULL;
```

- [ ] **Step 2: Commit**

```bash
git add supabase/migrations/250_org_invites_dedup.sql
git commit -m "fix(invites): bloquear convite duplicado pendente via indice unico"
```

---

### Task 2: `invite-member` — checagem de duplicata + ação de reenvio/cópia de link

**Files:**
- Modify: `supabase/functions/invite-member/index.ts`

Ler o arquivo completo antes de editar (já foi lido nesta sessão: handler único `Deno.serve`, valida JWT, checa `check_member_limit` e `check_email_in_org`, insere em `org_invites`, dispara e-mail fire-and-forget). A ação hoje é implícita (só POST de criação). Vamos adicionar suporte a um campo `action` no body: `'invite'` (default, comportamento atual) ou `'resend'` / `'get_link'` (novo).

- [ ] **Step 1: Adicionar checagem de duplicata antes do insert (ação `invite`)**

Localizar o bloco que faz `.rpc('check_email_in_org', ...)` (por volta da linha 187) e adicionar, logo depois, uma checagem de convite pendente:

```typescript
  const { data: emailInOrg } = await supabase
    .rpc('check_email_in_org', { p_email: email, p_org_id: orgId })
  if (emailInOrg) {
    return json({ error: 'Este e-mail já pertence a um membro desta organização.' }, 409, origin)
  }

  const { data: pendingInvite } = await supabase
    .from('org_invites')
    .select('id, token, expires_at')
    .eq('org_id', orgId)
    .ilike('email', email)
    .is('accepted_at', null)
    .maybeSingle()

  if (pendingInvite) {
    return json({
      error: 'already_pending',
      message: 'Este e-mail já tem um convite pendente. Use reenviar ou copiar o link.',
      invite_id: pendingInvite.id,
    }, 409, origin)
  }
```

(Ajustar para o nome exato da variável de e-mail/orgId já usado no arquivo — confirmar com leitura do contexto ao redor antes de aplicar.)

- [ ] **Step 2: Adicionar as ações `resend` e `get_link` no topo do handler**

Logo após o parse do body (onde `email`, `role` etc. já são lidos), branch por `action`:

```typescript
  const action = body.action ?? 'invite'

  if (action === 'get_link' || action === 'resend') {
    const inviteId = body.invite_id
    if (!inviteId) return json({ error: 'invite_id obrigatório' }, 400, origin)

    const { data: invite, error: fetchErr } = await supabase
      .from('org_invites')
      .select('id, token, expires_at, email, role, org_id')
      .eq('id', inviteId)
      .eq('org_id', orgId)
      .is('accepted_at', null)
      .maybeSingle()

    if (fetchErr || !invite) {
      return json({ error: 'Convite não encontrado ou já aceito.' }, 404, origin)
    }

    let token = invite.token
    const isExpired = new Date(invite.expires_at).getTime() < Date.now()

    if (action === 'resend' && isExpired) {
      const { data: refreshed, error: refreshErr } = await supabase
        .from('org_invites')
        .update({ token: crypto.randomUUID(), expires_at: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString() })
        .eq('id', inviteId)
        .select('token')
        .single()
      if (refreshErr || !refreshed) {
        return json({ error: 'Erro ao renovar convite expirado' }, 500, origin)
      }
      token = refreshed.token
    }

    const inviteUrl = `${SITE_URL}/accept-invite?token=${token}`

    if (action === 'resend') {
      await sendInviteEmail({ email: invite.email, inviteUrl, role: invite.role })
    }

    return json({ ok: true, invite_url: inviteUrl }, 200, origin)
  }
```

Nota: usar o mesmo helper `sendInviteEmail` já existente no arquivo (fire-and-forget, conforme o padrão atual — não precisa aguardar o SMTP pra responder).

- [ ] **Step 3: Testar manualmente com curl (dedup)**

Após deploy (Task 6), convidar o mesmo e-mail duas vezes deve retornar 409 `already_pending` na segunda tentativa.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/invite-member/index.ts
git commit -m "feat(invites): bloquear duplicata + acoes resend/get_link"
```

---

### Task 3: UI — Reenviar / Copiar link em convites pendentes

**Files:**
- Modify: `src/components/features/settings/TeamSection.tsx`

Ler o arquivo completo antes de editar (já parcialmente lido nesta sessão: seção "CONVITES PENDENTES" lista e-mail + role + botão de excluir). Adicionar, ao lado do botão de excluir de cada convite pendente, dois botões: "Copiar link" e "Reenviar".

- [ ] **Step 1: Adicionar funções de chamada**

```typescript
async function copyInviteLink(inviteId: string) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return
  const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/invite-member`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ action: 'get_link', invite_id: inviteId }),
  })
  const json = await res.json()
  if (!res.ok || !json.invite_url) {
    toast.error(json.message ?? json.error ?? 'Erro ao obter link')
    return
  }
  await navigator.clipboard.writeText(json.invite_url)
  toast.success('Link copiado!')
}

async function resendInvite(inviteId: string) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return
  const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/invite-member`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ action: 'resend', invite_id: inviteId }),
  })
  const json = await res.json()
  if (!res.ok) {
    toast.error(json.message ?? json.error ?? 'Erro ao reenviar convite')
    return
  }
  toast.success('Convite reenviado!')
}
```

(Ajustar nomes de estado/query invalidation conforme o padrão já usado no arquivo para as outras mutations — confirmar com leitura do contexto ao redor antes de aplicar.)

- [ ] **Step 2: Adicionar os botões no JSX da lista de convites pendentes**

Ao lado do botão de excluir existente (ícone `Trash`), adicionar:

```tsx
<button
  type="button"
  onClick={() => copyInviteLink(invite.id)}
  className="text-muted-foreground hover:text-foreground"
  title="Copiar link do convite"
>
  <Copy size={13} />
</button>
<button
  type="button"
  onClick={() => resendInvite(invite.id)}
  className="text-muted-foreground hover:text-foreground"
  title="Reenviar e-mail de convite"
>
  <RotateCw size={13} />
</button>
```

(`Copy` já está importado no arquivo — linha 4. Adicionar `RotateCw` ou ícone equivalente de "reenviar" já disponível em `@phosphor-icons/react` ao import.)

- [ ] **Step 3: Tratar o erro `already_pending` no formulário de convite**

No handler de submit do formulário de convite (que hoje chama `invite-member` com `action` implícito), tratar a resposta 409 `already_pending` mostrando um toast com opção de ação (ou apenas a mensagem indicando para usar reenviar/copiar na lista de pendentes):

```typescript
if (res.status === 409 && json.error === 'already_pending') {
  toast.error('Este e-mail já tem um convite pendente. Use "Reenviar" ou "Copiar link" na lista abaixo.')
  return
}
```

- [ ] **Step 4: Verificar TypeScript**

```bash
npx tsc -b --noEmit
```
Expected: sem erros.

- [ ] **Step 5: Commit**

```bash
git add src/components/features/settings/TeamSection.tsx
git commit -m "feat(invites): UI para reenviar e copiar link de convite pendente"
```

---

### Task 4: `AuthContext` — detectar remoção durante sessão ativa

**Files:**
- Modify: `src/contexts/AuthContext.tsx`
- Modify: `src/contexts/OrgContext.tsx`

Ler ambos os arquivos completos antes de editar (já parcialmente lidos nesta sessão). `OrgContext` busca `org`/`profile`/`subscription` via React Query; `AuthContext` gerencia a sessão do Supabase Auth e expõe `signOut()`.

- [ ] **Step 1: Em `OrgContext.tsx`, marcar quando o perfil já foi carregado com sucesso pelo menos uma vez**

Adicionar um `useRef` que vira `true` na primeira vez que a query do perfil retorna dado com sucesso, e nunca volta a `false`:

```typescript
const hadProfileRef = useRef(false)
useEffect(() => {
  if (profile) hadProfileRef.current = true
}, [profile])
```

- [ ] **Step 2: Detectar a transição perfil-existia → perfil-sumiu**

```typescript
useEffect(() => {
  if (!loading && hadProfileRef.current && !profile) {
    // Sessão estava ativa com perfil carregado, e agora sumiu — conta
    // removida/deletada enquanto a pessoa estava logada.
    handleRemovedAccount()
  }
}, [loading, profile])
```

`handleRemovedAccount` deve vir do `AuthContext` (via `useAuth()`) — implementar como uma nova função exportada pelo contexto:

```typescript
async function handleRemovedAccount() {
  await signOut()
  toast.error('Sua conta foi removida desta organização. Você pode criar sua própria conta a qualquer momento.', { duration: 8000 })
  navigate('/auth?mode=signup')
}
```

(Adaptar para o padrão de navegação já usado no arquivo — `useNavigate` do react-router, e confirmar a rota exata de cadastro no roteador antes de aplicar, ex.: `/auth` com um parâmetro ou uma rota dedicada `/signup`.)

- [ ] **Step 3: No carregamento inicial, tolerar o delay do trigger de criação de perfil**

Localizar a query do perfil em `OrgContext.tsx` (provavelmente via `useQuery` com `queryFn` chamando `.from('profiles').select(...).eq('id', user.id).maybeSingle()`). A lógica do Step 2 já cobre a distinção correta via `hadProfileRef`: se o perfil nunca existiu nesta sessão, `hadProfileRef.current` é `false` e `handleRemovedAccount` não dispara. Confirmar isso ao ler o código antes de decidir se algum ajuste adicional é necessário (ex.: se a UI mostra uma tela de "carregando" enquanto `loading` é `true`, isso já cobre o delay do trigger sem precisar de retry artificial).

- [ ] **Step 4: Revalidação em foco**

Em `AppLayout.tsx` (ou onde a árvore autenticada já está montada), adicionar:

```typescript
useEffect(() => {
  function handleVisibility() {
    if (document.visibilityState === 'visible') {
      queryClient.invalidateQueries({ queryKey: ['profile'] })
    }
  }
  document.addEventListener('visibilitychange', handleVisibility)
  return () => document.removeEventListener('visibilitychange', handleVisibility)
}, [queryClient])
```

- [ ] **Step 5: Verificar TypeScript**

```bash
npx tsc -b --noEmit
```
Expected: sem erros.

- [ ] **Step 6: Commit**

```bash
git add src/contexts/AuthContext.tsx src/contexts/OrgContext.tsx src/components/layout/AppLayout.tsx
git commit -m "fix(auth): forcar logout imediato quando conta e removida com sessao ativa"
```

---

### Task 5: Verificação de regressão (re-convite após remoção)

**Files:** nenhum (só teste manual/SQL read-only)

- [ ] **Step 1:** Confirmar via SQL (read-only) que `remove_org_member` segue deletando `auth.users` e limpando `org_invites` pendentes (já confirmado nesta sessão via leitura da migration 245 — sem ação necessária, só re-executar o teste ao vivo do fluxo completo: remover membro → convidar o mesmo e-mail de novo → deve funcionar sem erro `already_pending`).

---

### Task 6: Deploy em produção

**Files:** nenhum novo — reaproveita o processo já estabelecido nesta sessão (SFTP + restart do container `functions`, `psql` para migrations).

- [ ] **Step 1:** Aplicar a migration 250 no Postgres de produção.
- [ ] **Step 2:** Sincronizar `invite-member/index.ts` atualizado para o VPS e reiniciar o container `functions`.
- [ ] **Step 3:** Fazer build do frontend (`npm run build`) e confirmar zero erros antes de considerar pronto para deploy do `dizpara-front` no Easypanel (deploy do front em si fica pendente de aprovação separada, como já combinado).
- [ ] **Step 4:** Testar ao vivo: (a) convite duplicado bloqueado, (b) copiar/reenviar link funcionando, (c) remover um membro de teste com sessão ativa em outra aba/navegador e confirmar logout forçado com a mensagem correta.

---

## Self-Review

- **Cobertura da spec:** Decisão 1 (Task 4), Decisão 2 (Task 1+2), Decisão 3 (Task 2+3), Verificação (Task 5). Todas as seções da spec têm task correspondente.
- **Placeholders:** os únicos pontos marcados "confirmar com leitura do contexto antes de aplicar" são intencionais — nomes exatos de variáveis locais em arquivos que mudam entre sessões; não são lacunas de decisão, são instruções de verificação pré-edição.
- **Consistência de nomes:** `action: 'invite' | 'resend' | 'get_link'`, `invite_id`, `handleRemovedAccount()` usados de forma consistente entre Task 2, 3 e 4.
