# Preferência de E-mail Marketing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adicionar uma coluna `email_marketing_opt_in` em `profiles` e um card em Configurações onde o usuário liga/desliga o recebimento de e-mails de novidades/promoções da DizPara.

**Architecture:** Migration simples (coluna boolean `NOT NULL DEFAULT true`) + registro do campo no tipo `DbProfile` + um novo componente local em `Settings.tsx` (`EmailPreferencesSection`), espelhando exatamente o componente irmão já existente `PrivacyConsentSection` (mesmo estilo visual) e o padrão de salvar-no-clique já usado em `saveNiche` (mesmo arquivo).

**Tech Stack:** Supabase Postgres (migration), React + TanStack Query (frontend), Tailwind (estilo já estabelecido no arquivo).

---

### Task 1: Migration da coluna `email_marketing_opt_in`

**Files:**
- Create: `supabase/migrations/441_profile_email_marketing_opt_in.sql`

- [ ] **Step 1: Escrever a migration**

```sql
-- Frente 2 de 3 (preferência de e-mail marketing) — usuário já cliente
-- controla se quer receber e-mails de novidades/promoções da DizPara.
-- Diferente de theme_preference (migration 436, nullable — "ainda não
-- escolheu" é válido), aqui sempre existe um valor: todo perfil nasce
-- com true (opt-in por padrão, decisão do usuário confirmada no
-- brainstorming — mesmo espírito de "captação ampla + opt-out fácil" já
-- usado no blog/Landing). Não afeta e-mails transacionais da conta nem
-- as campanhas que o cliente dispara pros próprios leads dele.
ALTER TABLE public.profiles
  ADD COLUMN email_marketing_opt_in boolean NOT NULL DEFAULT true;
```

- [ ] **Step 2: Dry-run em produção via SSH (BEGIN/ROLLBACK)**

Enviar o arquivo por SFTP pra `/root/441_profile_email_marketing_opt_in.sql` no servidor (<IP-DO-VPS: ver Acessos/Servidor VPS.md>), depois:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'BEGIN;' -f /dev/stdin -c 'ROLLBACK;' < /root/441_profile_email_marketing_opt_in.sql
```

Expected: `BEGIN` / `ALTER TABLE` / `ROLLBACK` — sem erro.

- [ ] **Step 3: Aplicar de verdade**

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f /dev/stdin < /root/441_profile_email_marketing_opt_in.sql
```

Depois confirmar:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "\d public.profiles" | grep email_marketing_opt_in
```

Expected: `email_marketing_opt_in | boolean | ... | not null | true`

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/441_profile_email_marketing_opt_in.sql
git commit -m "feat(db): coluna email_marketing_opt_in em profiles"
```

---

### Task 2: Registrar o tipo em `database.ts`

**Files:**
- Modify: `src/types/database.ts` (interface `DbProfile`, por volta da linha 122)

**Contexto:** `Database.public.Tables.profiles` (por volta da linha 871) já é derivado de `DbProfile` via `TableDef<DbProfile, Omit<...>, Partial<Omit<...>>>` — adicionar o campo em `DbProfile` já propaga automaticamente pros tipos de Insert/Update. Não precisa editar mais nada além da interface.

- [ ] **Step 1: Adicionar o campo em `DbProfile`**

Localizar:

```typescript
export interface DbProfile {
  id: string
  org_id: string
  name: string
  role: OrgRole
  avatar_url: string | null
  accepted_terms_at: string | null
  terms_version: string | null
  permissions: Partial<Record<PermissionKey, boolean>>
  theme_preference: 'light' | 'dark' | null
  created_at: string
  updated_at: string
}
```

Substituir por:

```typescript
export interface DbProfile {
  id: string
  org_id: string
  name: string
  role: OrgRole
  avatar_url: string | null
  accepted_terms_at: string | null
  terms_version: string | null
  permissions: Partial<Record<PermissionKey, boolean>>
  theme_preference: 'light' | 'dark' | null
  email_marketing_opt_in: boolean
  created_at: string
  updated_at: string
}
```

- [ ] **Step 2: Build local**

Run: `pnpm build`
Expected: sem erros de TypeScript (o campo é opcional de usar em qualquer lugar — nenhum código existente quebra por ganhar um campo novo obrigatório no tipo de leitura, e os tipos de Insert/Update via `Partial<Omit<...>>`/`Omit<..., 'created_at'|'updated_at'>` continuam aceitando objetos que não mencionam o campo novo).

- [ ] **Step 3: Commit**

```bash
git add src/types/database.ts
git commit -m "feat(types): registra email_marketing_opt_in em DbProfile"
```

---

### Task 3: Card `EmailPreferencesSection` em `Settings.tsx`

**Files:**
- Modify: `src/pages/Settings.tsx`

**Contexto que o implementador precisa:**
- `PrivacyConsentSection` (função local no mesmo arquivo, por volta da linha 551-595) é a referência visual EXATA — mesmo card (`bg-card border rounded-2xl overflow-hidden`), mesmo cabeçalho, mesmo uso de `SettingRow` (componente compartilhado, linha ~116, já importado/definido no arquivo — não precisa importar nada novo pra ele).
- `saveNiche` (por volta da linha 728) é a referência EXATA de "salvar direto no clique, sem formulário": `supabase.from('profiles').update({...}).eq('id', user.id)`, com `try/catch`, `toast.success`/`toast.error` (já importado no arquivo, de `sonner`), e `qc.invalidateQueries`.
- O componente principal da página (`export default function SettingsPage()`, por volta da linha 597) já tem `user` (de `useAuth()`) e `qc` (QueryClient) disponíveis no escopo — mas como este é um componente NOVO e SEPARADO (igual `PrivacyConsentSection` é separado), ele precisa buscar/receber esses dados por conta própria, não herda do componente pai. Siga o mesmo padrão de `PrivacyConsentSection`: leia como esse componente pega o que precisa (ele usa hooks próprios, é renderizado como `<PrivacyConsentSection />` sem props).
- Pra saber o valor ATUAL de `email_marketing_opt_in` do usuário logado, use `useOrg()` (hook já usado em outros lugares do arquivo) — ele expõe `profile` com os dados do perfil do usuário atual, já tipado como `DbProfile` após a Task 2.

- [ ] **Step 1: Localizar o ponto de inserção**

Procurar por este trecho exato (função `PrivacyConsentSection`, do começo ao fim):

```tsx
function PrivacyConsentSection() {
```

Ler a função inteira (vai até a linha `}` que fecha, por volta da linha 595) pra copiar a estrutura exata antes de escrever a nova.

- [ ] **Step 2: Adicionar o componente `EmailPreferencesSection`**

Logo depois do fechamento de `PrivacyConsentSection` (depois do `}` na linha ~595, antes de `export default function SettingsPage()`), adicionar:

```tsx
function EmailPreferencesSection() {
  const { profile, refetch } = useOrg()
  const { user } = useAuth()
  const qc = useQueryClient()
  const [saving, setSaving] = useState(false)

  const optedIn = profile?.email_marketing_opt_in ?? true

  async function toggle() {
    if (!user || saving) return
    setSaving(true)
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ email_marketing_opt_in: !optedIn })
        .eq('id', user.id)
      if (error) throw error
      await refetch()
      qc.invalidateQueries({ queryKey: ['onboarding-profile', user.id] })
      toast.success(optedIn ? 'Você não vai mais receber novidades por e-mail.' : 'Pronto, você volta a receber novidades por e-mail!')
    } catch (err) {
      toast.error('Erro ao salvar: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Comunicações por E-mail</p>
      </div>
      <div className="px-6">
        <SettingRow
          label="Novidades e promoções"
          description="E-mails ocasionais sobre novidades do DizPara e promoções. Não afeta e-mails da sua conta (confirmação, faturas, alertas de limite) nem as campanhas que você mesmo dispara pros seus leads — isso continua funcionando normalmente."
        >
          <div className="flex items-center gap-3 max-w-sm">
            <span className={[
              'text-xs font-semibold px-2.5 py-1 rounded-full flex-shrink-0',
              optedIn ? 'bg-brand-cyan/10 text-brand-cyan' : 'bg-muted text-muted-foreground',
            ].join(' ')}>
              {optedIn ? 'Recebendo' : 'Não recebendo'}
            </span>
            <Button variant="outline" size="sm" onClick={toggle} disabled={saving}>
              {saving ? <CircleNotch size={13} className="animate-spin" /> : null}
              {optedIn ? 'Não quero mais receber' : 'Quero voltar a receber'}
            </Button>
          </div>
        </SettingRow>
      </div>
    </div>
  )
}
```

**Nota:** `useOrg`, `useAuth`, `useQueryClient`, `supabase`, `toast`, `Button`, `CircleNotch`, `useState` já estão todos importados no topo de `Settings.tsx` (usados por outras partes do mesmo arquivo) — confirme isso lendo o topo do arquivo antes de escrever, mas não deve precisar adicionar nenhum import novo.

- [ ] **Step 3: Renderizar o componente novo**

Localizar o comentário:

```tsx
      {/* Privacidade — consentimento de cookies/analytics (visível para todos os membros, é por navegador) */}
```

Ver o que vem logo depois dele (deve ser `<PrivacyConsentSection />` ou equivalente). Adicionar `<EmailPreferencesSection />` logo depois desse componente, com um comentário próprio:

```tsx
      {/* Comunicações — preferência de e-mail marketing (visível para todos os membros, é por usuário) */}
      <EmailPreferencesSection />
```

- [ ] **Step 4: Build local**

Run: `pnpm build`
Expected: sem erros de TypeScript.

- [ ] **Step 5: Commit**

```bash
git add src/pages/Settings.tsx
git commit -m "feat(settings): card de preferencia de email marketing"
```

---

### Task 4: Deploy e verificação ao vivo

- [ ] **Step 1: Confirmar migration já aplicada (Task 1) e frontend commitado (Tasks 2-3)**

`git status -sb` deve mostrar zero commits ahead depois do `git push origin main`.

- [ ] **Step 2: Deploy do frontend**

Disparar deploy Easypanel → aguardar container novo (`docker ps --filter name=dizpara-front`) ficar `healthy` → comparar hash do bundle (`curl https://dizpara.com/ | grep index-`) com o hash do `pnpm build` local mais recente.

- [ ] **Step 3: Verificação visual ao vivo**

Logar na plataforma (conta de teste), abrir Configurações, rolar até o novo card "Comunicações por E-mail", confirmar que aparece logo abaixo do card de cookies/analytics, clicar no botão de alternar, confirmar que o badge muda ("Recebendo" ↔ "Não recebendo") e que o toast de sucesso aparece.

- [ ] **Step 4: Verificação no banco**

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres -c "SELECT id, email_marketing_opt_in FROM public.profiles WHERE id = '<id do usuário de teste>';"
```

Expected: valor reflete o último clique feito no Step 3.

- [ ] **Step 5: Recarregar a página e confirmar persistência**

Dar reload na página de Configurações — o badge deve continuar mostrando o mesmo estado (não volta pro default `true` visualmente).
