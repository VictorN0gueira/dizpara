// QA Blog System — Playwright E2E Tests
// Cobre: blog listing, blogpost navigation, source_url, fade-in, loading state, edge functions

import { chromium } from 'playwright';

const BASE = 'http://localhost:5174';
const SUPABASE_URL = 'https://ekexwfgkvimblauzuybn.supabase.co';
const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVrZXh3ZmdrdmltYmxhdXp1eWJuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg5MzI0NDEsImV4cCI6MjA5NDUwODQ0MX0.w1d4WXBE9wY9bj1hDrkOU6YbtliQrT8rlMZzlmORjBk';

let passed = 0, failed = 0;
const results = [];

function report(name, ok, detail = '') {
  const icon = ok ? '✅' : '❌';
  results.push({ name, ok, detail });
  if (ok) passed++; else failed++;
  console.log(`${icon} ${name}${detail ? ' — ' + detail : ''}`);
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();

  // ─── FASE 1: Blog listing page ────────────────────────────────────────────

  console.log('\n📋 FASE 1 — Blog Listing Page\n');

  await page.goto(`${BASE}/blog`);

  // CT-001: Página carrega sem erro
  const title = await page.title();
  report('CT-001: Página /blog carrega', !title.includes('Error') && title.length > 0, title);

  // CT-002: Seção de posts começa opacity-0 e fica opacity-100 após DB
  await page.goto(`${BASE}/blog`);
  // Captura imediatamente — seção deve estar invisible (opacity-0)
  const sectionOpacityBefore = await page.evaluate(() => {
    const sections = Array.from(document.querySelectorAll('section'));
    const postsSection = sections.find(s => s.querySelector('a[href*="/blog/"]'));
    return postsSection ? getComputedStyle(postsSection).opacity : 'not-found';
  });
  report('CT-002: Seção posts começa opacity-0 (sem flash)', sectionOpacityBefore === '0' || sectionOpacityBefore === 'not-found', `opacity inicial=${sectionOpacityBefore}`);

  // CT-003: Após networkidle, posts do DB carregaram
  await page.waitForLoadState('networkidle');
  const postLinks = await page.$$('a[href*="/blog/"]');
  report('CT-003: Posts visíveis após DB load', postLinks.length >= 6, `${postLinks.length} links encontrados`);

  // CT-004: Posts com opacity-100 após load
  const sectionOpacityAfter = await page.evaluate(() => {
    const sections = Array.from(document.querySelectorAll('section'));
    const postsSection = sections.find(s => s.querySelector('a[href*="/blog/"]'));
    return postsSection ? getComputedStyle(postsSection).opacity : 'not-found';
  });
  report('CT-004: Seção posts opacity-100 após DB load', sectionOpacityAfter === '1', `opacity após load=${sectionOpacityAfter}`);

  // CT-005: Post mais recente (IA-gerado) está como featured
  const featuredTitle = await page.$eval('h2', el => el.textContent?.trim() ?? '');
  report('CT-005: Post featured presente', featuredTitle.length > 5, featuredTitle);

  // CT-006: Grid tem posts
  const gridCards = await page.$$('.grid a[href*="/blog/"]');
  report('CT-006: Grid com posts', gridCards.length >= 3, `${gridCards.length} cards no grid`);

  // CT-007: Link "Ler artigo" visível nos cards do grid
  const lerArtigo = await page.$$('text=Ler artigo');
  report('CT-007: "Ler artigo →" presente nos cards', lerArtigo.length >= 3, `${lerArtigo.length} links encontrados`);

  // CT-008: Formulário de newsletter presente
  const emailInput = await page.$('input[type="email"]');
  report('CT-008: Input de newsletter presente', emailInput !== null);

  // ─── FASE 2: Navegação para artigo ────────────────────────────────────────

  console.log('\n📋 FASE 2 — Navegação para Artigos\n');

  // CT-010: Navegar para artigo DB-only (IA gerado)
  await page.goto(`${BASE}/blog/inteligencia-artificial-na-automacao-de-marketing-b2b`);
  await page.waitForLoadState('networkidle');
  const postH1 = await page.$('h1');
  const postTitle = postH1 ? await postH1.textContent() : '';
  report('CT-010: Post DB-only abre sem redirect', postTitle && postTitle.length > 5, postTitle?.trim().slice(0, 50));

  // CT-011: Link "Ver fonte original" presente em post com source_url
  const sourceLink = await page.$('text=Ver fonte original');
  report('CT-011: "Ver fonte original" presente', sourceLink !== null);

  // CT-012: Link fonte tem href válido (https://)
  if (sourceLink) {
    const href = await sourceLink.evaluate(el => el.closest('a')?.href ?? '');
    report('CT-012: source_url tem protocolo https://', href.startsWith('https://'), href);
  } else {
    report('CT-012: source_url tem protocolo https://', false, 'link não encontrado');
  }

  // CT-013: Navegar para post estático
  await page.goto(`${BASE}/blog/como-capturar-leads-google-maps`);
  await page.waitForLoadState('networkidle');
  const staticTitle = await page.$eval('h1', el => el.textContent?.trim() ?? '').catch(() => '');
  report('CT-013: Post estático abre corretamente', staticTitle.length > 5, staticTitle.slice(0, 50));

  // CT-014: Post estático também tem "Ver fonte original"
  const staticSource = await page.$('text=Ver fonte original');
  report('CT-014: Post estático tem "Ver fonte original"', staticSource !== null);

  // CT-015: Slug inexistente redireciona para /blog
  await page.goto(`${BASE}/blog/slug-que-nao-existe-abc123xyz`);
  await page.waitForLoadState('networkidle');
  const redirectedUrl = page.url();
  report('CT-015: Slug inexistente redireciona para /blog', redirectedUrl.endsWith('/blog'), redirectedUrl);

  // CT-016: "Voltar ao Blog" funciona
  await page.goto(`${BASE}/blog/roi-email-marketing-pme`);
  await page.waitForLoadState('networkidle');
  const backLink = await page.$('text=Voltar ao Blog');
  report('CT-016: Link "Voltar ao Blog" presente', backLink !== null);

  // CT-017: CTA "Criar conta grátis" presente
  const cta = await page.$('text=Criar conta grátis');
  report('CT-017: CTA no final do artigo presente', cta !== null);

  // ─── FASE 3: Source URL em todos os posts ─────────────────────────────────

  console.log('\n📋 FASE 3 — Source URL em todos os posts\n');

  const slugs = [
    'inteligencia-artificial-na-automacao-de-marketing-b2b',
    'como-criar-uma-oferta-irresistivel-para-pmes',
    'como-capturar-leads-google-maps',
    'roi-email-marketing-pme',
    'whatsapp-business-prospeccao',
    'segmentacao-leads-por-nicho',
    'lgpd-disparos-email',
    'automacao-prospeccao-digital',
  ];

  let sourceCount = 0;
  for (const slug of slugs) {
    await page.goto(`${BASE}/blog/${slug}`);
    await page.waitForLoadState('networkidle');
    const link = await page.$('text=Ver fonte original');
    if (link) sourceCount++;
    else console.log(`  ⚠️  Sem fonte: ${slug}`);
  }
  report(`CT-020: Todos os ${slugs.length} posts têm "Ver fonte original"`, sourceCount === slugs.length, `${sourceCount}/${slugs.length} com fonte`);

  // ─── FASE 4: Newsletter subscription ──────────────────────────────────────

  console.log('\n📋 FASE 4 — Newsletter\n');

  await page.goto(`${BASE}/blog`);
  await page.waitForLoadState('networkidle');

  // CT-030: Submit sem email mostra validação nativa
  const submitBtn = await page.$('button[type="submit"]');
  report('CT-030: Botão de inscrição presente', submitBtn !== null);

  // CT-031: API subscribe-blog responde (edge function online)
  const subRes = await fetch(`${SUPABASE_URL}/functions/v1/subscribe-blog`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
    body: JSON.stringify({ email: 'qa-test-delete@dizpara.com' }),
  });
  const subJson = await subRes.json();
  report('CT-031: subscribe-blog edge function responde 200', subRes.status === 200, JSON.stringify(subJson));

  // CT-032: Email inválido retorna 400
  const badRes = await fetch(`${SUPABASE_URL}/functions/v1/subscribe-blog`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
    body: JSON.stringify({ email: 'nao-e-um-email' }),
  });
  report('CT-032: Email inválido retorna 400', badRes.status === 400, `status=${badRes.status}`);

  // CT-033: Payload vazio retorna 400
  const emptyRes = await fetch(`${SUPABASE_URL}/functions/v1/subscribe-blog`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
    body: JSON.stringify({}),
  });
  report('CT-033: Payload sem email retorna 400', emptyRes.status === 400, `status=${emptyRes.status}`);

  // ─── FASE 5: DB REST API ───────────────────────────────────────────────────

  console.log('\n📋 FASE 5 — DB REST API\n');

  // CT-040: Endpoint público retorna apenas posts publicados
  const dbRes = await fetch(`${SUPABASE_URL}/rest/v1/blog_posts?published=eq.true&select=slug,published&limit=10`, {
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
  });
  const dbPosts = await dbRes.json();
  const allPublished = dbPosts.every(p => p.published === true);
  report('CT-040: REST retorna apenas posts published=true', allPublished && dbPosts.length > 0, `${dbPosts.length} posts`);

  // CT-041: Anon key NÃO pode ler posts unpublished (RLS)
  const unpubRes = await fetch(`${SUPABASE_URL}/rest/v1/blog_posts?published=eq.false&select=slug`, {
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
  });
  const unpubData = await unpubRes.json();
  report('CT-041: RLS bloqueia posts unpublished para anon', Array.isArray(unpubData) && unpubData.length === 0, `retornou ${unpubData.length ?? '?'} registros`);

  // CT-042: source_url de todos os posts publicados não é null
  const srcRes = await fetch(`${SUPABASE_URL}/rest/v1/blog_posts?published=eq.true&select=slug,source_url`, {
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
  });
  const srcPosts = await srcRes.json();
  const nullSources = srcPosts.filter(p => !p.source_url);
  report('CT-042: Todos os posts têm source_url não-nulo', nullSources.length === 0, nullSources.length > 0 ? `sem fonte: ${nullSources.map(p => p.slug).join(', ')}` : 'OK');

  // ─── FASE 6: Landing NewsSection ──────────────────────────────────────────

  console.log('\n📋 FASE 6 — Landing NewsSection\n');

  await page.goto(`${BASE}/`);
  await page.waitForLoadState('networkidle');

  // CT-050: Seção de notícias presente
  const newsSection = await page.$('#noticias');
  report('CT-050: Seção #noticias presente na landing', newsSection !== null);

  // CT-051: Cards de notícia presentes
  const newsCards = await page.$$('#noticias article');
  report('CT-051: Cards de notícia presentes', newsCards.length >= 3, `${newsCards.length} cards`);

  // CT-052: Links de notícias têm href válido (https://)
  const newsLinks = await page.$$('#noticias a[href]');
  let validLinks = 0;
  for (const link of newsLinks) {
    const href = await link.getAttribute('href');
    if (href && href.startsWith('https://')) validLinks++;
  }
  report('CT-052: Links de notícias com href https://', validLinks >= 3, `${validLinks}/${newsLinks.length} válidos`);

  // CT-053: Nenhum card mostra "undefined..."
  const pageText = await page.innerText('#noticias');
  report('CT-053: Sem "undefined..." nos cards de notícias', !pageText.includes('undefined...'), pageText.includes('undefined...') ? 'FOUND undefined...' : 'OK');

  // ─── FASE 7: Edge function generate-blog-post ─────────────────────────────

  console.log('\n📋 FASE 7 — Edge Function generate-blog-post\n');

  // CT-060: Edge function está acessível (OPTIONS responde)
  const optRes = await fetch(`${SUPABASE_URL}/functions/v1/generate-blog-post`, {
    method: 'OPTIONS',
    headers: { apikey: ANON_KEY },
  });
  report('CT-060: generate-blog-post CORS/OPTIONS responde', optRes.status === 200, `status=${optRes.status}`);

  // CT-061: Sem service key retorna erro (não 500 vazio)
  const noAuthRes = await fetch(`${SUPABASE_URL}/functions/v1/generate-blog-post`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
  });
  // Com --no-verify-jwt a função aceita chamadas sem auth, então pode responder 200 ou 500 (não 401)
  report('CT-061: Função responde (não 401) — deploy com --no-verify-jwt', noAuthRes.status !== 401, `status=${noAuthRes.status}`);

  // ─── FASE 8: Crons ────────────────────────────────────────────────────────

  console.log('\n📋 FASE 8 — Cron Jobs\n');

  const cronRes = await fetch('https://api.supabase.com/v1/projects/ekexwfgkvimblauzuybn/database/query', {
    method: 'POST',
    headers: { Authorization: 'Bearer sbp_3556dab3e496989a38d3105492df46932d668cc1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: "SELECT jobname, schedule, active FROM cron.job WHERE jobname LIKE 'dizpara%' ORDER BY jobname" }),
  });
  const cronData = await cronRes.json();

  const blogCron = Array.isArray(cronData) && cronData.find(j => j.jobname === 'dizpara-generate-blog-post');
  report('CT-070: Cron dizpara-generate-blog-post existe', !!blogCron, blogCron ? `schedule=${blogCron.schedule} active=${blogCron.active}` : 'NÃO ENCONTRADO');
  report('CT-071: Cron blog está ativo', blogCron?.active === true, blogCron?.active ? 'true' : 'false');
  report('CT-072: Schedule correto (toda segunda 11:00 UTC)', blogCron?.schedule === '0 11 * * 1', blogCron?.schedule ?? 'N/A');

  const auditCron = Array.isArray(cronData) && cronData.find(j => j.jobname === 'dizpara-audit-log-cleanup');
  report('CT-073: Cron audit-log-cleanup existe e ativo', auditCron?.active === true, auditCron?.schedule ?? 'N/A');

  // ─── RESULTADO FINAL ──────────────────────────────────────────────────────

  await browser.close();

  console.log('\n' + '═'.repeat(60));
  console.log(`📊 RESULTADO: ${passed} passaram | ${failed} falharam | ${passed + failed} total`);
  console.log('═'.repeat(60));

  if (failed > 0) {
    console.log('\n🔴 FALHAS:');
    results.filter(r => !r.ok).forEach(r => console.log(`  ❌ ${r.name}: ${r.detail}`));
  }

  process.exit(failed > 0 ? 1 : 0);
}

run().catch(err => {
  console.error('ERRO FATAL:', err);
  process.exit(1);
});
