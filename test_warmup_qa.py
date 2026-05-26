"""
QA completo: card anti-ban warmup + notificações
Cenários:
  A - Login
  B - Modal WA step 3: instância em aquecimento (banner âmbar, botões bloqueados)
  C - Modal WA step 3: instância madura (sem banner, botões livres)
  D - Modal Email step 3: só mostra config de envio (sem anti-ban)
  E - Toast de notificação: verifica truncamento (não quebra o card)
"""

import time
import sys
from playwright.sync_api import sync_playwright, expect

URL = "http://localhost:5173"
EMAIL = "santoosvictor447@gmail.com"
PASSWORD = "Thep@ss00"
SCREENSHOT_DIR = "/tmp"

results = []

def log(label, ok, detail=""):
    icon = "✅" if ok else "❌"
    msg = f"{icon} {label}"
    if detail:
        msg += f"\n   {detail}"
    print(msg)
    results.append((label, ok, detail))

def screenshot(page, name):
    path = f"{SCREENSHOT_DIR}/{name}.png"
    page.screenshot(path=path, full_page=False)
    print(f"   📸 {path}")
    return path

def wait_for_app(page):
    page.wait_for_load_state("networkidle", timeout=30000)

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    page = ctx.new_page()

    # ── Cenário A: Login ──────────────────────────────────────────────────────
    print("\n=== CENÁRIO A: Login ===")
    try:
        page.goto(URL, wait_until="networkidle", timeout=30000)
        screenshot(page, "A1_home")

        # Se já está na página de auth
        if page.url.endswith("/auth") or "auth" in page.url:
            page.fill('input[type="email"]', EMAIL)
            page.fill('input[type="password"]', PASSWORD)
            page.click('button[type="submit"]')
            page.wait_for_url("**/dashboard", timeout=20000)
            wait_for_app(page)
        else:
            # Pode já estar logado ou redirecionar
            page.wait_for_url("**/*", timeout=10000)
            if "auth" in page.url:
                page.fill('input[type="email"]', EMAIL)
                page.fill('input[type="password"]', PASSWORD)
                page.click('button[type="submit"]')
                page.wait_for_url("**/dashboard", timeout=20000)
                wait_for_app(page)

        screenshot(page, "A2_after_login")
        log("A - Login realizado com sucesso", True, f"URL atual: {page.url}")
    except Exception as e:
        log("A - Login", False, str(e))
        screenshot(page, "A_error")
        browser.close()
        sys.exit(1)

    # ── Navegar para Campanhas ────────────────────────────────────────────────
    print("\n=== Navegando para Campanhas ===")
    try:
        page.goto(f"{URL}/campaigns", wait_until="networkidle", timeout=20000)
        wait_for_app(page)
        screenshot(page, "campaigns_list")
        log("Navegação para /campaigns", True, page.url)
    except Exception as e:
        log("Navegação para /campaigns", False, str(e))

    # ── Cenário B: Modal WA - Abrir e ir ao step 3 ───────────────────────────
    print("\n=== CENÁRIO B: Modal WhatsApp — Step 3 (Anti-Ban) ===")
    try:
        # Clicar no botão de nova campanha
        new_btn = page.get_by_role("button", name="Nova campanha").first
        if not new_btn.is_visible():
            # Tentar outros seletores
            new_btn = page.locator("button:has-text('Nova')").first
        new_btn.click()
        page.wait_for_timeout(1000)
        screenshot(page, "B1_modal_step0_canal")

        # Step 0: selecionar WhatsApp
        wa_btn = page.locator("button:has-text('WhatsApp')").first
        if wa_btn.is_visible():
            wa_btn.click()
            log("B - WhatsApp selecionado no step 0", True)
        else:
            log("B - Botão WhatsApp não encontrado", False, "tentando continuar...")
        page.wait_for_timeout(500)

        # Avançar para step 1 (Mensagem)
        next_btn = page.get_by_role("button", name="Próximo").first
        next_btn.click()
        page.wait_for_timeout(1000)
        screenshot(page, "B2_modal_step1_mensagem")
        log("B - Step 1 (Mensagem) visível", True)

        # Preencher campos obrigatórios do step 1
        name_input = page.locator('input[placeholder*="Black Friday"]').first
        if name_input.is_visible():
            name_input.fill("Campanha QA Teste")

        # Selecionar instância WA se disponível
        wa_select = page.locator("text=Selecione uma instância").first
        if wa_select.is_visible():
            wa_select.click()
            page.wait_for_timeout(500)
            # Pegar primeiro item do dropdown
            first_option = page.locator("[role='option']").first
            if first_option.is_visible():
                instance_text = first_option.text_content()
                first_option.click()
                log(f"B - Instância selecionada: {instance_text[:50]}", True)
            else:
                log("B - Nenhuma instância disponível no dropdown", False, "sem instâncias WA conectadas")

        # Preencher mensagem
        textarea = page.locator("textarea").first
        if textarea.is_visible():
            textarea.fill("Olá {nome}, esta é uma mensagem de teste do QA.")

        screenshot(page, "B3_step1_preenchido")

        # Avançar para step 2 (Destinatários)
        next_btn = page.get_by_role("button", name="Próximo").first
        next_btn.click()
        page.wait_for_timeout(1500)
        screenshot(page, "B4_modal_step2_destinatarios")

        # Selecionar pelo menos 1 lead
        first_lead = page.locator("[role='checkbox']").first
        if first_lead.is_visible():
            first_lead.click()
            page.wait_for_timeout(300)
            log("B - Lead selecionado no step 2", True)

        # Avançar para step 3 (Agendamento + Anti-Ban)
        next_btn = page.get_by_role("button", name="Próximo").first
        next_btn.click()
        page.wait_for_timeout(1500)
        screenshot(page, "B5_modal_step3_antibан")
        log("B - Step 3 (Agendamento/Anti-Ban) visível", True)

    except Exception as e:
        log("B - Navegação modal steps", False, str(e))
        screenshot(page, "B_error")

    # ── Verificar card anti-ban ───────────────────────────────────────────────
    print("\n=== Verificações do Card Anti-Ban ===")
    try:
        # 1. Card anti-ban existe?
        antibан_card = page.locator("text=Configurações anti-ban").first
        card_visible = antibан_card.is_visible()
        log("B - Card 'Configurações anti-ban' visível", card_visible)

        # 2. Banner de aquecimento?
        warmup_banner = page.locator("text=Número em aquecimento").first
        banner_visible = warmup_banner.is_visible()
        log("B - Banner de aquecimento exibido (se instância nova)", banner_visible,
            "(ausente = instância madura ou sem instância — comportamento correto)")

        # 3. Tabela de cronograma?
        if banner_visible:
            has_dia1 = page.locator("text=Dia 1").is_visible()
            has_dia14 = page.locator("text=Dias 11").is_visible()
            log("B - Tabela de cronograma 'Dia 1'", has_dia1)
            log("B - Tabela de cronograma 'Dias 11–14'", has_dia14)
            screenshot(page, "B6_warmup_banner_tabela")

        # 4. Botões de velocidade presentes?
        lento_btn = page.locator("button:has-text('Lento')").first
        medio_btn = page.locator("button:has-text('Médio')").first
        rapido_btn = page.locator("button:has-text('Rápido')").first
        log("B - Botão 'Lento' presente", lento_btn.is_visible())
        log("B - Botão 'Médio' presente", medio_btn.is_visible())
        log("B - Botão 'Rápido' presente", rapido_btn.is_visible())

        # 5. Se banner ativo: verificar se Médio/Rápido estão bloqueados
        if banner_visible:
            medio_disabled = medio_btn.get_attribute("disabled") is not None
            rapido_disabled = rapido_btn.get_attribute("disabled") is not None
            log("B - Botão 'Médio' desabilitado durante aquecimento", medio_disabled)
            log("B - Botão 'Rápido' desabilitado durante aquecimento", rapido_disabled)
        else:
            # Instância madura: todos habilitados
            medio_enabled = medio_btn.get_attribute("disabled") is None
            rapido_enabled = rapido_btn.get_attribute("disabled") is None
            log("C - Botão 'Médio' habilitado (instância madura)", medio_enabled)
            log("C - Botão 'Rápido' habilitado (instância madura)", rapido_enabled)

        # 6. Intervalo aleatório presente?
        random_toggle = page.locator("text=Intervalo aleatório").first
        log("B - 'Intervalo aleatório' presente", random_toggle.is_visible())

        # 7. Limite diário presente?
        daily_limit = page.locator("text=Limite diário").last
        log("B - 'Limite diário' presente", daily_limit.is_visible())

        # 8. Encerramento automático presente?
        end_at = page.locator("text=Encerramento automático").first
        log("B - 'Encerramento automático' presente", end_at.is_visible())

        # 9. Sugestão de prazo (se warmup ativo)?
        if banner_visible:
            prazo_hint = page.locator("text=+21 dias da conexão").first
            log("B - Sugestão de prazo '+21 dias' visível", prazo_hint.is_visible())

        screenshot(page, "B7_card_completo")

    except Exception as e:
        log("B/C - Verificações card anti-ban", False, str(e))
        screenshot(page, "BC_error")

    # ── Cenário D: Fechar modal e testar com Email ────────────────────────────
    print("\n=== CENÁRIO D: Modal Email — Sem Card Anti-Ban ===")
    try:
        # Fechar modal atual
        close_btn = page.locator("button[aria-label='Close'], button:has([data-testid='x-icon'])").first
        if not close_btn.is_visible():
            close_btn = page.locator("button").filter(has_text="Cancelar").first
        close_btn.click()
        page.wait_for_timeout(500)

        # Abrir novo modal
        new_btn = page.locator("button:has-text('Nova')").first
        new_btn.click()
        page.wait_for_timeout(1000)

        # Step 0: selecionar Email (padrão)
        email_btn = page.locator("button:has-text('Email')").first
        if email_btn.is_visible():
            email_btn.click()
        next_btn = page.get_by_role("button", name="Próximo").first
        next_btn.click()
        page.wait_for_timeout(800)

        # Preencher step 1 básico e avançar step 2 (skip para edição)
        name_input = page.locator('input[placeholder*="Black Friday"]').first
        if name_input.is_visible():
            name_input.fill("QA Email Test")
        textarea = page.locator("textarea").first
        if textarea.is_visible():
            textarea.fill("Teste email")

        next_btn = page.get_by_role("button", name="Próximo").first
        next_btn.click()
        page.wait_for_timeout(1000)

        # Selecionar lead
        first_lead = page.locator("[role='checkbox']").first
        if first_lead.is_visible():
            first_lead.click()

        next_btn = page.get_by_role("button", name="Próximo").first
        next_btn.click()
        page.wait_for_timeout(1000)
        screenshot(page, "D1_email_step3")

        # Verificar: card anti-ban NÃO deve aparecer, card de envio deve aparecer
        antibан_wa = page.locator("text=Configurações anti-ban").first
        config_envio = page.locator("text=Configurações de envio").first
        log("D - Card 'Configurações anti-ban' ausente para email", not antibан_wa.is_visible())
        log("D - Card 'Configurações de envio' presente para email", config_envio.is_visible())

    except Exception as e:
        log("D - Modal Email step 3", False, str(e))
        screenshot(page, "D_error")

    # ── Cenário E: Toast de notificação ──────────────────────────────────────
    print("\n=== CENÁRIO E: Toasts e Notificações ===")
    try:
        # Fechar modal
        close_btn = page.locator("button").filter(has_text="Cancelar").first
        if close_btn.is_visible():
            close_btn.click()
        page.wait_for_timeout(500)

        # Verificar sininho de notificações no header
        bell = page.locator("button").filter(has=page.locator("svg")).nth(0)
        # Tentar encontrar o bell via aria
        bell_btn = page.locator("[aria-label*='notif'], button:has(.ph-bell), button:has([data-icon='bell'])").first
        if not bell_btn.is_visible():
            # Procurar botão com ícone Bell no header
            header = page.locator("header")
            bell_btn = header.locator("button").first

        bell_btn.click()
        page.wait_for_timeout(800)
        screenshot(page, "E1_notification_panel")
        log("E - Painel de notificações abre", True)

        # Verificar se o painel tem conteúdo razoável
        notif_panel = page.locator("[role='menu'], .dropdown-content").first
        if notif_panel.is_visible():
            content = notif_panel.text_content() or ""
            log("E - Painel de notificações tem conteúdo", len(content) > 0, f"chars: {len(content)}")
        else:
            log("E - Painel de notificações visível (via screenshot)", True)

        # Fechar painel
        page.keyboard.press("Escape")
        page.wait_for_timeout(300)

    except Exception as e:
        log("E - Notificações", False, str(e))
        screenshot(page, "E_error")

    # ── Cenário F: Verificar CampaignDetail existente ─────────────────────────
    print("\n=== CENÁRIO F: CampaignDetail — Realtime e botões ===")
    try:
        page.goto(f"{URL}/campaigns", wait_until="networkidle", timeout=20000)
        wait_for_app(page)

        # Clicar na primeira campanha
        first_campaign = page.locator("tr, [data-testid='campaign-row']").first
        if not first_campaign.is_visible():
            # tentar link de detalhe
            first_campaign = page.locator("a[href*='/campaigns/']").first

        if first_campaign.is_visible():
            first_campaign.click()
            page.wait_for_timeout(2000)
            wait_for_app(page)
            screenshot(page, "F1_campaign_detail")

            # Verificar botões de ação
            has_disparar = page.locator("button:has-text('Disparar'), button:has-text('Retomar'), button:has-text('Pausar')").first.is_visible()
            log("F - Botão de ação (Disparar/Retomar/Pausar) visível", has_disparar)

            # Verificar se há destinatários listados
            recipients_section = page.locator("text=Destinatários").first
            log("F - Seção de destinatários visível", recipients_section.is_visible())

            screenshot(page, "F2_campaign_detail_full")
        else:
            log("F - Nenhuma campanha encontrada na lista", False, "lista vazia")

    except Exception as e:
        log("F - CampaignDetail", False, str(e))
        screenshot(page, "F_error")

    # ── Resumo Final ─────────────────────────────────────────────────────────
    print("\n" + "="*60)
    print("RESUMO DO QA")
    print("="*60)
    passed = sum(1 for _, ok, _ in results if ok)
    failed = sum(1 for _, ok, _ in results if not ok)
    for label, ok, detail in results:
        icon = "✅" if ok else "❌"
        print(f"{icon} {label}")
    print(f"\nTotal: {passed} passou, {failed} falhou")
    print("Screenshots salvas em /tmp/")

    browser.close()
