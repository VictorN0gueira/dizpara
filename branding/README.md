# DizPara — Assets de marca

Logos oficiais do DizPara em formato SVG (vetorial, escala infinita).
Use o [BRAND.md](../BRAND.md) na raiz do projeto para regras completas de uso.

## Arquivos

| Arquivo | Quando usar |
|---|---|
| `logo-mark.svg` | Só o símbolo — favicons grandes, splash, redes sociais |
| `logo-horizontal.svg` | Mark + texto lado a lado — sidebar, header, e-mails |
| `logo-stacked.svg` | Mark em cima, texto embaixo — avatares quadrados, cartões |
| `logo-mono.svg` | Versão 1-cor (`currentColor`) — fundos escuros/coloridos |
| `favicon.svg` | Favicon otimizado pra 16-32px com fundo arredondado |

## Visualização

Abra `preview.html` no navegador para ver todas as variantes com a paleta e mockups de aplicação.

```bash
# Windows
start branding/preview.html
# macOS
open branding/preview.html
```

## Como integrar no app

### Sidebar (substituir o ícone PaperPlaneTilt atual)
```tsx
// src/components/layout/Sidebar.tsx
import logoMark from '@/../branding/logo-mark.svg'
// ou inline o SVG diretamente como componente React
```

### Favicon
```html
<!-- index.html -->
<link rel="icon" type="image/svg+xml" href="/branding/favicon.svg" />
```

### Loading screen
```tsx
<img src="/branding/logo-mark.svg" className="w-16 h-16 animate-pulse" />
```

## Cores oficiais

```css
--brand-navy:  #0A0A93;
--brand-blue:  #008BFE;
--brand-cyan:  #09C0E0;
--brand-lime:  #BCE34F;
```

## Geração de PNG (se precisar)

SVG é o formato preferido (escalável, leve). Se precisar de PNG pra material que não suporta SVG:

```bash
# usando ImageMagick
magick logo-mark.svg -resize 512x512 logo-mark-512.png

# ou usando librsvg (melhor qualidade)
rsvg-convert -w 512 logo-mark.svg -o logo-mark-512.png
```

## Princípios de uso (resumo)

- **Espaço seguro** ao redor da logo = altura da letra D
- **Tamanho mínimo** = 16px de altura digital
- **Não distorcer, girar, ou recolorir** fora da paleta oficial
- **Em fundo de imagem**: usar mono branca + overlay escuro 40%
