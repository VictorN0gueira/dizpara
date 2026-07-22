# Grupos de WhatsApp em Automações e Fluxos Plus — Design

## Contexto

Hoje campanhas (simples e Sequência Multicanal) já suportam disparar para grupos de WhatsApp (`whatsapp_groups`, `campaign_recipients.recipient_type='wa_group'`). Automações (dois sistemas independentes) não têm nenhuma noção de grupo de WhatsApp:

- **Automações simples** (`src/pages/Automations.tsx` + `supabase/functions/trigger-processor/index.ts`): gatilho de evento de lead (novo lead, status mudou, tag adicionada, etc.) → lista de ações, entre elas `send_whatsapp` (`actionSendWhatsApp`, `trigger-processor/index.ts:450-499`). Manda `sendText` sempre para `lead.phone`, sem suporte a mídia.
- **Fluxos Plus** (`src/components/features/flow-editor/` + `supabase/functions/flow-processor/index.ts`): workflow builder com nodes. O node de ação "WhatsApp" (`resource==='whatsapp'`, `flow-processor/index.ts:772-801`) tem a mesma limitação: `sendText` fixo para `lead.phone`, sem mídia.

Ambos os motores são **hardcoded para "1 execução = 1 lead"** — `executeFlow`/`executeActionNode`/`actionSendWhatsApp` recebem `lead: Lead` como parâmetro obrigatório e todo o pipeline (variáveis, ownership, log) é construído em torno dele. Isso não muda neste projeto — o gatilho continua sendo sempre um evento de lead; só o **destino da mensagem de WhatsApp** passa a poder ser um grupo em vez do telefone do lead.

O node "Grupo" (`resource==='group'`) e o gatilho "Adicionado a Grupo" (`trigger_lead_in_group`) que já existem no Fluxos Plus são sobre **grupos de leads** (`lead_groups`, segmentação de CRM) — não têm relação com este projeto e não serão tocados.

## Escopo

1. Novo campo "Destino" (`Lead` | `Grupo de WhatsApp`) na configuração da ação/node de WhatsApp, nos dois sistemas.
2. Suporte a mídia (imagem/vídeo/documento) na ação de WhatsApp, nos dois sistemas — hoje é texto-only para qualquer destino; passa a suportar mídia independente do destino escolhido.
3. Toggle "Marcar @all" — só visível/aplicável quando destino = grupo.
4. Variáveis de lead (`{nome}/{email}/{telefone}/{empresa}`, `{data}/{hora}`) continuam resolvendo normalmente mesmo com destino = grupo, porque a automação sempre tem exatamente 1 lead conhecido (o que disparou o gatilho) — diferente da regra de campanha, onde uma mensagem de grupo vai para várias pessoas sem "1 lead dono".
5. Fix no node "Campanha" do Fluxos Plus: excluir do seletor campanhas que já têm recipients de grupo, e guard defensivo em `executeCampaignOperation`.

**Fora de escopo** (explicitamente adiado, não confundir com o item 5): usar um grupo de WhatsApp como *gatilho* ou *sujeito* de um fluxo (ex.: disparar a partir de mensagem recebida em grupo). Isso exigiria reescrever a assinatura de `executeFlow`/todas as `execute*Operation` para um "sujeito" polimórfico (lead vs. grupo), e colide com a regra de negócio já estabelecida de que o webhook descarta mensagens de grupo de propósito (grupo nunca é lead/Kanban/IA). Não faz parte deste projeto.

## Modelo de dados

Nenhuma migration nova. Reaproveita `whatsapp_groups` (já existe, já sincronizado via `/whatsapp-groups`) como catálogo de seleção.

### `trigger_actions.action_payload` (JSON, Automações simples)

Payload de `send_whatsapp` ganha campos novos, todos opcionais (retrocompatibilidade — ações já salvas continuam funcionando como estão, `target` ausente é tratado como `'lead'`):

```ts
type SendWhatsAppPayload = {
  instance_id: string
  message: string
  target?: 'lead' | 'group'       // default 'lead'
  group_jid?: string              // obrigatório quando target === 'group'
  group_name?: string             // denormalizado, só para exibição na UI/logs
  media_url?: string | null
  media_type?: 'image' | 'video' | 'document' | null   // mesmos valores usados em campaigns.media_type
  mention_all?: boolean           // só tem efeito quando target === 'group'
}
```

### Node "WhatsApp" do Fluxos Plus (`node.data.payload`, mesma forma)

Mesma estrutura de `SendWhatsAppPayload` acima — os dois sistemas compartilham o mesmo formato de payload para esta ação, para reduzir a chance de os dois motores divergirem no futuro.

## UI

### `src/pages/Automations.tsx` (`ACTION_CONFIG.send_whatsapp`, hoje linhas ~662-696)

- Adiciona toggle "Destino": `Lead (telefone)` (default, atual) / `Grupo de WhatsApp`.
- Quando `target==='group'`: mostra seletor de grupo (query em `whatsapp_groups` filtrada por `instance_id` já selecionado — mesmo padrão de `assign_to_group` que já faz `.from('lead_groups')`, adaptado). Some com o aviso de que "esta automação vai postar no grupo sempre que o gatilho disparar".
- Adiciona seletor de tipo de mídia (Nenhuma / Imagem / Vídeo / Documento) + campo de URL. Confirmado que não existe componente de upload de mídia reutilizável hoje (a lógica de mídia de `CampaignCreateModal.tsx` é inline, não extraída) — este projeto implementa um controle mínimo (tipo + URL) direto nos dois locais; extrair um componente compartilhado fica a critério da fase de implementação se o tamanho do arquivo justificar.
- Toggle "Marcar @all" — só renderiza quando `target==='group'`.
- Gate: o seletor "Grupo de WhatsApp" como destino só aparece se `canUseWhatsApp` (mesmo hook `useOrg()` já usado em campanhas) — plano Básico não vê a opção.

### `src/components/features/flow-editor/` (`FlowConfigPanel.tsx`, bloco `resource==='whatsapp'`, hoje linhas ~1274-1308)

Mesma UI (destino, grupo, mídia, @all, gate por `canUseWhatsApp`), adaptada ao padrão visual de painel de node já estabelecido no Fluxos Plus.

### Node "Campanha" (`FlowConfigPanel.tsx:294-306`, seletor de campanha)

A query que popula o seletor (`select('id, name')`) passa a excluir campanhas que já têm pelo menos 1 recipient com `recipient_type='wa_group'` (subquery/`not in` contra `campaign_recipients`). Campanhas de lead continuam aparecendo normalmente.

## Backend

### `supabase/functions/trigger-processor/index.ts` — `actionSendWhatsApp` (linhas ~450-499)

- Novo parâmetro efetivo: ler `payload.target` do `action_payload`.
- Guard de entrada (hoje `if (!lead.phone) return` e `if (lead.unsubscribed_whatsapp) return`, linhas 456-457): só aplicam quando `target !== 'group'`. Grupo não depende do telefone/opt-out do lead — mesmo precedente já usado em `send-whatsapp` para `recipient_type='wa_group'`.
- Quando `target==='group'`: valida que `group_jid` pertence a um `whatsapp_groups` da mesma `org_id` (+ mesma `instance_id` do payload) antes de enviar — ownership check, mesmo espírito do check de instância já existente (`BUG-9 FIX`, linha ~474 de `flow-processor`, replicado aqui).
- `number` do payload da Evolution API passa a ser `group_jid` (sem normalização de telefone) quando destino = grupo, ou `phone` (comportamento atual) quando destino = lead.
- Interpolação de variáveis (`interpolateVars`) continua rodando sempre sobre o `lead` — não muda, já é isso que resolve `{nome}` etc. tanto pra lead quanto (agora) pra grupo.
- Novo branch: se `media_url && media_type`, chama `sendMedia` em vez de `sendText` (mesmo formato de payload — `mediatype`, `media`, `fileName` quando `document` — usado em `send-whatsapp/index.ts:1020-1030`).
- Se `target==='group' && mention_all===true`: adiciona `mentionsEveryOne: true` ao payload da Evolution API (mesmo campo nativo já usado em `send-whatsapp`).

### `supabase/functions/flow-processor/index.ts` — bloco `resource==='whatsapp'` (linhas ~772-801)

Mesmas mudanças, adaptadas à forma desse bloco (que já resolve `resolveTokens` para variáveis, reaproveitando o mesmo mecanismo).

### `executeCampaignOperation` (`flow-processor/index.ts:1349-1374`)

Antes de inserir o recipient, consulta se a campanha alvo tem algum `campaign_recipients` com `recipient_type='wa_group'` — se sim, loga um evento claro (`console.error`/equivalente ao padrão de log já usado no arquivo) e **não insere**, em vez de inserir silenciosamente um lead numa campanha de grupo.

## Erros e casos de borda

- **Grupo removido/desfavoritado depois que a automação foi configurada**: o ownership check no envio simplesmente não encontra o `group_jid` → não envia, loga erro (mesmo padrão de "instância não encontrada" já existente). Não trava a automação inteira (outras ações da mesma automação continuam rodando, como já é hoje pra qualquer ação que falhe).
- **Automação criada antes deste projeto** (`target` ausente no payload salvo): tratado como `target:'lead'`, comportamento idêntico ao atual. Nenhuma migration de dados necessária.
- **`canUseWhatsApp` vira falso depois que a automação já foi configurada com destino=grupo** (downgrade de plano): a ação simplesmente falha o ownership/gate check no momento do envio (mesmo padrão hoje usado para instância desconectada) — não é preciso um mecanismo de limpeza retroativo.

## Testes / verificação

- Sem disparo real de automação para lead/grupo de produção (regra já estabelecida na sessão). Usar org de teste (`1ebf2337-4e4e-4180-839b-3da2a7218f77`) com grupo de teste dedicado.
- Casos a validar manualmente (via disparo manual/teste de automação, se a UI tiver esse recurso, ou via `test_node` do Fluxos Plus já existente):
  1. Automação simples, destino lead, sem mídia — comportamento inalterado (regressão).
  2. Automação simples, destino grupo, texto simples, variáveis resolvendo (`{nome}` do lead que disparou).
  3. Automação simples, destino grupo, com mídia (imagem) + @all.
  4. Fluxos Plus, node WhatsApp, destino grupo — mesmos casos 2-3.
  5. Fluxos Plus, node Campanha — confirmar que campanha 100%-grupo não aparece mais no seletor.
  6. `npx tsc --noEmit` limpo; `deno check --no-lock` nos dois arquivos de function mantendo a baseline de erros pré-existente (mesma disciplina já usada nesta sessão pra `send-whatsapp`).
- Revisão: `react-reviewer` nos componentes de UI tocados; `database-reviewer`/revisão manual nas duas Edge Functions (ambas rodam para eventos de produção reais, cuidado com regressão no fluxo lead-only já existente).

## Deploy

Ordem já estabelecida na sessão: Edge Functions (`trigger-processor`, `flow-processor`) via SFTP + restart do container → frontend via git + Easypanel. Não há migration de schema neste projeto.
