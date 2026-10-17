import { readFileSync, existsSync } from 'fs'
import { join } from 'path'
import { describe, test, expect } from 'vitest'

describe('Ajuda screenshot drift guard', () => {
  test('every /help/*.png referenced in Ajuda.tsx exists in public/help/', () => {
    const src = readFileSync(join(process.cwd(), 'src/features/legal/Ajuda.tsx'), 'utf8')
    const matches = [...src.matchAll(/src="(\/help\/[^"]+\.png)"/g)]
    expect(matches.length).toBeGreaterThan(0)
    for (const [, path] of matches) {
      const fullPath = join(process.cwd(), 'public', path)
      expect(existsSync(fullPath), `screenshot referenciado mas ausente: public${path}`).toBe(true)
    }
  })
})
