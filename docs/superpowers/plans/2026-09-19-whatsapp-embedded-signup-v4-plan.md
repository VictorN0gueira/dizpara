# WhatsApp — Migração Embedded Signup v2 → v4 (Bloco 0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Migrar o Embedded Signup da Meta (fluxo "Conectar WhatsApp Oficial") do formato v2 para v4 antes da descontinuação em 15/out/2026, e tratar corretamente os novos eventos de callback que a v4 pode disparar (em especial o de coexistência, que esta versão do sistema ainda não processa de ponta a ponta).

**Architecture:** Mudança cirúrgica e 100% frontend em `src/features/settings/Connections.tsx` — troca o objeto `extras` do `FB.login()`, e estende a captura de eventos do `postMessage` pra guardar o ÚLTIMO evento significativo (não só `FINISH`), permitindo que o callback do `FB.login` reaja com uma mensagem específica pra cada caso em vez do genérico "Conexão cancelada ou incompleta." de hoje. Nenhuma mudança de banco, nenhuma mudança no backend (`meta-embedded-signup-callback` continua recebendo exatamente `code`+`phone_number_id`+`waba_id`, só isso).

**Tech Stack:** React + TypeScript + Vite (frontend), SDK JS da Meta (`FB.login`), sonner (toasts). Sem teste automatizado de componente neste projeto — verificação é sempre `pnpm build` limpo + teste funcional real.

---

## Antes de começar

Os números de linha abaixo foram confirmados ao vivo no arquivo real em 2026-09-19, mas o arquivo já foi editado várias vezes hoje (rename de instância, mensagens de erro) — **releia o trecho antes de editar**, e localize pelo conteúdo literal citado, não cegamente pela linha, se algo não bater.

**Dois itens do plano macro (`C:\Users\santo\.claude\plans\eventual-toasting-diffie.md`, seção "Bloco 0") já estão resolvidos e NÃO geram tarefa neste plano — confirmado lendo o arquivo real antes de escrever isto:**

1. **Allowlist de origem do `postMessage`** (`Connections.tsx:873`) já é `['https://www.facebook.com', 'https://web.facebook.com']` — as duas origens documentadas pela Meta já estão cobertas desde uma revisão de segurança anterior (comentário `:865-872` cita "revisão de qualidade (pós-commit d9c789e)"). O achado do plano macro de que "hoje só valida www.facebook.com" estava desatualizado.
2. **`VITE_META_EMBEDDED_SIGNUP_CONFIG_ID` já existe como `ARG`+`ENV` no `Dockerfile`** (linhas 41 e 52) — é a MESMA variável já usada pela config v2 atual. Não precisa de nenhuma mudança de código no Dockerfile; só o **valor** dela no painel do Easypanel muda pro `config_id` da configuração v4 nova (Task 3, Step 1).

Org de teste pra qualquer ação ao vivo (só relevante na Task 3): `1ebf2337-4e4e-4180-839b-3da2a7218f77` ("DizPara Admin", slug `dizpara-admin`) — nunca orgs de cliente real (`Josiane` = `a3d37c1b-2b0a-43b0-b7fe-6f68048fce2a`, `DizPara`/joaovictor = `d4b012c5-a1ca-401b-b00d-28f732cc364b`).

**Pré-requisito humano que trava a Task 3 (não as Tasks 1-2, que são só código):** o usuário precisa ter criado, no painel da Meta (App Dashboard → Facebook Login for Business → Configurations → criar do zero, template "WhatsApp Embedded Signup", selecionar os produtos necessários), uma configuração **nova** v4, e ter o `config_id` dela em mãos. Reaproveitar o `config_id` da configuração v2 atual não é suportado pela Meta.

---

### Task 1: Trocar `extras` do `FB.login` de v2 para v4

**Files:**
- Modify: `src/features/settings/Connections.tsx` (dentro de `connectMetaOfficial`, no segundo argumento de `FB.login`)

- [ ] **Step 1: Localizar e editar o objeto `extras`**

Buscar o texto literal `extras: { setup: {}, featureType: '', sessionInfoVersion: '3' }` dentro da função `connectMetaOfficial` (no momento da escrita deste plano, linha 1258 — parte da chamada `FB.login((response) => {...}, { config_id: ..., response_type: 'code', override_default_response_type: true, extras: {...} })`).

ANTES:
```ts
        extras: { setup: {}, featureType: '', sessionInfoVersion: '3' },
```

DEPOIS:
```ts
        // v4 do Embedded Signup (v2 descontinuada em 15/out/2026) --
        // featureType habilita a tela de coexistência no popup da Meta
        // (conectar um número que já está ativo no WhatsApp Business App
        // sem desconectá-lo). sessionInfoVersion saiu -- na v4 os produtos
        // vêm da própria configuração de Login for Business, não do
        // `extras` da chamada.
        extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding' },
```

- [ ] **Step 2: `pnpm build` limpo**

Rodar:
```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```
Esperado: build conclui sem erro (é uma troca de literal de string dentro de um objeto já tipado como `Record<string, unknown>` — não deveria gerar nenhum erro de tipo).

- [ ] **Step 3: Commit**

```bash
git add src/features/settings/Connections.tsx
git commit -m "$(cat <<'EOF'
feat(whatsapp): migra Embedded Signup pra v4 (extras do FB.login)

v2 sera descontinuada pela Meta em 15/out/2026. featureType:
'whatsapp_business_app_onboarding' e o que habilita a opcao de
coexistencia no popup (conectar numero ja ativo no WhatsApp Business
App sem desconecta-lo) -- o processamento de ponta a ponta da
coexistencia fica pro Bloco D do plano macro, esta tarefa so troca a
configuracao do popup. sessionInfoVersion saiu, e obsoleto na v4.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Tratar os eventos novos do `postMessage` (coexistência ainda não suportada, terminais sem número, cancelamento/erro real)

**Files:**
- Modify: `src/features/settings/Connections.tsx` (dentro de `connectMetaOfficial`: o `messageHandler` e o callback do `FB.login`)

**Contexto:** hoje o `messageHandler` só reage quando `data.event === 'FINISH'`, guardando `phone_number_id`/`waba_id` numa variável `pendingData`. Qualquer outro evento (`CANCEL`, `ERROR`, ou os terminais novos que a v4 pode emitir) é ignorado pelo handler — o código só percebe que algo diferente de sucesso aconteceu porque `pendingData` fica vazio, e mostra sempre a mesma mensagem genérica `'Conexão cancelada ou incompleta.'`. Esta tarefa faz o handler guardar o ÚLTIMO evento significativo inteiro (tipo + `error_message`, quando houver), e o callback do `FB.login` usar essa informação pra reagir com uma mensagem específica por caso, ANTES de cair no genérico.

Eventos a distinguir:

| Evento (`data.event`) | Situação | Mensagem |
|---|---|---|
| `FINISH` | sucesso normal (Cloud API) | fluxo atual, sem mudança |
| `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` | coexistência — só garante `waba_id`, sem `phone_number_id` | "ainda não suportado nesta versão" — não tentar processar como conexão normal |
| `FINISH_ONLY_WABA`, `FINISH_OBO_MIGRATION`, `FINISH_GRANT_ONLY_API_ACCESS` | terminal sem número utilizável | erro claro dizendo que não veio número |
| `CANCEL` sem `error_message` | usuário desistiu no meio do fluxo | silencioso (sem toast de erro) |
| `CANCEL` com `error_message`, ou `ERROR` | falha real relatada pela própria Meta | mostrar `error_message` |

- [ ] **Step 1: Estender o `messageHandler` pra guardar o último evento**

Localizar o bloco (dentro de `connectMetaOfficial`, logo após a declaração de `pendingData`):

ANTES:
```ts
    let pendingData: { phone_number_id?: string; waba_id?: string } = {}
    const messageHandler = (event: MessageEvent) => {
      // Allowlist exata (ver ALLOWED_META_ORIGINS acima) -- nunca
      // `endsWith`, que um domínio tipo "https://attacker-facebook.com"
      // passaria.
      if (!ALLOWED_META_ORIGINS.includes(event.origin)) return
      try {
        const data = JSON.parse(event.data)
        if (data.type === 'WA_EMBEDDED_SIGNUP' && data.event === 'FINISH') {
          pendingData = { phone_number_id: data.data?.phone_number_id, waba_id: data.data?.waba_id }
        }
      } catch {
        // Mensagens de outra origem/formato (a página da Meta manda várias
        // mensagens que não são o nosso JSON de interesse) -- ignorar.
      }
    }
    window.addEventListener('message', messageHandler)
```

DEPOIS:
```ts
    let pendingData: { phone_number_id?: string; waba_id?: string } = {}
    // Guarda o ÚLTIMO evento WA_EMBEDDED_SIGNUP recebido (não só FINISH) --
    // é o que permite o callback do FB.login abaixo distinguir sucesso,
    // coexistência (ainda não suportada nesta versão), terminal sem número
    // utilizável, e cancelamento/erro real, em vez de tratar tudo que não
    // é FINISH como "incompleta" genérico.
    let lastSignupEvent: { type: string; errorMessage?: string } | null = null
    const messageHandler = (event: MessageEvent) => {
      // Allowlist exata (ver ALLOWED_META_ORIGINS acima) -- nunca
      // `endsWith`, que um domínio tipo "https://attacker-facebook.com"
      // passaria.
      if (!ALLOWED_META_ORIGINS.includes(event.origin)) return
      try {
        const data = JSON.parse(event.data)
        if (data.type !== 'WA_EMBEDDED_SIGNUP') return
        lastSignupEvent = { type: data.event, errorMessage: data.data?.error_message }
        if (data.event === 'FINISH') {
          pendingData = { phone_number_id: data.data?.phone_number_id, waba_id: data.data?.waba_id }
        }
      } catch {
        // Mensagens de outra origem/formato (a página da Meta manda várias
        // mensagens que não são o nosso JSON de interesse) -- ignorar.
      }
    }
    window.addEventListener('message', messageHandler)
```

- [ ] **Step 2: `pnpm build` limpo (checagem intermediária)**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```
Esperado: sem erro. `lastSignupEvent` ainda não é lido em lugar nenhum neste ponto — isso é esperado, TypeScript não acusa variável declarada e usada só em atribuição (é `let`, reatribuída dentro do handler).

- [ ] **Step 3: Adicionar a branching no callback do `FB.login`, antes do check existente**

Localizar (dentro do `FB.login((response) => { ... })`):

ANTES:
```ts
      FB.login((response) => {
        const code = response.authResponse?.code
        if (!code || !pendingData.phone_number_id || !pendingData.waba_id) {
          cleanup()
          toast.error('Conexão cancelada ou incompleta.')
          return
        }
        callEdge('meta-embedded-signup-callback', {
```

DEPOIS:
```ts
      FB.login((response) => {
        const code = response.authResponse?.code

        // Coexistência (v4): o evento garante só waba_id, nunca
        // phone_number_id -- esta versão do sistema ainda não processa
        // esse fluxo de ponta a ponta (Bloco D do plano da API oficial),
        // então avisa claramente em vez de cair no erro genérico de
        // "incompleta", que sugeriria que algo deu errado por acidente.
        if (lastSignupEvent?.type === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
          cleanup()
          toast.error('Conectar um número que já está ativo no WhatsApp Business App (coexistência) ainda não é suportado nesta versão. Em breve.')
          return
        }

        // Terminais sem número utilizável -- não são erro do usuário, são
        // caminhos que a configuração v4 pode abrir dependendo dos
        // produtos habilitados nela (ex.: sem escopo de Cloud API).
        if (lastSignupEvent?.type && ['FINISH_ONLY_WABA', 'FINISH_OBO_MIGRATION', 'FINISH_GRANT_ONLY_API_ACCESS'].includes(lastSignupEvent.type)) {
          cleanup()
          toast.error('A Meta não retornou um número de telefone para conectar. Verifique a configuração do Embedded Signup no painel da Meta.')
          return
        }

        // Cancelamento/erro real reportado pela própria Meta -- mostra o
        // motivo quando ela manda um; CANCEL sem error_message é só o
        // usuário desistindo, sem toast (não é uma falha).
        if (lastSignupEvent?.type === 'CANCEL' || lastSignupEvent?.type === 'ERROR') {
          cleanup()
          if (lastSignupEvent.errorMessage) {
            toast.error(`Conexão com a Meta falhou: ${lastSignupEvent.errorMessage}`)
          }
          return
        }

        if (!code || !pendingData.phone_number_id || !pendingData.waba_id) {
          cleanup()
          toast.error('Conexão cancelada ou incompleta.')
          return
        }
        callEdge('meta-embedded-signup-callback', {
```

- [ ] **Step 4: `pnpm build` limpo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```
Esperado: build conclui sem erro. Se o TypeScript reclamar de `lastSignupEvent` possivelmente `null` em `.type`/`.errorMessage`, confirmar que todos os acessos acima usam `?.` (já estão assim no código mostrado) — não deveria haver erro.

- [ ] **Step 5: Commit**

```bash
git add src/features/settings/Connections.tsx
git commit -m "$(cat <<'EOF'
feat(whatsapp): trata eventos novos do Embedded Signup v4 no popup

A v4 pode emitir FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING (coexistencia),
FINISH_ONLY_WABA/FINISH_OBO_MIGRATION/FINISH_GRANT_ONLY_API_ACCESS
(terminal sem numero) e CANCEL/ERROR com error_message -- antes, tudo
que nao fosse FINISH virava a mesma mensagem generica "Conexao
cancelada ou incompleta.". Agora cada caso tem uma mensagem especifica,
e coexistencia (que este sistema ainda nao processa de ponta a ponta)
avisa claramente em vez de tentar seguir como conexao normal.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Aplicação em produção e teste funcional real

**Files:** nenhum arquivo novo — deploy do arquivo tocado nas Tasks 1-2, mais atualização de uma variável de ambiente já existente.

- [ ] **Step 1: Travar e pedir duas coisas ao usuário nesta conversa**

Antes de qualquer ação real em produção, perguntar e aguardar:
1. Confirmação explícita pra prosseguir (não presumir).
2. O `config_id` da configuração v4 nova, criada por ele no painel da Meta (App Dashboard → Facebook Login for Business → Configurations). Sem esse valor, não há o que colocar no Easypanel — não prosseguir sem ele.

- [ ] **Step 2: Push do código (Tasks 1-2 já commitadas localmente)**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git push origin main
```

- [ ] **Step 3: Atualizar `VITE_META_EMBEDDED_SIGNUP_CONFIG_ID` no Easypanel**

No painel do Easypanel (`https://painel-admin.contadordepadaria.com/projects/dizpara/`), serviço `dizpara-front` → variáveis de ambiente → atualizar `VITE_META_EMBEDDED_SIGNUP_CONFIG_ID` pro valor do Step 1. **Não mexer em nenhuma outra variável.**

- [ ] **Step 4: Disparar o build do frontend**

```bash
curl -s -X POST "http://147.79.107.217:3000/api/deploy/04c63900dfcac1088fd4bb05109696d66da544f6f27d7de9" --max-time 20 -w "\nHTTP_CODE:%{http_code}\n"
```
Esperado: `Deploying...` e `HTTP_CODE:200`.

- [ ] **Step 5: Aguardar o container novo subir saudável**

Via SSH (`147.79.107.217`, credenciais em `Acessos/Servidor VPS.md`), poll com paramiko até `docker ps --filter name=dizpara-front` mostrar um container NOVO (nome de container diferente do atual) com status `healthy` por pelo menos 1-2 minutos seguidos — mesmo padrão usado nos deploys anteriores desta sessão.

- [ ] **Step 6: Verificar por CONTEÚDO real do chunk publicado**

Achar o chunk `Connections-*.js` real (via `docker exec` no container do front, `grep` por `Connections-` dentro de `index-*.js`, NUNCA confiar em hash do bundle principal sozinho — ver CLAUDE.md) e confirmar que o texto novo está lá:

```bash
docker exec <container_front> grep -c "whatsapp_business_app_onboarding" /usr/share/nginx/html/assets/Connections-<hash>.js
docker exec <container_front> grep -c "ainda não é suportado nesta versão" /usr/share/nginx/html/assets/Connections-<hash>.js
```
Esperado: `1` (ou mais) nas duas buscas.

- [ ] **Step 7: Teste funcional real guiado com o usuário**

Login como admin na org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77` ("DizPara Admin", credenciais em `Acessos/DizPara.md`) → Configurações → Conexões → aba WhatsApp → "Conectar WhatsApp Oficial (beta)". Confirmar:
1. O popup abre sem erro de "config inválida".
2. Se a configuração v4 tiver os produtos certos habilitados, a tela de seleção de WABA deve oferecer a opção de "conectar conta existente do WhatsApp Business" (prova de que `featureType: 'whatsapp_business_app_onboarding'` está realmente ligando a coexistência do lado da Meta) — **não é preciso completar esse fluxo** (coexistência real é o Bloco D), só confirmar que a opção aparece.
3. Fluxo normal (Cloud API, sem coexistência) continua funcionando ponta a ponta — pode reusar o número de teste que já tem uma conexão Meta ativa (`+55 81 8445-1243`, org de teste) pra um teste de reconexão, já que ele não pode ser usado para um `FINISH` novo sem antes ser desconectado do lado da Meta.

Esta etapa depende de interação humana real com o popup da Meta (login, seleção de WABA) — não é automatizável via Playwright sem credenciais reais da Meta. Reportar ao usuário qualquer divergência do esperado nos itens acima antes de marcar a tarefa como concluída.

- [ ] **Step 8: Marcar o Bloco 0 como concluído no plano macro**

Editar `C:\Users\santo\.claude\plans\eventual-toasting-diffie.md`, seção "Bloco 0", adicionando uma nota de status no topo da seção:

```markdown
> **STATUS: CONCLUÍDO em <data>.** `extras` migrado pra v4, eventos novos do popup tratados, config_id v4 aplicado em produção e testado ao vivo na org de teste.
```

- [ ] **Step 9: Commit final**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git add docs/superpowers/plans/2026-09-19-whatsapp-embedded-signup-v4-plan.md
git commit -m "$(cat <<'EOF'
docs: marca o Bloco 0 (Embedded Signup v4) como concluido

Extras migrado, eventos novos do popup tratados, config_id v4 aplicado
e testado ao vivo -- ver plano macro em ~/.claude/plans para o restante
dos blocos (webhook, templates, coexistencia, painel dedicado).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

## Self-Review (feito pelo autor do plano antes de entregar)

**Cobertura do escopo do Bloco 0 (macro plan):** item 1 (troca de `extras`) → Task 1. Item 2 (env no Dockerfile) → já existia, documentado em "Antes de começar", sem tarefa. Item 3 (eventos novos do listener) → Task 2. Item 4 (allowlist de origem) → já resolvido, documentado em "Antes de começar", sem tarefa. Item 5 (backend não muda) → confirmado por leitura real do payload que `meta-embedded-signup-callback` recebe (`code`+`phone_number_id`+`waba_id`, inalterado); nenhuma tarefa toca o backend.

**Placeholder scan:** nenhum "TBD"/"implementar depois" — todo trecho de código mostrado é o literal exato a colar, com before/depois completo.

**Consistência de tipos:** `lastSignupEvent` é declarado uma vez (Task 2, Step 1) com o tipo `{ type: string; errorMessage?: string } | null` e todo uso subsequente (Task 2, Step 3) respeita esse formato com `?.`. Nenhum outro arquivo referencia essas variáveis (são locais à função `connectMetaOfficial`).
