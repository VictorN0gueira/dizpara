# Toggle de Tema (Claro/Escuro) — Design

## Objetivo

Adicionar um botão de troca de tema claro/escuro persistido por usuário, e ativar de fato o dark mode nas telas de maior tráfego do app — hoje o Tailwind já está configurado pra dark mode por classe (`darkMode: ['class']`) e o `index.css` já tem os tokens de cor completos pros dois temas, mas **nada liga isso**: não existe nenhum `ThemeProvider`, toggle, leitura de `prefers-color-scheme` ou `localStorage` em lugar nenhum do código hoje. As 601 ocorrências de `dark:` já escritas em 73 arquivos estão mortas (nunca visualmente exercitadas), e ~534 ocorrências de cor chumbada (`zinc-*`/`gray-*` direto) em 99 arquivos vão aparecer quebradas assim que o dark mode for realmente ativado.

## Escopo desta entrega (Fase 1)

**Shell do app** (afeta todas as telas internas de uma vez):
`Header.tsx`, `Sidebar.tsx`, `AppLayout.tsx`, `MobileDrawer.tsx`.

**Telas de maior tráfego**, auditadas e corrigidas pra usar os tokens semânticos (`bg-card`, `text-foreground`, `border-border`, `bg-muted` etc.) em vez de cor chumbada:
- Dashboard (`src/pages/Dashboard.tsx`)
- Leads (`src/pages/Leads.tsx` + `src/components/features/leads/LeadDetailModal.tsx`)
- Pipeline (`src/pages/Pipeline.tsx` + `src/components/features/pipeline/LeadCardParts.tsx`)
- Campanhas (`src/pages/Campaigns.tsx` + `CampaignCreateModal.tsx` + `CampaignDetail.tsx`)
- Automações / editor de fluxo completo: `src/pages/Automations.tsx`, `FlowEditor.tsx`, `FlowConfigPanel.tsx`, `FlowNodePalette.tsx`, `FlowManualRunModal.tsx`, `FlowRunsLog.tsx`, `EdgeInsertPanel.tsx`, `AiAgentConfigPanel.tsx`
- Landing (`src/pages/Landing.tsx`) e tela de login (`src/pages/Auth.tsx`) — são as telas mais vistas do produto, inclusive por quem nunca logou

**Intencionalmente NÃO theme-aware** (mantém como está, por design — cor de categoria, não de tema): `src/components/features/flow-editor/theme.ts` (accent colors dos nós) e `canvas.css` (anel de animação de nó rodando).

**Fora desta Fase 1** (documentado como pendência de Fase 2, sem tocar agora): Conexões, Billing, Configurações, telas de `/admin`, páginas legais, Blog, MeusDados, Descadastro, o construtor de Formulários (`Forms.tsx`) e componentes de analytics menores. Essas telas continuam com a aparência atual (que pode ficar visualmente incorreta se alguém ativar o dark mode antes da Fase 2 — aceito conscientemente pelo usuário).

**Fora do recurso inteiro, não só da Fase 1**: `CaptureFormPublic.tsx` (formulário público de captura). Esse formulário é embutido no site do cliente final e deve seguir a marca dele, não o tema do DizPara — nunca deve reagir ao toggle.

## Arquitetura

### Componente do toggle

`src/components/ui/theme-toggle.tsx` (novo) — adaptado do componente enviado pelo usuário, mas:
- Usa `@phosphor-icons/react` (`Moon`/`Sun`), não `lucide-react` — evita instalar uma segunda lib de ícones quando o Phosphor já é o padrão do projeto (usado em todos os outros componentes).
- Sem estado local (`useState(isDark)`) — lê/escreve através do `ThemeContext` (abaixo).
- Markup: `<button>` real (não `<div role="button">`), com `aria-label` dinâmico ("Mudar para tema claro" / "Mudar para tema escuro") — semântica e navegação por teclado corretas de graça.

### Estado do tema — `ThemeContext`

`src/contexts/ThemeContext.tsx` (novo). Expõe `{ theme: 'light' | 'dark'; setTheme(theme): void }`.

- Montado em `main.tsx`, dentro do `OrgProvider` e envolvendo `App` (precisa de `useOrg()` pra ler `profile.theme_preference`).
- **Resolução inicial** (ordem de prioridade):
  1. Um `<script>` inline síncrono em `index.html` (roda antes do React montar, evita flash): lê `localStorage.getItem('dizpara-theme')` — se existir (`'light'` ou `'dark'`), aplica a classe `dark` no `<html>` de acordo; se não existir, usa `window.matchMedia('(prefers-color-scheme: dark)').matches`.
  2. O `ThemeProvider` lê o estado que a classe já está no DOM (setado pelo script acima) como valor inicial do React — sem re-render extra, sem flash.
  3. Quando `profile` carrega (via `useOrg()`) e `profile.theme_preference` não é `null`: se for diferente do estado atual, aplica por cima (o perfil salvo é a fonte da verdade pra quem já escolheu antes, inclusive vindo de outro dispositivo).
- **`setTheme(theme)`**: aplica a classe no `<html>` e grava no `localStorage` **imediatamente** (feedback instantâneo, sem esperar rede); em paralelo, se houver `user` autenticado, `supabase.from('profiles').update({ theme_preference: theme }).eq('id', user.id)` (mesmo padrão já usado em `Settings.tsx` pra `avatar_url`/`name`). Se a escrita falhar, mostra um toast de erro avisando que a preferência pode não persistir entre dispositivos — a troca visual já aplicada não é revertida.
- Deslogado (Landing, Auth): não há perfil pra salvar — funciona só com `localStorage`/preferência do sistema, o que é o comportamento esperado.

### Persistência — nova coluna

Migration nova (`supabase/migrations/436_profile_theme_preference.sql`):
```sql
ALTER TABLE public.profiles
  ADD COLUMN theme_preference text NULL
  CHECK (theme_preference IN ('light', 'dark'));
```
`NULL` = a pessoa nunca escolheu manualmente ainda (comportamento: segue o sistema). Cada usuário da mesma org tem sua própria preferência — não é uma configuração de org.

`DbProfile` (`src/types/database.ts`) ganha `theme_preference: 'light' | 'dark' | null`.

### Onde o toggle aparece

Dentro de `Header.tsx`, no container `<div className="flex items-center gap-2 ml-auto flex-shrink-0">` (linha ~349) que já contém os badges de cota de Leads/Campanhas WhatsApp (condicionais por plano), o sino de notificações e o avatar — **antes** de `<NotificationBell />`. Esse container já é flexbox com `gap-2`: quando o badge de WhatsApp aparece/some conforme o plano, o sino e o avatar já se realinham sozinhos hoje — o toggle herda esse comportamento automaticamente, sem nenhum código extra de alinhamento.

Landing e Auth não usam `Header.tsx` (são páginas públicas com nav própria) — o toggle entra no nav de cada uma delas, num canto equivalente (canto superior direito).

## Testes

- Teste unitário da lógica de resolução inicial do `ThemeContext` (localStorage presente vs. ausente vs. `matchMedia`, e reconciliação quando `profile.theme_preference` chega depois).
- Verificação visual (Playwright, claro e escuro) nas telas da Fase 1 listadas acima — screenshot de cada uma nos dois temas, conferindo que nada ficou ilegível (texto sobre fundo da mesma cor, ícone invisível, etc.), seguindo o padrão de teste visual já usado nesta sessão pro redesenho do `PlanChangeNotification`.
- Verificação manual do realinhamento do header: comparar org com 1 badge de cota vs. 2 badges, nos dois temas.
