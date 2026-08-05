# Scrollbar Customizada — Design

**Contexto:** o sistema hoje mistura scrollbars nativos do navegador (grossos, com setinhas, cor cinza genérica do SO) com uma classe utilitária `.scrollbar-thin` já existente em `src/index.css`, aplicada manualmente em 16 arquivos. Onde ninguém lembrou de colar a classe — como o menu retrátil da Sidebar (`overflow-y-auto` sem `.scrollbar-thin`) — o scrollbar nativo aparece, visualmente desconexo do resto do design system. Achado pelo usuário via print comparando o scrollbar nativo (grosso, cinza/branco, com setas) sobre o fundo roxo/navy do "Modo Admin".

**Objetivo:** trocar o scrollbar de TODO o sistema (app logado, modais, dropdowns, Landing/Blog públicos) por um visual fino, arredondado, sem setinhas, usando os tokens de tema já existentes (`--muted-foreground`) — automaticamente, sem depender de nenhuma classe manual.

## Aparência

- Espessura: 8px (Chrome/Edge/Safari) — fino o bastante pra não competir com o conteúdo, mas clicável.
- Track: transparente (sem fundo próprio, se funde com o container).
- Thumb: `hsl(var(--muted-foreground) / 0.35)`, `border-radius: 9999px` — já responde a tema claro/escuro automaticamente por usar a CSS var existente.
- Hover no thumb: `hsl(var(--muted-foreground) / 0.55)` — leve destaque, feedback de interação intencional (não é scrollbar "de fábrica").
- Firefox: `scrollbar-width: thin` + `scrollbar-color: hsl(var(--muted-foreground) / 0.35) transparent`.

## Escopo

Aplicado globalmente via seletor `*` (ou `html`, cobrindo herança) em `src/index.css`, fora de qualquer classe opt-in — cobre automaticamente qualquer elemento com overflow em qualquer tela do sistema, presente ou futura, sem exigir que quem escrever um novo componente lembre de colar uma classe.

## Limpeza

A classe `.scrollbar-thin` (definição em `src/index.css` + uso em 16 arquivos) fica redundante — o padrão global já produz o mesmo resultado (ou melhor, já que agora é automático). Remove a definição da classe e as 16 referências a ela nos componentes, sem trocar por nada (o global já cobre).

## Fora de escopo

- Não altera nenhum outro aspecto visual dos containers (padding, bordas, sombras) — só o scrollbar em si.
- Não introduz nenhuma dependência nova nem JS — é CSS puro, mesma abordagem já usada em `.scrollbar-thin`.
