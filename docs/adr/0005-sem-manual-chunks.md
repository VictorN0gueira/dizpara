# 0005 — Sem `manualChunks` no build do Vite

**Status:** Aceito, vigente.

## Contexto

`pnpm build` produz um chunk principal grande (~800 KB) e o Vite avisa sobre isso. `build.rollupOptions.output.manualChunks` permitiria dividir manualmente o bundle em pedaços menores por categoria (vendor, libs pesadas, etc.).

## Decisão

Não configurar `manualChunks` — deixar o code-splitting automático do Vite (baseado em `React.lazy()` por rota, já usado extensivamente em `App.tsx`) ser a única estratégia de divisão de bundle.

## Consequências

- **Positivo:** menos configuração pra manter e para quebrar; o code-splitting por rota já entrega o benefício principal (usuário não baixa código de páginas que não visita).
- **Negativo:** o chunk principal (`index-*.js`) ultrapassa o limite de aviso do Vite (500 KB) — aceito como ruído esperado, não indicador de problema real, já que o conteúdo dele é código compartilhado por toda a aplicação autenticada (não tem como ser "lazy" por definição).
- Se o tamanho do chunk principal virar um problema real de performance percebida (não só um aviso de build), reavaliar esta decisão com medição real de Core Web Vitals antes de configurar `manualChunks` às cegas.
