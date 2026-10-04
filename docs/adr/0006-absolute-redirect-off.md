# 0006 — `absolute_redirect off` no nginx

**Status:** Aceito, vigente.

## Contexto

Posts do blog são gravados como diretório real (`dist/blog/<slug>/index.html`, gerado por `frontend/scripts/generate-seo.mjs`). Uma request sem barra final bate no redirect automático do nginx pra `$uri/`. Atrás do Cloudflare, a origem só recebe conexão em HTTP puro (porta 80) — então esse redirect automático usava o esquema que o nginx enxergava (`http`) em vez do que o visitante realmente usou (`https`), causando um downgrade real antes do Cloudflare reforçar `https` de volta. Isso virava uma cadeia de 2 saltos em vez de ir direto, e o Google Search Console reportava essas URLs como "Página com redirecionamento".

## Decisão

Setar `absolute_redirect off;` no `frontend/nginx.conf` — qualquer redirect automático do nginx (não só o de barra final) passa a usar `Location` relativo (sem esquema/host), que o navegador/crawler resolve contra o esquema atual da conexão.

## Consequências

- **Positivo:** elimina a classe inteira de bug "nginx atrás de proxy TLS gera redirect pro esquema errado", não só o caso do blog — protege qualquer rota futura que vire diretório real.
- **Negativo:** nenhum conhecido — `absolute_redirect off` é o fix padrão documentado pra esse cenário (nginx atrás de terminação TLS externa), sem trade-off de funcionalidade.
- Continua sendo necessário manter canonical/sitemap apontando pra URL com barra final (a que serve 200 direto) — o fix no nginx resolve o esquema errado, não a inconsistência de URL em si (ver `frontend/scripts/generate-seo.mjs`).
