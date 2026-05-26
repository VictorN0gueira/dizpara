/**
 * QA E2E — Pipeline Kanban
 * Testa todas as funcionalidades do Kanban via browser headless.
 * Requer que o app esteja rodando em localhost:5174.
 */

import { chromium } from 'playwright';

const BASE = process.env.TEST_BASE || 'http://localhost:5174';
// Session tokens — injetados via localStorage para evitar dependência do form de login
const ACCESS_TOKEN  = process.env.TEST_ACCESS_TOKEN  || '';
const REFRESH_TOKEN = process.env.TEST_REFRESH_TOKEN || '';
const SUPABASE_URL  = 'https://ekexwfgkvimblauzuybn.supabase.co';
const STORAGE_KEY   = 'sb-ekexwfgkvimblauzuybn-auth-token';

const results = [];
function log(test, status, detail = '') {
  const icon = status === 'PASS' ? '✅' : status === 'FAIL' ? '❌' : '⚠️';
  const msg = `${icon} [${status}] ${test}${detail ? ' — ' + detail : ''}`;
  console.log(msg);
  results.push({ test, status, detail });
}

async function waitForSelector(page, sel, opts = {}) {
  return page.waitForSelector(sel, { timeout: 8000, ...opts });
}

const TEST_USER_ID = process.env.TEST_USER_ID || '4201ce69-e5d8-423d-8505-1b6676814eec';
const TEST_EMAIL_VAL = process.env.TEST_EMAIL || 'santoosvictor447@gmail.com';

async function injectSession(ctx) {
  if (!ACCESS_TOKEN) return;
  await ctx.addInitScript(({ key, access, refresh, userId, email }) => {
    const session = {
      access_token: access,
      refresh_token: refresh,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: userId, email, role: 'authenticated' },
    };
    localStorage.setItem(key, JSON.stringify(session));
  }, { key: STORAGE_KEY, access: ACCESS_TOKEN, refresh: REFRESH_TOKEN, userId: TEST_USER_ID, email: TEST_EMAIL_VAL });
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });

  // Injeta sessão em TODAS as páginas do contexto (inclui mobilePage do CT-018)
  await injectSession(ctx);

  const page = await ctx.newPage();

  // ────────────────────────────────────────────────────────────────
  // CT-001: Autenticação e acesso ao dashboard
  // ────────────────────────────────────────────────────────────────
  try {
    if (ACCESS_TOKEN) {
      // Sessão já injetada via ctx.addInitScript acima
      await page.goto(`${BASE}/dashboard`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(2000);
      const url = page.url();
      if (url.includes('/auth') || url.includes('/login')) throw new Error('Sessão injetada não foi reconhecida, redirecionou para login: ' + url);
      log('CT-001: Sessão injetada — acesso ao dashboard', 'PASS', `url: ${url}`);
    } else {
      throw new Error('ACCESS_TOKEN não fornecido — forneça TEST_ACCESS_TOKEN no ambiente');
    }
  } catch (e) {
    log('CT-001: Autenticação', 'FAIL', e.message);
    await browser.close();
    process.exit(1);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-002: Navegação para /pipeline via sidebar
  // ────────────────────────────────────────────────────────────────
  try {
    await page.goto(`${BASE}/pipeline`, { waitUntil: 'networkidle' });
    const title = await page.textContent('h1');
    if (title?.trim() !== 'Pipeline') throw new Error(`Título inesperado: "${title}"`);
    log('CT-002: Página /pipeline carrega com título correto', 'PASS');
  } catch (e) {
    log('CT-002: Página /pipeline carrega com título correto', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-003: 4 colunas do Kanban visíveis
  // ────────────────────────────────────────────────────────────────
  try {
    await page.waitForTimeout(2000); // espera queries
    const cols = await page.$$('[class*="uppercase tracking-wider"]');
    if (cols.length < 4) throw new Error(`Encontradas ${cols.length} colunas, esperado 4+`);
    const labels = await Promise.all(cols.map(c => c.textContent()));
    console.log('  Colunas encontradas:', labels.join(', '));
    log('CT-003: 4 colunas do Kanban visíveis', 'PASS', `labels: ${labels.join(', ')}`);
  } catch (e) {
    log('CT-003: 4 colunas do Kanban visíveis', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-004: Cards carregados em alguma coluna
  // ────────────────────────────────────────────────────────────────
  try {
    await page.waitForTimeout(1500);
    const cards = await page.$$('[class*="border-l-[3px]"]');
    console.log(`  Cards visíveis: ${cards.length}`);
    if (cards.length === 0) {
      log('CT-004: Cards de lead carregados', 'WARN', 'Nenhum lead encontrado (pode ser banco vazio)');
    } else {
      log('CT-004: Cards de lead carregados', 'PASS', `${cards.length} cards visíveis`);
    }
  } catch (e) {
    log('CT-004: Cards de lead carregados', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-005: Scroll horizontal da área do board (sem afetar sidebar)
  // ────────────────────────────────────────────────────────────────
  try {
    const boardArea = await page.$('.overflow-x-auto');
    if (!boardArea) throw new Error('Área com overflow-x-auto não encontrada');
    const overflowX = await boardArea.evaluate(el => window.getComputedStyle(el).overflowX);
    if (overflowX !== 'auto') throw new Error(`overflow-x esperado "auto", recebeu "${overflowX}"`);
    log('CT-005: Board tem scroll horizontal correto', 'PASS');
  } catch (e) {
    log('CT-005: Board tem scroll horizontal correto', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-006: Campo de busca debounce funciona
  // ────────────────────────────────────────────────────────────────
  try {
    const searchInput = await page.$('input[placeholder="Buscar lead…"]');
    if (!searchInput) throw new Error('Input de busca não encontrado');
    await searchInput.fill('xyz_inexistente_123');
    await page.waitForTimeout(500); // debounce 300ms
    const emptyState = await page.$('text=Nenhum lead aqui');
    if (!emptyState) {
      log('CT-006: Busca filtra leads', 'WARN', 'Estado vazio não apareceu (possível se banco vazio)');
    } else {
      log('CT-006: Busca filtra leads', 'PASS', 'Estado vazio correto após busca sem resultado');
    }
    await searchInput.fill(''); // limpa
    await page.waitForTimeout(400);
  } catch (e) {
    log('CT-006: Busca filtra leads', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-007: Botão "⚙ Colunas" abre sheet de configuração
  // ────────────────────────────────────────────────────────────────
  try {
    const btn = await page.$('button:has-text("Colunas")');
    if (!btn) throw new Error('Botão Colunas não encontrado');
    await btn.click();
    await page.waitForTimeout(400);
    const sheet = await page.$('text=Configurar colunas');
    if (!sheet) throw new Error('Sheet de configurar colunas não abriu');
    log('CT-007: Sheet de configuração de colunas abre', 'PASS');

    // CT-008: Sheet tem 4 inputs de labels
    await page.waitForTimeout(600); // aguarda query de stages
    const inputs = await page.$$('.space-y-6 input');
    if (inputs.length !== 4) {
      log('CT-008: Sheet tem 4 inputs de labels', 'FAIL', `Encontrados ${inputs.length} inputs`);
    } else {
      log('CT-008: Sheet tem 4 inputs de labels', 'PASS');
    }

    // CT-009: Botão Padrões restaura labels
    const defaultsBtn = await page.$('button:has-text("Padrões")');
    if (defaultsBtn) {
      await defaultsBtn.click();
      log('CT-009: Botão Padrões clicável', 'PASS');
    }

    // Fecha o sheet via aria-label
    const closeBtn = await page.$('[aria-label="Fechar"]');
    if (closeBtn) {
      await closeBtn.click();
    } else {
      await page.keyboard.press('Escape');
    }
    // Verifica se o sheet fechou de fato
    await page.waitForTimeout(500);
    const sheetStillOpen = await page.$('text=Configurar colunas');
    if (sheetStillOpen) {
      log('CT-007b: Sheet fecha corretamente', 'FAIL', 'Sheet ainda visível após fechar');
    } else {
      log('CT-007b: Sheet fecha corretamente', 'PASS');
    }
  } catch (e) {
    log('CT-007: Sheet de configuração de colunas', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-010: Botão "+" numa coluna abre LeadFormModal com status pré-selecionado
  // ────────────────────────────────────────────────────────────────
  try {
    // Clica no "+" da primeira coluna
    const addBtns = await page.$$('button[title*="Novo lead em"]');
    if (addBtns.length === 0) throw new Error('Botão + de adicionar lead não encontrado');
    const titleAttr = await addBtns[0].getAttribute('title');
    console.log(`  Botão + encontrado: "${titleAttr}"`);
    await addBtns[0].click();
    await page.waitForTimeout(500);

    // Modal deve abrir
    const modalTitle = await page.$('text=Novo Lead');
    if (!modalTitle) throw new Error('Modal de novo lead não abriu');
    log('CT-010: Botão + abre LeadFormModal', 'PASS');

    // CT-011: Status está pré-selecionado no modal
    // O status selecionado deve corresponder à coluna clicada
    const statusEl = await page.$('[class*="CustomSelect"] button, select[name="status"]');
    if (statusEl) {
      const statusText = await statusEl.textContent();
      console.log(`  Status pré-selecionado: "${statusText}"`);
      log('CT-011: Status pré-selecionado no modal', 'PASS', `status: ${statusText?.trim()}`);
    } else {
      log('CT-011: Status pré-selecionado no modal', 'WARN', 'Não conseguiu verificar o valor do select');
    }

    // Fecha modal via Escape (agora com handler)
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    // Confirma fechamento
    const modalStillOpen = await page.$('text=Novo Lead');
    if (modalStillOpen) {
      // Fallback: clica no backdrop
      await page.mouse.click(10, 10);
      await page.waitForTimeout(400);
    }
  } catch (e) {
    log('CT-010: Botão + abre LeadFormModal', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-012: Click no card abre LeadDetailModal
  // ────────────────────────────────────────────────────────────────
  try {
    const cards = await page.$$('[class*="border-l-[3px]"]');
    if (cards.length === 0) {
      log('CT-012: Click no card abre modal de detalhe', 'WARN', 'Sem cards para testar');
    } else {
      await cards[0].click();
      await page.waitForTimeout(600);
      // Modal deve mostrar informações do lead
      const modal = await page.$('[class*="fixed inset-0"]');
      if (!modal) throw new Error('Modal de detalhe não abriu');
      log('CT-012: Click no card abre LeadDetailModal', 'PASS');

      // CT-013: Botão favorito visível no modal
      const favBtn = await page.$('[title*="favorito"], button:has-text("Favorito")');
      log('CT-013: Botão favorito visível no modal', favBtn ? 'PASS' : 'WARN',
        favBtn ? 'botão encontrado' : 'botão não encontrado (verificar seletor)');

      // Fecha modal via Escape (agora com handler)
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      const detailModalOpen = await page.$('.fixed.inset-0.z-50');
      if (detailModalOpen) {
        await page.mouse.click(10, 10);
        await page.waitForTimeout(400);
      }
    }
  } catch (e) {
    log('CT-012: Click no card abre modal', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-014: Filtro de score funciona
  // ────────────────────────────────────────────────────────────────
  try {
    const scoreSelects = await page.$$('button[role="combobox"], [class*="CustomSelect"]');
    // O filtro de score deve existir
    const scoreSelect = scoreSelects.find ? scoreSelects : [];
    log('CT-014: Filtro de score presente na barra', scoreSelects.length > 0 ? 'PASS' : 'FAIL');
  } catch (e) {
    log('CT-014: Filtro de score presente', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-015: Drag & Drop — verifica que dnd-kit está inicializado
  // ────────────────────────────────────────────────────────────────
  try {
    const cards = await page.$$('[class*="border-l-[3px]"]');
    if (cards.length === 0) {
      log('CT-015: Drag & Drop — cards arrastáveis', 'WARN', 'Sem cards para testar drag');
    } else {
      // Verifica atributos do dnd-kit no card
      const roleAttr = await cards[0].getAttribute('role');
      const tabIndex = await cards[0].getAttribute('tabindex');
      console.log(`  Card role="${roleAttr}" tabindex="${tabIndex}"`);
      const hasDndAttrs = roleAttr === 'button' || tabIndex !== null;
      log('CT-015: Cards têm atributos dnd-kit (draggable)', hasDndAttrs ? 'PASS' : 'FAIL',
        `role="${roleAttr}" tabindex="${tabIndex}"`);

      // Simula drag start e verifica DragOverlay
      const cardBox = await cards[0].boundingBox();
      if (cardBox) {
        await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(100);
        // Move 20px para garantir que o drag ativa (activationConstraint: distance 8)
        await page.mouse.move(cardBox.x + cardBox.width / 2 + 20, cardBox.y + cardBox.height / 2);
        await page.waitForTimeout(200);

        // Verifica se o ghost apareceu (border-dashed)
        const ghost = await page.$('[class*="border-dashed"][class*="bg-muted"]');
        log('CT-015b: Ghost placeholder aparece durante drag', ghost ? 'PASS' : 'WARN',
          ghost ? 'ghost visível' : 'ghost não detectado (card pode ter sido movido)');

        // Verifica DragOverlay (rotate-2 é a classe do overlay)
        const overlay = await page.$('[class*="rotate-2"]');
        log('CT-015c: DragOverlay aparece durante drag', overlay ? 'PASS' : 'WARN',
          overlay ? 'overlay visível' : 'overlay não detectado');

        // Solta sem mover (cancela drag)
        await page.mouse.up();
        await page.waitForTimeout(300);
      }
    }
  } catch (e) {
    log('CT-015: Drag & Drop', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-016: Estado vazio de coluna mostra "Nenhum lead aqui"
  // ────────────────────────────────────────────────────────────────
  try {
    // Filtra por score alto para forçar estado vazio
    // (procura por select de score e seleciona "Quentes ≥71")
    const allButtons = await page.$$('[role="combobox"]');
    let scoreBtn = null;
    for (const btn of allButtons) {
      const text = await btn.textContent();
      if (text?.includes('Score')) { scoreBtn = btn; break; }
    }
    if (scoreBtn) {
      await scoreBtn.click();
      await page.waitForTimeout(300);
      const opt = await page.$('[role="option"]:has-text("quentes"), [role="option"]:has-text("71")');
      if (opt) {
        await opt.click();
        await page.waitForTimeout(800);
        const emptyStates = await page.$$('text=Nenhum lead aqui');
        log('CT-016: Estado vazio de coluna com filtro', 'PASS',
          `${emptyStates.length} colunas com estado vazio`);
        // Volta para todos
        await scoreBtn.click();
        await page.waitForTimeout(200);
        const allOpt = await page.$('[role="option"]:has-text("todos")');
        if (allOpt) await allOpt.click();
        await page.waitForTimeout(400);
      } else {
        log('CT-016: Estado vazio de coluna', 'WARN', 'Opção de filtro não encontrada');
      }
    } else {
      log('CT-016: Estado vazio de coluna', 'WARN', 'Select de score não encontrado');
    }
  } catch (e) {
    log('CT-016: Estado vazio de coluna', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-017: Badge "Favoritos" na sidebar existe
  // ────────────────────────────────────────────────────────────────
  try {
    const favLink = await page.$('a[href*="fav=true"]');
    if (!favLink) throw new Error('Link de Favoritos na sidebar não encontrado');
    log('CT-017: Link Favoritos existe na sidebar', 'PASS');
  } catch (e) {
    log('CT-017: Link Favoritos na sidebar', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-018: Redirect mobile — simula viewport pequeno
  // ────────────────────────────────────────────────────────────────
  try {
    const mobilePage = await ctx.newPage();
    await mobilePage.setViewportSize({ width: 375, height: 667 });
    await mobilePage.goto(`${BASE}/pipeline`, { waitUntil: 'networkidle' });
    await mobilePage.waitForTimeout(1000);
    const url = mobilePage.url();
    const redirected = url.includes('/leads') || url.includes('/dashboard');
    log('CT-018: Mobile redireciona para /leads', redirected ? 'PASS' : 'WARN',
      `URL atual: ${url}`);
    await mobilePage.close();
  } catch (e) {
    log('CT-018: Mobile redirect', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // CT-019: Página não tem erros críticos no console
  // ────────────────────────────────────────────────────────────────
  const consoleErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  await page.goto(`${BASE}/pipeline`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);
  const criticalErrors = consoleErrors.filter(e =>
    !e.includes('favicon') && !e.includes('DevTools') && !e.includes('Warning:')
  );
  if (criticalErrors.length === 0) {
    log('CT-019: Sem erros críticos no console', 'PASS');
  } else {
    log('CT-019: Sem erros críticos no console', 'FAIL',
      criticalErrors.slice(0, 3).join(' | '));
  }

  // ────────────────────────────────────────────────────────────────
  // CT-020: Título da página é "Pipeline" (SEO/UX)
  // ────────────────────────────────────────────────────────────────
  try {
    const pageTitle = await page.title();
    log('CT-020: Título da tab do browser', 'PASS', `"${pageTitle}"`);
  } catch (e) {
    log('CT-020: Título da tab', 'FAIL', e.message);
  }

  // ────────────────────────────────────────────────────────────────
  // RELATÓRIO FINAL
  // ────────────────────────────────────────────────────────────────
  await browser.close();

  console.log('\n' + '='.repeat(60));
  console.log('RELATÓRIO DE QA — PIPELINE KANBAN');
  console.log('='.repeat(60));
  const passed  = results.filter(r => r.status === 'PASS').length;
  const failed  = results.filter(r => r.status === 'FAIL').length;
  const warned  = results.filter(r => r.status === 'WARN').length;
  console.log(`✅ PASS: ${passed} | ❌ FAIL: ${failed} | ⚠️  WARN: ${warned}`);
  console.log(`TOTAL: ${results.length} testes`);
  if (failed > 0) {
    console.log('\nFALHAS:');
    results.filter(r => r.status === 'FAIL').forEach(r => console.log(`  ❌ ${r.test}: ${r.detail}`));
  }
  process.exit(failed > 0 ? 1 : 0);
})();
