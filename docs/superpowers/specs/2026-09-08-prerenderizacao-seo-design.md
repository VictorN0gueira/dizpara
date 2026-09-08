# Pré-renderização de conteúdo real para SEO — Design

## Contexto

Investigação ao vivo (2026-09-08, alerta do Search Console de "soft 404") confirmou a causa raiz já suspeitada: o site é uma SPA 100% client-rendered. O HTML bruto entregue pra qualquer rota pública — mesmo já com o `<title>`/meta tags corretos por página, via `scripts/generate-seo.mjs` — não tem nenhum texto de conteúdo real, só o esqueleto de loading (`<div id="app-boot">`). O texto de verdade só existe depois que o JavaScript roda, hidrata, busca dado no Supabase (pra posts de blog) e renderiza.

O Google até tenta executar esse JavaScript (diferente da maioria dos crawlers), mas com orçamento de tempo/recursos limitado — se a cadeia inteira (baixar bundle → hidratar → buscar dado → renderizar) não terminar dentro desse orçamento, a página é avaliada como vazia. Confirmado que não é um bug novo: os links internos e o `sitemap.xml` já usam a URL canônica correta (barra final) consistentemente — o problema é a ausência de conteúdo real no HTML, não um erro de link.

## Objetivo

Sem mudar NADA da experiência de quem já usa o app (login, dashboard, etc.), fazer com que as páginas PÚBLICAS entreguem HTML com o texto de conteúdo real já presente, pra qualquer crawler (com ou sem execução de JS).

## Arquitetura

Estende `scripts/generate-seo.mjs` (já roda como `postbuild`, já sabe quais rotas existem) em vez de criar um sistema paralelo. O script já faz um passo de "meta-tag swap" por rota (title/description/OG/canonical) — isso continua exatamente igual. É adicionado um SEGUNDO passo, independente: capturar o conteúdo real renderizado de cada rota e injetar dentro do `<div id="root">` do HTML já com os meta tags corretos, no lugar do esqueleto de loading.

### Passo a passo técnico

1. Depois do `vite build` já ter rodado (dist/ existe com os assets finais), o script sobe um `vite preview` (já é dependência do projeto, zero pacote novo pra isso) como processo filho, servindo `dist/` numa porta local — o fallback de SPA do próprio `vite preview` serve `index.html` pra qualquer rota, então cada URL testada é roteada corretamente pelo React Router no cliente.
2. Pra cada rota (as mesmas 8 estáticas já em `STATIC_ROUTES`, mais `/blog/<slug>/` de cada post publicado — mesma fonte, `fetchPublishedPosts()`, já usada): abre uma página num Chromium headless (Playwright), navega até `http://localhost:<porta>/<rota>`, espera o conteúdo real aparecer.
3. **Critério de espera** (`page.waitForFunction`, timeout de 15s): o texto visível dentro de `#root` passar de ~300 caracteres. É uma heurística genérica — não exige nenhuma mudança em componente de página nenhum, fica 100% isolada dentro do script de build. Se estourar o timeout numa rota específica, essa rota fica com o comportamento de HOJE (só meta tags, sem conteúdo real) e o build continua normalmente — nunca trava o processo inteiro por causa de uma página.
4. Captura `document.getElementById('root').innerHTML` (só o conteúdo renderizado, não a página inteira) e substitui o `<div id="root">...</div>` do HTML já gerado pelo passo de meta-tag (Passo 1 do `generate-seo.mjs` atual) por esse conteúdo real — os mesmos `<script>` originais continuam intactos, então o React monta por cima normalmente pra qualquer usuário real (sem hidratação — o app já usa `createRoot().render()`, não `hydrateRoot()`, então o React simplesmente re-renderiza do zero por cima do HTML estático, sem risco de warning de mismatch).
5. Encerra o `vite preview` no final (bloco `finally`, garante que não fica processo órfão mesmo se algo falhar no meio).

### Mudança de infraestrutura necessária

O `Dockerfile` builda hoje em `node:22-alpine` (estágio de build). Alpine usa `musl` em vez de `glibc`, e os binários de Chromium que o Playwright distribui **não são suportados oficialmente em Alpine** (limitação documentada do próprio Playwright, não uma escolha nossa). Correção: trocar `FROM node:22-alpine AS builder` por `FROM node:22-bookworm-slim AS builder` — **só o estágio de build**. O estágio final que roda em produção continua `FROM nginx:alpine`, idêntico a hoje — essa troca não muda em nada o que é servido, só o ambiente onde o build acontece. Adiciona `RUN npx playwright install --with-deps chromium` no Dockerfile (baixa o Chromium + dependências de sistema necessárias — suportado nativamente em imagens Debian/Ubuntu).

## O que NÃO muda

- Nenhuma rota autenticada é afetada (já ficam de fora do `robots.txt` e do `sitemap.xml`, e não fazem parte de `STATIC_ROUTES`).
- Nenhuma mudança de comportamento pro usuário real — o React sempre re-renderiza por cima assim que o JS carrega, exatamente como hoje.
- O passo de meta-tag swap (`replaceMeta()`) já existente continua 100% igual — a pré-renderização só adiciona conteúdo dentro do HTML que ele já gera.
- Configuração do Easypanel: nenhuma. Ele já builda a partir do `Dockerfile` do repositório — a mudança inteira mora em arquivos já versionados.

## Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Build fica mais lento (~1-2min a mais: download do Chromium + renderizar cada rota) | Aceitável — deploy é manual/ocasional, não roda em CI a cada commit |
| Uma rota trava/não carrega conteúdo a tempo | Timeout de 15s por rota, fallback pro comportamento atual só naquela rota, build nunca é bloqueado |
| Nova dependência de build (`playwright`, download de Chromium) | Só afeta a imagem intermediária de build (descartada) — a imagem final publicada (`nginx:alpine`) não muda de tamanho nem ganha nenhuma dependência nova |
| Falha de rede/Supabase indisponível durante o build | Mesmo padrão de fallback já existente em `fetchPublishedPosts()` — se não conseguir buscar posts, prerenderiza só as rotas estáticas e segue |

## Verificação

1. `pnpm build` local (com env vars reais) — confirmar nos logs quantas rotas foram pré-renderizadas com sucesso vs. quantas caíram no timeout/fallback.
2. Abrir um arquivo gerado (`dist/blog/<slug>/index.html` e `dist/index.html`) e confirmar visualmente que o HTML bruto (sem rodar JS) já contém texto de conteúdo real, não só o esqueleto de loading.
3. Deploy real + reconfirmar com `curl` (sem JS) que a home e um post de blog em produção retornam texto de verdade no HTML bruto.
4. Confirmar visualmente no navegador que o app continua funcionando normalmente pra um usuário logado (nenhuma regressão de comportamento).

## Resultado real (2026-09-08, implementado e verificado ao vivo)

Implementado e deployado com sucesso. Detalhes de execução completos em `docs/superpowers/plans/2026-09-08-prerenderizacao-seo.md` (as 4 tasks, todas fechadas). Dois pontos deste design precisam de correção retroativa à luz do que a implementação real encontrou:

1. **A linha 23 ("Encerra o vite preview no final, garante que não fica processo órfão") estava errada na prática.** A implementação original (`previewProcess.kill()`) matava só o processo de topo (`npx`), não o processo neto real (`node .../vite.js preview`) — em produção (Docker/Linux, build com `--network host`), isso deixou o servidor de preview órfão vivo, ouvindo na porta 4321 do HOST, e travou o build inteiro por 16+ minutos antes de ser descoberto e corrigido (matando os processos travados na VPS via SSH com confirmação do usuário, e trocando a limpeza por `detached:true` + `process.kill(-pid)` no POSIX / `taskkill /T /F` no Windows). O mesmo vazamento também acontecia silenciosamente no Windows local (não travava o script ali, mas deixava o processo pendurado do mesmo jeito) — só apareceu ao investigar via `netstat` depois do incidente em produção.
2. **A verificação por `curl | grep -c "app-boot"` esperando `0` (linha do plano, Task 4 Step 5) estava mal calibrada.** `#app-boot` é o overlay estático de loading + watchdog anti-tela-branca (fora do `<div id="root">`), sempre presente no HTML — antes e depois desta mudança. O sinal real de sucesso é o conteúdo DENTRO de `#root`, confirmado via tamanho de arquivo (home: 363KB; post de blog testado: 33,7KB, ambos muito acima do esqueleto vazio) e via presença de texto real (menu da Landing, header/nav do artigo).

Verificado em produção: `curl` na home e num post de blog reais confirmam texto de conteúdo dentro de `#root`; login + navegação (Dashboard, Leads) via Playwright confirmam zero regressão pra usuário autenticado, zero erro de console.
