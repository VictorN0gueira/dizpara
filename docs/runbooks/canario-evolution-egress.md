# Canário da Evolution: o que ela busca por conta própria

**Quando rodar:** depois de atualizar a Evolution (imagem nova no Easypanel) ou antes de confiar numa conclusão antiga deste
arquivo. Tudo aqui foi provado ao vivo em 2026-11-08 contra a versão em produção naquele dia; uma versão nova pode mudar o
comportamento (por exemplo, passar a baixar a miniatura `og:image`).

**Por que importa:** a Evolution roda numa rede **fora** do filtro de egress da VPS ([filtro-egress-vps.md](filtro-egress-vps.md)) e
não valida host nem IP. Tudo que ela buscar a partir de uma URL escolhida por um tenant é um SSRF possível. O desenho atual
([CLAUDE.md](../../CLAUDE.md), seção do guard de mídia) depende de quatro fatos sobre ela. Este runbook os re-prova.

## Os fatos que o desenho assume

| # | Fato | Como o desenho depende dele |
|---|------|------------------------------|
| 1 | `sendMedia` e a `imageUrl` do carrossel: a Evolution baixa a URL **seguindo redirecionamento** | por isso o nosso processo baixa a mídia e manda base64 (`_shared/media-fetch.ts`) |
| 2 | A URL no **texto** é buscada para o cartão de pré-visualização (User-Agent `googlebot`), **sem** seguir redirecionamento, e `linkPreview: false` desliga a busca | por isso `linkPreviewAllowed` liga o cartão só se toda URL do texto for pública |
| 3 | Com a pré-visualização ligada ela **não** busca a miniatura `og:image` da página | se isto mudar, `linkPreview: true` deixa de ser seguro: ver "Se algum fato mudou" |
| 4 | O extrator de links dela é mais estreito que o nosso: não trata `//host`, `host:porta/caminho` sem esquema nem `HTTP://` em maiúsculas como link, e INCLUI o `*` do negrito do WhatsApp no fim da URL | o nosso extrator é um superconjunto (case-insensitive, apara a pontuação); o host decidido é o mesmo |

Também provado: a Evolution aceita base64 **puro** (sem prefixo `data:`) em `sendMedia.media` e em `imageUrl` do carrossel, e responde
`400 "Text is required"` a texto vazio ou só espaços.

## Procedimento (instância de teste, sempre para o próprio número)

Use só a instância de teste que o dono conectou e mande **só para o número dono dela** (conversa consigo mesmo). Nunca para lead.

1. Suba um servidor HTTP descartável na VPS, numa porta livre, por poucos minutos. Ele registra cada GET (hora, caminho,
   User-Agent) e serve em `/page` um HTML com `<title>` e `<meta property="og:image" content="http://<host>:<porta>/thumb-og.png">`,
   em `/thumb-og.png` um PNG de 1 pixel e, em `/hop1`, um `302` para `/hop2.png`. Código mínimo: `http.server` do Python, `do_GET` que
   anexa uma linha a um arquivo de log. Encerre por um `Timer` de 240 s.
2. Pela API da Evolution (`POST /message/sendText/<instância>`, chave global lida do ambiente do container de funções, nunca
   impressa), envie ao número dono:
   - **A** `linkPreview: true`, texto com `http://<host>:<porta>/page`
   - **C** `linkPreview: false`, texto com a mesma URL (controle)
   - **D** `linkPreview: true`, texto com `//<host>:<porta>/rel`
   - **E** `linkPreview: true`, texto com `HTTP://<host>:<porta>/up`
   - **B** `linkPreview: true`, texto com `<host>:<porta>/bare` (sem esquema)
   - **F** `linkPreview: true`, texto com `*http://<host>:<porta>/neg*`
3. Espere ~18 s por caso e leia o log do canário.

## Resultado esperado (2026-11-08)

| Caso | GETs no canário |
|------|-----------------|
| A | 1, só `/page` (UA `googlebot`). **Nenhum** em `/thumb-og.png` |
| C | 0 |
| D | 0 |
| E | 0 |
| B | 0 |
| F | 1, em `/neg?...*` (o `*` final entra no caminho) |

Para o fato 1 (mídia segue redirecionamento) use `sendMedia` com `media` = `http://<host>:<porta>/hop1`: o log mostra `/hop1` e
depois `/hop2.png`. Nenhum código nosso manda a URL de um tenant à Evolution para ela baixar, com **uma** exceção deliberada: a URL do
nosso próprio Storage (`SUPABASE_PUBLIC_URL`, `/storage/v1/object/sign|public/`), que não redireciona. Por isso este caso só se
re-prova chamando a API da Evolution diretamente.

## Se algum fato mudou

- **Fato 3 virou falso** (a miniatura passou a ser buscada): `linkPreview: true` deixa de ser seguro com o guard atual, que só
  valida a URL do texto. As saídas reais são ligar a pré-visualização só para domínios de uma lista própria, ou aplicar o filtro de
  egress à rede da Evolution. Até decidir, desligue: troque `linkPreviewAllowed` para devolver sempre `false`
  (`_shared/link-preview-guard.ts`). Os testes de `media-guard-registry.test.ts` continuam exigindo que todo envio use a função.
- **Fato 4 virou falso** (ela passou a extrair mais formas de URL): estenda `INICIO_DE_URL` em `link-preview-guard.ts` e
  acrescente o caso em `link-preview-guard.test.ts`.
- **Fato 2 virou falso** (ela passou a seguir redirecionamento no texto): o guard do texto só vê a primeira URL. O mesmo
  desligamento acima vale até haver um carregador de página como o da mídia.

## O que este teste NÃO cobre

- **DNS rebinding:** o guard resolve o nome e o `fetch` resolve de novo. A barreira de rede que fecha isso é a ACL do container
  de funções (só `kong:8000` e `db:5432` dentro da stack), aplicada em 2026-11-09 e descrita em
  [filtro-egress-vps.md](filtro-egress-vps.md). Sobra só o próprio host (`172.19.0.1`, portas 3000 e 22), que passa pela `INPUT`.
- O que a Evolution faz com mídia **recebida** (webhooks de entrada): este runbook trata só do que ela busca por causa de um envio.
