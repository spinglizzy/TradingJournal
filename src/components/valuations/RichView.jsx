import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import Link from '@tiptap/extension-link'
import Underline from '@tiptap/extension-underline'

/**
 * Read-only rich text (snapshot views). Rendered through TipTap's schema rather
 * than innerHTML, so stored HTML can never inject script or markup it doesn't know.
 */
export default function RichView({ html }) {
  const editor = useEditor({
    editable: false,
    extensions: [StarterKit.configure({ link: false, underline: false }), Underline, Image, Link.configure({ openOnClick: true, HTMLAttributes: { class: 'tiptap-link', rel: 'noopener noreferrer nofollow', target: '_blank' } })],
    content: html || '',
  }, [html])
  return <EditorContent editor={editor} className="vt-rich text-sm text-gray-300" />
}
