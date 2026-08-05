# Editor Estruturado de Template de Campanha — Design

**Contexto:** a Frente 3 (ver [[project_platform_campaign_frente3]]) entregou `/admin/campanhas` com edição de template via HTML puro numa textarea. O usuário testou e apontou o problema real: um superadmin leigo não sabe editar HTML, e sem uma moldura fixa corre o risco de quebrar a marca (cores, logo, estilo) do DizPara. Esta é uma frente de refinamento da mesma feature, não uma frente nova — troca o editor de HTML livre por um formulário estruturado com prévia ao vivo, mantendo a marca sempre correta.

## Abordagem escolhida

Entre 3 opções (campos estruturados / editor rico WYSIWYG / HTML + prévia), o usuário escolheu **campos estruturados**: o superadmin preenche só conteúdo (título, corpo, botão, selo opcional); a moldura visual (gradiente, logo "DizPara", cores, botão) é sempre montada pelo sistema — impossível quebrar a marca porque não existe HTML livre pra editar.

Confirmado com o usuário: "modo claro e escuro adaptado" se refere só à **tela do editor no admin** seguindo o tema do app (já existente) — não ao HTML do e-mail em si, que não muda por cliente de e-mail (fora de escopo).

## Esquema do banco

`platform_campaign_templates` troca `html_body` por 5 colunas estruturadas. A coluna `subject` já existente (linha de assunto do e-mail) não muda e continua separada do novo `title` (o `<h2>` dentro do corpo) — os dois podem ter textos diferentes, não são a mesma coisa.

```sql
ALTER TABLE public.platform_campaign_templates
  ADD COLUMN title       text,
  ADD COLUMN badge_text  text,
  ADD COLUMN body_text   text,
  ADD COLUMN cta_label   text,
  ADD COLUMN cta_url     text,
  ADD CONSTRAINT platform_campaign_templates_cta_pair
    CHECK ((cta_label IS NULL) = (cta_url IS NULL));
```

Os 5 templates já existentes (criados na verificação da Frente 3) são migrados na mesma migration, com `UPDATE` linha a linha mapeando o conteúdo do `html_body` atual pros campos novos (título, corpo em texto com a mini-formatação abaixo, botão, selo quando existir). Depois do backfill, `title`/`body_text` viram `NOT NULL` e `html_body` é removido (`DROP COLUMN`).

## Mini-formatação do `body_text`

Texto simples, sem HTML, com 3 regras (aplicadas por `renderCampaignEmailHtml`):

1. **Parágrafos:** blocos separados por linha em branco (`\n\s*\n`) viram `<p>` separados.
2. **Listas:** dentro de um bloco, se **todas** as linhas não-vazias começam com `- `, o bloco vira `<ul><li>...</li></ul>` (um `<li>` por linha, prefixo `- ` removido). Necessário pro template "5 dicas", que hoje é uma lista HTML.
3. **Negrito:** `**texto**` vira `<strong>texto</strong>`, dentro de parágrafo ou item de lista.

Todo o texto é HTML-escapado antes de aplicar as regras acima (defesa em camadas contra HTML injetado no campo, mesmo sendo conteúdo só de superadmin).

## Função de renderização (duplicada de propósito)

`renderCampaignEmailHtml({ title, badgeText, bodyText, ctaLabel, ctaUrl }): string` monta o e-mail completo: barra de gradiente (`#0A0A93,#09C0E0,#BCE34F`), cabeçalho "DizPara" + "dizpara.com", selo opcional (span, só se `badgeText` preenchido), título (`h2`), corpo (parágrafos/listas processados), botão opcional (só se `ctaLabel`+`ctaUrl` preenchidos).

Existe em **dois lugares**, sem extrair pra um pacote compartilhado — mesmo padrão já usado por `appendUnsubscribeFooter` neste projeto (duplicada entre `send-email.ts` e `send-platform-campaign`), porque o frontend (Vite/React) e as Edge Functions (Deno) não compartilham um mecanismo de import comum sem criar um monorepo package, o que seria desproporcional a uma função de ~40 linhas:
- **Frontend** (`src/lib/campaignTemplateRender.ts`, novo arquivo): usado pela prévia ao vivo no modal de edição.
- **Edge Function** (`send-platform-campaign/index.ts`): usado no momento do envio real, substituindo o uso direto de `template.html_body`. O rodapé de descadastro (`appendUnsubscribeFooter`) continua sendo aplicado por cima do resultado, como já é hoje — não faz parte do conteúdo editável pelo admin.

## Editor (`AdminCampaigns.tsx` → `TemplateModal`)

Modal mais largo (`max-w-3xl` em vez de `max-w-lg`), dividido em duas colunas (empilha em telas estreitas): formulário à esquerda, prévia à direita.

- **Formulário:** categoria (já existente), título, selo (opcional), corpo (textarea com texto de ajuda explicando `**negrito**`/parágrafos/`- ` pra lista), botão (dois campos lado a lado — texto e link).
- **Prévia:** `<iframe srcDoc={html} />` isolado (evita que o CSS do e-mail vaze pra tela do admin), recalculada a cada mudança de campo via `renderCampaignEmailHtml` do lado do cliente.
- **Validação:** título e corpo obrigatórios (igual já era pro `html_body`); botão só é válido com os dois campos preenchidos juntos (ou os dois vazios).

## Testes

- Função pura `renderCampaignEmailHtml` e o parser de `body_text` (parágrafos/lista/negrito/escape) são testáveis sem banco — casos: parágrafo simples, lista, negrito dentro de lista, texto com `<`/`>`/`&` (escapado), sem selo, sem botão.
- Verificação ao vivo: abrir cada um dos 5 templates existentes no editor novo e confirmar que o conteúdo migrado aparece correto (nenhum perdeu texto/link/lista), editar um template e confirmar que a prévia atualiza ao vivo, enviar um teste real e confirmar que o e-mail recebido bate com a prévia mostrada no editor.
