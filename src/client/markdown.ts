import type { ClipboardEvent } from 'react'
import Turndown from 'turndown'
import { tables } from 'turndown-plugin-gfm'

const ignored = 'script, style, template, noscript, img, svg, iframe, object, embed, audio, video'
const semantic = 'h1, h2, h3, h4, h5, h6, strong, b, em, i, del, s, ul, ol, blockquote, a[href], pre, code, table'
const hasText = (node: Element) => !!node.textContent?.trim()
const isHeader = (row: HTMLTableRowElement) => row.parentElement?.localName === 'thead' || Array.from(row.cells).every(cell => cell.localName === 'th')
const safeHref = (href: string) => !/[\x00-\x1f\x7f\\]/u.test(href) && /^(https?:\/\/|mailto:|#|\/(?!\/))/i.test(href)

const converter = new Turndown({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced', emDelimiter: '*', preformattedCode: true })
converter.use(tables)
converter.addRule('clipboardTableCell', {
  filter: ['th', 'td'],
  replacement(content, node) {
    const value = content.trim().replace(/[ \t]*\n+[ \t]*/g, ' ').replace(/(\\*)\|/g, (_, slashes: string) => slashes + (slashes.length % 2 ? '' : '\\') + '|')
    return `${node.previousElementSibling ? ' ' : '| '}${value} |`
  },
})
converter.addRule('clipboardStrike', { filter: ['del', 's'], replacement: content => content.trim() ? `~~${content}~~` : '' })
converter.addRule('clipboardPre', {
  filter: 'pre',
  replacement(_content, node) {
    const code = node.textContent ?? ''
    let size = 3
    for (const match of code.matchAll(/`+/g)) size = Math.max(size, match[0].length + 1)
    const fence = '`'.repeat(size)
    return `\n\n${fence}\n${code}${code.endsWith('\n') ? '' : '\n'}${fence}\n\n`
  },
})

/** Convert supported rich fragments; leave ordinary or unsupported clipboard data to the browser. */
export function htmlToMarkdown(html: string, document: Document = globalThis.document): string | undefined {
  const template = document.createElement('template')
  template.innerHTML = html
  const fragment = template.content
  fragment.querySelectorAll(ignored).forEach(node => node.remove())
  // VS Code / Cursor / Windsurf family puts a reliable IDE marker in the clipboard.
  // Turndown handles IDE-highlighted `<pre>` content correctly by extracting raw text,
  // so only reject when the marker is present — the source explicitly wants raw code.
  if (fragment.querySelector('meta[name="vscode-editor-data" i], [data-vscode-editor-data]')) return
  for (const anchor of fragment.querySelectorAll('a[href]')) {
    if (!safeHref(anchor.getAttribute('href') ?? '')) anchor.removeAttribute('href')
  }
  for (const span of fragment.querySelectorAll<HTMLSpanElement>('span[style]')) {
    if (!span.style || !hasText(span)) continue
    for (const name of [span.style.fontStyle === 'italic' ? 'em' : '', /^(bold|[6-9]00)$/.test(span.style.fontWeight) ? 'strong' : '']) {
      if (!name) continue
      const wrapper = span.ownerDocument.createElement(name)
      wrapper.append(...span.childNodes); span.append(wrapper)
    }
  }
  if (!Array.from(fragment.querySelectorAll(semantic)).some(hasText)) return
  for (const table of fragment.querySelectorAll('table')) {
    const rows = Array.from(table.rows), width = rows[0]?.cells.length ?? 0
    if (!width || table.querySelector('table, pre, ul, ol, blockquote') || rows.some((row, index) => row.cells.length !== width
      || (index > 0 && isHeader(row)) || Array.from(row.cells).some(cell => cell.colSpan !== 1 || cell.rowSpan !== 1))) return
    // The GFM plugin keeps headerless tables as HTML; synthesize a blank header instead.
    if (!isHeader(rows[0]!)) {
      const header = table.createTHead().insertRow()
      for (let i = 0; i < width; i++) header.append(table.ownerDocument.createElement('th'))
    }
    // Turndown otherwise treats empty cells as blank nodes before applying the GFM rule.
    for (const row of table.rows) for (const cell of row.cells) if (!hasText(cell)) cell.textContent = '\u200b'
    for (const container of [table, ...table.querySelectorAll('thead, tbody, tfoot, tr')]) {
      for (const child of Array.from(container.childNodes)) if (child.nodeType === 8 || (child.nodeType === 3 && !child.textContent?.trim())) child.remove()
    }
  }
  return converter.turndown(fragment).replace(/\u200b/g, '').trim() || undefined
}

/** Use the browser's edit transaction so native input, caret and Undo/Redo stay in sync. */
export function pasteMarkdown(event: ClipboardEvent<HTMLTextAreaElement>, onError: (message: string) => void): void {
  const field = event.currentTarget, doc = field.ownerDocument
  if (field.disabled || field.readOnly || doc.activeElement !== field
    || Array.from(event.clipboardData.types).some(type => type.toLowerCase() === 'vscode-editor-data')) return
  const html = event.clipboardData.getData('text/html')
  if (!html) return
  let markdown: string | undefined
  try { markdown = htmlToMarkdown(html, doc) } catch { return }
  if (!markdown) return
  const { value, selectionStart, selectionEnd, maxLength } = field
  if (maxLength >= 0 && value.length - (selectionEnd - selectionStart) + markdown.length > maxLength) {
    event.preventDefault(); onError(`粘贴后内容将超过 ${maxLength} 字符`); return
  }
  let inserted = false
  try { inserted = doc.execCommand?.('insertText', false, markdown) ?? false } catch { /* Native paste remains available. */ }
  if (inserted || field.value !== value) { event.preventDefault(); onError('') }
}

export async function copyMarkdown(markdown: string, html: string): Promise<void> {
  if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
    const item = new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([markdown], { type: 'text/plain' }) })
    try { return await navigator.clipboard.write([item]) } catch { /* Some clients allow only text clipboard writes. */ }
  }
  return navigator.clipboard.writeText(markdown)
}
