# Fase 2 do WhatsApp Oficial — Bloco 4: Wizard de Campanha com 3 Canais — Plano de Implementação

> **Para quem for executar:** USE o skill `superpowers:subagent-driven-development`. Passos usam `- [ ]` para rastreamento.

> **STATUS: CONCLUÍDO em 2026-09-22.** As 6 tasks entregues, revisadas e deployadas. Etapa 0 do wizard ganhou 3 cards (E-mail/WhatsApp API Web/WhatsApp API Meta), cada um habilitado por conexão real; canal Meta ganhou seletor de template aprovado, custo real pela categoria do template, e esconde grupos/interativas proativamente; os 2 gaps conhecidos (`WhatsAppGroups.tsx`, `InstanceSplitConfig.tsx`) foram fechados.
>
> **Este foi o Bloco com mais achados reais de revisão de toda a Fase 2 até agora — 3 bugs de severidade alta corrigidos antes do deploy, todos da MESMA classe (campo/estado derivado que não é resincronizado quando sua dependência muda ou não faz round-trip em edição):**
> 1. **CRITICAL (Task 2)**: `waProvider` nunca era setado em modo Sequência Multicanal (feature Pro/Business já em produção) — o seletor de instância WhatsApp de qualquer passo de sequência ficava sempre vazio, impossível de usar. Corrigido revertendo os 2 seletores de sequência pra `whatsappInstances` cru (sequência nunca teve o mecanismo de card/waProvider, que só existe pra campanha simples).
> 2. **CRITICAL (Task 4)**: editar ou duplicar uma campanha Meta que já tinha template configurado apagava o vínculo silenciosamente (o form nunca recebia o valor de volta via `prefill`/`defaultValues`) — reproduzido ao vivo com uma campanha real (`Teste - 09`) antes do fix.
> 3. **HIGH (Task 4)**: trocar de instância Meta não limpava o template selecionado (template é por-WABA) — latente hoje porque nenhuma org tem 2+ instâncias Meta conectadas, mas alcançável assim que isso acontecer.
> 4. **HIGH (Task 5)**: o custo estimado mostrava "sem template (grátis)" numa janela real ao editar/duplicar campanha Meta com template vinculado, por causa de uma segunda dependência assíncrona em cadeia (`selectedMetaInstanceId` gateado por `waProvider`, que resolve num efeito separado) — corrigido derivando direto de `selectedInstance`.
>
> Todos os 4 achados foram confirmados como reais (não hipotéticos) por reprodução ao vivo via Playwright — incluindo, na Task 4/5, uma técnica de interceptação de rede pra capturar o payload real de submit ou simular latência de rede sem gravar dado de teste em produção.
>
> **Limitações honestas da verificação, registradas sem inflar:** nenhuma org de produção hoje tem 2+ instâncias `evolution` OU 2+ `meta_official` conectadas simultaneamente — o cenário "trocar entre 2 instâncias do mesmo provider"/"Evolution e Meta conectadas ao mesmo tempo" foi validado só por leitura de código (lógica é determinística, sem dependência de estado assíncrono ambíguo), não observado ao vivo na tela. O seletor de template **por-step de sequência** não foi implementado nesta rodada — `SequenceStep.whatsapp_template_id`/`DbCampaignStep.whatsapp_template_id` existem no tipo desde a Task 1, mas não há UI que os preencha; documentado como follow-up explícito no código. Achado LOW registrado, não corrigido: `interactiveMsg` não é limpo ao trocar pra canal Meta (resíduo no banco, mas backend nunca usa — ver `project_wizard_stale_interactive_meta_gap_2026_09_22` na memória).
>
> Deploy do frontend confirmado por container novo + string literal real no chunk (`CampaignCreateModal-*.js` contém "WhatsApp API Meta", "Template aprovado" e "sem custo"). Nenhum backend foi tocado neste bloco. Detalhe completo em `docs/superpowers/plans/2026-09-22-whatsapp-oficial-fase2-bloco4-wizard-3-canais.md`.

**Goal:** A Etapa 0 do wizard de campanha passa de 2 pra 3 cards (E-mail / WhatsApp API Web / WhatsApp API Meta), cada um habilitado por conexão real (não só plano); o resto do wizard se adapta ao canal Meta (filtra instâncias por provider, ganha seletor de template aprovado, calcula custo real pela categoria do template escolhido, esconde grupos/interativas); e os 2 gaps conhecidos (`WhatsAppGroups.tsx`, `InstanceSplitConfig.tsx`) são fechados.

**Arquitetura:** Estado novo `waProvider` (não persistido, só de wizard) distingue Evolution de Meta sem tocar o schema do banco (`channel` continua `'whatsapp'` pros dois). `whatsapp_template_id` (coluna já existe desde a migration 525, Bloco 2) é adicionado aos tipos do frontend do zero — hoje nenhum tipo TS sabe que ela existe. Preço por categoria é extraído pra um lib compartilhado, reusado por 2 componentes que hoje duplicam a query.

**Tech Stack:** React 18, TypeScript, TanStack Query, Zod, Supabase JS.

**Contexto que o implementador PRECISA saber (confirmado por leitura de código real nesta sessão, via agente de exploração dedicado):**

- `src/features/campaigns/components/CampaignCreateModal.tsx` tem 4526+ linhas. Todos os números de linha abaixo foram confirmados nesta sessão — releia a região exata antes de editar, pode ter mudado.
- Schema Zod (`:110-128`): `channel: z.enum(['email', 'whatsapp'])` — só 2 valores. **Não existe** `waProvider` nem `whatsapp_template_id` em nenhum tipo do frontend hoje (`FormData`, `SequenceStep` `:90-108`, `CampaignPrefill` `:130-175`, `DbCampaign` `:330-382` em `database.ts`, `DbCampaignStep` `:541-566` em `database.ts`) — confirmado por grep, zero ocorrências em `src/` inteiro. A coluna existe no banco desde a migration 525 (Bloco 2 anterior), mas nenhum tipo TS sabe disso.
- Query de instâncias do wizard (`:553-566`): `select('*').eq('status','connected').eq('org_id', org!.id)` — **sem filtro de provider**, Evolution e Meta vêm juntos. Usada em pelo menos 4 lugares (seletor simples `:2773`, seletor de sequência `:2431`, `InstanceSplitConfig` `:2808`/`:2443`, auto-seleção `:776-792`).
- Query de e-mail (`:543-547`): `select('id, name, from_name, from_email, is_verified').eq('is_verified', true)` em `emailConfigs` — já existe, já filtra por verificado. Use `(emailConfigs?.length ?? 0) > 0` como sinal de "org tem SMTP configurado".
- `canUseOfficialWhatsApp(plan)` (`src/shared/lib/planFeatures.ts:91-102`, já exportada) — checagem de PLANO pro canal Meta. **`CampaignCreateModal.tsx` nunca a importa hoje** — só usa `canUseWhatsApp` (genérico, de `useOrg()`) e checagens ad-hoc de `provider==='meta_official'` na instância já escolhida.
- `groupModeAvailable` (`:718-731`) e `interactiveAllowedForCampaignType`/`interactiveGate` (`:753-774`) **não checam provider** — hoje uma instância Meta selecionada continua mostrando a aba "Grupos WhatsApp" e o seletor de interativa; o bloqueio real só acontece em `goNext()` (`:1246-1272` sequência, `:1293-1306` simples), de forma REATIVA (erro só ao tentar avançar), nunca escondendo a UI proativamente.
- Bloco de custo assumindo MARKETING sempre (`:568-590` query do preço, `:3710-3747` exibição) — comentário no próprio código já documenta que é uma aproximação conservadora por "não existir vínculo campanha↔template ainda". **Isso mudou**: o Bloco 2 (anterior) já implementou o vínculo E o fallback real no backend (`send-whatsapp/index.ts`): sem template, texto livre só funciona dentro da janela de 24h (grátis, categoria SERVICE) e falha (sem custo nenhum) fora dela. A estimativa "assume MARKETING sempre" ficou **desatualizada e superestima o custo** no caso sem template — ver Task 5.
- `resolvePrice(category, prices)` já existe mas é função privada (não exportada) em `src/features/whatsapp/components/TemplateEditorModal.tsx:107-113`. O padrão de query "todos os preços BR de uma vez, sem filtrar categoria" já existe em `src/features/whatsapp/WhatsAppTemplates.tsx:79-87` — é o padrão certo pra reusar aqui (resolver a categoria client-side, não fixar no `.eq('category', 'MARKETING')` do servidor).
- `WhatsAppGroups.tsx:153-156` — `connectedInstances = instances.filter(i => i.status === 'connected')`, sem filtro de provider. O filtro inverso (`i.provider === 'meta_official'`) já existe como precedente em `WhatsAppTemplates.tsx:77`.
- `InstanceSplitConfig.tsx` (182 linhas, arquivo inteiro) — o seletor de opção (`:86-98`) não tem `disabled: inst.provider === 'meta_official' && ...` por opção, ao contrário do seletor simples do modal (`:2773-2780`/`:2431-2439`) que já tem. O componente **não importa `useOrg`** hoje — vai precisar ganhar uma prop nova (`officialWhatsAppBlocked?: boolean`) em vez de importar o hook direto (mantém o componente burro/reusável, padrão já usado pelas outras props).
- `STEPS` (`:223-228`): 4 etapas — Canal (0), Mensagem (1), Destinatários (2), Agendamento (3). Não existe uma etapa "Revisão" separada.

---

### Task 1: Tipos novos + lib de preço compartilhado

**Files:**
- Modify: `src/shared/types/database.ts` (`DbCampaign`, `DbCampaignStep`)
- Modify: `src/features/campaigns/components/CampaignCreateModal.tsx` (schema Zod, `SequenceStep`, `CampaignPrefill`)
- Create: `src/shared/lib/whatsappConversationPrice.ts`
- Modify: `src/features/whatsapp/components/TemplateEditorModal.tsx` (usar a função extraída em vez da local)
- Modify: `src/features/whatsapp/WhatsAppTemplates.tsx` (usar a função extraída, se aplicável)

- [x] **Step 1: Adicionar `whatsapp_template_id` aos tipos do banco.** Em `src/shared/types/database.ts`:
  - `DbCampaign` (releia `:330-382` pra confirmar o formato exato dos campos vizinhos, ex. `whatsapp_instance_id`): adicionar `whatsapp_template_id: string | null`.
  - `DbCampaignStep` (releia `:541-566`): adicionar `whatsapp_template_id: string | null`.

- [x] **Step 2: Extrair `resolvePrice` pra lib compartilhado.**

```ts
// src/shared/lib/whatsappConversationPrice.ts
//
// Resolve o preço USD por conversa de um template Meta pela categoria,
// usando a tabela whatsapp_conversation_prices (BR). Extraído de
// TemplateEditorModal.tsx (Fase 2, Bloco 4) pra ser reusado também pelo
// wizard de campanha, que precisa do mesmo calculo pra estimar custo
// real usando a categoria do template escolhido em vez de assumir
// MARKETING sempre.

import type { DbWhatsAppConversationPrice, WhatsAppUsageCategory } from '@/shared/types/database'

export function resolvePrice(category: WhatsAppUsageCategory, prices: DbWhatsAppConversationPrice[]): number | null {
  const today = new Date().toISOString().slice(0, 10)
  const candidates = prices
    .filter(p => p.category === category && p.effective_from <= today)
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from))
  return candidates[0]?.price_usd ?? null
}
```

Confira o tipo exato de `category` usado por `DbWhatsAppConversationPrice.category` (`database.ts`, releia a interface) antes de fixar a assinatura — pode ser `WhatsAppTemplateCategory` (sem `SERVICE`) em vez de `WhatsAppUsageCategory`; use o que bater com o tipo real da coluna, não invente um novo.

- [x] **Step 3: Atualizar os 2 consumidores existentes** (`TemplateEditorModal.tsx`, e `WhatsAppTemplates.tsx` se ela usar uma função equivalente) pra importar de `@/shared/lib/whatsappConversationPrice` em vez de ter a lógica duplicada/local. Remova a definição local de `TemplateEditorModal.tsx:107-113` depois de confirmar que o import novo funciona.

- [x] **Step 4: Adicionar `whatsapp_template_id` aos tipos do wizard**, em `CampaignCreateModal.tsx`:
  - Schema Zod (`:110-128`): adicionar `whatsapp_template_id: z.string().optional()`.
  - `SequenceStep` (`:90-108`): adicionar `whatsapp_template_id?: string`.
  - `CampaignPrefill` (`:130-175`): adicionar `whatsapp_template_id?: string | null` (releia a interface pra confirmar o padrão de nullability já usado pelos campos vizinhos, ex. `whatsapp_instance_id`).

- [x] **Step 5: `pnpm build`** (nunca `npx tsc --noEmit -p .`) — confirmar build limpo. Nesta altura os campos novos existem mas ainda não são lidos/escritos em lugar nenhum (isso é a Task 4) — build deve passar sem erro mesmo assim, já que são todos opcionais.

- [x] **Step 6: Commit**

```bash
git add src/shared/types/database.ts src/features/campaigns/components/CampaignCreateModal.tsx src/shared/lib/whatsappConversationPrice.ts src/features/whatsapp/components/TemplateEditorModal.tsx
git commit -m "$(cat <<'EOF'
feat(campaigns): adiciona whatsapp_template_id aos tipos do frontend

A coluna existe no banco desde a migration 525 (Bloco 2 da Fase 2) mas
nenhum tipo TypeScript do frontend sabia disso -- adicionado em
DbCampaign, DbCampaignStep, no schema Zod do wizard, SequenceStep e
CampaignPrefill. Extrai resolvePrice() de TemplateEditorModal.tsx pra
src/shared/lib/whatsappConversationPrice.ts, reusado pelo wizard nas
proximas tasks deste bloco pra calcular custo real pela categoria do
template escolhido.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Etapa 0 com 3 cards + filtragem por provider

**Files:**
- Modify: `src/features/campaigns/components/CampaignCreateModal.tsx`

Esta é a task mais delicada do bloco — mexe no coração do wizard (estado, Etapa 0, todas as queries que hoje leem `whatsappInstances` sem filtro). Releia cada região antes de editar.

- [x] **Step 1: Importar `canUseOfficialWhatsApp`.**

```ts
import { canUseOfficialWhatsApp } from '@/shared/lib/planFeatures'
```

- [x] **Step 2: Novo estado `waProvider`**, logo perto da declaração de `channel` (releia `:259-264`):

```ts
// Fase 2, Bloco 4: distingue Evolution de Meta sem tocar o schema
// persistido -- channel continua só 'email'|'whatsapp' no banco (nunca
// renomear), waProvider é estado PURO de wizard, nunca serializado no
// payload de criação da campanha. null quando channel='email' ou quando
// nenhum dos 2 cards de WhatsApp foi escolhido ainda.
const [waProvider, setWaProvider] = useState<'evolution' | 'meta_official' | null>(
  prefill?.channel === 'whatsapp' ? null : null // resolvido no Step 8 (edição de campanha existente)
)
```

- [x] **Step 3: Instâncias filtradas por provider** — logo depois da query `whatsappInstances` (`:553-566`), adicionar:

```ts
// Fase 2, Bloco 4: toda leitura de instância WhatsApp no wizard passa a
// usar esta lista FILTRADA por waProvider, nunca whatsappInstances cru
// -- evita misturar Evolution e Meta no mesmo seletor/auto-seleção.
const providerInstances = useMemo(
  () => (whatsappInstances ?? []).filter(i => i.provider === waProvider),
  [whatsappInstances, waProvider],
)
const hasEvolutionInstance = useMemo(
  () => (whatsappInstances ?? []).some(i => i.provider === 'evolution'),
  [whatsappInstances],
)
const hasMetaInstance = useMemo(
  () => (whatsappInstances ?? []).some(i => i.provider === 'meta_official'),
  [whatsappInstances],
)
```

- [x] **Step 4: Reescrever a Etapa 0** (`:2115-2288`). Trocar o `.map(['email','whatsapp'])` de 2 cards por 3 cards explícitos (não um `.map` genérico — cada card tem regra de habilitação e mensagem diferentes, um `.map` só complicaria). Estrutura de dados pra cada card:

```ts
const channelCards = [
  {
    key: 'email' as const,
    label: 'Email',
    description: 'Via SMTP — Gmail e outros provedores',
    icon: EnvelopeSimple,
    available: (emailConfigs?.length ?? 0) > 0,
    unavailableReason: 'Configure uma conta de e-mail verificada em Conexões.',
    selected: !isSequence && channel === 'email',
    onSelect: () => { setChannel('email'); setValue('channel', 'email'); setWaProvider(null); setIsSequence(false) },
  },
  {
    key: 'evolution' as const,
    label: 'WhatsApp API Web',
    description: 'Conecte qualquer WhatsApp via QR code',
    icon: QrCode,
    available: canUseWhatsApp && hasEvolutionInstance,
    unavailableReason: !canUseWhatsApp ? 'Plano Starter+' : 'Conecte um WhatsApp em Conexões.',
    selected: !isSequence && channel === 'whatsapp' && waProvider === 'evolution',
    onSelect: () => { setChannel('whatsapp'); setValue('channel', 'whatsapp'); setWaProvider('evolution'); setIsSequence(false) },
  },
  {
    key: 'meta_official' as const,
    label: 'WhatsApp API Meta',
    description: 'Número oficial verificado pela Meta',
    icon: SealCheck,
    available: canUseOfficialWhatsApp(plan) && hasMetaInstance,
    unavailableReason: !canUseOfficialWhatsApp(plan) ? 'Disponível a partir do plano Starter' : 'Conecte o WhatsApp oficial da Meta em Conexões.',
    selected: !isSequence && channel === 'whatsapp' && waProvider === 'meta_official',
    onSelect: () => { setChannel('whatsapp'); setValue('channel', 'whatsapp'); setWaProvider('meta_official'); setIsSequence(false) },
    warning: 'Sem suporte a grupos. Fora da janela de 24h, exige template aprovado. Cobrança por mensagem pela Meta.',
  },
]
```

Confirme os nomes reais de ícone disponíveis no projeto (`QrCode`/`SealCheck` já usados em decisões anteriores da Fase 2 — Bloco 6 do macro plano cita exatamente esses 2 pra Conexões; confirme se já estão importados de `@phosphor-icons/react` no topo do arquivo, senão adicione ao import existente). Renderize os 3 num grid de 3 colunas (`grid-cols-3` em vez de `grid-cols-2`), reusando o MESMO padrão visual de cada botão já existente (`:2129-2168` — cinza+`cursor-not-allowed` quando `!available`, borda colorida quando `selected`, tooltip via `title={!available ? unavailableReason : undefined}`). O card `meta_official`, quando `available` (mesmo não selecionado), mostra o texto de `warning` como uma nota pequena abaixo da descrição (estilo texto âmbar pequeno, mesmo padrão já usado em outros avisos do arquivo, ex. `:2145` "Plano Starter+").

- [x] **Step 5: Corrigir a auto-seleção de instância** (`:776-792`) pra usar `providerInstances` em vez de `whatsappInstances`, e re-rodar quando `waProvider` mudar:

```ts
useEffect(() => {
  if (!providerInstances.length) return
  const currentId = _watchedInstanceId
  const currentBelongsToProvider = providerInstances.some(i => i.id === currentId)
  if (providerInstances.length === 1) {
    if (!currentBelongsToProvider) setValue('whatsapp_instance_id', providerInstances[0].id)
  } else {
    if (!currentBelongsToProvider && instanceSplitEntries.length === 0) {
      const firstId = providerInstances[0].id
      setValue('whatsapp_instance_id', firstId)
      setInstanceSplitEntries([{ id: crypto.randomUUID(), instance_id: firstId, split_pct: 100 }])
    }
  }
}, [providerInstances, _watchedInstanceId, instanceSplitEntries.length, setValue])
```

**Nota crítica**: a condição mudou de `!currentId` pra `!currentBelongsToProvider` — isso é INTENCIONAL: ao trocar de card (Evolution → Meta ou vice-versa), a instância já selecionada pertence ao provider ERRADO e precisa ser trocada, não só "preenchida se estiver vazia". Sem essa mudança, trocar de card manteria a instância do card anterior selecionada silenciosamente.

- [x] **Step 6: Trocar `whatsappInstances` por `providerInstances` nos seletores de instância** — nas opções do seletor simples (`:2773-2780`) e do seletor de sequência (`:2431-2439`) e na prop `instances` de `InstanceSplitConfig` (`:2808`, `:2443`). **Não** trocar em lugares que precisam do array completo (ex.: `metaOfficialInstanceIds`/`usesMetaOfficialInstance` em `:690-716`, que precisam saber sobre TODAS as instâncias Meta independente do provider selecionado no momento — releia esse trecho e confirme que continua usando `whatsappInstances` cru).

- [x] **Step 7: Resolver `waProvider` ao carregar uma campanha existente pra edição** (`prefill`). Releia como `channel`/`isSequence` são inicializados a partir de `prefill` (`:259-264`) e replique o padrão: se `prefill?.channel === 'whatsapp'`, resolver `waProvider` a partir do `provider` da instância já vinculada (`prefill.whatsapp_instance_id`, cruzando com `whatsappInstances` assim que a query carregar — provavelmente precisa de um `useEffect` separado rodando uma vez quando `whatsappInstances` chega, já que a instância só é conhecida depois do fetch). Documente a decisão tomada no código com um comentário, já que o `useState` do Step 2 sozinho não resolve isso (a query de instâncias carrega depois do mount).

- [x] **Step 8: `pnpm build`**, confirmar limpo.

- [x] **Step 9: Verificação visual real** (Playwright, org "DizPara Admin", login `santoosvictor447@gmail.com`): abrir o wizard, confirmar os 3 cards aparecem, confirmar que selecionar "WhatsApp API Meta" filtra o seletor de instância pra só mostrar a instância Meta (não a Evolution, mesmo que ambas estivessem conectadas), e vice-versa pro card "WhatsApp API Web". Testar trocar de card ida e volta e confirmar que a instância selecionada sempre pertence ao provider certo (Step 5).

- [x] **Step 10: Commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "$(cat <<'EOF'
feat(campaigns): wizard ganha 3 canais (email/whatsapp web/whatsapp meta)

Etapa 0 passa de 2 pra 3 cards -- WhatsApp Web (Evolution) e WhatsApp
Meta (API oficial) agora sao escolhas explicitas, cada uma habilitada
por CONEXAO real (nao so plano): email precisa de SMTP verificado,
Evolution precisa de instancia conectada, Meta precisa de instancia
conectada E elegibilidade de plano (canUseOfficialWhatsApp). Estado
novo waProvider (so de wizard, nunca persistido) filtra toda leitura
de instancia WhatsApp do resto do formulario -- Evolution e Meta nao
se misturam mais no mesmo seletor.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Esconder grupos/interativas pra canal Meta

**Files:**
- Modify: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [x] **Step 1: `groupModeAvailable`** (`:718-731`) — adicionar `waProvider !== 'meta_official'`:

```ts
const groupModeAvailable = canUseWhatsApp && campaignType === 'marketing' && waProvider !== 'meta_official' && (
  isSequence || (channel === 'whatsapp' && instanceSplitEntries.length < 2)
)
```

Nota: pro caso `isSequence`, `waProvider` reflete só o card escolhido na Etapa 0 (que numa sequência pode não representar TODOS os passos, já que cada passo pode ter uma instância diferente em teoria) — mas releia `goNext()` (`:1246-1272`) e confirme: a validação reativa já existente bloqueia qualquer passo que use uma instância Meta, então esconder a UI aqui é só a camada proativa complementar, a validação reativa continua como rede de segurança pra sequências com mix de providers por passo. Não precisa resolver esse caso 100% na UI proativa — documente essa limitação num comentário se decidir não perseguir a cobertura completa por passo.

- [x] **Step 2: `interactiveAllowedForCampaignType`** (`:753-770`) — adicionar a mesma checagem:

```ts
const interactiveAllowedForCampaignType = channel === 'whatsapp' && waProvider !== 'meta_official' && campaignTypeAllowsInteractive(campaignType) && org?.interactive_messages_enabled === true
```

- [x] **Step 3: Gate por-step de sequência** (`:2643`, dentro do bloco que calcula `stepGate`/renderiza `InteractiveKindPicker` pra cada passo de WhatsApp) — releia o bloco completo e localize a variável que já resolve `stepInstance` (citada no relatório de exploração como já calculada ali, linha ~2644). Adicionar `stepInstance?.provider !== 'meta_official'` à condição que decide se o `InteractiveKindPicker` daquele passo aparece.

- [x] **Step 4: `pnpm build`**, confirmar limpo.

- [x] **Step 5: Verificação visual**: com o card "WhatsApp API Meta" selecionado, confirmar que a aba "Grupos WhatsApp" e o seletor de mensagem interativa NÃO aparecem mais (antes só davam erro ao tentar avançar). Com "WhatsApp API Web" selecionado, confirmar que continuam aparecendo normalmente (regressão zero).

- [x] **Step 6: Commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "$(cat <<'EOF'
feat(campaigns): esconde grupos e interativas proativamente pra Meta

groupModeAvailable/interactiveAllowedForCampaignType (e o gate por-step
de sequencia) agora checam waProvider/provider da instancia -- antes o
bloqueio so acontecia reativamente em goNext(), deixando a aba
"Grupos WhatsApp" e o seletor de interativa visiveis (e clicaveis) ate
o usuario tentar avancar e levar um erro. Validacao reativa existente
mantida como rede de seguranca.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Seletor de template aprovado pro canal Meta

**Files:**
- Modify: `src/features/campaigns/components/CampaignCreateModal.tsx`

- [x] **Step 1: Query de templates aprovados**, condicionada à instância Meta selecionada:

```ts
// Fase 2, Bloco 4: templates aprovados da instancia Meta escolhida --
// so aparecem os que ja passaram pela aprovacao da Meta (status
// 'approved'); um pausado/rejeitado depois de configurado ja cai pro
// fallback de texto livre no backend (Bloco 2), entao nem faz sentido
// oferecer aqui.
const selectedMetaInstanceId = waProvider === 'meta_official' ? _watchedInstanceId : undefined
const { data: approvedTemplates } = useQuery<DbWhatsAppTemplate[]>({
  queryKey: ['whatsapp-templates-approved', selectedMetaInstanceId],
  queryFn: async () => {
    const { data, error } = await supabase
      .from('whatsapp_templates')
      .select('*')
      .eq('org_id', org!.id)
      .eq('instance_id', selectedMetaInstanceId!)
      .eq('status', 'approved')
      .order('name')
    if (error) throw error
    return (data ?? []) as DbWhatsAppTemplate[]
  },
  enabled: !!org?.id && !!selectedMetaInstanceId,
})
```

Confirme o import de `DbWhatsAppTemplate` de `@/shared/types/database` no topo do arquivo (adicione se faltar).

- [x] **Step 2: Helper de texto do corpo do template** — `components` é `unknown[]` (JSON bruto da Graph API). Adicione uma função local (ou extraia pra `src/shared/lib/` se preferir reusabilidade futura, mas não é exigido nesta task):

```ts
function extractTemplateBodyText(components: unknown[]): string {
  const body = components.find((c): c is { type: string; text?: string } =>
    typeof c === 'object' && c !== null && (c as { type?: unknown }).type === 'BODY'
  )
  return body?.text ?? ''
}
```

Confirme contra um template real do banco (`teste_bloco_c_final`, org "DizPara Admin") que o `type` do componente de corpo é literalmente `'BODY'` (maiúsculo, formato Graph API) — leia `components` de um template real via SQL antes de fixar essa string, não assuma.

- [x] **Step 3: Seção de UI do seletor**, visível só quando `waProvider === 'meta_official'` e uma instância está selecionada — posicione na Etapa 1 (Mensagem), logo após o composer de texto da campanha simples (releia a região do composer simples pra achar o ponto exato, próximo de onde o corpo da mensagem é editado). Estrutura:

```tsx
{waProvider === 'meta_official' && selectedMetaInstanceId && (
  <div className="rounded-2xl border p-4 space-y-3">
    <p className="text-xs font-semibold flex items-center gap-1.5">
      <FileText size={12} /> Template aprovado (opcional)
    </p>
    <p className="text-[11px] text-muted-foreground">
      Sem template, a mensagem só é entregue a leads que responderam nas últimas 24h — fora dessa janela, o envio falha sem custo. Com um template aprovado, a mensagem é entregue a qualquer hora, com custo por mensagem cobrado pela Meta.
    </p>
    <CustomSelect
      value={watch('whatsapp_template_id') ?? ''}
      onValueChange={v => setValue('whatsapp_template_id', v || undefined)}
      placeholder="Sem template (texto livre)"
      options={(approvedTemplates ?? []).map(t => ({
        value: t.id,
        label: t.name,
        sublabel: `${t.category} · ${t.language}`,
      }))}
    />
    {(() => {
      const chosen = approvedTemplates?.find(t => t.id === watch('whatsapp_template_id'))
      if (!chosen) return null
      return (
        <div className="rounded-xl bg-muted/30 p-3 text-xs space-y-1">
          <p className="font-mono whitespace-pre-wrap">{extractTemplateBodyText(chosen.components)}</p>
        </div>
      )
    })()}
  </div>
)}
```

Ajuste os nomes de componente (`CustomSelect`, ícones) pro que já está importado/usado no restante do arquivo — confirme lendo os imports reais antes de escrever, não assuma que `FileText` já está importado.

- [x] **Step 4: Persistir no payload de submit.** Localize onde o objeto final é montado pra `insert`/`update` em `campaigns` (grep por `.from('campaigns').insert` ou `.update` dentro do arquivo) e adicione `whatsapp_template_id: waProvider === 'meta_official' ? (watch('whatsapp_template_id') || null) : null` — nunca persistir um `whatsapp_template_id` de um template Meta se o canal final não for Meta (ex.: usuário trocou de canal depois de já ter escolhido um template). Repita o mesmo raciocínio pro payload de `campaign_steps` se a campanha for sequência (por step, usando o `whatsapp_template_id` daquele step específico — adicionar o seletor por-step é opcional nesta task se o tempo apertar, mas o campo já foi adicionado a `SequenceStep` na Task 1; documente explicitamente se decidir não fazer o seletor por-step agora, deixando como follow-up).

- [x] **Step 5: `pnpm build`**, confirmar limpo.

- [x] **Step 6: Verificação visual real** na org "DizPara Admin": selecionar canal Meta, confirmar que o seletor de template aparece e lista `teste_bloco_c_final` (approved) mas NÃO lista `teste_validacao_01` (pending) — confirme via SQL antes qual é o estado real desses 2 templates de teste (podem ter mudado desde sessões anteriores). Escolher o template e confirmar que o corpo aparece. Criar (ou simular até o passo final sem de fato criar) uma campanha com o template escolhido e confirmar via SQL que `campaigns.whatsapp_template_id` foi gravado corretamente.

- [x] **Step 7: Commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx
git commit -m "$(cat <<'EOF'
feat(campaigns): seletor de template aprovado no wizard pro canal Meta

Campanha oficial da Meta ganha um seletor de template aprovado
(status='approved', filtrado pela instancia escolhida) -- ate agora a
unica forma de vincular campanha a template era via SQL direto (Bloco
2 so entregou o schema/backend, nao a UI). Sem template, mantem o
comportamento de texto livre + janela de 24h. whatsapp_template_id e
persistido no payload de criacao da campanha.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Custo real pela categoria do template + fecha os 2 gaps conhecidos

**Files:**
- Modify: `src/features/campaigns/components/CampaignCreateModal.tsx`
- Modify: `src/features/whatsapp/WhatsAppGroups.tsx`
- Modify: `src/features/campaigns/components/InstanceSplitConfig.tsx`

- [x] **Step 1: Trocar a query de preço fixa em MARKETING por "todos os preços BR".** Código ATUAL (`:568-590`):

```ts
const { data: metaMarketingPrice } = useQuery<DbWhatsAppConversationPrice | null>({
  queryKey: ['whatsapp-conversation-price-marketing-br'],
  queryFn: async () => {
    const { data, error } = await supabase
      .from('whatsapp_conversation_prices')
      .select('*')
      .eq('country', 'BR')
      .eq('category', 'MARKETING')
      .order('effective_from', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) throw error
    return data as DbWhatsAppConversationPrice | null
  },
  enabled: !!org?.id && canUseWhatsApp,
  staleTime: 5 * 60_000,
})
```

SUBSTITUA por (mesmo padrão de `WhatsAppTemplates.tsx:79-87`):

```ts
const { data: conversationPrices } = useQuery<DbWhatsAppConversationPrice[]>({
  queryKey: ['whatsapp-conversation-prices'],
  queryFn: async () => {
    const { data, error } = await supabase.from('whatsapp_conversation_prices').select('*').eq('country', 'BR')
    if (error) throw error
    return data ?? []
  },
  enabled: !!org?.id && canUseWhatsApp,
  staleTime: 10 * 60_000,
})
```

Importe `resolvePrice` de `@/shared/lib/whatsappConversationPrice` (Task 1).

- [x] **Step 2: Reescrever o bloco de exibição de custo** (`:3710-3747`). SUBSTITUA pelo seguinte, que trata os 2 casos (com template escolhido vs. sem):

```tsx
{usesMetaOfficialInstance && selectedLeads.size > 0 && (() => {
  const chosenTemplate = approvedTemplates?.find(t => t.id === watch('whatsapp_template_id'))
  const recipientCount = selectedLeads.size

  if (!chosenTemplate) {
    return (
      <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 px-3.5 py-2.5 mt-2 flex items-start gap-2">
        <CurrencyCircleDollar size={16} className="text-blue-600 dark:text-blue-400 flex-shrink-0 mt-0.5" />
        <p className="text-xs text-muted-foreground leading-snug">
          Sem template selecionado: a mensagem só é entregue a leads que responderam nas últimas 24h (sem custo). Fora dessa janela, o envio falha e não é cobrado.
        </p>
      </div>
    )
  }

  const priceUsd = resolvePrice(chosenTemplate.category, conversationPrices ?? [])
  if (priceUsd === null) {
    return (
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3.5 py-2.5 mt-2 flex items-start gap-2">
        <CurrencyCircleDollar size={16} className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
        <p className="text-xs text-muted-foreground leading-snug">
          Preço não cadastrado para a categoria {chosenTemplate.category} — custo não pode ser estimado.
        </p>
      </div>
    )
  }

  const costUsd = recipientCount * priceUsd
  const priceLabel = priceUsd.toLocaleString('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 4 })
  const fxLabel = USD_TO_BRL.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3.5 py-2.5 mt-2 flex items-start gap-2">
      <CurrencyCircleDollar size={16} className="text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
      <div className="text-xs text-muted-foreground leading-snug">
        <p className="text-foreground font-semibold">
          Custo estimado (template {chosenTemplate.category}): {recipientCount} destinatários × US$ {priceLabel} × R$ {fxLabel} = {formatBRL(costUsd)}
        </p>
        <p className="mt-1 opacity-80">
          Entregue a qualquer hora, dentro ou fora da janela de 24h — cobrado pela Meta por mensagem enviada com sucesso.
        </p>
      </div>
    </div>
  )
})()}
```

**Nota**: isto substitui a mensagem antiga que assumia MARKETING sempre — releia o comentário antigo (`:3710-3722`) e reescreva/remova, já que a premissa dele ("sem vínculo campanha↔template") não é mais verdade desde o Bloco 2.

- [x] **Step 3: Fechar o gap do `WhatsAppGroups.tsx`** (`:153-156`). Código ATUAL:

```ts
const connectedInstances = useMemo(
  () => instances.filter(i => i.status === 'connected'),
  [instances],
)
```

SUBSTITUA por:

```ts
// Fase 2, Bloco 4: grupo de WhatsApp nunca funciona com a API oficial
// da Meta (Cloud API nao tem conceito de grupo) -- instancia Meta
// nunca deveria aparecer aqui, so causaria envio pra grupo falhando
// silenciosamente (achado real, macro plano da Fase 2, achado #5).
const connectedInstances = useMemo(
  () => instances.filter(i => i.status === 'connected' && i.provider !== 'meta_official'),
  [instances],
)
```

- [x] **Step 4: Fechar o gap do `InstanceSplitConfig.tsx`.** Adicionar prop nova:

```ts
interface InstanceSplitConfigProps {
  instances: WhatsAppInstance[]
  value: InstanceSplitEntry[]
  onChange: (entries: InstanceSplitEntry[]) => void
  onLimitAction: 'wait' | 'redistribute'
  onLimitActionChange: (action: 'wait' | 'redistribute') => void
  disabled?: boolean
  officialWhatsAppBlocked?: boolean
}
```

E no seletor (`:86-98`), adicionar `disabled` por opção, mesmo padrão do seletor simples do modal:

```tsx
<CustomSelect
  value={entry.instance_id}
  onValueChange={v => updateInstanceId(idx, v)}
  placeholder="Selecione uma instância..."
  disabled={disabled}
  options={availableInstances(idx).map(inst => ({
    value: inst.id,
    label: getWaInstanceDisplayName(inst),
    sublabel: (inst.provider === 'meta_official' ? inst.display_phone_number : inst.phone_number) ?? undefined,
    disabled: inst.provider === 'meta_official' && !!officialWhatsAppBlocked,
  }))}
/>
```

Em `CampaignCreateModal.tsx`, nas 2 invocações de `InstanceSplitConfig` (`:2806-2822` e a de sequência, `:2443`-ish), adicionar `officialWhatsAppBlocked={org?.official_whatsapp_blocked}`.

- [x] **Step 5: `pnpm build`**, confirmar limpo.

- [x] **Step 6: Verificação visual**: confirmar que a instância Meta não aparece mais no seletor de `WhatsAppGroups.tsx`; confirmar (via SQL, setando `organizations.official_whatsapp_blocked=true` temporariamente na org de teste e revertendo depois) que a opção Meta fica desabilitada no `InstanceSplitConfig` de uma campanha multi-instância.

- [x] **Step 7: Commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx src/features/whatsapp/WhatsAppGroups.tsx src/features/campaigns/components/InstanceSplitConfig.tsx
git commit -m "$(cat <<'EOF'
fix(campaigns): custo real por categoria do template + fecha 2 gaps

Custo estimado da campanha Meta agora usa a categoria do template
escolhido (ou explica a regra de 24h quando nao ha template) em vez de
assumir MARKETING sempre -- premissa que ficou desatualizada desde que
o Bloco 2 implementou o vinculo campanha-template de verdade.
WhatsAppGroups.tsx para de oferecer instancia Meta (nunca funciona
grupo por la); InstanceSplitConfig.tsx passa a respeitar o kill-switch
administrativo por opcao, igual ao seletor simples ja fazia.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Deploy e verificação funcional real

> **Não pausar pra pedir confirmação de novo** — autorização já dada nesta sessão pra seguir por todos os blocos. Se bloqueado por classificador de segurança do harness, reportar BLOCKED — o controller assume o comando sensível.

**Files:** nenhum arquivo novo. Deploy é só frontend — nenhum backend foi tocado neste bloco.

- [x] **Step 1: `git push origin main`.**
- [x] **Step 2: `pnpm build` local limpo** (confirmar de novo, com todas as tasks juntas).
- [x] **Step 3: Disparar o deploy do frontend** via Easypanel (`docs/runbooks/deploy-frontend-easypanel.md` — URL em `Acessos/Easypanel.md`), confirmar container novo (`docker ps` com `CreatedAt` diferente).
- [x] **Step 4: Verificação por conteúdo real** (nunca só hash do bundle) — achar o chunk real de `CampaignCreateModal-*.js` no site publicado e confirmar por `grep`/fetch uma string literal nova (ex. "WhatsApp API Meta" ou o texto do aviso de 24h).
- [x] **Step 5: Teste funcional real na org "DizPara Admin"**: percorrer o wizard inteiro pelos 3 canais (E-mail, WhatsApp API Web, WhatsApp API Meta), confirmando pra cada um: card habilitado corretamente, seletor de instância filtrado certo, e pro canal Meta especificamente — seletor de template aparecendo, custo estimado mudando conforme escolhe/desmarca template, grupos/interativas escondidos. **Ser honesto no relatório sobre o que foi de fato observado ao vivo vs. o que ficou só coberto por leitura de código** — não declarar nada como "confirmado" sem ter visto na tela.
- [x] **Step 6: Marcar os checkboxes deste plano e commitar.**
- [x] **Step 7: Atualizar o macro plano** com `STATUS: CONCLUÍDO` no Bloco 4, resumindo achados reais (incluindo qualquer decisão de escopo tomada durante a implementação, ex. se o seletor de template por-step de sequência foi ou não implementado nesta rodada).

---

## Verificação

- 3 cards na Etapa 0, cada um habilitado por conexão real (não só plano).
- Trocar de canal WhatsApp Web ↔ WhatsApp Meta sempre resulta na instância certa selecionada, nunca uma instância do provider errado.
- Canal Meta: grupos e interativas somem da UI proativamente (não só erro ao avançar).
- Canal Meta: seletor de template aprovado funciona, filtra por instância e status, persiste em `campaigns.whatsapp_template_id`.
- Custo estimado reflete a categoria real do template escolhido; sem template, explica a regra de 24h em vez de superestimar com MARKETING.
- `WhatsAppGroups.tsx` nunca mais oferece instância Meta.
- `InstanceSplitConfig.tsx` respeita o kill-switch administrativo por opção.
- Canal Evolution/E-mail: regressão zero — comportamento idêntico ao anterior ao bloco.
- `pnpm build` limpo em cada task; deploy confirmado por conteúdo real, não hash.
