# Ajuste manual de aquecimento do WhatsApp pelo superadmin

## Contexto

O aquecimento (warm-up) de um número WhatsApp é calculado inteiramente a partir de `whatsapp_instances.connected_at` (ver `supabase/functions/_shared/warmup.ts` / `src/lib/warmup.ts`): dia 1-10 é warm-up progressivo, dia 11+ é "maduro" (teto de 1.000 msgs/dia, qualquer velocidade, e — desde a feature de mensagens interativas — libera botões/lista/etc.).

Hoje, testar qualquer comportamento que depende de um número maduro (ou de um dia específico do warm-up) exige um `UPDATE` manual direto no Postgres via SSH. Isso não escala (cada teste depende de acesso SSH + saber a query certa) e não deixa rastro de quem mudou o quê.

## Objetivo

Dar ao superadmin um jeito de, na tela de detalhe de uma organização (`AdminOrgDetail.tsx`), ajustar o "dia de aquecimento" de qualquer instância WhatsApp `connected` daquela org, para qualquer valor de teste — sem SSH, com motivo obrigatório e auditoria.

## Fora de escopo

- Não expor isso a usuários finais (só dentro do superadmin, atrás de `is_platform_admin()`).
- Não alterar o cálculo de aquecimento em si (`warmup.ts` continua sendo a fonte única da lógica) — esta feature só ajusta o dado de entrada (`connected_at`).
- Não construir um histórico visual de mudanças de aquecimento — o `admin_audit_log` já registra a ação; não há tela nova de "histórico" para isto.
- Não tocar nas outras ações admin já existentes na mesma tela.

## Arquitetura

### Backend — nova ação `set_wa_warmup_level`

Adicionada em `supabase/functions/admin-actions/index.ts`, seguindo o padrão exato de `disconnectWaInstances`/`grantTrial` (mesmo arquivo): uma função `async function setWaWarmupLevel(ctx, p)` chamada por um novo `case 'set_wa_warmup_level':` no switch de ações.

**Payload:** `{ instance_id: string, target_day: number, reason: string }`

**Validação:**
- `instance_id` precisa ser um UUID válido (`isValidUuid`, já usado no arquivo).
- `target_day` precisa ser um inteiro entre 1 e 365 (limite alto o suficiente pra qualquer teste, baixo o suficiente pra rejeitar erro de digitação grosseiro como `100000`).
- `reason` precisa ter no mínimo 5 caracteres (mesmo mínimo de `grant_trial`).
- A instância precisa existir e ter `status = 'connected'` — retorna 400 com mensagem clara se não (ajustar aquecimento de um número desconectado não tem efeito prático e mascararia um estado que não existe).

**Lógica:**
```
target_connected_at = now() - (target_day - 1) dias - 1 hora
```
A margem de 1 hora evita que o resultado caia exatamente na borda de virada de dia que `getWarmupState()` calcula (`Math.floor((now - connectedMs) / 86_400_000) + 1`), garantindo que `target_day` seja o dia exibido imediatamente após a mudança, não `target_day - 1` por um cálculo de borda.

**Efeito:** `UPDATE whatsapp_instances SET connected_at = target_connected_at WHERE id = instance_id`.

**Auditoria:** grava em `admin_audit_log` via o helper `auditLog(ctx, {...})` já existente — `action: 'set_wa_warmup_level'`, `target_org_id` (da instância), `before: { connected_at: <valor antigo> }`, `after: { connected_at: <valor novo>, target_day }`, `metadata: { reason, instance_name }`.

**Retorno:** `{ ok: true, connected_at: target_connected_at, day_number: target_day }`.

### Frontend — painel inline no card WhatsApp

Em `src/pages/admin/AdminOrgDetail.tsx`, dentro do `.map(inst => ...)` que já renderiza cada linha de instância (linha ~884-903):

- Só instâncias com `status === 'connected'` ganham um botão-ícone (termômetro, `Thermometer` do `@phosphor-icons/react`) ao lado do badge de status.
- Clicar no ícone expande/recolhe um painel inline abaixo da linha (estado local `expandedWarmupId: string | null`, um por vez).
- O painel abre mostrando o dia atual calculado a partir do `connected_at` já presente em `inst` — reusa `getWarmupState(inst.connected_at)` de `src/lib/warmup.ts` (já espelhado no frontend, zero código novo pra isso), ex. "Dia atual: 7 de aquecimento". Autorevisão: sem isso o admin ficaria "no escuro" durante o ajuste, tendo que voltar pro popover "Saúde do número" (fora do superadmin) só pra saber o ponto de partida.
- O painel mostra 6 chips de atalho, mapeando pros mesmos breakpoints de `warmup.ts`:

| Chip | `target_day` |
|---|---|
| Dia 1 | 1 |
| Dia 3 | 3 |
| Dia 5 | 5 |
| Dia 7 | 7 |
| Dia 9 | 9 |
| Maduro | 11 |

  Clicar num chip o marca como selecionado (estado local `selectedDay: number | null`, resetado ao abrir/fechar o painel). Chips são botões simples, não um `<select>` — mais rápido de usar e impossível de "esquecer de confirmar a opção".
- Campo de texto "Motivo (obrigatório, mín. 5 caracteres)" — mesmo padrão visual dos outros campos de motivo na tela.
- Botão "Aplicar" — desabilitado até haver um chip selecionado E o motivo ter 5+ caracteres. Chama uma nova mutation `setWarmupMutation` (`adminCall('set_wa_warmup_level', { instance_id, target_day: selectedDay, reason })`), seguindo o padrão exato de `grantTrialMutation`.
- `onSuccess`: toast de sucesso (`Aquecimento ajustado para dia ${day_number}`), `invalidate()` (já existe na tela — reusa o mesmo helper que as outras mutations chamam), fecha o painel (`expandedWarmupId = null`).
- `onError`: toast de erro com a mensagem do backend.

Não há necessidade de recalcular o dia atual no frontend antes de aplicar — o painel é "escolha o dia que você quer", não "veja o dia atual e ajuste": o dia atual já está visível na tela normal do usuário (popover "Saúde do número"), fora do escopo do superadmin.

## Dados e efeitos colaterais

`connected_at` é o mesmo campo lido por:
- `getWarmupState()` (velocidade/teto de envio real da campanha) — mudar isso muda o comportamento de envio de verdade, não é cosmético.
- `evaluateInteractiveGate()` (gate de mensagens interativas).

Isso é intencional e é exatamente o ponto da feature — mas o texto do botão "Aplicar" e a descrição do painel devem deixar claro que isso afeta o comportamento real de envio da instância, não é só um contador visual.

## Testes

- Backend: `setWaWarmupLevel` — instância inexistente (404/erro claro), instância `disconnected` (rejeitado), `target_day` fora de 1-365 (rejeitado), `reason` curto (rejeitado), caminho feliz (verifica `connected_at` resultante bate com o `target_day` esperado via `getWarmupState` do dia calculado).
- Frontend: sem teste automatizado novo (a tela de admin não tem suíte de teste hoje — consistente com o resto do arquivo).
