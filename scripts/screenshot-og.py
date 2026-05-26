"""
Gera public/og-image.png a partir de public/og-image-template.html
usando Playwright (headless Chromium).

Uso:
  python scripts/screenshot-og.py
"""

import os
import sys
import http.server
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC_DIR = os.path.join(ROOT, "public")
OUTPUT = os.path.join(PUBLIC_DIR, "og-image.png")
PORT = 7788

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    print("Playwright não encontrado. Instalando...")
    os.system(f"{sys.executable} -m pip install playwright")
    os.system(f"{sys.executable} -m playwright install chromium")
    from playwright.sync_api import sync_playwright


def start_server():
    os.chdir(PUBLIC_DIR)
    handler = http.server.SimpleHTTPRequestHandler
    handler.log_message = lambda *args: None  # silencioso
    server = http.server.HTTPServer(("127.0.0.1", PORT), handler)
    t = threading.Thread(target=server.serve_forever)
    t.daemon = True
    t.start()
    return server


def main():
    server = start_server()
    time.sleep(0.3)  # pequena pausa para o servidor iniciar

    url = f"http://127.0.0.1:{PORT}/og-image-template.html"

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1200, "height": 630})
        page.goto(url)
        # espera fontes e imagens carregarem
        page.wait_for_load_state("networkidle")
        time.sleep(1.5)
        page.screenshot(
            path=OUTPUT,
            clip={"x": 0, "y": 0, "width": 1200, "height": 630},
            type="png",
        )
        browser.close()

    server.shutdown()
    size_kb = os.path.getsize(OUTPUT) // 1024
    print(f"✓ {OUTPUT} ({size_kb} KB)")


if __name__ == "__main__":
    main()
