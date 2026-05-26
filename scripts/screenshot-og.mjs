/**
 * Gera public/og-image.png a partir de public/og-image-template.html
 * usando Playwright (headless Chromium).
 *
 * Uso: node scripts/screenshot-og.mjs
 */

import { chromium } from 'playwright'
import { createServer } from 'http'
import { readFile } from 'fs/promises'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dir = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dir, '..')
const PUBLIC = join(ROOT, 'public')
const PORT = 7789

// Mini servidor estático para garantir que o Google Fonts carregue
function startServer() {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const file = join(PUBLIC, req.url === '/' ? '/og-image-template.html' : req.url)
      try {
        const data = await readFile(file)
        const ext = file.split('.').pop()
        const mime = { html: 'text/html', css: 'text/css', js: 'application/javascript', svg: 'image/svg+xml' }[ext] ?? 'application/octet-stream'
        res.writeHead(200, { 'Content-Type': mime })
        res.end(data)
      } catch {
        res.writeHead(404)
        res.end()
      }
    })
    server.listen(PORT, '127.0.0.1', () => resolve(server))
  })
}

const server = await startServer()

const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })

await page.goto(`http://127.0.0.1:${PORT}/og-image-template.html`)
await page.waitForLoadState('networkidle')
// Aguarda fontes renderizarem
await page.waitForTimeout(1800)

const output = join(PUBLIC, 'og-image.png')
await page.screenshot({ path: output, clip: { x: 0, y: 0, width: 1200, height: 630 }, type: 'png' })
await browser.close()
server.close()

const { statSync } = await import('fs')
const sizeKb = Math.round(statSync(output).size / 1024)
console.log(`✓ public/og-image.png (${sizeKb} KB)`)
