import { describe, it, expect, vi, beforeEach } from 'vitest'
import { uploadTemplateMedia } from '../uploadTemplateMedia'

const uploadMock = vi.fn()
const createSignedUrlMock = vi.fn()

vi.mock('@/shared/lib/supabase', () => ({
  supabase: {
    storage: {
      from: () => ({ upload: (...args: unknown[]) => uploadMock(...args), createSignedUrl: (...args: unknown[]) => createSignedUrlMock(...args) }),
    },
  },
}))

function fakeFile(sizeBytes: number, type: string, name = 'x.png'): File {
  return new File([new Uint8Array(sizeBytes)], name, { type })
}

describe('uploadTemplateMedia', () => {
  beforeEach(() => {
    uploadMock.mockReset().mockResolvedValue({ error: null })
    createSignedUrlMock.mockReset().mockResolvedValue({ data: { signedUrl: 'https://x/signed' }, error: null })
  })

  it('imagem dentro do limite e MIME permitido faz upload e devolve path+previewUrl', async () => {
    const result = await uploadTemplateMedia('org1', fakeFile(1024, 'image/png'), 'IMAGE', 'header')
    expect(result.previewUrl).toBe('https://x/signed')
    expect(result.path).toMatch(/^org1\/header-\d+\.png$/)
    expect(uploadMock).toHaveBeenCalledTimes(1)
  })

  it('imagem maior que 5MB é rejeitada antes de tentar upload', async () => {
    await expect(uploadTemplateMedia('org1', fakeFile(6 * 1024 * 1024, 'image/png'), 'IMAGE', 'header')).rejects.toThrow(/muito grande/)
    expect(uploadMock).not.toHaveBeenCalled()
  })

  it('MIME não permitido (gif) é rejeitado -- bucket não inclui image/gif', async () => {
    await expect(uploadTemplateMedia('org1', fakeFile(100, 'image/gif'), 'IMAGE', 'header')).rejects.toThrow(/não suportado/)
  })

  it('vídeo até 16MB com MIME video/mp4 é aceito', async () => {
    const result = await uploadTemplateMedia('org1', fakeFile(15 * 1024 * 1024, 'video/mp4', 'v.mp4'), 'VIDEO', 'header')
    expect(result.path).toMatch(/\.mp4$/)
  })

  it('documento maior que 20MB é rejeitado', async () => {
    await expect(uploadTemplateMedia('org1', fakeFile(21 * 1024 * 1024, 'application/pdf', 'd.pdf'), 'DOCUMENT', 'header')).rejects.toThrow(/muito grande/)
  })

  it('falha no upload propaga mensagem clara', async () => {
    uploadMock.mockResolvedValue({ error: { message: 'bucket cheio' } })
    await expect(uploadTemplateMedia('org1', fakeFile(100, 'image/png'), 'IMAGE', 'header')).rejects.toThrow(/bucket cheio/)
  })
})
