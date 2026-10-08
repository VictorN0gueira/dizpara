import { assert, assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { decodeCfEmail, extractSiteContacts, pickBestEmail, type ExtractedEmail } from './extract.ts'

// Extração de contato do HTML da home de um lead (e-mail, Instagram, Facebook, LinkedIn de empresa, WhatsApp). Regras que importam:
// só grava o que é plausivelmente DO negócio (domínio próprio ou webmail), nunca lixo de template/rastreador, e as URLs sociais saem
// CANÔNICAS (host fixo + handle saneado), então o frontend pode renderizá-las como link sem risco de injeção.

const HOST = 'www.lojaexemplo.com.br'
const ex = (html: string, host = HOST) => extractSiteContacts(html, host)
const addrs = (html: string, host = HOST) => ex(html, host).emails.map(e => e.address).sort()

// ── e-mail ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
Deno.test('mailto: normaliza caixa, tira ?subject e marca fromMailto + domínio próprio', () => {
  const r = ex('<a href="mailto:Contato@LojaExemplo.com.br?subject=Oi">Fale</a>')
  assertEquals(r.emails, [{ address: 'contato@lojaexemplo.com.br', kind: 'own', fromMailto: true }])
})

Deno.test('e-mail em texto simples: webmail é "webmail", fora do domínio do site é "other"', () => {
  const r = ex('<p>Fale: lojaexemplo@gmail.com</p><footer>Site por agencia@outraempresa.com</footer>')
  const by = Object.fromEntries(r.emails.map(e => [e.address, e]))
  assertEquals(by['lojaexemplo@gmail.com'].kind, 'webmail')
  assertEquals(by['lojaexemplo@gmail.com'].fromMailto, false)
  assertEquals(by['agencia@outraempresa.com'].kind, 'other')
})

Deno.test('descarta lixo: imagem @2x, rastreadores, exemplos e placeholders', () => {
  const html = '<img src="logo@2x.png"> <img src="a@3x.webp"> a1b2@sentry.io x@o123.ingest.sentry.io user@example.com seu@email.com seudominio@seudominio.com.br '
    + 'u@wixpress.com abc@sentry-next.wixpress.com contato@lojaexemplo.com.br'
  assertEquals(addrs(html), ['contato@lojaexemplo.com.br'])
})

Deno.test('descarta endereços impossíveis: TLD numérico, local-part enorme, hash hexadecimal', () => {
  const hash = 'a'.repeat(40)
  const html = `x@dominio.123 ${'b'.repeat(70)}@dominio.com.br ${hash}@dominio.com.br ok@lojaexemplo.com.br`
  assertEquals(addrs(html), ['ok@lojaexemplo.com.br'])
})

Deno.test('entidades HTML de arroba (&#64; &#x40; &commat;) são decodificadas', () => {
  const html = 'a&#64;lojaexemplo.com.br b&#x40;lojaexemplo.com.br c&commat;lojaexemplo.com.br'
  assertEquals(addrs(html), ['a@lojaexemplo.com.br', 'b@lojaexemplo.com.br', 'c@lojaexemplo.com.br'])
})

Deno.test('proteção de e-mail da Cloudflare (data-cfemail e /cdn-cgi/l/email-protection#) é decodificada', () => {
  // "a@b.co" com chave 0x42 -> 422302206c212d
  assertEquals(decodeCfEmail('422302206c212d'), 'a@b.co')
  const html = '<a href="/cdn-cgi/l/email-protection#422302206c212d"><span class="__cf_email__" data-cfemail="422302206c212d">[email&#160;protected]</span></a>'
  const r = ex(html, 'b.co')
  assertEquals(r.emails.map(e => e.address), ['a@b.co'])
})

Deno.test('decodeCfEmail devolve null para hex inválido ou curto demais', () => {
  assertEquals(decodeCfEmail('zz'), null)
  assertEquals(decodeCfEmail('42'), null)
  assertEquals(decodeCfEmail('4223022'), null) // tamanho ímpar
  assertEquals(decodeCfEmail(''), null)
})

Deno.test('e-mail dentro de JSON-LD (schema.org) é aproveitado, com ou sem "mailto:"', () => {
  const a = '<script type="application/ld+json">{"@type":"LocalBusiness","email":"mailto:info@lojaexemplo.com.br"}</script>'
  const b = '<script type="application/ld+json">{"@type":"LocalBusiness","email":"vendas@lojaexemplo.com.br"}</script>'
  assertEquals(addrs(a), ['info@lojaexemplo.com.br'])
  assertEquals(addrs(b), ['vendas@lojaexemplo.com.br'])
})

Deno.test('ignora <style> e comentários HTML (placeholders de template antigos)', () => {
  const html = '<style>.x{content:"fake@lojaexemplo.com.br"}</style><!-- velho@lojaexemplo.com.br --><p>real@lojaexemplo.com.br</p>'
  assertEquals(addrs(html), ['real@lojaexemplo.com.br'])
})

Deno.test('domínio próprio vale para subdomínio do site e para o domínio-raiz do e-mail', () => {
  assertEquals(ex('x@exemplo.com.br', 'loja.exemplo.com.br').emails[0].kind, 'own')
  assertEquals(ex('x@loja.exemplo.com.br', 'exemplo.com.br').emails[0].kind, 'own')
  assertEquals(ex('x@exemplo.com.br', 'outro.com.br').emails[0].kind, 'other')
})

Deno.test('sufixo público não conta como domínio próprio (com.br / org.br)', () => {
  assertEquals(ex('x@com.br', 'loja.com.br').emails.length, 0)
})

Deno.test('mesmo endereço em mailto e em texto vira UM, com fromMailto verdadeiro', () => {
  const r = ex('<a href="mailto:a@lojaexemplo.com.br">a@lojaexemplo.com.br</a> a@lojaexemplo.com.br')
  assertEquals(r.emails.length, 1)
  assertEquals(r.emails[0].fromMailto, true)
})

// ── redes sociais ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
Deno.test('Instagram: URL canônica, ignora posts/explore/login e usa o primeiro perfil válido', () => {
  const html = '<a href="https://www.instagram.com/p/ABC123/">post</a> <a href="https://instagram.com/explore/">e</a> '
    + '<a href="https://www.instagram.com/accounts/login/">l</a> <a href="https://www.instagram.com/lojaexemplo/?hl=pt">perfil</a> '
    + '<a href="https://instagram.com/outroperfil">outro</a>'
  assertEquals(ex(html).instagram, 'https://www.instagram.com/lojaexemplo/')
})

Deno.test('Facebook: URL canônica; ignora sharer, tr, plugins, dialog, profile.php e handle só de dígitos', () => {
  const html = '<a href="https://www.facebook.com/sharer/sharer.php?u=x">s</a> <img src="https://www.facebook.com/tr?id=123&ev=PageView"> '
    + '<a href="https://www.facebook.com/plugins/like.php">p</a> <a href="https://www.facebook.com/dialog/share">d</a> '
    + '<a href="https://www.facebook.com/profile.php?id=100">pf</a> <a href="https://www.facebook.com/2008">n</a> '
    + '<a href="https://m.facebook.com/lojaexemplo">ok</a>'
  assertEquals(ex(html).facebook, 'https://www.facebook.com/lojaexemplo')
})

Deno.test('LinkedIn: só página de EMPRESA (/company/); perfil pessoal (/in/) nunca é guardado', () => {
  assertEquals(ex('<a href="https://br.linkedin.com/company/loja-exemplo/">l</a>').linkedin, 'https://www.linkedin.com/company/loja-exemplo/')
  assertEquals(ex('<a href="https://www.linkedin.com/in/maria-silva">p</a>').linkedin, null)
})

Deno.test('WhatsApp: wa.me e api.whatsapp.com/send viram https://wa.me/<dígitos>; link de mensagem e número curto são ignorados', () => {
  assertEquals(ex('<a href="https://wa.me/5581999998888">z</a>').whatsapp, 'https://wa.me/5581999998888')
  assertEquals(ex('<a href="https://api.whatsapp.com/send?phone=5581999998888&text=Oi">z</a>').whatsapp, 'https://wa.me/5581999998888')
  assertEquals(ex('<a href="https://api.whatsapp.com/send/?phone=%2B5581999998888">z</a>').whatsapp, 'https://wa.me/5581999998888')
  assertEquals(ex('<a href="https://wa.me/+5581999998888">z</a>').whatsapp, 'https://wa.me/5581999998888')
  assertEquals(ex('<a href="https://wa.me/message/ABCDEF">z</a>').whatsapp, null)
  assertEquals(ex('<a href="https://wa.me/12345">z</a>').whatsapp, null)
})

Deno.test('handles com caracteres perigosos não passam (nada de aspas/javascript:/espaço na URL gerada)', () => {
  const html = '<a href=\'https://www.instagram.com/"onmouseover=alert(1)\'>x</a> <a href="https://www.facebook.com/a b">y</a>'
  const r = ex(html)
  for (const u of [r.instagram, r.facebook]) assert(u === null || /^https:\/\/www\.(instagram|facebook)\.com\/[A-Za-z0-9_.\-]+\/?$/.test(u), String(u))
})

Deno.test('HTML vazio ou sem contato: tudo vazio/nulo', () => {
  assertEquals(ex(''), { emails: [], instagram: null, facebook: null, linkedin: null, whatsapp: null })
  assertEquals(ex('<html><body>Olá</body></html>').emails, [])
})

// ── HTML hostil: nada pode ser quadrático (o worker não pode travar por causa de um site malicioso) ──────────────────────────────
Deno.test('entradas patológicas de 500 KB terminam rápido (sem retrocesso catastrófico)', () => {
  const N = 500_000
  const cases: Record<string, string> = {
    corrida_sem_arroba: 'a'.repeat(N),
    base64_sem_barras: 'data:image/png;base64,' + 'A+'.repeat(N / 2),
    pontos_alternados: 'a.'.repeat(N / 2),
    style_sem_fechar: '<style'.repeat(N / 6),
    comentario_sem_fechar: '<!--'.repeat(N / 4),
    arrobas_em_sequencia: 'a@'.repeat(N / 2),
    dominio_longo: 'x@' + 'a.'.repeat(N / 2),
    entidades_quebradas: '&#'.repeat(N / 2),
    mailto_sem_fim: 'href="mailto:' + 'a'.repeat(N),
    ig_repetido: 'https://instagram.com/'.repeat(N / 22),
  }
  for (const [nome, html] of Object.entries(cases)) {
    const t0 = performance.now()
    extractSiteContacts(html, HOST)
    const ms = performance.now() - t0
    assert(ms < 2000, `${nome} levou ${Math.round(ms)} ms`)
  }
})

// ── escolha do melhor e-mail ──────────────────────────────────────────────────────────────────────────────────────────────────
const E = (address: string, kind: ExtractedEmail['kind'], fromMailto = false): ExtractedEmail => ({ address, kind, fromMailto })

Deno.test('pickBestEmail: "other" nunca é escolhido (agência, plataforma) — sem candidato, null', () => {
  assertEquals(pickBestEmail([E('agencia@outra.com', 'other', true)]), null)
  assertEquals(pickBestEmail([]), null)
})

Deno.test('pickBestEmail: domínio próprio vence webmail; mailto vence texto no mesmo tipo', () => {
  assertEquals(pickBestEmail([E('x@gmail.com', 'webmail', true), E('y@loja.com.br', 'own', false)]), 'y@loja.com.br')
  assertEquals(pickBestEmail([E('a@loja.com.br', 'own', false), E('b@loja.com.br', 'own', true)]), 'b@loja.com.br')
})

Deno.test('pickBestEmail: caixa de função (contato, vendas) vence nome pessoal; ordem do documento desempata', () => {
  assertEquals(pickBestEmail([E('joao.silva@loja.com.br', 'own', true), E('contato@loja.com.br', 'own', true)]), 'contato@loja.com.br')
  assertEquals(pickBestEmail([E('vendas@loja.com.br', 'own', true), E('contato@loja.com.br', 'own', true)]), 'contato@loja.com.br')
  assertEquals(pickBestEmail([E('a1@loja.com.br', 'own', true), E('b2@loja.com.br', 'own', true)]), 'a1@loja.com.br')
})

Deno.test('pickBestEmail: caixas automáticas e de privacidade/DPO/jurídico/RH/ouvidoria NUNCA são escolhidas, nem "por falta de coisa melhor"', () => {
  assertEquals(pickBestEmail([E('noreply@loja.com.br', 'own', true), E('no-reply@loja.com.br', 'own', true), E('postmaster@loja.com.br', 'own')]), null)
  assertEquals(pickBestEmail([E('privacidade@loja.com.br', 'own', true), E('lgpd@loja.com.br', 'own', true), E('maria@loja.com.br', 'own', false)]), 'maria@loja.com.br')
  // prospecção comercial para a caixa do encarregado/RH/jurídico é o pior alvo possível (LGPD e reputação): sem outro candidato, null
  for (const local of ['lgpd', 'dpo', 'privacidade', 'privacy', 'encarregado', 'juridico', 'legal', 'rh', 'vagas', 'recrutamento', 'trabalheconosco', 'ouvidoria', 'compliance', 'dpo.empresa', 'rh-sp']) {
    assertEquals(pickBestEmail([E(`${local}@loja.com.br`, 'own', true)]), null, local)
  }
})

Deno.test('pickBestEmail: webmail só vale quando veio de mailto: (e-mail de depoimento/desenvolvedor em texto corrido não é do negócio)', () => {
  assertEquals(pickBestEmail([E('depoimento.cliente@gmail.com', 'webmail', false)]), null)
  assertEquals(pickBestEmail([E('lojaexemplo@gmail.com', 'webmail', true)]), 'lojaexemplo@gmail.com')
  assertEquals(pickBestEmail([E('depoimento@gmail.com', 'webmail', false), E('lojaexemplo@hotmail.com', 'webmail', true)]), 'lojaexemplo@hotmail.com')
  // domínio próprio em texto corrido continua valendo
  assertEquals(pickBestEmail([E('contato@loja.com.br', 'own', false)]), 'contato@loja.com.br')
})

// ── validade do endereço (achados da revisão de segurança) ───────────────────────────────────────────────────────────────────────
/** codifica como o Cloudflare (XOR com a chave): só para fabricar o HTML do teste. */
function cf(text: string, key = 0x42): string {
  return key.toString(16).padStart(2, '0') + [...text].map((c) => (c.charCodeAt(0) ^ key).toString(16).padStart(2, '0')).join('')
}

Deno.test('e-mail decodificado do Cloudflare passa pela MESMA validação: espaço, quebra de linha e lixo não viram endereço', () => {
  assertEquals(addrs(`<span data-cfemail="${cf('contato@lojaexemplo.com.br')}"></span>`), ['contato@lojaexemplo.com.br'])
  assertEquals(addrs(`<span data-cfemail="${cf('x y@lojaexemplo.com.br')}"></span>`), [])
  assertEquals(addrs(`<span data-cfemail="${cf('a\r\nBcc: v@evil.example@lojaexemplo.com.br')}"></span>`), [])
  assertEquals(addrs(`<a href="/cdn-cgi/l/email-protection#${cf('<b>@lojaexemplo.com.br')}">x</a>`), [])
})

Deno.test('local-part sem "%" e começando por letra/dígito: href malformado (%20joao@...) e "-joao@..." não viram endereço', () => {
  assertEquals(addrs('<p>veja %20joao@lojaexemplo.com.br aqui</p>'), [])
  assertEquals(addrs('<p>-joao@lojaexemplo.com.br e +joao@lojaexemplo.com.br e _joao@lojaexemplo.com.br</p>'), [])
  assertEquals(addrs('<p>joao_silva+vendas@lojaexemplo.com.br</p>'), ['joao_silva+vendas@lojaexemplo.com.br'])
})

// ── escolha do handle social ──────────────────────────────────────────────────────────────────────────────────────────────────────
Deno.test('handle sem letra/dígito ("...", "___") é ignorado e o próximo perfil válido é usado', () => {
  assertEquals(ex('<a href="https://www.instagram.com/.../">x</a> <a href="https://www.instagram.com/___">y</a> <a href="https://www.instagram.com/lojaexemplo">z</a>').instagram,
    'https://www.instagram.com/lojaexemplo/')
  assertEquals(ex('<a href="https://www.facebook.com/...">x</a> <a href="https://www.facebook.com/lojaexemplo">z</a>').facebook,
    'https://www.facebook.com/lojaexemplo')
  assertEquals(ex('<a href="https://www.instagram.com/.../">x</a>').instagram, null)
})

Deno.test('o perfil mais citado vence o crédito de agência que aparece primeiro; empate fica com o primeiro', () => {
  const html = '<a href="https://instagram.com/agenciaweb">feito por</a> '
    + '<a href="https://instagram.com/lojaexemplo">ig</a> <a href="https://www.instagram.com/lojaexemplo/">ig2</a>'
  assertEquals(ex(html).instagram, 'https://www.instagram.com/lojaexemplo/')
  assertEquals(ex('<a href="https://instagram.com/primeiro">a</a> <a href="https://instagram.com/segundo">b</a>').instagram, 'https://www.instagram.com/primeiro/')
  const fb = '<a href="https://facebook.com/agenciaweb1">x</a> <a href="https://facebook.com/lojaexemplo">y</a> <a href="https://m.facebook.com/lojaexemplo">z</a>'
  assertEquals(ex(fb).facebook, 'https://www.facebook.com/lojaexemplo')
})
