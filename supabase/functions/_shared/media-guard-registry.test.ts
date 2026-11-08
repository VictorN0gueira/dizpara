// Trava ESTRUTURAL do guard de mídia: todo ponto que manda mídia ou carrossel à Evolution tem de passar a URL por
// `allowedMediaUrl` (media-url-guard.ts) e enviar o valor que SAIU do guard. A Evolution baixa a URL FORA do filtro de
// egress e sem validar host nem IP, então o guard do nosso lado é o único. Os motores são handlers monolíticos sem
// teste de unidade; este teste lê o código-fonte (sem os comentários) e quebra se alguém remover a chamada, trocar o
// valor enviado pelo cru, ou criar um ponto novo de envio fora da lista. O comportamento do carrossel (URL
// normalizada no payload, circuit breaker) é provado em whatsapp-deliver.test.ts.
//
// Rodar da RAIZ do repositório (o caminho de leitura é relativo a ela):
//   deno test --allow-read=supabase supabase/functions/_shared/media-guard-registry.test.ts

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'

const RAIZ = new URL('../', import.meta.url) // supabase/functions/

interface RegraMidia {
  /** Valores aceitos no campo `media:` do `/message/sendMedia` (tudo que sai direto do guard). */
  valoresDeMedia: string[]
  /** Como a variável enviada nasce do resultado do guard (quando não é o próprio `media.url`). */
  derivaDoGuard?: RegExp
}

/** Arquivos que enviam MÍDIA pela Evolution (`/message/sendMedia`). */
const ENVIAM_MIDIA: Record<string, RegraMidia> = {
  'send-whatsapp/index.ts': { valoresDeMedia: ['mediaUrl'], derivaDoGuard: /const mediaUrl: string \| null = media\.url/ },
  'trigger-processor/index.ts': { valoresDeMedia: ['mediaUrl'], derivaDoGuard: /const mediaUrl = media\.url/ },
  'flow-processor/index.ts': { valoresDeMedia: ['media.url'] },
}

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

Deno.test('todo arquivo que envia mídia pela Evolution chama allowedMediaUrl no código (comentário não conta)', () => {
  for (const rel of Object.keys(ENVIAM_MIDIA)) {
    const codigo = lerCodigo(rel)
    assert(codigo.includes('/message/sendMedia'), `${rel} deixou de enviar mídia? Atualize ENVIAM_MIDIA neste teste.`)
    assert(/await allowedMediaUrl\(/.test(codigo), `${rel} envia mídia pela Evolution sem chamar allowedMediaUrl no código.`)
  }
})

Deno.test('o campo `media:` do sendMedia recebe SÓ o valor que saiu do guard, nunca a URL crua', () => {
  for (const [rel, regra] of Object.entries(ENVIAM_MIDIA)) {
    const codigo = lerCodigo(rel)
    const valores = [...codigo.matchAll(/(?<![\w.])(?<!const )(?<!let )media:\s*([^,}\n]+)/g)].map((m) => m[1].trim())
    assert(valores.length > 0, `${rel}: não achei o campo media: do sendMedia; atualize este teste.`)
    for (const valor of valores) {
      assert(
        regra.valoresDeMedia.includes(valor),
        `${rel}: \`media: ${valor}\` não vem do guard. Envie ${regra.valoresDeMedia.join(' ou ')} (o resultado de allowedMediaUrl).`,
      )
    }
    if (regra.derivaDoGuard) {
      assert(regra.derivaDoGuard.test(codigo), `${rel}: a variável enviada em media: deixou de nascer de \`media.url\` (o resultado do guard).`)
    }
  }
})

Deno.test('o envio de carrossel confere cada imageUrl e manda à Evolution a versão NORMALIZADA', () => {
  const codigo = lerCodigo('_shared/whatsapp-deliver.ts')
  assert(/allowedMediaUrl\(/.test(codigo), 'whatsapp-deliver.ts deixou de conferir a imageUrl dos cartões.')
  assert(
    codigo.includes('buildInteractivePayload(guarded.msg'),
    'whatsapp-deliver.ts monta o payload com a mensagem original: o valor validado e o enviado podem divergir. Use guarded.msg.',
  )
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
  assert(
    /logCampaignEventOnce\(supabase,[\s\S]{0,400}?eventType: 'media_dropped'/.test(codigo),
    "send-whatsapp/index.ts descarta a mídia sem gravar o evento 'media_dropped' na linha do tempo da campanha.",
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

Deno.test('o montador de payload interativo só tem chaves de URL conhecidas e nenhum campo de mídia novo', () => {
  const codigo = lerCodigo('_shared/interactive-build.ts')
  for (const achado of codigo.matchAll(/\b([A-Za-z]*[Uu]rl)\s*:/g)) {
    assert(CHAVES_URL_NO_BUILD.has(achado[1]), `interactive-build.ts ganhou a chave de URL \`${achado[1]}\`: se a Evolution a baixa, ela precisa passar por allowedMediaUrl em whatsapp-deliver.ts.`)
  }
  for (const achado of codigo.matchAll(/\b((?:media|image|video|audio|document|thumb)[A-Za-z]*)\s*:/g)) {
    assert(achado[1] === 'imageUrl', `interactive-build.ts ganhou o campo \`${achado[1]}\`: se a Evolution o baixa, ele precisa passar por allowedMediaUrl em whatsapp-deliver.ts.`)
  }
})
