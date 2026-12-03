/**
 * 商用级白板节点内联富文本编辑器（基于 TipTap + Markdown 双向无损序列化）：
 * - 支持 Markdown 实时输入规则（# 标题、**加粗**、*斜体*、`行内代码`、> 引用、- 列表、1. 列表、```代码块```）；
 * - 读写一体无跳动：点击正文即可直接输入，聚焦时在底部浮现极简格式条，失焦自动收起；
 * - 完美兼容中文输入法（IME composition 期间不触发外部覆盖），350ms 防抖自动保存 + 失焦立即保存；
 * - 底层仍以标准 Markdown 字符串持久化在 SQLite，与大纲、Markdown 导出抽屉完全互通。
 */

import { useEffect, useRef, useState } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { marked } from 'marked'
import DOMPurify from 'dompurify'

/** Markdown 字符串 -> 安全 HTML（供 TipTap 初始化） */
function mdToHtml(md: string): string {
  if (!md || !md.trim()) return ''
  try {
    const raw = marked.parse(md, { async: false, breaks: true, gfm: true }) as string
    return DOMPurify.sanitize(raw, {
      ALLOWED_TAGS: ['p', 'br', 'strong', 'b', 'em', 'i', 's', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'a', 'hr'],
      ALLOWED_ATTR: ['href', 'target', 'rel']
    })
  } catch {
    return `<p>${md.replace(/</g, '&lt;')}</p>`
  }
}

/** 轻量无损 DOM -> 标准 Markdown 序列化器 */
function serializeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent || ''
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return ''
  const el = node as HTMLElement
  const tag = el.tagName.toLowerCase()
  const children = () => Array.from(el.childNodes).map(serializeNode).join('')

  switch (tag) {
    case 'br': return '\n'
    case 'strong':
    case 'b': {
      const c = children()
      return c ? `**${c}**` : ''
    }
    case 'em':
    case 'i': {
      const c = children()
      return c ? `*${c}*` : ''
    }
    case 's':
    case 'del': {
      const c = children()
      return c ? `~~${c}~~` : ''
    }
    case 'code': {
      if (el.parentElement?.tagName.toLowerCase() === 'pre') return el.textContent || ''
      const c = el.textContent || ''
      return c ? `\`${c}\`` : ''
    }
    case 'pre': {
      const code = el.textContent || ''
      return `\`\`\`\n${code.replace(/\n$/, '')}\n\`\`\`\n\n`
    }
    case 'a': {
      const href = el.getAttribute('href') || ''
      const text = children() || href
      return href ? `[${text}](${href})` : text
    }
    case 'h1': return `# ${children().trim()}\n\n`
    case 'h2': return `## ${children().trim()}\n\n`
    case 'h3': return `### ${children().trim()}\n\n`
    case 'hr': return '---\n\n'
    case 'blockquote': {
      const inner = children().trim().split('\n').map((l) => `> ${l}`).join('\n')
      return `${inner}\n\n`
    }
    case 'ul': {
      const items = Array.from(el.children)
        .filter((c) => c.tagName.toLowerCase() === 'li')
        .map((li) => `- ${serializeNode(li).trim().replace(/\n/g, '\n  ')}`)
        .join('\n')
      return `${items}\n\n`
    }
    case 'ol': {
      const items = Array.from(el.children)
        .filter((c) => c.tagName.toLowerCase() === 'li')
        .map((li, i) => `${i + 1}. ${serializeNode(li).trim().replace(/\n/g, '\n   ')}`)
        .join('\n')
      return `${items}\n\n`
    }
    case 'li': return children().trim()
    case 'p': {
      const c = children()
      return c ? `${c}\n\n` : ''
    }
    default:
      return children()
  }
}

function htmlToMd(html: string): string {
  if (!html || html === '<p></p>') return ''
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const md = Array.from(doc.body.childNodes).map(serializeNode).join('')
    return md.replace(/\n{3,}/g, '\n\n').trim()
  } catch {
    return ''
  }
}

interface NoteRichEditorProps {
  value: string
  placeholder?: string
  onChange: (nextMd: string) => void
  onOpenExternal?: (url: string) => void
}

export function NoteRichEditor({
  value,
  placeholder = '点击直接输入，支持 Markdown 快捷键（# 标题、**加粗**、- 列表、`代码`）…',
  onChange,
  onOpenExternal
}: NoteRichEditorProps) {
  const [focused, setFocused] = useState(false)
  const lastCommittedRef = useRef(value)
  const composingRef = useRef(false)
  const saveTimerRef = useRef<number | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] }
      })
    ],
    content: mdToHtml(value),
    editorProps: {
      attributes: {
        class: 'cb-tiptap-content',
        'data-placeholder': placeholder
      },
      handleDOMEvents: {
        compositionstart: () => { composingRef.current = true; return false },
        compositionend: () => { composingRef.current = false; return false }
      },
      handleClick: (_view, _pos, event) => {
        const a = (event.target as HTMLElement | null)?.closest('a')
        if (a && a.getAttribute('href') && (event.metaKey || event.ctrlKey || !focused)) {
          event.preventDefault()
          onOpenExternal?.(a.getAttribute('href')!)
          return true
        }
        return false
      }
    },
    onFocus: () => setFocused(true),
    onBlur: ({ editor: ed }) => {
      setFocused(false)
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      const next = htmlToMd(ed.getHTML())
      if (next !== lastCommittedRef.current) {
        lastCommittedRef.current = next
        onChangeRef.current(next)
      }
    },
    onUpdate: ({ editor: ed }) => {
      if (composingRef.current) return
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null
        const next = htmlToMd(ed.getHTML())
        if (next !== lastCommittedRef.current) {
          lastCommittedRef.current = next
          onChangeRef.current(next)
        }
      }, 350)
    }
  })

  // 仅当外部（例如弹窗编辑或撤销）改变了 value 且当前未聚焦时才同步回编辑器
  useEffect(() => {
    if (!editor) return
    if (value === lastCommittedRef.current) return
    lastCommittedRef.current = value
    if (!editor.isFocused) {
      editor.commands.setContent(mdToHtml(value), { emitUpdate: false })
    }
  }, [editor, value])

  // 卸载前若防抖保存队列里仍有未落盘的改动，立即同步提交，防止快速切白板丢字
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
        if (editor) {
          const next = htmlToMd(editor.getHTML())
          if (next !== lastCommittedRef.current) {
            lastCommittedRef.current = next
            onChangeRef.current(next)
          }
        }
      }
    }
  }, [editor])

  const isEmpty = !editor || editor.isEmpty

  return (
    <div
      className={`cb-rich-wrap nodrag nowheel ${focused ? 'is-focused' : ''} ${isEmpty ? 'is-empty' : ''}`}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={() => {
        if (editor && !editor.isFocused) editor.commands.focus('end')
      }}
    >
      {isEmpty && <span className="cb-rich-placeholder">{placeholder}</span>}
      <EditorContent editor={editor} />

      {/* 极简内联格式条：仅在编辑器获得焦点时柔和呈现，不占用常态视觉空间 */}
      {focused && editor && (
        <div className="cb-rich-bar" onMouseDown={(e) => e.preventDefault()}>
          <button
            type="button"
            className={editor.isActive('bold') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleBold().run()}
            title="加粗 (⌘B)"
          >
            <b>B</b>
          </button>
          <button
            type="button"
            className={editor.isActive('italic') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleItalic().run()}
            title="斜体 (⌘I)"
          >
            <i>I</i>
          </button>
          <button
            type="button"
            className={editor.isActive('strike') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleStrike().run()}
            title="删除线"
          >
            <s>S</s>
          </button>
          <button
            type="button"
            className={editor.isActive('code') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleCode().run()}
            title="行内代码"
          >
            {'</>'}
          </button>
          <span className="cb-rich-sep" />
          <button
            type="button"
            className={editor.isActive('heading', { level: 2 }) ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            title="小标题"
          >
            H2
          </button>
          <button
            type="button"
            className={editor.isActive('bulletList') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleBulletList().run()}
            title="无序列表"
          >
            •
          </button>
          <button
            type="button"
            className={editor.isActive('blockquote') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
            title="引用"
          >
            “
          </button>
          <button
            type="button"
            className={editor.isActive('codeBlock') ? 'active' : ''}
            onClick={() => editor.chain().focus().toggleCodeBlock().run()}
            title="代码块"
          >
            {'{}'}
          </button>
        </div>
      )}
    </div>
  )
}
