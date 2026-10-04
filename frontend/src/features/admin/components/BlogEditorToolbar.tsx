import type { Editor } from '@tiptap/react'
import { useState } from 'react'
import {
  TextB, TextItalic, Quotes, ListBullets, ListNumbers, LinkSimple, Image as ImageIcon,
} from '@phosphor-icons/react'
import { toast } from 'sonner'
import { uploadBlogImage } from './BlogImageUpload'

function ToolbarButton({ active, onClick, title, children }: {
  active?: boolean
  onClick: () => void
  title: string
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`p-1.5 rounded-md transition-colors ${active ? 'bg-brand-blue text-white' : 'hover:bg-muted text-muted-foreground'}`}
    >
      {children}
    </button>
  )
}

export function BlogEditorToolbar({ editor }: { editor: Editor | null }) {
  const [uploadingInline, setUploadingInline] = useState(false)

  if (!editor) return null

  function setLink() {
    const previousUrl = editor!.getAttributes('link').href as string | undefined
    const url = window.prompt('URL do link:', previousUrl ?? 'https://')
    if (url === null) return
    if (url === '') {
      editor!.chain().focus().extendMarkRange('link').unsetLink().run()
      return
    }
    editor!.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
  }

  async function insertImage() {
    const choice = window.prompt('Cole a URL da imagem, ou deixe em branco pra enviar um arquivo:')
    if (choice) {
      editor!.chain().focus().setImage({ src: choice }).run()
      return
    }
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/jpeg,image/png,image/gif,image/webp'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      setUploadingInline(true)
      try {
        const url = await uploadBlogImage(file)
        editor!.chain().focus().setImage({ src: url }).run()
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Erro ao enviar imagem')
      } finally {
        setUploadingInline(false)
      }
    }
    input.click()
  }

  return (
    <div className="flex items-center gap-1 border-b p-2 flex-wrap">
      <ToolbarButton title="Negrito" active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()}>
        <TextB size={15} />
      </ToolbarButton>
      <ToolbarButton title="Itálico" active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}>
        <TextItalic size={15} />
      </ToolbarButton>
      <ToolbarButton title="Título H2" active={editor.isActive('heading', { level: 2 })} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>
        H2
      </ToolbarButton>
      <ToolbarButton title="Título H3" active={editor.isActive('heading', { level: 3 })} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}>
        H3
      </ToolbarButton>
      <ToolbarButton title="Lista" active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()}>
        <ListBullets size={15} />
      </ToolbarButton>
      <ToolbarButton title="Lista numerada" active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
        <ListNumbers size={15} />
      </ToolbarButton>
      <ToolbarButton title="Citação" active={editor.isActive('blockquote')} onClick={() => editor.chain().focus().toggleBlockquote().run()}>
        <Quotes size={15} />
      </ToolbarButton>
      <ToolbarButton title="Link" active={editor.isActive('link')} onClick={setLink}>
        <LinkSimple size={15} />
      </ToolbarButton>
      <ToolbarButton title="Imagem" onClick={insertImage}>
        {uploadingInline ? '...' : <ImageIcon size={15} />}
      </ToolbarButton>
    </div>
  )
}
