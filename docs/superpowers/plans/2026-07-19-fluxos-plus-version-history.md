# Fluxos Plus — Histórico de Versões Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Toda vez que o usuário clica "Salvar" manualmente num fluxo, uma cópia (nodes/edges/viewport) fica guardada no histórico; o usuário pode abrir esse histórico, ver as últimas 20 versões e restaurar qualquer uma delas.

**Architecture:** Nova tabela `flow_automation_versions` (migration manual via SSH, mesmo padrão de todas as migrations deste projeto self-hosted), com um trigger de banco que mantém automaticamente só as 20 versões mais recentes por fluxo (não depende de nenhuma lógica de aplicação lembrar de limpar). No frontend, o save manual (já existe, `isManual=true` desde a correção do toast) grava uma versão nova após atualizar `flow_automations`; um painel novo lista as versões e "Restaura" grava a versão escolhida de volta em `flow_automations` (não apaga versões futuras — é sempre um novo save em cima, como um `git revert`) e força o remount do editor pra refletir a mudança no canvas.

**Tech Stack:** PostgreSQL (migration), React + TypeScript (frontend).

## Global Constraints

- Só saves manuais (`isManual=true`) geram uma versão no histórico — autosave nunca grava versão.
- No máximo 20 versões guardadas por fluxo — a mais antiga é descartada automaticamente quando a 21ª é criada.
- Restaurar uma versão antiga NÃO apaga as versões mais recentes que vieram depois — o restore em si vira uma versão nova no topo do histórico (semântica de "reverter", não de "rebobinar").
- Isolamento por organização idêntico ao resto do projeto: RLS via `org_id = public.my_org_id()`.
- Deploy da migration é manual via SSH (self-hosted, sem CLI) — última tarefa é um roteiro guiado.
- `npm run build` é a checagem de tipo autoritativa do frontend.

---

### Task 1: Migration — tabela `flow_automation_versions`

**Files:**
- Create: `supabase/migrations/255_flow_automation_versions.sql`

**Interfaces:**
- Produces: tabela `public.flow_automation_versions` com colunas `id, flow_id, org_id, created_by, nodes, edges, viewport, trigger_type, trigger_types, created_at` — consumida pela Task 2 (frontend, INSERT ao salvar manualmente + SELECT no painel de histórico).

- [ ] **Step 1: Escrever a migration**

Crie `supabase/migrations/255_flow_automation_versions.sql`:

```sql
-- Historico de versoes salvas manualmente de um fluxo (Fluxos Plus).
-- So save manual gera versao (autosave nao); mantem so as ultimas 20 por fluxo via trigger.

CREATE TABLE IF NOT EXISTS public.flow_automation_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  flow_id       uuid NOT NULL REFERENCES public.flow_automations(id) ON DELETE CASCADE,
  org_id        uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by    uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  nodes         jsonb NOT NULL,
  edges         jsonb NOT NULL,
  viewport      jsonb NOT NULL,
  trigger_type  text,
  trigger_types text[],
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.flow_automation_versions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "flow_automation_versions_isolation"
  ON public.flow_automation_versions
  FOR ALL
  USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX IF NOT EXISTS idx_flow_versions_flow
  ON public.flow_automation_versions(flow_id, created_at DESC);

-- Mantem so as ultimas 20 versoes por flow_id -- roda apos cada insert.
CREATE OR REPLACE FUNCTION public.trim_flow_automation_versions()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM public.flow_automation_versions
  WHERE flow_id = NEW.flow_id
    AND id NOT IN (
      SELECT id FROM public.flow_automation_versions
      WHERE flow_id = NEW.flow_id
      ORDER BY created_at DESC
      LIMIT 20
    );
  RETURN NEW;
END;
$$;

CREATE TRIGGER flow_automation_versions_trim
  AFTER INSERT ON public.flow_automation_versions
  FOR EACH ROW EXECUTE FUNCTION public.trim_flow_automation_versions();
```

- [ ] **Step 2: Validar sintaxe localmente (sem banco disponível localmente, checagem estática)**

Este projeto não roda Postgres local — confirme visualmente que o SQL segue exatamente o padrão de `supabase/migrations/217_flow_automations.sql` (mesma estrutura de tabela + RLS + índice), e que os nomes de tabela/coluna referenciados (`flow_automations`, `organizations`, `profiles`, `my_org_id()`) já existem no schema (confirmados em `217_flow_automations.sql` e usados amplamente em outras migrations deste projeto).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/255_flow_automation_versions.sql
git commit -m "feat(db): tabela flow_automation_versions com trim automatico de 20 versoes"
```

---

### Task 2: Frontend — gravar versão ao salvar + painel de histórico + restaurar

**Files:**
- Modify: `src/pages/Automations.tsx` (`handleSaveFlow`, novo `handleRestoreVersion`, `key={editingFlow.id}` do `<FlowEditor>`, novo state `restoreNonce`)
- Create: `src/components/features/flow-editor/FlowVersionHistoryPanel.tsx`
- Modify: `src/components/features/flow-editor/FlowEditorToolbar.tsx` (botão "Histórico")
- Modify: `src/components/features/flow-editor/FlowEditor.tsx` (prop `onOpenHistory` + repasse pro toolbar)

**Interfaces:**
- Consumes: tabela `flow_automation_versions` da Task 1.
- Produces: nenhuma interface nova consumida por outra tarefa — último componente da cadeia.

- [ ] **Step 1: Gravar uma versão ao salvar manualmente (`Automations.tsx`)**

Em `handleSaveFlow`, logo depois do `qc.invalidateQueries(...)` e antes do `if (isManual) toast.success(...)`, adicione:

```ts
      if (isManual) {
        const { data: { user } } = await supabase.auth.getUser()
        await supabase.from('flow_automation_versions').insert({
          flow_id: editingFlow.id,
          org_id: org!.id,
          created_by: user?.id ?? null,
          nodes,
          edges,
          viewport,
          trigger_type: triggerType,
          trigger_types: triggerTypesValue,
        } as never)
      }
```

(Falha ao gravar a versão não deve impedir o save do fluxo em si — o `flow_automations.update` já rodou com sucesso antes deste bloco. Se este `insert` falhar, deixe propagar pro `catch` existente da função, que já mostra `toast.error('Erro ao salvar fluxo')` — aceitável: o usuário sabe que algo deu errado, mesmo que o fluxo em si tenha sido salvo; não é escopo desta tarefa refinar essa mensagem.)

- [ ] **Step 2: Criar `FlowVersionHistoryPanel.tsx`**

Crie `src/components/features/flow-editor/FlowVersionHistoryPanel.tsx`:

```tsx
import { useQuery } from '@tanstack/react-query'
import { X, ClockCounterClockwise } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import type { FlowNode, FlowEdge, Viewport } from './types'

type FlowVersion = {
  id: string
  nodes: FlowNode[]
  edges: FlowEdge[]
  viewport: Viewport
  trigger_type: string | null
  trigger_types: string[] | null
  created_at: string
}

type Props = {
  flowId: string
  onClose: () => void
  onRestore: (version: FlowVersion) => Promise<void>
}

function formatRelative(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime()
  const diffMin = Math.round(diffMs / 60_000)
  if (diffMin < 1) return 'agora mesmo'
  if (diffMin < 60) return `há ${diffMin} min`
  const diffH = Math.round(diffMin / 60)
  if (diffH < 24) return `há ${diffH}h`
  const diffD = Math.round(diffH / 24)
  return `há ${diffD}d`
}

export function FlowVersionHistoryPanel({ flowId, onClose, onRestore }: Props) {
  const { data: versions = [], isLoading } = useQuery({
    queryKey: ['flow-versions', flowId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('flow_automation_versions')
        .select('id, nodes, edges, viewport, trigger_type, trigger_types, created_at')
        .eq('flow_id', flowId)
        .order('created_at', { ascending: false })
        .limit(20)
      if (error) throw error
      return (data ?? []) as unknown as FlowVersion[]
    },
  })

  return (
    <div
      className="absolute inset-0 z-[100] flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-[420px] max-h-[80vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
            <ClockCounterClockwise size={16} />
            Histórico de versões
          </h3>
          <button
            className="w-7 h-7 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-500"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-4 flex flex-col gap-2">
          {isLoading && <p className="text-[12px] text-slate-400 text-center py-4">Carregando…</p>}
          {!isLoading && versions.length === 0 && (
            <p className="text-[12px] text-slate-400 text-center py-4">Nenhuma versão salva ainda.</p>
          )}
          {versions.map((v, i) => (
            <div
              key={v.id}
              className="flex items-center justify-between px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50"
            >
              <div>
                <p className="text-[12px] font-medium text-slate-800">
                  {i === 0 ? 'Versão mais recente' : `Versão de ${new Date(v.created_at).toLocaleString('pt-BR')}`}
                </p>
                <p className="text-[10px] text-slate-400">{formatRelative(v.created_at)} · {v.nodes.length} nós</p>
              </div>
              {i > 0 && (
                <button
                  type="button"
                  onClick={() => onRestore(v)}
                  className="text-[11px] font-medium text-blue-600 hover:text-blue-700 hover:underline shrink-0 ml-2"
                >
                  Restaurar
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
```

(A versão mais recente, índice 0, não tem botão "Restaurar" — ela já É o estado atual do fluxo, restaurar nela não faria nada.)

- [ ] **Step 3: Expor o botão "Histórico" em `FlowEditorToolbar.tsx`**

Adicione a prop `onOpenHistory` e o botão, logo antes do botão "Salvar":

```tsx
type Props = {
  flowName: string
  enabled: boolean
  isSaving: boolean
  validationIssueCount: number
  onBack: () => void
  onSave: () => Promise<void>
  onToggleEnable: (enabled: boolean) => Promise<void>
  onRun?: () => void
  onOpenHistory: () => void
}
```

```tsx
export function FlowEditorToolbar({ flowName, enabled, isSaving, validationIssueCount, onBack, onSave, onToggleEnable, onRun, onOpenHistory }: Props) {
```

E no JSX, imediatamente antes do bloco `{/* Salvar */}`:

```tsx
      {/* Histórico */}
      <button
        onClick={onOpenHistory}
        className="flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg
          border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300
          hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
      >
        <ClockCounterClockwise size={14} />
        Histórico
      </button>
```

Adicione `ClockCounterClockwise` ao import de `@phosphor-icons/react` no topo do arquivo.

- [ ] **Step 4: Wire no `FlowEditor.tsx`**

Adicione `onOpenHistory: () => void` ao `type Props` de `FlowEditor` (junto aos outros já existentes: `flow`, `onSave`, `onToggleEnable`, `onBack`, `isSaving`), e repasse pra `FlowEditorToolbar`:

```tsx
        <FlowEditorToolbar
          flowName={flow.name}
          enabled={flow.enabled}
          isSaving={isSaving}
          validationIssueCount={validationIssueCount}
          onBack={onBack}
          onSave={handleSave}
          onToggleEnable={onToggleEnable}
          onRun={() => setShowRunModal(true)}
          onOpenHistory={onOpenHistory}
        />
```

(Localize o `<FlowEditorToolbar` já existente e adicione só a prop `onOpenHistory={onOpenHistory}` — as demais props já estão lá, não reescreva o bloco inteiro se as outras props tiverem nomes/ordem diferentes do que está aqui; apenas acrescente a prop nova.)

- [ ] **Step 5: Renderizar o painel e implementar o restore em `Automations.tsx`**

Adicione o estado e handler, próximo a `isSavingFlow`:

```ts
  const [showVersionHistory, setShowVersionHistory] = useState(false)
  const [restoreNonce, setRestoreNonce] = useState(0)

  async function handleRestoreVersion(version: { nodes: FlowNode[]; edges: FlowEdge[]; viewport: FlowAutomation['viewport']; trigger_type: string | null; trigger_types: string[] | null }) {
    if (!editingFlow) return
    await handleSaveFlow(version.nodes, version.edges, version.trigger_types ?? (version.trigger_type ? [version.trigger_type] : []), version.viewport, true)
    setShowVersionHistory(false)
    setRestoreNonce(n => n + 1)
    toast.success('Versão restaurada!')
  }
```

Troque `key={editingFlow.id}` no `<FlowEditor>` por:

```tsx
          key={`${editingFlow.id}-${restoreNonce}`}
```

(Isso força o `FlowEditor` a desmontar/remontar após um restore, recarregando o canvas com os dados restaurados — sem essa mudança de `key`, o canvas continuaria mostrando o estado anterior ao restore, já que o efeito interno do `FlowEditor` só resincroniza quando `flow.id` muda, não quando o conteúdo de `flow` muda.)

Adicione a prop `onOpenHistory={() => setShowVersionHistory(true)}` no `<FlowEditor>`, e logo depois dele (mesmo nível JSX, dentro do wrapper que já engloba o `FlowEditor`):

```tsx
        {showVersionHistory && (
          <FlowVersionHistoryPanel
            flowId={editingFlow.id}
            onClose={() => setShowVersionHistory(false)}
            onRestore={handleRestoreVersion}
          />
        )}
```

Importe o componente novo no topo do arquivo:

```ts
import { FlowVersionHistoryPanel } from '@/components/features/flow-editor/FlowVersionHistoryPanel'
```

- [ ] **Step 6: Rodar build+testes**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: tudo verde (139/139 testes reais + suítes Deno-only pré-existentes já documentadas).

- [ ] **Step 7: Commit**

```bash
git add src/pages/Automations.tsx src/components/features/flow-editor/FlowVersionHistoryPanel.tsx src/components/features/flow-editor/FlowEditorToolbar.tsx src/components/features/flow-editor/FlowEditor.tsx
git commit -m "feat(fluxos-plus): historico de versoes com restaurar (ultimas 20, so save manual)"
```

---

### Task 3: Deploy manual guiado da migration

**Files:** nenhum (tarefa operacional).

Executado pelo controller — a migration precisa rodar contra o Postgres de produção via SSH, seguindo exatamente o mesmo procedimento já usado nas migrations deste projeto (`Acessos/Servidor VPS.md`): copiar o `.sql` pro servidor e rodar `docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < arquivo.sql`.

- [ ] **Step 1: Rodar a migration em produção**

Copiar `supabase/migrations/255_flow_automation_versions.sql` pro servidor (SFTP) e rodar via `docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < /root/255_flow_automation_versions.sql`. Confirmar saída sem erros (a tabela, índice, função e trigger são criados).

- [ ] **Step 2: Confirmar a tabela existe**

Rodar `docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "\d public.flow_automation_versions"` e confirmar que a estrutura bate com a migration.

- [ ] **Step 3: Deploy do frontend**

Depois que a Task 2 (frontend) estiver commitada: `git push origin main`, depois clicar "Implantar" no serviço `dizpara-front` do Easypanel (mesmo procedimento já usado nesta sessão) — sem esse passo, as mudanças de frontend não vão pro ar (lição já registrada no ledger desta sessão).

- [ ] **Step 4: Atualizar o ledger**

Registrar em `.superpowers/sdd/progress.md` a conclusão da feature de histórico de versões.
