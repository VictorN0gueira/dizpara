# Migrar conexão WhatsApp oficial pra outro Gerenciador de Negócios — Design

## Contexto

Durante um teste real de pagamento (WhatsApp API oficial da Meta, Fase 3), descobrimos que o número de teste da org "DizPara Admin" ficou registrado sob um Gerenciador de Negócios da Meta chamado "Head 7" — um portfólio criado automaticamente pela própria Meta no momento da conexão original (Embedded Signup), sem CNPJ real por trás. Isso bloqueava a verificação de negócio (erro 141010) e, por consequência, o envio de mensagens pagas.

A correção manual (feita fora do DizPara, direto no Meta Business Suite + Graph API) segue estes passos:
1. Desconectar a instância no DizPara (`Conexões → Desconectar`)
2. Desregistrar o número na Meta via `POST /{phone_number_id}/deregister` (não existe botão de self-service na interface da Meta pra isso, uma vez que o número já foi registrado via Cloud API)
3. Reconectar no DizPara (`Conectar API oficial da Meta`), escolhendo dessa vez o Gerenciador de Negócios correto no popup da Meta

O passo 2 hoje só é possível via chamada direta à Graph API (Graph API Explorer, ou script com o token armazenado) — não existe nenhum caminho de self-service pro cliente dentro do DizPara. Isso significa que qualquer cliente que caia nessa mesma armadilha de onboarding (WhatsApp conectado num Gerenciador de Negócios errado/não verificado) fica permanentemente dependente do time do DizPara pra resolver.

**Esta funcionalidade** adiciona esse passo 2 ao próprio DizPara, como uma ação de self-service pra admins/donos de organização (e superadmin da plataforma), eliminando essa dependência.

## Motivação / caso de uso

Dois cenários, atendidos pela mesma função:
1. **Corrigir erro de onboarding**: a Meta colocou o número num Gerenciador de Negócios errado/não verificado durante a conexão inicial.
2. **Troca de empresa por decisão do cliente**: reestruturação societária, mudança de CNPJ responsável pelo WhatsApp, etc.

**Pré-requisito antes de implementar**: validar ao vivo, manualmente (via Graph API Explorer), que o fluxo completo funciona de ponta a ponta — desregistro + reconexão escolhendo outro Gerenciador de Negócios + confirmação de que `meta-embedded-signup-callback` reconhece a mesma linha de instância (por `phone_number_id`) sem duplicar, e que o envio de mensagem volta a funcionar depois. Só codificar depois dessa confirmação — não implementar a partir de suposição de como a Meta deveria se comportar.

## Escopo

**Dentro do escopo:**
- Novo `case 'deregister_number'` em `supabase/functions/manage-whatsapp-instance/index.ts`
- Novo botão "Trocar de empresa" em `src/features/settings/Connections.tsx`, visível só para conexões `meta_official`
- Checagem de campanhas ativas antes de permitir a ação
- Confirmação via `AlertDialog` com aviso claro da consequência (perda de templates aprovados)
- Segurança entre orgs (ver seção dedicada)

**Fora do escopo:**
- Migração automática de templates entre Gerenciadores de Negócios (a Meta não oferece isso; templates precisam ser recriados manualmente na WABA nova)
- Fluxo guiado passo-a-passo na tela pós-desregistro (reusa o botão "Conectar API oficial da Meta" já existente)
- Qualquer mudança no fluxo de conexão inicial (Embedded Signup) em si

## Arquitetura

### Backend — `manage-whatsapp-instance/index.ts`

Novo `case 'deregister_number'`, seguindo o mesmo padrão estrutural dos casos já existentes (`rename`/`delete`/`logout`/`restart`/`connectionState`):

1. **Permissão**: reusa o gate já existente no topo do arquivo (`role IN ('owner','admin')` + `hasPermission(profile, 'can_access_connections')`), com um bypass adicional pra superadmin da plataforma — ver seção de segurança entre orgs pra como isso deve ser validado.
2. **Validação de provider**: recusa com erro claro se `inst.provider !== 'meta_official'` (Evolution não tem esse conceito).
3. **Pré-checagem de campanhas ativas**: busca campanhas com `status IN ('enviando', 'agendada')` vinculadas a essa instância — tanto pelo vínculo direto (`campaigns.whatsapp_instance_id`) quanto pelo indireto (`campaign_instance_configs.instance_id`), mesmo padrão de `pauseCampaignsForDegradedInstance` (`account-update.ts`). Se encontrar alguma, responde `409` com mensagem citando os nomes das campanhas encontradas, pedindo pra pausar antes.
4. **Chamada à Meta**: busca o token com `get_meta_token(instance_id)`, faz `POST https://graph.facebook.com/v21.0/{phone_number_id}/deregister` com esse token.
5. **Tratamento de erro da Meta**: se a chamada falhar, repassa uma mensagem de erro legível (não expor o corpo cru da resposta da Meta) e não altera nada no banco.
6. **Pós-sucesso**: `UPDATE whatsapp_instances SET status = 'disconnected', webhook_registered = false WHERE id = instance_id` — mesmo padrão já usado no `case 'logout'` pra `meta_official`. Não apaga `phone_number_id`/`waba_id`: mantém o histórico, e permite que uma reconexão futura com o mesmo `phone_number_id` seja reconhecida pelo `meta-embedded-signup-callback` (que já casa por esse campo) como um update da mesma linha, não uma duplicata.
7. **Auditoria**: grava um evento (tabela a definir na fase de plano — provavelmente reusar `campaign_events` não se aplica aqui por não ser de campanha; avaliar `platform_error_log` com `severity: 'info'` ou uma tabela de auditoria de conexão, se existir) contendo `org_id`, `instance_id`, e `actor` (o `user.id` de quem disparou, incluindo se foi via superadmin).

### Frontend — `Connections.tsx`

1. Novo botão "Trocar de empresa" no card da instância, condicionado a `inst.provider === 'meta_official'` e ao usuário ser owner/admin da org ou superadmin.
2. Clique abre `AlertDialog` (reusa `useAlertDialog`) com o texto: *"Isso vai desconectar o número da Meta e apagar os templates aprovados desta conexão. Você precisará reconectar escolhendo o Gerenciador de Negócios correto e recriar os templates. Campanhas ativas usando este número serão bloqueadas até você reconectar."*
3. Ao confirmar, chama `manage-whatsapp-instance` com `action: 'deregister_number'`.
4. Se o backend responder `409` (campanha ativa bloqueando), mostra a mensagem de erro direto num toast, sem reabrir o dialog de confirmação.
5. Em caso de sucesso: nenhuma tela nova — a instância aparece como "Desconectado" na lista normal, e o botão "Conectar API oficial da Meta" (já existente no topo da página) fica disponível pra reconectar.

## Segurança entre orgs

Ponto crítico dado o histórico do projeto (múltiplos achados anteriores de RPCs vazando dado entre orgs por falta desse cuidado — ver CLAUDE.md).

1. **Toda busca da instância deve filtrar por `org_id` explicitamente**: `WHERE id = instance_id AND org_id = profile.org_id`, nunca só por `instance_id`. Mesmo padrão já usado nos outros `case` deste arquivo — manter a mesma disciplina aqui, sem assumir que "é óbvio".
2. **A checagem de campanha ativa herda o escopo de org** da instância já validada no passo anterior, mas o código deve deixar esse escopo explícito (comentário ou filtro redundante por `org_id` também na query de campanhas), nunca depender silenciosamente só da FK.
3. **Caminho do superadmin é o ponto mais arriscado**: como o superadmin não pertence a nenhuma org específica, a requisição precisa informar explicitamente **qual `org_id`** está sendo afetado. A função deve:
   - Verificar que quem chama é *de verdade* superadmin via uma checagem de role no banco (nunca um campo que o próprio corpo da requisição declara)
   - Só então aceitar um `org_id` arbitrário vindo do corpo da requisição
   - Buscar a instância filtrando por esse `org_id` (do superadmin) OU pelo `profile.org_id` (do admin normal) — nunca os dois ao mesmo tempo de forma ambígua
4. **Log de auditoria** deve gravar `org_id` afetado e o `actor` que disparou (admin da própria org, ou superadmin agindo em nome dela), pra rastreabilidade.

## Testes

- Backend: teste unitário do `case 'deregister_number'` com supabase fake (mesmo padrão de `account-update.test.ts`), cobrindo: sucesso, bloqueio por campanha ativa, erro de permissão (role não-admin), erro de permissão cross-org (org_id não bate), caminho do superadmin com `org_id` explícito.
- Frontend: teste do botão condicionalmente visível por provider/role, e do fluxo de confirmação.
- **Validação manual ao vivo** (pré-requisito antes de qualquer código, ver seção Motivação): confirmar na org de teste "DizPara Admin" que o fluxo completo (desregistro manual + reconexão escolhendo outro Gerenciador de Negócios) funciona de ponta a ponta antes de implementar a automação.

## Fora de escopo / pendências conhecidas

- Migração automática de templates entre WABAs — não existe suporte da Meta pra isso, precisa ser recriado manualmente.
- Detecção automática de "este número está num Gerenciador de Negócios não-verificado" — poderia futuramente disparar um aviso proativo (reusando `waba-health.ts`/`health_status`), mas fica fora do escopo desta primeira versão.
