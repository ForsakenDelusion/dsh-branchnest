import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { CanvasApi } from './api.ts'

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
/** Elements that own their own gesture handling: a selection inside one is not an answer quote. */
const NOT_A_QUOTE = 'input, textarea, select, [contenteditable="true"], .pc-root, .pc-branch-surface, .pc-branch-chip'
/** Conversation containers rendered by the native chat surface. */
const CONVERSATION = '[data-conversation-scroll], [data-conversation-content]'

/** Workspace rows carry the membership the branch endpoint validates. */
type WorkspaceLookup = { list: { getSnapshot(): { items: readonly { workspaceId: string; sessionIds: readonly string[] }[] } } }

/** Resolve the project that owns a session, or undefined for a detached conversation. */
export function workspaceOf(workspaceSource: WorkspaceLookup | undefined, sessionId: string): string | undefined {
  return workspaceSource?.list.getSnapshot().items.find(row => row.sessionIds.includes(sessionId))?.workspaceId
}

/**
 * Create one anchored branch from an answer selection and open it as a normal conversation.
 * @param source - canvas endpoints, native navigation, and the conversation this selection came from.
 */
export async function branchFromSelection(source: {
  api: CanvasApi; openSession: (sessionId: string) => void
  workspaces: WorkspaceLookup | undefined; sessionId: string
}, quote: string, question: string): Promise<void> {
  const workspaceId = workspaceOf(source.workspaces, source.sessionId)
  if (workspaceId === undefined) throw new Error('当前对话不属于任何项目，无法创建分支')
  const { messages } = await source.api.messages(workspaceId, source.sessionId)
  // A durable anchor points at the exact message the selection came from, not merely at its text.
  const message = messages.findLast(item => item.role === 'assistant' && !item.live && item.text.includes(quote))
  if (message === undefined) throw new Error('没有找到包含所选文字的回答，请重新选择')
  const { sessionId } = await source.api.start(workspaceId, crypto.randomUUID(), question,
    { sessionId: source.sessionId, seq: message.seq, quote, messageHash: message.hash }, source.sessionId)
  source.openSession(sessionId)
}

type BranchInjected = { branch(quote: string, question: string): Promise<void> }
type Point = { left: number; top: number; quote: string }

/**
 * Offer "ask from this selection" inside every native conversation.
 * Rendered over the composer and portalled to the document so the panel is never clipped.
 */
export function SelectionBranchLayer({ branch }: PropsRuntime<'conversation.input.overlay'> & BranchInjected) {
  const [point, setPoint] = useState<Point | null>(null), [open, setOpen] = useState(false)
  const [question, setQuestion] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  // Opening the panel must survive the selection collapse its own pointer press causes.
  const holdUntil = useRef(0)
  const hide = () => { setOpen(false); setPoint(null); setQuestion(''); setError('') }
  useEffect(() => {
    const inspect = () => {
      if (open || Date.now() < holdUntil.current) return
      const selection = document.getSelection()
      if (selection === null || selection.isCollapsed || selection.rangeCount === 0) { setPoint(null); return }
      const quote = selection.toString().trim()
      const node = selection.anchorNode ?? null
      const element = node instanceof Element ? node : node?.parentElement ?? null
      if (!quote || quote.length > 6000 || element === null
        || element.closest(NOT_A_QUOTE) !== null || element.closest(CONVERSATION) === null) { setPoint(null); return }
      const rect = selection.getRangeAt(0).getBoundingClientRect()
      if (!rect.width && !rect.height) { setPoint(null); return }
      setPoint({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 280)),
        top: Math.min(rect.bottom + 8, window.innerHeight - 180), quote })
    }
    const later = () => { window.setTimeout(inspect, 0) }
    const pointerUp = (event: PointerEvent) => { if (event.button === 0) later() }
    const keyUp = (event: KeyboardEvent) => { if (event.shiftKey || event.key === 'Shift') later() }
    document.addEventListener('pointerup', pointerUp, true)
    document.addEventListener('keyup', keyUp, true)
    document.addEventListener('selectionchange', later)
    return () => {
      document.removeEventListener('pointerup', pointerUp, true)
      document.removeEventListener('keyup', keyUp, true)
      document.removeEventListener('selectionchange', later)
    }
  }, [open])
  useEffect(() => { if (open) field.current?.focus({ preventScroll: true }) }, [open])
  const submit = async () => {
    if (busy || point === null || !question.trim()) return
    setBusy(true); setError('')
    try {
      await branch(point.quote, question.trim())
      document.getSelection()?.removeAllRanges()
      hide()
    } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }
  if (point === null) return null
  const layer = open
    ? <div className="pc-branch-surface" role="group" aria-label="引用选区并开分支" style={{ left: point.left, top: point.top }}
      onPointerDown={event => event.stopPropagation()}>
      <p className="pc-branch-quote" title={point.quote}>{point.quote}</p>
      <textarea ref={field} rows={2} maxLength={12000} value={question} disabled={busy} aria-label="追问内容"
        placeholder="就这段内容追问，会创建一个新分支…" onChange={event => setQuestion(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') { event.stopPropagation(); hide() }
          else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit() }
        }}/>
      <footer>
        <button type="button" className="pc-primary" disabled={busy || !question.trim()} onClick={() => void submit()}>{busy ? '创建中…' : '开分支'}</button>
        <button type="button" disabled={busy} onClick={hide}>取消</button>
      </footer>
      {error && <p className="pc-branch-error" role="alert">{error}</p>}
    </div>
    : <button type="button" className="pc-branch-chip" style={{ left: point.left, top: point.top }}
      aria-label="引用选区并开分支" title="就选中的内容追问，创建一个新分支"
      onPointerDown={event => { event.preventDefault(); holdUntil.current = Date.now() + 600; setOpen(true) }}>追问并开分支</button>
  return createPortal(layer, document.body)
}

/**
 * Mount the selection affordance inside the native conversation's composer overlay.
 * @param ctx - client context carrying Slots, Workspaces, and the canvas connection.
 * @param api - canvas endpoints behind the branch panel.
 * @param openSession - native navigation used once the branch exists.
 */
export function registerBranchSelection(ctx: Context, api: CanvasApi, openSession: (sessionId: string) => void): void {
  const workspaces = ctx.get('workspaces') as WorkspaceLookup | undefined
  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay',
    id: 'project-canvas-branch',
    order: 4,
    inject: (sessionId): BranchInjected => ({
      branch: (quote, question) => branchFromSelection({ api, openSession, workspaces, sessionId }, quote, question),
    }),
  }, SelectionBranchLayer))
}
