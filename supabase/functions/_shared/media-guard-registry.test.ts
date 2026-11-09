// Trava ESTRUTURAL do guard de mídia: todo ponto que manda mídia ou carrossel à Evolution tem de baixar o arquivo pelo
// carregador (`loadMediaForEvolution`, media-fetch.ts: cada salto passa por `allowedMediaUrl`) e enviar o valor que SAIU
// dele, nunca a URL do tenant. A Evolution busca a URL FORA do filtro de egress, segue redirecionamento e não valida
// host nem IP, então a barreira do nosso lado é a única. Os motores são handlers monolíticos sem
// teste de unidade; este teste lê o código-fonte (sem os comentários) e quebra se alguém remover a chamada, trocar o
// valor enviado pelo cru, ou criar um ponto novo de envio fora da lista. O comportamento do carrossel (URL
// normalizada no payload, circuit breaker) é provado em whatsapp-deliver.test.ts.
//
// Rodar da RAIZ do repositório (o caminho de leitura é relativo a ela):
//   deno test --allow-read=supabase supabase/functions/_shared/media-guard-registry.test.ts

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'

const RAIZ = new URL('../', import.meta.url) // supabase/functions/

interface RegraMidia {
  /** Valores aceitos no campo `media:` do `/message/sendMedia`: SÓ o `payload` que o carregador de mídia devolve. */
  valoresDeMedia: string[]
  /** Como cada variável enviada nasce do carregador (todas as expressões têm de aparecer no código). */
  derivacoes: RegExp[]
}

/** Arquivos que enviam MÍDIA pela Evolution (`/message/sendMedia`). */
const ENVIAM_MIDIA: Record<string, RegraMidia> = {
  'send-whatsapp/index.ts': {
    valoresDeMedia: ['evoMediaMulti.payload', 'evoMediaLegacy.payload'],
    derivacoes: [/const evoMediaMulti = .*await getEvoMedia\(\)/, /const evoMediaLegacy = .*await getEvoMedia\(\)/, /await loadMediaForEvolution\(/],
  },
  'trigger-processor/index.ts': {
    valoresDeMedia: ['media.payload'],
    derivacoes: [/const media: LoadedMedia = mediaType \? await loadMediaForEvolution\(/],
  },
  'flow-processor/index.ts': {
    valoresDeMedia: ['media.payload'],
    derivacoes: [/const media: LoadedMedia = mediaType \? await loadMediaForEvolution\(/],
  },
}

/** Arquivos que enviam TEXTO pela Evolution (`/message/sendText`): ela busca as URLs do texto, então só `linkPreviewAllowed` liga o cartão. */
const ENVIAM_TEXTO = ['send-whatsapp/index.ts', 'trigger-processor/index.ts', 'flow-processor/index.ts', '_shared/whatsapp-deliver.ts']

/** Arquivos que podem CITAR os endpoints sem enviar nada (o do carrossel monta o path; o guard fica em whatsapp-deliver). */
const SO_CITAM = ['_shared/evolution.ts', '_shared/interactive-build.ts']

/** Endpoints `/message/send*` já revisados: só `sendMedia` e `sendCarousel` levam uma URL que a Evolution baixa. */
const ENDPOINTS_CONHECIDOS = new Set([
  'sendText', 'sendMedia', 'sendCarousel', 'sendButtons', 'sendList', 'sendPoll', 'sendContact', 'sendLocation',
])

/** Chaves de URL permitidas no montador de payload: `imageUrl` é guardada; `url` é o link de botão (a Evolution não baixa). */
const CHAVES_URL_NO_BUILD = new Set(['imageUrl', 'url'])

function ler(rel: string): string {
  return Deno.readTextFileSync(new URL(rel, RAIZ))
}

/**
 * Tira comentários de bloco e de linha, para que um comentário que cite `allowedMediaUrl(` ou um endpoint não conte
 * como código. O `//` só vale no início da linha ou depois de espaço, para não cortar URLs dentro de strings.
 */
function semComentarios(src: string): string {
  const codigo = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/gm, '$1')
  // Sanidade: um `/*` solto dentro de uma string não pode ter engolido o código. Compara com as linhas que NÃO são
  // comentário inteiro (os arquivos daqui são densos em comentário, então a proporção sobre o total não serve).
  const linhasDeCodigo = src.split('\n').filter((linha) => {
    const t = linha.trim()
    return t !== '' && !t.startsWith('//') && !t.startsWith('/*') && !t.startsWith('*')
  })
  const tamanhoDoCodigo = linhasDeCodigo.join('\n').length
  assert(codigo.length >= tamanhoDoCodigo * 0.6, 'a remoção de comentários descartou código de verdade: revise semComentarios()')
  return codigo
}

function lerCodigo(rel: string): string {
  return semComentarios(ler(rel))
}

function arquivosTs(dir: URL): URL[] {
  const achados: URL[] = []
  for (const entrada of Deno.readDirSync(dir)) {
    if (entrada.name === 'node_modules' || entrada.name.startsWith('.')) continue
    if (entrada.isDirectory) {
      achados.push(...arquivosTs(new URL(`${entrada.name}/`, dir)))
    } else if (entrada.name.endsWith('.ts') && !entrada.name.endsWith('.test.ts')) {
      achados.push(new URL(entrada.name, dir))
    }
  }
  return achados
}

Deno.test('todo arquivo que envia mídia pela Evolution usa o carregador: ela segue redirecionamento, então nunca recebe a URL do tenant', () => {
  for (const rel of Object.keys(ENVIAM_MIDIA)) {
    const codigo = lerCodigo(rel)
    assert(codigo.includes('/message/sendMedia'), `${rel} deixou de enviar mídia? Atualize ENVIAM_MIDIA neste teste.`)
    assert(/await loadMediaForEvolution\(/.test(codigo), `${rel} envia mídia pela Evolution sem passar pelo carregador (loadMediaForEvolution).`)
  }
})

Deno.test('o campo `media:` do sendMedia recebe SÓ o payload do carregador, nunca a URL crua', () => {
  for (const [rel, regra] of Object.entries(ENVIAM_MIDIA)) {
    const codigo = lerCodigo(rel)
    const valores = [...codigo.matchAll(/(?<![\w.])(?<!const )(?<!let )media:\s*([^,}\n]+)/g)].map((m) => m[1].trim())
    assert(valores.length > 0, `${rel}: não achei o campo media: do sendMedia; atualize este teste.`)
    for (const valor of valores) {
      assert(
        regra.valoresDeMedia.includes(valor),
        `${rel}: \`media: ${valor}\` não vem do carregador. Envie ${regra.valoresDeMedia.join(' ou ')} (o payload de loadMediaForEvolution).`,
      )
    }
    for (const derivacao of regra.derivacoes) {
      assert(derivacao.test(codigo), `${rel}: a variável enviada em media: deixou de nascer do carregador (${derivacao}).`)
    }
  }
})

Deno.test('o envio de carrossel baixa cada imagem e manda à Evolution o CONTEÚDO, nunca a URL do cartão', () => {
  const codigo = lerCodigo('_shared/whatsapp-deliver.ts')
  assert(/loadMediaForEvolution\(/.test(codigo), 'whatsapp-deliver.ts deixou de baixar as imagens dos cartões pelo carregador.')
  assert(
    codigo.includes('buildInteractivePayload(guarded.msg'),
    'whatsapp-deliver.ts monta o payload com a mensagem original: a Evolution receberia a URL do cartão. Use guarded.msg.',
  )
  assert(
    /imageUrl: carregadas\.get\(card\.imageUrl \?\? ''\)\?\.payload \?\? ''/.test(codigo),
    'whatsapp-deliver.ts não troca a imageUrl do cartão pelo payload do carregador (nem cai em string vazia quando não há imagem).',
  )
  assert(/kind: 'image'/.test(codigo), "whatsapp-deliver.ts baixa a imagem do cartão sem `kind: 'image'`: um JSON/HTML passaria como imagem.")
})

Deno.test('o carrossel baixa as imagens EM SEQUÊNCIA, com orçamento de bytes e de tempo (em paralelo, dez cartões de 4 MB estouraram o worker)', () => {
  const codigo = lerCodigo('_shared/whatsapp-deliver.ts')
  const inicio = codigo.indexOf('async function guardCarouselImages')
  assert(inicio >= 0, 'whatsapp-deliver.ts não tem mais guardCarouselImages: atualize este teste.')
  // O corpo da função vai até o próximo `async function`/`export` de topo.
  const resto = codigo.slice(inicio + 10)
  const fim = resto.search(/\n(?:export |async function |function |interface )/)
  const corpo = fim < 0 ? resto : resto.slice(0, fim)
  assert(!/Promise\.all|Promise\.allSettled/.test(corpo), 'guardCarouselImages voltou a baixar as imagens em paralelo (memória do worker: 150 MB).')
  assert(/for \(const card of cards\)/.test(corpo), 'guardCarouselImages deixou de percorrer os cartões em sequência.')
  assert(/CAROUSEL_TOTAL_MAX_CHARS/.test(corpo) && /CAROUSEL_BUDGET_MS/.test(corpo), 'guardCarouselImages perdeu o orçamento somado de bytes ou de tempo.')
  assert(/somaBase64 \+= imagem\.trusted \? 0 : imagem\.payload\.length/.test(corpo), 'a soma de bytes do carrossel deve ignorar a URL do nosso Storage (não está em memória) e contar o resto.')
  assert(/cards\.length > maxCards/.test(corpo), 'guardCarouselImages deixou de recusar carrossel com cartões demais ANTES de baixar (jsonb não é revalidado no envio).')
})

Deno.test('todo ponto que envia mídia deriva o nome pelo safeMediaFileName, pede o `kind` ao carregador e repassa o mimetype', () => {
  for (const rel of Object.keys(ENVIAM_MIDIA)) {
    const codigo = lerCodigo(rel)
    // O send-whatsapp tem DOIS pontos de sendMedia (multi-instância e legado): conferir só a presença no arquivo deixaria
    // um ponto perder a proteção enquanto o outro a mantém (mutação M24 sobreviveu a essa forma). Cada ponto tem a sua.
    const pontos = (codigo.match(/\/message\/sendMedia/g) ?? []).length
    assert(pontos >= 1, `${rel} deixou de enviar mídia? Atualize ENVIAM_MIDIA neste teste.`)
    const contar = (re: RegExp) => (codigo.match(re) ?? []).length
    assert(contar(/safeMediaFileName\(/g) >= pontos, `${rel}: ${pontos} ponto(s) de sendMedia, mas só ${contar(/safeMediaFileName\(/g)} com safeMediaFileName: o nome do arquivo vem do tenant e não pode levar barra, ".." nem controle.`)
    assert(
      !/decodeURIComponent\(\s*(?:mediaUrl|media\.url|payload\.media_url)/.test(codigo),
      `${rel} deriva o nome do arquivo direto da URL (decodeURIComponent lança em %-escape malformado e deixa passar separador).`,
    )
    assert(/loadMediaForEvolution\([^)]*\{\s*kind:/.test(codigo), `${rel} chama o carregador sem \`kind\`: JSON/HTML e tipo incoerente passariam como mídia.`)
    assert(contar(/\.mimetype \|\| 'application\/octet-stream'/g) >= pontos, `${rel}: algum ponto de sendMedia perdeu o fallback do mimetype do Content-Type (extensão desconhecida cairia em octet-stream).`)
    assert(
      contar(/if \(\w+\.mimetype\) p\.mimetype = \w+\.mimetype/g) >= pontos,
      `${rel}: algum ponto de sendMedia não repassa o mimetype do carregador: a Evolution assumiria o tipo padrão do mediatype para base64.`,
    )
  }
})

Deno.test('nenhum arquivo novo passa a enviar mídia/carrossel à Evolution sem entrar na lista deste teste', () => {
  const conhecidos = new Set([...Object.keys(ENVIAM_MIDIA), ...SO_CITAM])
  for (const arquivo of arquivosTs(RAIZ)) {
    const rel = arquivo.href.slice(RAIZ.href.length)
    if (conhecidos.has(rel)) continue
    const codigo = semComentarios(Deno.readTextFileSync(arquivo))
    assert(
      !codigo.includes('/message/sendMedia') && !codigo.includes('/message/sendCarousel'),
      `${rel} fala com /message/sendMedia ou /message/sendCarousel: passe a URL por allowedMediaUrl e inclua o arquivo em ENVIAM_MIDIA.`,
    )
  }
})

Deno.test('nenhum endpoint /message/send* novo aparece sem rever se a Evolution baixa alguma URL dele', () => {
  const desconhecidos: string[] = []
  for (const arquivo of arquivosTs(RAIZ)) {
    const rel = arquivo.href.slice(RAIZ.href.length)
    const codigo = semComentarios(Deno.readTextFileSync(arquivo))
    for (const achado of codigo.matchAll(/\/message\/(send[A-Za-z]+)/g)) {
      if (!ENDPOINTS_CONHECIDOS.has(achado[1])) desconhecidos.push(`${rel}: /message/${achado[1]}`)
    }
  }
  assertEquals(
    desconhecidos,
    [],
    'endpoint novo da Evolution: confira se ele aceita áudio, figurinha, vídeo ou foto por URL e, se aceitar, passe-a por allowedMediaUrl e inclua-o aqui.',
  )
})

Deno.test('o send-whatsapp deixa rastro PERSISTIDO quando descarta a mídia (campanha em "enviado" sem esse aviso esconde a perda)', () => {
  const codigo = lerCodigo('send-whatsapp/index.ts')
  // Dois pontos descartam mídia (a 1ª checagem do guard e o carregador): o regex sem `g` só enxergava o primeiro.
  const gravacoes = (codigo.match(/logCampaignEventOnce\(supabase,[\s\S]{0,400}?eventType: 'media_dropped'/g) ?? []).length
  assert(
    gravacoes >= 2,
    `send-whatsapp/index.ts descarta a mídia em 2 pontos mas só ${gravacoes} gravam o evento 'media_dropped' na linha do tempo da campanha.`,
  )
})

Deno.test('o circuit breaker de interativas do send-whatsapp ignora a degradação causada pelo guard de mídia', () => {
  // Três envios seguidos com a imagem de um cartão recusada desligariam as interativas de TODAS as campanhas do chip:
  // a degradação do guard é problema do conteúdo, não da instância (migração do contador: interactive_consec_degradations).
  const codigo = lerCodigo('send-whatsapp/index.ts')
  // O contador tem de ATRIBUIR a partir do `mediaGuardBlocked`: a presença dele em outro ponto (como o guard da cota)
  // não basta para provar que o circuit breaker o ignora.
  const contadores: [string, string][] = [
    ['instConsecDegradations', 'deliverResultMulti'],
    ['legacyConsecDegradations', 'deliverResultLegacy'],
  ]
  for (const [contador, resultado] of contadores) {
    assert(
      codigo.includes(`${contador} = ${resultado}.mediaGuardBlocked`),
      `send-whatsapp/index.ts conta a degradação de ${resultado} no circuit breaker sem excluir a causada pelo guard (mediaGuardBlocked).`,
    )
  }
})

Deno.test('o "testar nó" do Fluxos PLUS avisa a queda de mídia: consulta o guard na simulação e põe o aviso no output', () => {
  const codigo = lerCodigo('flow-processor/index.ts')
  assert(
    /throw sendErr\s*\}\s*\} else if \(mediaType && mediaUrl\) \{\s*dryRunMediaNote = dryRunMediaOutput\(await allowedMediaUrl\(mediaUrl\)\)\s*\}/.test(codigo),
    'flow-processor/index.ts deixou de conferir a mídia na simulação do "testar nó", ou o ramo saiu do `else` do envio real (a execução real passaria a gastar DNS e a gravar o aviso no nodes_log).',
  )
  assert(
    codigo.includes('...dryRunMediaNote }'),
    'flow-processor/index.ts não põe o aviso de mídia no output do nó (o usuário não veria o aviso no "testar nó").',
  )
})

Deno.test('o guard de mídia liga a memória do processo só com o resolvedor padrão, e a chave é o hostname', () => {
  const codigo = lerCodigo('_shared/media-url-guard.ts')
  assert(
    codigo.includes('resolve === undefined ? processUnresolvedMemo : null'),
    'media-url-guard.ts deixou de ligar a memória do "DNS sem resposta" no caminho de produção.',
  )
  assert(
    codigo.includes('const host = parsed.hostname'),
    'a memória do "DNS sem resposta" deve ser chaveada pelo hostname: a URL inteira retém o ?token= e não tem limite de tamanho.',
  )
})

Deno.test('o send-whatsapp não gasta a cota diária de interativas do chip com a degradação causada pelo guard', () => {
  const codigo = lerCodigo('send-whatsapp/index.ts')
  for (const resultado of ['deliverResultMulti', 'deliverResultLegacy']) {
    const consomeSoSemGuard = new RegExp(`if \\(!${resultado}\\.mediaGuardBlocked\\) \\{\\s*supabase\\.rpc\\('consume_interactive_quota'`)
    assert(
      consomeSoSemGuard.test(codigo),
      `send-whatsapp/index.ts consome a cota diária de interativas mesmo quando a degradação de ${resultado} veio do guard de mídia.`,
    )
  }
})

Deno.test('todo texto enviado pela Evolution passa por linkPreviewAllowed (ela busca as URLs do texto por conta própria)', () => {
  for (const rel of ENVIAM_TEXTO) {
    const codigo = lerCodigo(rel)
    assert(codigo.includes('/message/sendText'), `${rel} deixou de enviar texto? Atualize ENVIAM_TEXTO neste teste.`)
    assert(/await linkPreviewAllowed\(/.test(codigo), `${rel} envia texto pela Evolution sem conferir as URLs do texto (linkPreviewAllowed).`)
    // A presença do guard no arquivo não basta: CADA envio de texto tem de passar a chave `linkPreview` no corpo, senão
    // o padrão da Evolution (ligado) volta a valer para aquele envio e ela busca a URL do texto.
    const envios = (codigo.match(/\/message\/sendText/g) ?? []).length
    const chaves = (codigo.match(/\blinkPreview\b\s*(?::|,|\})/g) ?? []).length
    assert(chaves >= envios, `${rel}: ${envios} envio(s) de texto, mas só ${chaves} com a chave linkPreview no corpo.`)

    // Contar a chave não basta: `linkPreview: !!x` ou `linkPreview: texto.length > 0` passariam. Cada valor enviado tem de
    // NASCER de `linkPreviewAllowed` (direto, ou por uma variável declarada com `await linkPreviewAllowed(`).
    const declaradas = new Set([...codigo.matchAll(/const (\w+) = await linkPreviewAllowed\(/g)].map((m) => m[1]))
    const usos = [...codigo.matchAll(/\blinkPreview\b(?:\s*:\s*([^,}\n]+)|(?=\s*[,}]))/g)].map((m) => (m[1] ?? 'linkPreview').trim())
    assert(usos.length >= envios, `${rel}: não achei o valor de linkPreview de cada envio de texto.`)
    for (const valor of usos) {
      const vemDoGuard = valor.startsWith('await linkPreviewAllowed(') || declaradas.has(valor)
      assert(vemDoGuard, `${rel}: \`linkPreview: ${valor}\` não vem de linkPreviewAllowed (a Evolution buscaria a URL do texto sem a conferência).`)
    }
  }
})

Deno.test('ninguém liga a pré-visualização à força nem cria ponto novo de envio de texto sem o guard', () => {
  const conhecidos = new Set(ENVIAM_TEXTO)
  for (const arquivo of arquivosTs(RAIZ)) {
    const rel = arquivo.href.slice(RAIZ.href.length)
    const codigo = semComentarios(Deno.readTextFileSync(arquivo))
    assert(!/linkPreview:\s*true/.test(codigo), `${rel} liga linkPreview: true à força: use linkPreviewAllowed.`)
    if (!conhecidos.has(rel)) {
      assert(!codigo.includes('/message/sendText'), `${rel} fala com /message/sendText: passe o texto por linkPreviewAllowed e inclua o arquivo em ENVIAM_TEXTO.`)
    }
  }
})

Deno.test('nenhum arquivo-fonte das funções contém caractere de controle bidirecional LITERAL (Trojan Source): só como escape \\uXXXX', () => {
  // U+200E/200F, U+202A-202E e U+2066-2069 mudam a ORDEM em que o código aparece no editor sem mudar o que executa. Nunca
  // são legítimos no fonte; quando preciso (como o `safeMediaFileName`, que os remove de nomes de arquivo), vão como escape.
  // (Uma ferramenta de edição já converteu esses escapes em caracteres literais invisíveis uma vez: foi esta trava que nasceu daí.)
  const bidi = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/
  const achados: string[] = []
  for (const arquivo of arquivosTs(RAIZ)) {
    if (bidi.test(Deno.readTextFileSync(arquivo))) achados.push(arquivo.href.slice(RAIZ.href.length))
  }
  assertEquals(achados, [], 'caractere bidirecional literal no código-fonte: troque por escape \\uXXXX')
})

Deno.test('o montador de payload interativo só tem chaves de URL conhecidas e nenhum campo de mídia novo', () => {
  const codigo = lerCodigo('_shared/interactive-build.ts')
  for (const achado of codigo.matchAll(/\b([A-Za-z]*[Uu]rl)\s*:/g)) {
    assert(CHAVES_URL_NO_BUILD.has(achado[1]), `interactive-build.ts ganhou a chave de URL \`${achado[1]}\`: se a Evolution a baixa, ela precisa passar por allowedMediaUrl em whatsapp-deliver.ts.`)
  }
  for (const achado of codigo.matchAll(/\b((?:media|image|video|audio|document|thumb)[A-Za-z]*)\s*:/g)) {
    assert(achado[1] === 'imageUrl', `interactive-build.ts ganhou o campo \`${achado[1]}\`: se a Evolution o baixa, ele precisa passar por allowedMediaUrl em whatsapp-deliver.ts.`)
  }
})
