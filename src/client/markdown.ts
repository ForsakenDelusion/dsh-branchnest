import type { ClipboardEvent } from 'react'

/** Leave plain-text paste to the browser; replace the selected range for rich paste. */
export function pasteMarkdown(event: ClipboardEvent<HTMLTextAreaElement>, onChange: (value: string) => void, onError: (message: string) => void): void {
  const field = event.currentTarget
  const html = event.clipboardData.getData('text/html')
  if (!html || field.disabled || field.readOnly) return
  const markdown = htmlToMarkdown(html)
  if (!markdown) return
  event.preventDefault()
  const { value, selectionStart, selectionEnd, maxLength } = field
  const next = value.slice(0, selectionStart) + markdown + value.slice(selectionEnd)
  if (maxLength >= 0 && next.length > maxLength) { onError(`粘贴后内容将超过 ${maxLength} 字符`); return }
  onError('')
  onChange(next)
  queueMicrotask(() => field.setSelectionRange(selectionStart + markdown.length, selectionStart + markdown.length))
}

export function htmlToMarkdown(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const render = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
    if (!(node instanceof HTMLElement)) return Array.from(node.childNodes).map(render).join('')
    const tag = node.tagName.toLowerCase()
    if (['script', 'style', 'template', 'noscript'].includes(tag)) return ''
    let content = Array.from(node.childNodes).map(render).join('')
    if (tag === 'span' && /^(bold|[6-9]00)$/.test(node.style.fontWeight) && content.trim()) content = content.replace(/^(\s*)(.*?)(\s*)$/s, '$1**$2**$3')
    if (tag === 'span' && node.style.fontStyle === 'italic' && content.trim()) content = content.replace(/^(\s*)(.*?)(\s*)$/s, '$1*$2*$3')
    if (/^h[1-6]$/.test(tag)) return `${'#'.repeat(Number(tag[1]))} ${content.trim()}\n\n`
    if (tag === 'p' || tag === 'div') return `${content.trim()}\n\n`
    if (tag === 'br') return '\n'
    if (tag === 'strong' || tag === 'b') return `**${content.trim()}**`
    if (tag === 'em' || tag === 'i') return `*${content.trim()}*`
    if (tag === 'del' || tag === 's') return `~~${content.trim()}~~`
    if (tag === 'code' && node.parentElement?.tagName.toLowerCase() !== 'pre') return `\`${content}\``
    if (tag === 'pre') return `\n\n\`\`\`\n${node.textContent ?? ''}\n\`\`\`\n\n`
    if (tag === 'blockquote') return content.split('\n').filter(Boolean).map(line => `> ${line}`).join('\n') + '\n\n'
    if (tag === 'a') { const href = node.getAttribute('href'); return href && /^(https?:|mailto:|#|\/(?!\/))/i.test(href) ? `[${content.trim()}](<${href.replace(/[<>\s]/g, encodeURIComponent)}>)` : content }
    if (tag === 'ul' || tag === 'ol') {
      let index = 0
      return Array.from(node.children).map(child => `${tag === 'ol' ? `${++index}.` : '-'} ${render(child).trim()}`).join('\n') + '\n\n'
    }
    if (tag === 'li') return content
    return content
  }
  return render(doc.body).replace(/\n{3,}/g, '\n\n').trim()
}

export async function copyMarkdown(markdown: string, html: string): Promise<void> {
  if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
    const item = new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([markdown], { type: 'text/plain' }) })
    try { return await navigator.clipboard.write([item]) } catch { /* Some clients allow only text clipboard writes. */ }
  }
  return navigator.clipboard.writeText(markdown)
}
