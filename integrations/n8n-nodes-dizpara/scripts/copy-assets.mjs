// Copia os ícones dos nós para dist/: o `tsc` só emite .js, e o N8N procura `file:dizpara.svg` ao lado de cada .node.js.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const nodes = ['DizPara', 'DizParaTrigger']

for (const node of nodes) {
  const from = join(root, 'nodes', node, 'dizpara.svg')
  const toDir = join(root, 'dist', 'nodes', node)
  if (!existsSync(from)) {
    console.error(`Ícone ausente: ${from}`)
    process.exit(1)
  }
  mkdirSync(toDir, { recursive: true })
  copyFileSync(from, join(toDir, 'dizpara.svg'))
}
console.log(`Ícones copiados para ${nodes.length} nós.`)
