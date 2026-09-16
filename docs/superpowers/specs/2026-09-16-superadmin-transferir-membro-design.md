# Superadmin — Bloco C: Transferir Membro Entre Orgs

## Contexto

Hoje **não existe nenhum caminho** no sistema para mover um usuário existente entre organizações. O fluxo de convite bloqueia explicitamente qualquer e-mail que já tenha conta (`check_email_exists`, verificado em `accept-invite/index.ts` e em `createOrgMember` de `admin-actions/index.ts`) — mas isso acontece na hora de *aceitar* o convite, não na hora de criá-lo. Grep por `move_member`/`transfer_member`/`change_org` em todo `supabase/` não retornou nenhum resultado: esta feature é greenfield, sem nenhum precedente parcial pra reaproveitar.

Casos de uso reais já validados pelo usuário: conta criada errada / org duplicada, pessoa mudou de empresa, mover alguém pra uma org de teste, e cenário preventivo (ainda não aconteceu, mas quer o caminho pronto). Exigência explícita e repetida: segurança extrema, sem vazar endpoint, sem permitir uso por usuário não autorizado.

**Decisões já tomadas num brainstorming anterior desta mesma sessão** (antes de o trabalho ter sido reordenado para começar pelo Bloco A — Inteligência de Receita, já entregue): a transferência pelo superadmin pode empurrar a org destino acima do limite de membros do plano dela (ex. Starter até 3 membros) — isso não bloqueia a ação, e o painel deve mostrar esse excesso, não escondê-lo.

## Modelo de dados relevante (confirmado ao vivo no schema atual, não por suposição)

- `profiles.id` é o **mesmo** `auth.users.id` (FK 1:1, `ON DELETE CASCADE`) — não existe "múltiplos perfis por pessoa". Transferir é literalmente atualizar `profiles.org_id` na mesma linha, não criar um perfil novo.
- `profiles_one_owner_per_org` (migration 487): **índice único parcial** garantindo no máximo 1 `role='owner'` por `org_id`. Isso restringe tanto quem pode ser transferido quanto qual papel a pessoa pode assumir na org destino.
- `leads.assigned_to` referencia `profiles(id)` **sem nenhuma validação cross-org** — nenhum trigger impede hoje um lead ficar atribuído a alguém de outra org.
- `lead_favorites (user_id, lead_id)`: sem coluna `org_id`. Como uma pessoa só pertence a uma org por vez, todo favorito dela é, por construção, de leads da org atual — não precisa fazer JOIN pra saber "quais favoritos são da org antiga", são todos.
- `lead_search_history`: **tem** `org_id` (migration 188) — já corretamente isolada, não precisa de nenhum tratamento nesta feature.
- `campaign_schedules.favorites_user_id` referencia `profiles(id)`; a campanha resolve sua audiência a partir de `lead_favorites` desse usuário (migration 451). A tabela já tem um jeito nativo de pausar sem apagar: `enabled boolean DEFAULT true` + `disabled_reason text` com `CHECK` restrito a uma lista fixa de valores (`'user','max_occurrences','ends_at','consecutive_failures','consecutive_skips','plan_downgrade'`) — vamos precisar adicionar um valor novo a essa lista (ex. `'member_transferred'`).
- `profiles.permissions` (jsonb, migration 246): sem vínculo formal de org — é "o que esse perfil pode fazer", implicitamente amarrado à org atual só porque a linha de `profiles` já tem `org_id`.
- `admin_audit_log`: colunas confirmadas — `admin_id, action, target_org_id, target_org_id_snapshot, target_user_id, before, after, metadata, ip_address, created_at`.
- `org_activity_log`: colunas `org_id, actor_id, event_type, entity_name, metadata, created_at`, escrita só via RPC `log_org_event(...)` (service_role only). Não existe hoje nenhum `event_type` para "saiu/entrou por transferência" — precisa de um tipo novo, e esse tipo precisa entrar na lista de retenção de 365 dias do cron `cleanup-org-activity-log` (a mesma lista cujo esquecimento já causou um incidente real de perda de dado nesta sessão, migration 499 — não repetir o mesmo erro aqui).
- `is_platform_admin()`: assinatura mantém `uid uuid default auth.uid()` mas o corpo ignora o parâmetro — sempre chamar sem argumento.
- `check_member_limit(p_org_id)`: só é chamada manualmente em convite/aceite, não é trigger. Não entra em jogo numa transferência (que não insere linha nova em `profiles`, só atualiza `org_id`) — mas o requisito já validado é que o limite **não deve bloquear** a transferência de qualquer forma, então isso é confirmação de que nada precisa ser feito aqui, só a exibição do excesso na UI.

## Decisões de escopo (Q&A desta sessão)

1. **Modelo: troca completa.** Uma pessoa só pertence a uma org por vez — sai de A, entra em B. Sem multi-org.
2. **Leads atribuídos na org antiga**: `assigned_to` vira `NULL` automaticamente.
3. **Favoritos + campanhas dependentes**: os favoritos da pessoa na org antiga são apagados; qualquer `campaign_schedules` com `favorites_user_id` apontando pra ela é pausada (`enabled = false`, `disabled_reason = 'member_transferred'`), nunca deixada quebrar silenciosamente.
4. **Papel/permissões na org nova**: escolhidos pelo superadmin no momento da transferência — nunca herdados da org antiga.
5. **Ponto de entrada**: a partir da tela da organização (`AdminOrgDetail.tsx`), na linha do membro.
6. **Notificação**: nenhuma — só auditoria interna (`admin_audit_log` + `org_activity_log`), mesmo padrão das outras ações administrativas deste painel.
7. **Transferir o dono da org**: **bloqueado**. Se `profiles.role = 'owner'` na org atual, a RPC recusa com uma mensagem clara — o superadmin precisa primeiro trocar o papel dela (ação já existente, `update_member_role`) ou promover outra pessoa a dona, antes de conseguir mover essa.
8. **Limite de plano da org destino**: não bloqueia. A org pode ficar acima do limite do plano dela depois da transferência — já é o comportamento pretendido, confirmado num brainstorming anterior.

## Arquitetura

Uma **RPC nova, atômica** (`admin_transfer_member`) faz toda a mutação numa única transação Postgres — perfil, leads, favoritos e campanhas mudam juntos ou nada muda. Mesmo raciocínio já aplicado a `admin_backfill_snapshot_from_invoices` e aos triggers de limite de plano deste projeto: mutações relacionadas que precisam ser tudo-ou-nada vivem dentro de uma função de banco, não espalhadas em múltiplas chamadas REST separadas do lado do Edge Function (que não têm transação cross-request).

Uma **segunda RPC, só leitura** (`admin_preview_member_transfer`) calcula o impacto (quantos leads seriam desatribuídos, quantos favoritos apagados, quantas campanhas pausadas) **antes** de executar de verdade — alimenta a tela de confirmação.

As duas são chamadas por uma **ação nova dentro de `admin-actions/index.ts`** (`transfer_member`), seguindo o padrão já usado por `createOrgMember`/`deleteUser`/`updateUserProfile`: o Edge Function valida o superadmin via `requireAdmin()` e grava a auditoria via `auditLog()` (que já escreve em `admin_audit_log`); a RPC faz a mutação real e retorna os números do impacto pra registrar no `metadata` da auditoria.

## RPCs

### `admin_preview_member_transfer(p_user_id uuid, p_new_org_id uuid, p_new_role text)`

Só leitura, `SECURITY DEFINER`, guarda `is_platform_admin()` padrão. Recebe o papel já escolhido no modal (a UI coleta org destino + papel + permissões antes de chamar a prévia — ver seção "Tela") pra poder checar também o conflito de dono duplicado. Retorna:

```
current_org_id uuid,
current_role text,
leads_to_unassign integer,
favorites_to_delete integer,
campaigns_to_pause integer,
blocked_reason text  -- NULL se pode prosseguir; senão, o motivo:
                      -- 'is_owner' | 'is_sole_member' | 'same_org' | 'destination_already_has_owner'
```

Calcula os 3 números via `COUNT(*)` simples nas tabelas relevantes filtrando por `p_user_id`, e verifica as quatro travas de bloqueio (dono, único membro, mesma org, dono duplicado no destino) sem executar nada. A tela de confirmação só habilita o botão de confirmar se `blocked_reason IS NULL`.

### `admin_transfer_member(p_user_id uuid, p_new_org_id uuid, p_new_role text, p_new_permissions jsonb)`

`SECURITY DEFINER`, guarda `is_platform_admin()` padrão. Dentro da mesma transação:

1. Revalida as travas de bloqueio (não confiar só na prévia — o estado pode ter mudado entre a prévia e a execução): recusa se `p_user_id` é `owner`, se é o único membro da org atual, se `p_new_org_id` é a mesma org atual, ou se `p_new_role = 'owner'` e a org destino já tem um dono (`profiles_one_owner_per_org` faria isso falhar de qualquer forma com um erro `23505` feio — melhor checar antes e devolver uma mensagem clara).
2. `UPDATE leads SET assigned_to = NULL WHERE assigned_to = p_user_id` (org antiga).
3. `DELETE FROM lead_favorites WHERE user_id = p_user_id`.
4. `UPDATE campaign_schedules SET enabled = false, disabled_reason = 'member_transferred' WHERE favorites_user_id = p_user_id AND enabled = true`.
5. `UPDATE profiles SET org_id = p_new_org_id, role = p_new_role, permissions = p_new_permissions, updated_at = now() WHERE id = p_user_id`.
6. `PERFORM log_org_event(<org_antiga>, p_user_id, 'member_transferred_out', ...)` e `PERFORM log_org_event(p_new_org_id, p_user_id, 'member_transferred_in', ...)`.
7. Retorna os mesmos 3 números da prévia (quantos leads/favoritos/campanhas foram realmente afetados), pra a Edge Function incluir no `metadata` do `admin_audit_log`.

`REVOKE ALL ... FROM PUBLIC, anon` + `GRANT EXECUTE ... TO authenticated` nas duas — mesmo padrão das RPCs financeiras já entregues (a guarda interna `is_platform_admin()` é quem barra usuário comum, não o GRANT).

## Migrations adicionais necessárias

- Adicionar `'member_transferred'` ao `CHECK` de `campaign_schedules.disabled_reason`.
- Adicionar `'member_transferred_out'` e `'member_transferred_in'` às allow-lists de `event_type` que hoje existem espalhadas (RLS/filtros de `org_activity_log`) — **e, criticamente, à lista de retenção de 365 dias do cron `cleanup-org-activity-log`**, pra não repetir o incidente da migration 499 (tipo novo caindo no padrão de 60 dias por esquecimento).

## Tela

Em `AdminOrgDetail.tsx`, cada linha de membro ganha uma ação "Mover para outra org" (visível sempre, mas o fluxo é quem decide se pode prosseguir):

1. Modal: busca/seleciona a org destino (excluindo a atual), escolhe papel (owner/admin/member) e permissões — mesmo componente de edição de permissões já usado hoje na tela de membros.
2. Depois de escolher org destino + papel, chama `admin_preview_member_transfer` e mostra o impacto: *"X leads serão desatribuídos, Y favoritos apagados, Z campanhas recorrentes pausadas."* Se `blocked_reason` vier preenchido, mostra o motivo em vez do resumo e desabilita o botão de confirmar (ex.: "Esta organização já tem um dono — escolha outro papel").
3. Confirmação explícita (mesmo padrão de outras ações destrutivas do admin — não é um simples clique único) → chama a ação `transfer_member`.
4. Sucesso: toast + a lista de membros da org atual atualiza (a pessoa some da org antiga).

## Segurança

- Padrão idêntico ao resto do painel: `SECURITY DEFINER` + `SET search_path TO 'public'` + guarda `is_platform_admin()` + `REVOKE ALL FROM PUBLIC, anon` + `GRANT TO authenticated` nas duas RPCs, confirmado ao vivo com `has_function_privilege` pras 3 roles depois de aplicar (nunca confiar no texto da migration).
- Teste negativo obrigatório: usuário comum da org de teste chamando as duas RPCs diretamente via `/rest/v1/rpc/...` deve receber `insufficient_privilege`.
- `admin-actions/index.ts` já valida `requireAdmin()` antes de qualquer ação — a ação `transfer_member` segue o mesmo formato de payload (`{ action: 'transfer_member', payload: { user_id, new_org_id, new_role, new_permissions } }`) das ações já existentes no dispatcher.

## O que este plano deliberadamente não faz

- Multi-org (uma pessoa numa org só, sempre).
- E-mail avisando a pessoa transferida.
- Tratamento de `lead_search_history` (já isolada por org, nada a fazer).
- Transferir o dono de uma org diretamente (bloqueado; precisa trocar o papel antes).
- Qualquer refatoração de `admin-actions/index.ts` (2091 linhas) ou `AdminOrgDetail.tsx` (1888 linhas) — quebrar esses arquivos é o Bloco F, deliberadamente adiado.
