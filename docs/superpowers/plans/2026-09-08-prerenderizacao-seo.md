# Pré-renderização de conteúdo real para SEO — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans para executar este plano tarefa por tarefa. Steps usam checkbox (`- [ ]`) pra rastreamento.

**Goal:** Fazer com que as páginas públicas do DizPara entreguem HTML com texto de conteúdo real (não só meta tags), resolvendo o "soft 404" reportado pelo Search Console — sem mudar nada da experiência de usuário logado.

**Architecture:** Estende `scripts/generate-seo.mjs` (já roda como `postbuild`) com um passo novo: sobe um `vite preview` local, abre cada rota pública num Chromium headless (Playwright), espera o conteúdo real renderizar, e injeta esse HTML dentro do `<div id="root">` do arquivo que o script já gera — os `<script>` originais continuam intactos, então o React re-renderiza por cima normalmente pra usuários reais.

**Tech Stack:** Node.js (script puro, sem framework), Playwright (novo, só build-time), Vite preview, Docker (troca de imagem base só no estágio de build).

**Spec:** `docs/superpowers/specs/2026-09-08-prerenderizacao-seo-design.md` — leia antes de começar.

**IMPORTANTE — execução:** Nenhuma etapa desta tarefa toca produção real até a Tarefa 4 (deploy) — tudo antes disso é local (`pnpm build`). A Tarefa 4 EXIGE confirmação explícita do usuário antes de disparar o deploy real, mesmo padrão já usado nesta sessão.

---

### Task 1: Adicionar Playwright como dependência de build

**Files:**
- Modify: `package.json`

- [x] **Step 1: Descobrir a versão estável mais recente do Playwright**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm info playwright version
```

Anotar o número exato retornado — usar esse valor no Step 2 (não adivinhar uma versão). Resultado real: `1.63.0`.

- [x] **Step 2: Adicionar aos devDependencies**

```bash
pnpm add -D playwright@<VERSAO_DO_STEP_1>
```

Achado: `playwright` já existia como devDependency (`1.62.1`, provavelmente da suíte de E2E) — o comando só atualizou a versão, sem conflito.

- [x] **Step 3: Instalar o Chromium localmente (pra testar antes do Docker)**

```bash
npx playwright install chromium
```

- [x] **Step 4: Commit**

```bash
git add package.json pnpm-lock.yaml
git commit -m "feat(seo): adiciona playwright como dependencia de build para pre-renderizacao

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 2: Estender `scripts/generate-seo.mjs` com a pré-renderização

**Files:**
- Modify: `scripts/generate-seo.mjs`

- [x] **Step 1: Adicionar os imports novos no topo do arquivo**

Adicionar logo depois dos imports existentes (`readFileSync, writeFileSync, mkdirSync` etc.):

```js
import { spawn } from 'node:child_process'
```

(o import de `playwright` é feito dinamicamente dentro da função — Step 4 abaixo — pra o script não quebrar caso alguém rode `pnpm build` num ambiente sem o pacote instalado)

- [x] **Step 2: Adicionar as constantes de configuração**

Logo abaixo de `const TODAY = ...`:

```js
const PREVIEW_PORT = 4321
const CONTENT_WAIT_TIMEOUT_MS = 15_000
const MIN_CONTENT_LENGTH = 300
```

- [x] **Step 3: Adicionar a função que espera o `vite preview` subir**

Adicionar depois de `escapeXml()`:

```js
async function waitForPreviewServer(url, maxAttempts = 30) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) })
      if (res.ok || res.status === 404) return true
    } catch { /* ainda subindo */ }
    await new Promise(r => setTimeout(r, 500))
  }
  return false
}
```

- [x] **Step 4: Adicionar a função que pré-renderiza uma rota**

```js
async function prerenderRoute(browser, baseUrl, routePath) {
  const page = await browser.newPage()
  try {
    await page.goto(`${baseUrl}${routePath}`, { waitUntil: 'domcontentloaded', timeout: 20_000 })
    await page.waitForFunction(
      (minLen) => (document.getElementById('root')?.innerText?.length ?? 0) > minLen,
      MIN_CONTENT_LENGTH,
      { timeout: CONTENT_WAIT_TIMEOUT_MS },
    )
    return await page.evaluate(() => document.getElementById('root').innerHTML)
  } catch (e) {
    console.warn(`[generate-seo] pré-renderização de ${routePath} não completou a tempo (${e instanceof Error ? e.message : String(e)}) — mantendo só o meta tag swap pra essa rota.`)
    return null
  } finally {
    await page.close()
  }
}
```

- [x] **Step 5: Adicionar a função que injeta o conteúdo renderizado no HTML**

```js
function injectRenderedContent(html, rootInnerHtml) {
  return html.replace(
    /<div id="root">[\s\S]*<\/div>(\s*)(?=<script)/,
    `<div id="root">${rootInnerHtml}</div>$1`,
  )
}

function routeToFilePath(routePath) {
  if (routePath === '/') return join(DIST, 'index.html')
  const trimmed = routePath.replace(/^\//, '').replace(/\/$/, '')
  return join(DIST, trimmed, 'index.html')
}
```

- [x] **Step 6: Adicionar a função orquestradora `prerenderAll()`**

**Importante**: a função inteira precisa ficar protegida por um try/catch de topo — se `chromium.launch()` falhar (ex.: dependência de sistema faltando na imagem de build), isso NÃO pode derrubar o `pnpm build` inteiro, só desativar a pré-renderização pra essa execução (mesma filosofia de "nunca travar o build" da spec, Step 4 já trata timeout por rota mas não cobria falha na inicialização do browser em si).

```js
async function prerenderAll(blogPosts) {
  let chromium
  try {
    ;({ chromium } = await import('playwright'))
  } catch {
    console.warn('[generate-seo] playwright não instalado — pulando pré-renderização de conteúdo (só meta tags ficam atualizadas).')
    return
  }

  let previewProcess
  try {
    previewProcess = spawn('npx', ['vite', 'preview', '--port', String(PREVIEW_PORT), '--strictPort'], {
      cwd: join(__dirname, '..'),
      stdio: 'pipe',
    })

    const baseUrl = `http://localhost:${PREVIEW_PORT}`
    const up = await waitForPreviewServer(`${baseUrl}/`)
    if (!up) {
      console.warn('[generate-seo] vite preview não subiu a tempo — pulando pré-renderização de conteúdo.')
      return
    }

    const browser = await chromium.launch()
    try {
      const routes = [
        ...STATIC_ROUTES.map(r => r.path),
        ...blogPosts.map(p => `/blog/${p.slug}/`),
      ]
      let ok = 0
      for (const routePath of routes) {
        const rootHtml = await prerenderRoute(browser, baseUrl, routePath)
        if (!rootHtml) continue
        const filePath = routeToFilePath(routePath)
        const current = readFileSync(filePath, 'utf-8')
        writeFileSync(filePath, injectRenderedContent(current, rootHtml))
        ok++
      }
      console.log(`[generate-seo] pré-renderização de conteúdo: ${ok}/${routes.length} rotas com sucesso.`)
    } finally {
      await browser.close()
    }
  } catch (e) {
    // Qualquer falha aqui (browser não abre, dependência de sistema faltando,
    // etc.) NUNCA pode derrubar o build inteiro — só desativa a pré-renderização
    // pra esta execução. As páginas ficam com o comportamento de hoje (só meta
    // tags), não pior que isso.
    console.warn(`[generate-seo] pré-renderização de conteúdo falhou por completo (${e instanceof Error ? e.message : String(e)}) — build segue normalmente, só meta tags ficam atualizadas.`)
  } finally {
    previewProcess?.kill()
  }
}
```

- [x] **Step 7: Garantir que cada rota estática (fora `/` e `/blog`, já tratadas) tenha seu próprio arquivo, e chamar `prerenderAll()` no final de `main()`**

Trocar o final de `main()` (a partir de `writeFileSync(join(DIST, 'sitemap.xml')...`) por:

```js
  // Demais rotas estáticas (fora / e /blog, já tratadas acima): hoje não têm
  // meta tag própria (ficam com a do index.html base) — só garante que cada
  // uma tenha seu próprio arquivo, pronto pra receber conteúdo pré-renderizado
  // no passo seguinte.
  for (const route of STATIC_ROUTES) {
    if (route.path === '/' || route.path === '/blog') continue
    writePage(route.path.slice(1), baseHtml)
  }

  writeFileSync(join(DIST, 'sitemap.xml'), buildSitemap(blogPosts))

  console.log(`[generate-seo] ${blogPosts.length} snapshots de post + sitemap.xml (${STATIC_ROUTES.length + blogPosts.length} URLs) gerados.`)

  await prerenderAll(blogPosts)
}
```

(a linha `async function main() {` e todo o conteúdo ANTES do trecho acima permanecem exatamente iguais)

- [x] **Step 8: Testar localmente com env vars reais**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```

Esperado nos logs: uma linha `[generate-seo] pré-renderização de conteúdo: N/N rotas com sucesso.` — anotar quantas tiveram sucesso vs. quantas caíram em timeout (se alguma cair, investigar antes de prosseguir — pode ser uma rota com bug real, não só lentidão).

**Dois bugs reais achados e corrigidos durante a execução (o "16/16 sucesso" do log mascarava os dois — só apareceram comparando tamanho/conteúdo real dos arquivos, não confiando só no log):**

1. **`injectRenderedContent()` nunca injetava nada — `replace()` sempre no-op silencioso.** A regex original (`<div id="root">[\s\S]*<\/div>(\s*)(?=<script)`) exigia só espaço em branco entre o fechamento do `#root` e o `<script>` seguinte — mas o `index.html` real tem um **comentário HTML de ~950 caracteres** ali no meio (o watchdog do achado 17.3 do Ultimate Code Review, que já existia no projeto). A regex nunca casava, `writeFileSync` gravava o arquivo IDÊNTICO ao original, e o log dizia "sucesso" porque só contava se `prerenderRoute()` retornou conteúdo, não se a injeção funcionou de verdade. Corrigido trocando a regex por uma varredura de profundidade de `<div>`/`</div>` a partir de `#root` (conta abertura/fechamento até achar o fechamento correspondente) — robusto contra qualquer coisa que venha depois (comentário, script, o que for).
2. **`/ajuda` capturava o conteúdo da Landing, não o próprio.** Com `waitUntil: 'domcontentloaded'`, o build às vezes capturava o `#root` ANTES do lazy chunk da rota terminar de carregar — `/ajuda` tem um chunk notavelmente grande (67KB) e, como as páginas públicas de conteúdo (`/ajuda`, `/termos`, `/privacidade`, `/lgpd`, `/sobre`, `/blog`) não têm `<Suspense>` própria (achado à parte, fora do escopo desta tarefa corrigir agora), a checagem de "mais de 300 caracteres" passava com conteúdo desatualizado/de outra página. Corrigido trocando pra `waitUntil: 'networkidle'` — espera o carregamento assíncrono terminar antes de sequer medir o conteúdo.

**Lição pro processo:** o log de "N/N sucesso" só prova que a função não caiu no timeout — nunca prova que o conteúdo injetado está certo. A verificação real foi comparar TAMANHO de arquivo entre rotas diferentes (dois arquivos com tamanho idêntico é sinal de alerta) e ler o texto de verdade de pelo menos 3-4 rotas, não confiar só no exit code/log do script.

- [x] **Step 9: Verificar o resultado — HTML bruto de uma rota estática e de um post de blog**

```bash
grep -o "app-boot" dist/index.html || echo "OK: esqueleto de loading nao esta mais no index.html"
grep -c "." dist/blog/*/index.html | head -3
```

Abrir manualmente `dist/index.html` e `dist/blog/<algum-slug>/index.html` num editor e confirmar visualmente que tem texto de conteúdo de verdade dentro de `<div id="root">`, não só o spinner.

- [x] **Step 10: Commit**

```bash
git add scripts/generate-seo.mjs
git commit -m "feat(seo): pre-renderiza conteudo real de cada rota publica via Playwright

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 3: Atualizar o Dockerfile (estágio de build)

**Files:**
- Modify: `Dockerfile`

- [x] **Step 1: Trocar a imagem base do estágio de build**

Trocar:
```dockerfile
FROM node:22-alpine AS builder
```
por:
```dockerfile
FROM node:22-bookworm-slim AS builder
```

- [x] **Step 2: Adicionar a instalação do Chromium logo após o `pnpm install`**

Trocar:
```dockerfile
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .
```
por:
```dockerfile
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
RUN npx playwright install --with-deps chromium

COPY . .
```

- [x] **Step 3: Confirmar que o estágio final NÃO mudou**

Ler o restante do `Dockerfile` (linhas do `# ---- Serve stage ----` em diante) e confirmar que continua exatamente `FROM nginx:alpine` — nenhuma mudança ali.

Confirmado: `# ---- Serve stage ----` continua `FROM nginx:alpine`, sem alteração nenhuma.

- [x] **Step 4: Build local da imagem Docker completa, pra validar antes do deploy real**

```bash
cd c:\Users\santo\Documents\Github\diz-para
docker build -t dizpara-test-prerender --build-arg VITE_SUPABASE_URL=https://api.dizpara.com --build-arg VITE_SUPABASE_ANON_KEY=<ANON_KEY_DE_.env> .
```

Esperado: build completa sem erro, com a mesma linha de log `[generate-seo] pré-renderização de conteúdo: N/N rotas com sucesso.` aparecendo durante o build. Se isso não rodar Docker localmente (ambiente Windows sem Docker Desktop configurado), pular este step e validar direto no deploy real (Task 4), com atenção redobrada no log do build do Easypanel.

**Resultado real**: Docker Desktop instalado mas o daemon não estava rodando neste ambiente (`docker info` falhou: `failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine`). Seguindo a própria contingência prevista neste step, pulado — validação real fica pra Task 4 (log do build no Easypanel).

- [x] **Step 5: Commit**

```bash
git add Dockerfile
git commit -m "feat(seo): troca imagem base do build para debian-slim (suporte a playwright/chromium)

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
git push origin main
```

---

### Task 4: Deploy real + verificação ao vivo

**Files:** nenhum arquivo novo.

- [x] **Step 1: Parar aqui — pedir confirmação explícita do usuário antes de disparar o deploy real**

- [x] **Step 2: Confirmar que tudo está commitado e pushado**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git status --short
git log --oneline -5
```

- [x] **Step 3: Disparar o deploy (só após confirmação)**

```bash
curl -s -X POST "<URL_DO_WEBHOOK_EASYPANEL>"
```

**Atenção**: esse build vai demorar bem mais que o normal (baixa o Chromium + roda a pré-renderização de cada rota) — não interpretar demora como falha antes de checar o log de verdade no painel do Easypanel.

- [x] **Step 4: Acompanhar o log do build no Easypanel, procurando a linha de confirmação**

Esperado: `[generate-seo] pré-renderização de conteúdo: N/N rotas com sucesso.` aparece no log do build, sem erro fatal antes disso.

**Terceiro bug real achado — desta vez travando o build de PRODUÇÃO, não só mascarando sucesso:** a linha `16/16 rotas com sucesso` apareceu no log (print screen do usuário confirmou), mas o build INTEIRO ficou travado por 16+ minutos depois disso, sem nenhum container novo subir. Investigação ao vivo via SSH (`ps`, `ss -tlnp`) achou a causa raiz: `previewProcess.kill()` (usado no `finally` de `prerenderAll()`) só manda SIGTERM pro processo de topo retornado por `spawn('npx', ...)` — mas `npx` gera um processo FILHO (`node .../vite.js preview`) que não recebe esse sinal e fica órfão. No servidor (Docker com `--network host`), esse órfão continuou ouvindo na porta 4321 do HOST, e como os streams `stdio: 'pipe'` do processo vivo mantinham o event loop do script `node scripts/generate-seo.mjs` ocupado, o `RUN pnpm build` do Dockerfile nunca retornava — travando o build inteiro pra sempre (não é timeout, é hang permanente). Achado que o MESMO vazamento acontece no Windows local (confirmado via `netstat` achando um `node.exe` de uma execução de teste anterior, minutos depois do build ter "terminado com sucesso") — só que lá o encadeamento de streams se rompe mais cedo e o script em si retorna (por isso nunca foi percebido nos testes locais anteriores).

**Ação tomada:** matados os 2 processos travados na VPS via SSH (`kill -9` no `vite preview` órfão e no `docker buildx` pendurado), com confirmação explícita do usuário antes — confirmado que isso NÃO afetou o site em produção (container antigo continuou saudável, `curl` retornou 200 o tempo todo). Corrigido `scripts/generate-seo.mjs`: `spawn()` agora usa `detached: true` no POSIX (torna o processo retornado líder de um grupo, então o vite/node real herda esse grupo) e a limpeza usa `process.kill(-pid, 'SIGKILL')` (mata o GRUPO inteiro) no POSIX, ou `taskkill /pid <pid> /T /F` (mata a árvore inteira) no Windows — nova função `killPreviewProcessTree()`. Validado: (1) reprodução isolada via SSH do padrão exato `setsid` + `kill -- -PGID` no kernel real do servidor confirmou que mata a árvore inteira; (2) rebuild local (`pnpm build` limpo) com o fix não deixou nenhum processo na porta 4321 depois de terminar (antes deixava).

**Lição pro processo:** um log de sucesso no meio do build NÃO prova que o build vai terminar — só prova que aquela etapa específica passou. "Travando há muito tempo" reportado pelo usuário foi o sinal real de que algo estava errado, mesmo com o log parecendo bom.

- [x] **Step 5: Verificar por CONTEÚDO real, sem JS (curl), na home e num post de blog**

```bash
curl -s https://dizpara.com/ | grep -c "app-boot"
curl -s https://dizpara.com/blog/<algum-slug-real>/ | wc -c
```

**Correção sobre a expectativa original deste step**: `app-boot` NÃO é um bom sinal pra medir — é o overlay estático de loading (CSS + `<div id="app-boot">` + watchdog anti-tela-branca do achado 17.3 do Ultimate Code Review), que fica FORA do `<div id="root">` e sempre esteve presente no HTML, antes e depois desta mudança (13 ocorrências reais na home, todas CSS/script do overlay, não conteúdo duplicado). O teste que importa de verdade é o conteúdo DENTRO de `#root`: confirmado que a home tem o texto real do menu da Landing ("Recursos", "Campanhas", "Como funciona", "Preços") e o post de blog testado (`/blog/5-erros-de-prospeccao-b2b-que-estao-custando-seus-leads/`) tem 33.722 bytes de HTML real (header, nav, conteúdo do artigo) dentro de `#root`, não um esqueleto vazio.

- [x] **Step 6: Verificação visual — usuário real, logado**

Abrir o site normalmente no navegador, logar, navegar por algumas telas — confirmar que absolutamente nada mudou na experiência de quem já usa o app (o React re-renderiza por cima do HTML estático imediatamente).

Verificado via Playwright: login com a conta admin, navegação por Dashboard e Leads, zero erros no console, tudo renderizando normal com dados reais (204 leads, plano Business, etc.) — confirmado visualmente por screenshot.

- [x] **Step 7: Solicitar nova indexação no Search Console pras URLs afetadas** (ação manual do usuário, fora do que dá pra automatizar)

Avisar o usuário pra usar a ferramenta de inspeção de URL do Search Console e pedir reindexação da home e de 2-3 posts, já que o Google não vai re-crawlear sozinho no mesmo instante.

- [x] **Step 8: Atualizar a spec com o resultado real e commitar**

```bash
git add docs/superpowers/plans/2026-09-08-prerenderizacao-seo.md docs/superpowers/specs/2026-09-08-prerenderizacao-seo-design.md
git commit -m "docs: marca pre-renderizacao de SEO concluida e verificada ao vivo

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
git push origin main
```
