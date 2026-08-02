# SuperAdmin: métricas ao vivo + saúde operacional (substitui o Sentry)

## Contexto e motivação

O SuperAdmin já tem métricas de **negócio** (`/admin/dashboard`: MRR, orgs, leads,
log de auditoria) mas nenhuma métrica de **saúde operacional** — nada sobre crons,
conexões WhatsApp, ou erros reais das Edge Functions. O Sentry foi adiado
(decisão do usuário), então este projeto assume esse papel: dar visibilidade real
e ao vivo do que está funcionando ou quebrando em produção, direto no painel que
o usuário já usa.

Pedido do usuário: "métricas em tempo real, ao vivo e funcionais" +
"quanto mais melhorias... mais qualidade visual, mais itens... melhor" +
"fique muito atento para visualização, para que fique bonito e fácil de entender
visualmente" — qualidade visual é requisito de primeira classe, não acabamento.

## Escopo

1. Página nova `/admin/sistema` — saúde operacional.
2. `/admin/dashboard` existente ganha atualização ao vivo (sem F5).
3. Captura real de erros das Edge Functions (~70 functions, todas de uma vez —
   decisão do usuário) — a peça que substitui o Sentry.
4. Painel de backup — fecha o ciclo com o backup automatizado da Fase 22
   (mostra quando rodou a última vez e se deu certo).

## Arquitetura

### Dados novos (migration)

- **`platform_error_log`** — `id, function_name, error_message, error_context jsonb,
  org_id nullable, severity ('error'|'warning'), created_at`. RLS: só
  `is_platform_admin()` lê (RPC já existe, reusada). Só `service_role` insere.
  Índices em `created_at desc` e `(function_name, created_at desc)`.
- **`system_backup_log`** — `id, backup_type, file_name, file_size_bytes, status
  ('success'|'failed'), error_message nullable, created_at`. O script de backup
  da VPS (`/root/backup_dizpara_db.sh`) passa a gravar aqui via `psql` direto no
  fim de cada execução (já tem acesso root ao banco, não precisa de chave nova).
- **RPCs admin-only** (todas `SECURITY DEFINER`, todas checam
  `is_platform_admin()` internamente e lançam exceção se não for admin):
  - `admin_cron_health()` — agrega `cron.job` + `cron.job_run_details`: última
    execução, status, sequência de falhas recentes, atraso vs. agendado.
  - `admin_whatsapp_health()` — todas as instâncias WhatsApp de todas as orgs:
    nome da org, status de conexão, dia/estado de aquecimento, score de risco,
    mensagens hoje.
  - `admin_email_health()` — taxa de sucesso/falha de envios recentes (24h/7d).
  - `admin_system_stats()` — tamanho do banco + último registro de
    `system_backup_log`.

### Captura de erro (`_shared/log-error.ts`)

Helper único, chamado a partir do `catch` de cada Edge Function, **complementando**
(não substituindo) o `console.error` que já existe:

```ts
export async function logError(supabase, opts: {
  functionName: string
  error: unknown
  context?: Record<string, unknown>
  orgId?: string | null
  severity?: 'error' | 'warning'
}): Promise<void>
```

Nunca lança — uma falha ao logar não pode derrubar o fluxo real da function.
Mensagem truncada (2000 chars) antes de gravar.

**Retrofit nas ~70 functions**: mecânico e extenso — dado o volume, a
implementação vai ser paralelizada (múltiplos agentes trabalhando em lotes de
functions, seguindo o mesmo padrão exato), não feita sequencialmente uma por uma.

### Tempo real

- **Erros**: Supabase Realtime (`postgres_changes` em `platform_error_log`) —
  aparece na tela assim que é gravado.
- **Crons/WhatsApp/E-mail/Backup**: refetch automático (~30s, via React Query
  `refetchInterval`) — não são dados que mudam a cada segundo, não precisam de
  Realtime de verdade.
- **Dashboard de negócio**: assina `postgres_changes` nas tabelas que já têm
  `REPLICA IDENTITY FULL` (`organizations`, `campaigns`, etc. — já configuradas
  em fases anteriores da auditoria) pra invalidar as queries automaticamente.

### Frontend

- `src/pages/admin/AdminSystem.tsx` (rota `/admin/sistema`), item novo no menu
  do SuperAdmin (Sidebar), ao lado de Visão Geral/Organizações/Usuários/Auditoria.
- Seções: Crons, WhatsApp, Erros recentes, E-mail, Banco & Backup.
- `AdminDashboard.tsx`: adiciona as assinaturas Realtime nas queries existentes.
- Visual: usa a linguagem já estabelecida no `/admin/dashboard` (cards, cores por
  status) — pra qualidade de gráfico/sparkline/paleta, a implementação consulta
  a skill `dataviz` antes de escrever qualquer componente de visualização, em
  vez de inventar padrão novo. `recharts` já é dependência do projeto.

## Tratamento de erro

- `logError` nunca propaga exceção (try/catch interno silencioso).
- As 4 RPCs admin-only rejeitam qualquer chamador que não seja platform admin
  (mesmo padrão de `is_platform_admin()` já usado no resto do sistema).
- Se uma seção do painel falhar ao carregar (RPC indisponível), a seção mostra
  estado de erro isolado — não derruba as outras seções da página.

## Testes

- `_shared/log-error.test.ts` — função pura testável com um client Supabase
  fake, mesmo padrão de `admin-auth.test.ts`/`subscription-guard.test.ts`
  (Fase 20): nunca lança, trunca mensagem longa, grava contexto opcional.
- Verificação ao vivo pós-deploy (mesma metodologia de toda a auditoria):
  disparar um erro sintético numa function e confirmar que aparece no feed via
  Realtime; conferir que as 4 RPCs retornam dado real de produção; confirmar
  que um usuário não-admin recebe erro ao chamar as RPCs.

## Fora de escopo (explícito)

- Alertas automáticos (e-mail/Slack quando algo quebra) — só visualização por
  enquanto, alertar é um projeto futuro se for preciso.
- Métricas de infraestrutura de container (CPU/memória do Docker) — não há
  fonte de dado simples via Postgres; ficaria pra uma iteração futura se for
  importante.
