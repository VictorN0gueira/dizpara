# Calendário — Preview de Mídia no Painel Lateral — Design

## Contexto

O `/calendar` do DizPara (`src/pages/CalendarPage.tsx`) é um grid mensal real de campanhas de e-mail/WhatsApp — não um date-picker. Cada dia mostra até 2 "chips" pequenos de texto (nome + ícone de canal + cor de status) e, ao clicar num dia, abre um painel lateral listando todas as campanhas daquele dia com ícone de canal, nome, status, hora e barra de progresso de envio.

O usuário viu um app concorrente (podepostar.app) cujo calendário de conteúdo mostra miniatura de imagem, tipo de conteúdo e legenda em cada item, e quer aproximar a experiência do DizPara disso — mas sem reduzir a densidade do grid mensal atual.

Os campos necessários (`media_url`, `media_type`, `subject`, `body_text`) já existem na tabela `campaigns` (`src/types/database.ts`). Não há mudança de schema nem de backend nesta feature — é puramente uma mudança de UI no `CalendarPage.tsx`.

## Decisões validadas com o usuário (via AskUserQuestion)

1. **Escopo**: só o painel lateral (que abre ao clicar num dia) ganha a miniatura/preview. O grid mensal compacto (os chips pequenos dentro de cada célula de dia) permanece exatamente como está hoje.
2. **Layout do card**: miniatura à esquerda (64×64px, canto arredondado), texto à direita — nome, preview de texto, status+hora, barra de progresso.
3. **Sem mídia**: quadrado cinza com o ícone do canal (envelope para e-mail, logo do WhatsApp) no lugar da miniatura.
4. **Preview de texto**: sim, adicionar uma linha extra (assunto do e-mail ou início do corpo da mensagem do WhatsApp), truncada.
5. **Mídia não-imagem** (vídeo/documento — o app classifica qualquer não-imagem/não-vídeo, incluindo áudio, como `'document'`): ícone do tipo de arquivo no quadrado, não uma tentativa de gerar thumbnail real (ex: primeiro frame de vídeo).

## Escopo

Arquivo único: `src/pages/CalendarPage.tsx`. Sem migration, sem endpoint novo, sem mudança em nenhum outro componente.

## Consulta de dados

A query Supabase que já existe no componente (hoje selecionando `id, name, channel, status, scheduled_at, created_at, sent_count, total_recipients`) passa a incluir 4 colunas adicionais: `media_url, media_type, subject, body_text`. A interface local `CalendarCampaign` ganha esses 4 campos como opcionais (`media_url?: string | null`, `media_type?: string | null`, `subject?: string | null`, `body_text?: string | null`), espelhando a nulabilidade real dessas colunas em `DbCampaign`.

Nenhuma mudança na frequência ou no gatilho da query — ela já roda por mês visível, isso não muda.

## Layout do card (painel lateral)

```
┌──────────────────────────────────────────┐
│ ┌──────┐  📱 Promo de julho               │
│ │ IMG  │  "Oi {nome}, olha essa..."       │
│ │64x64 │  ✅ Publicado · 14:00            │
│ └──────┘  ▓▓▓▓▓▓▓▓░░ 82% (41/50)          │
└──────────────────────────────────────────┘
```

- **Miniatura**: `<img>` de 64×64px, `object-fit: cover`, `border-radius` consistente com o design system do app (mesmo raio usado em outros cards/avatares do projeto), à esquerda do card.
  - `media_type === 'image'` → renderiza `<img src={media_url}>`. Em caso de erro de carregamento (`onError`), substitui pelo estado de fallback do canal (ver abaixo) — nunca deixa um ícone de imagem quebrada visível.
  - `media_type` em `('video' | 'document')` → quadrado cinza com o ícone do tipo (vídeo: câmera; documento: arquivo/PDF — inclui áudio, já que o app classifica qualquer arquivo não-imagem/não-vídeo como `'document'`, não existe um `media_type` separado para áudio). Nenhuma tentativa de extrair frame/preview real.
  - Sem `media_url` (campanha sem mídia) → quadrado cinza com o ícone do canal (envelope para e-mail, logo do WhatsApp para WhatsApp) — mesmo ícone já usado hoje nos chips do grid mensal, reaproveitado aqui.
- **Linha de preview de texto**: nova linha, fonte menor, cor secundária (`text-muted-foreground` ou equivalente já usado no projeto), entre o nome e a linha de status/hora.
  - E-mail (`channel === 'email'`): usa `subject`.
  - WhatsApp (`channel === 'whatsapp'`): usa `body_text`; se `body_text` estiver vazio/nulo e a campanha tiver variantes A/B/C, usa o texto da primeira variante (`body_variants[0]?.body`) como fallback.
  - Truncamento: ~40 caracteres com `…` ao final (CSS `truncate`/`text-overflow: ellipsis` numa única linha, não múltiplas linhas).
  - Se não houver nenhum texto disponível (nem `subject`/`body_text` nem variante), a linha simplesmente não renderiza — sem espaço vazio reservado.
- **Resto do card inalterado**: ícone de canal + nome, status com ícone e cor (já existente), hora formatada de `scheduled_at` (já existente), barra de progresso `sent_count`/`total_recipients` (já existente, só renderiza quando `total_recipients > 0`, como hoje).
- **Comportamento de clique inalterado**: o card continua navegando para `/campaigns/:id`.

## Casos de borda

- Imagem com URL expirada/quebrada: `onError` no `<img>` troca para o fallback de ícone do canal, sem novo layout/salto de altura perceptível (o quadrado de fallback tem as mesmas dimensões 64×64px).
- Card sem mídia e sem texto disponível: card fica idêntico ao card atual (antes desta feature) — só nome, status, hora, progresso.
- Muitas campanhas no mesmo dia: o painel lateral já tem scroll (comportamento existente); cada card mantém altura fixa (~72-80px, dependendo do padding), não estica de forma inconsistente entre cards com e sem preview de texto.
- Grid mensal (chips pequenos): **sem nenhuma mudança** — este documento não altera `buildGrid()` nem a renderização das células/chips do mês.

## Segurança

Nenhuma superfície nova de risco: `media_url` já é servido publicamente hoje para quem tem acesso à campanha (mesma política de storage/URL já em uso pelo restante do app — WhatsApp phone preview, etc.); esta feature só passa a exibi-lo em mais um lugar da mesma tela, sem introduzir upload, sem novo endpoint, sem alteração de RLS/policy.

## Testes

Sem teste automatizado novo — é uma mudança puramente visual, sem lógica de negócio nova (nenhum cálculo, nenhuma chamada de rede adicional além dos 4 campos extras na query já existente). Verificação via teste funcional real (Playwright) no `/calendar` cobrindo: dia com campanha com imagem válida, dia com vídeo/documento, dia sem mídia, dia com texto longo (confirma truncamento em uma linha), e um caso de URL de imagem inválida (confirma fallback sem quebra de layout).

## Fora de escopo

- Grid mensal (células/chips pequenos) — sem alteração.
- Visão semanal nova, tipo a do app de referência — descartada nesta rodada (ver escopo, decisão 1).
- Lightbox/preview em tamanho real ao clicar na miniatura — não pedido, não incluído.
- Qualquer mudança de schema, RPC ou Edge Function — não necessária, campos já existem.
