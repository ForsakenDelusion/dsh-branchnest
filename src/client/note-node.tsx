import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ContextPlan, NoteCard, Position } from '../model.ts'
import { cardGesture } from './card-gesture.ts'
import { focusCardBody, selectCardBody } from './card-selection.ts'
import type { CanvasApi, Composer, NoteModels } from './api.ts'
import { CardComposer } from './ask-dock.tsx'
import type { ComposerAction } from './ask-dock.tsx'
import { copyMarkdown, pasteMarkdown } from './markdown.ts'
import { SourceAction } from './source-action.tsx'
import type { BranchPreset } from '../presets.ts'
import type { Anchor } from '../model.ts'

const labels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '参考注释' }
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
const modelKey = (model: { provider: string; model: string }) => JSON.stringify([model.provider, model.model])
export function NoteNode({ note, zoom, focused, near, composer, sourceTitle, loadPreview, linkTarget, fresh, onLinkDrag, onSaveNote, onAssist,
  noteModels, noteModelBusy, noteModelError, onLoadModels, onSaveModel, onEditingChange,
  onFocus, onPosition, onPositionEnd, onReveal, onCompose, onCloseCompose, onSubmitCompose }: {
  note: NoteCard; zoom: number; focused: boolean; near: boolean; composer?: Composer; sourceTitle?: string; loadPreview?(exclude: string[]): Promise<ContextPlan>;
  linkTarget?: boolean; fresh?: boolean; onLinkDrag?(event: import('react').PointerEvent): void;
  onSaveNote(text: string): Promise<void>; onAssist: CanvasApi['assistNote']; onEditingChange(active: boolean): void;
  noteModels: NoteModels | null; noteModelBusy: boolean; noteModelError: string;
  onLoadModels(): Promise<void>; onSaveModel: CanvasApi['saveNoteModel'];
  onFocus(): void; onPosition(p: Position): void; onPositionEnd(p: Position): void; onReveal(id: string): void;
  onCompose(): void; onCloseCompose(): void;
  onSubmitCompose(action: ComposerAction, text: string, operationId: string, exclude: string[], preset?: BranchPreset, anchor?: Anchor): Promise<void>
}) {
  const p = note.position
  const [editing, setEditing] = useState(false), [draft, setDraft] = useState(note.text)
  const [saving, setSaving] = useState(false), [error, setError] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), copyVersion = useRef(0)
  const invalidateCopy = () => { ++copyVersion.current; clearTimeout(copyTimer.current) }
  const [instruction, setInstruction] = useState(''), [assistPreview, setAssistPreview] = useState<string | null>(null)
  const [assisting, setAssisting] = useState(false)
  const [expanded, setExpanded] = useState<HTMLElement | null>(null)
  const editor = useRef<HTMLTextAreaElement>(null), body = useRef<HTMLDivElement>(null)
  const article = useRef<HTMLElement>(null), overlay = useRef<HTMLDivElement>(null), expandButton = useRef<HTMLButtonElement>(null)
  const original = useRef(note.text), text = useRef(note.text), submitting = useRef(false), alive = useRef(true)
  const composing = useRef(false), pendingExit = useRef(false), readingTop = useRef(0)
  const assistRequest = useRef<AbortController | null>(null)
  const caret = useRef({ start: 0, end: 0 }), notifyEditing = useRef(onEditingChange)
  notifyEditing.current = onEditingChange
  const groups = noteModels?.catalog.groups ?? []
  const selected = noteModels?.model
  const selectedMissing = !!selected && !groups.some(group => group.id === selected.provider && group.models.some(item => item.id === selected.model))
  const resetAssist = () => {
    assistRequest.current?.abort(); assistRequest.current = null
    setAssisting(false); setAssistPreview(null); setInstruction('')
  }
  const finishEdit = () => { resetAssist(); setEditing(false) }
  const startEdit = () => {
    if (editing || submitting.current) return
    invalidateCopy(); setCopyStatus('')
    const quote = window.getSelection()?.toString() ?? '', index = quote ? note.text.indexOf(quote) : -1
    caret.current = index < 0 ? { start: note.text.length, end: note.text.length } : { start: index, end: index + quote.length }
    readingTop.current = body.current?.scrollTop ?? 0
    original.current = note.text; text.current = note.text
    setDraft(note.text); setError(''); setEditing(true)
    void onLoadModels()
  }
  const cancel = () => {
    if (submitting.current) return
    pendingExit.current = false; text.current = note.text
    resetAssist()
    setDraft(note.text); setError(''); setEditing(false)
  }
  const save = async () => {
    if (!editing || submitting.current) return
    if (composing.current) { pendingExit.current = true; return }
    pendingExit.current = false
    const value = text.current.trim()
    if (value === original.current.trim()) { finishEdit(); setError(''); return }
    if (!value) { setError('笔记不能为空，按 Esc 可恢复原文。'); return }
    submitting.current = true; setSaving(true); setError('')
    try { await onSaveNote(value); if (alive.current) finishEdit() }
    catch (e) { if (alive.current) setError(`未能保存，修改仍保留在这里。${errorText(e)}`) }
    finally { submitting.current = false; if (alive.current) setSaving(false) }
  }
  const saveRef = useRef(save); saveRef.current = save
  useEffect(() => { alive.current = true; return () => { alive.current = false; invalidateCopy(); assistRequest.current?.abort(); notifyEditing.current(false) } }, [])
  useEffect(() => { notifyEditing.current(editing || saving || !!expanded) }, [editing, saving, expanded])
  const toggleExpanded = () => {
    readingTop.current = (editing ? editor.current : body.current)?.scrollTop ?? 0
    setExpanded(current => current ? null : article.current?.closest<HTMLElement>('.pc-root') ?? null)
  }
  useEffect(() => {
    if (!expanded) return
    const siblings = Array.from(expanded.children).filter((element): element is HTMLElement => element instanceof HTMLElement && element !== overlay.current)
    const previous = siblings.map(element => element.inert)
    siblings.forEach(element => { element.inert = true })
    expandButton.current?.focus({ preventScroll: true })
    return () => {
      siblings.forEach((element, index) => { element.inert = previous[index]! })
      expandButton.current?.focus({ preventScroll: true })
    }
  }, [expanded])
  useEffect(() => {
    if (!editing) {
      if (body.current) body.current.scrollTop = readingTop.current
      if (expanded) expandButton.current?.focus({ preventScroll: true })
      return
    }
    editor.current?.focus({ preventScroll: true })
    editor.current?.setSelectionRange(caret.current.start, caret.current.end)
    if (editor.current) editor.current.scrollTop = readingTop.current
    // The AI prompt sits inside this card; only a press outside the card ends editing.
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !article.current?.contains(event.target)) void saveRef.current()
    }
    // Canvas panning prevents native blur, so capture the outside press as well.
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [editing, expanded])
  const card = <article ref={article} className={`pc-card pc-note${focused ? ' pc-focused' : ''}${near ? ' pc-near' : ''}${composer ? ' pc-ask-open' : ''}${linkTarget ? ' pc-link-target' : ''}${editing ? ' pc-note-editing' : ''}${fresh && !expanded ? ' pc-card-fresh' : ''}`} data-note-id={note.id}
    style={expanded ? { left: 0, top: 0, width: '100%', height: '100%' } : { left: p.x, top: p.y, width: p.width, height: p.collapsed ? 48 : p.height }} onPointerDown={onFocus}
    onKeyDownCapture={event => selectCardBody(event, body.current)} onKeyDown={event => {
      if (!editing || event.nativeEvent.isComposing) return
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel() }
      else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void saveRef.current() }
    }}>
    <div className="pc-card-surface">
      <header className="pc-card-header" onPointerDown={e => { if (!expanded) cardGesture(e, 'move', p, zoom, onFocus, onPosition, onPositionEnd) }}>
        <strong>Note</strong>
        {saving && <small className="pc-note-status" role="status">保存中…</small>}
        {!expanded && <>
          <SourceAction title={sourceTitle ?? '来源卡片'} quote={note.anchor?.quote} onClick={() => onReveal(note.parentId)}/>
          {onLinkDrag && <button className="pc-link-handle" title="拖到另一张卡片，把它的内容加入本卡上下文" aria-label="拖拽添加上下文" onPointerDown={onLinkDrag}>⇢</button>}
          <button aria-label={p.collapsed ? '展开笔记' : '收起笔记'} onClick={() => onPositionEnd({ ...p, collapsed: !p.collapsed })}>{p.collapsed ? '＋' : '−'}</button>
        </>}
        {!editing && (!p.collapsed || expanded) && <button type="button" aria-label="复制笔记" title="复制笔记（HTML 和 Markdown）" onClick={async () => {
          if (!body.current) return
          const html = body.current.cloneNode(true) as HTMLElement
          html.querySelectorAll('button, [role="button"]').forEach(element => element.remove())
          invalidateCopy(); setCopyStatus('')
          const version = copyVersion.current
          let status = '已复制'
          try { await copyMarkdown(note.text, html.innerHTML) }
          catch { status = '复制失败' }
          if (version !== copyVersion.current) return
          setCopyStatus(status)
          copyTimer.current = setTimeout(() => setCopyStatus(''), 2000)
        }}>⧉</button>}
        {copyStatus && <small className="pc-note-status" role="status">{copyStatus}</small>}
        {editing && <button aria-label="完成编辑" title="保存并退出编辑" onClick={() => void saveRef.current()}>完成</button>}
        <button ref={expandButton} aria-label={expanded ? '退出全屏' : '全屏阅读笔记'} title={expanded ? '退出全屏（Esc）' : '全屏阅读笔记'} onClick={toggleExpanded}>{expanded ? '↙' : '⛶'}</button>
      </header>
      {error && <p className="pc-note-error" role="alert">{error}</p>}
      {(!p.collapsed || expanded) && <>
        {editing ? <textarea ref={editor} className="pc-note-input pc-scroll" value={draft} maxLength={12000} spellCheck={false}
          aria-label="笔记正文（Markdown）" aria-invalid={!!error} readOnly={saving || assisting || assistPreview !== null}
          onPaste={event => { if (!composing.current) pasteMarkdown(event, setError) }}
          onChange={e => { text.current = e.target.value; setDraft(e.target.value) }}
          onCompositionStart={() => { composing.current = true }} onCompositionEnd={e => {
            composing.current = false; text.current = e.currentTarget.value; setDraft(e.currentTarget.value)
            if (pendingExit.current) void saveRef.current()
          }}/>
          : <div ref={body} className="pc-note-body pc-scroll pc-markdown" title="双击编辑" onDoubleClick={startEdit}
            tabIndex={0} data-pc-select-scope="" aria-label="笔记正文" onPointerDown={focusCardBody}>
            <MarkdownText text={note.text} labels={labels}/>
          </div>}
        {editing && <div className="pc-note-assist">
          <input value={instruction} maxLength={12000} onChange={event => setInstruction(event.target.value)} placeholder="告诉 AI 怎么修改（留空默认整理格式）" aria-label="AI 修改提示词" disabled={assisting || saving}/>
          <select value={selected ? modelKey(selected) : ''} aria-label="AI 模型（所有笔记共用）" title="所有笔记共用，选择后自动保存"
            disabled={!noteModels || noteModelBusy || assisting || saving} onChange={event => {
              const key = event.target.value
              const model = groups.flatMap(group => group.models.map(item => ({ provider: group.id, model: item.id }))).find(item => modelKey(item) === key)
              if (!key || model) void onSaveModel(model ?? null).catch(() => { /* shown below */ })
            }}>
            <option value="">使用 DSH 默认模型{noteModels ? ` · ${noteModels.catalog.default.model}` : ''}</option>
            {selectedMissing && selected && <option value={modelKey(selected)} disabled>{selected.provider} / {selected.model}（不可用）</option>}
            {groups.map(group => <optgroup key={group.id} label={group.name}>
              {group.models.map(item => <option key={item.id} value={modelKey({ provider: group.id, model: item.id })}>{item.name}</option>)}
            </optgroup>)}
          </select>
          <button type="button" disabled={noteModelBusy || selectedMissing || assisting || saving || !draft.trim()} onClick={async () => {
            if (assistRequest.current) return
            const request = new AbortController(); assistRequest.current = request
            setAssisting(true); setAssistPreview(null); setError('')
            try {
              const result = await onAssist(text.current, instruction, request.signal)
              if (!request.signal.aborted) setAssistPreview(result.markdown)
            } catch (e) { if (!request.signal.aborted) setError(`AI 修改失败：${errorText(e)}`) }
            finally { if (assistRequest.current === request) { assistRequest.current = null; setAssisting(false) } }
          }}>{assisting ? '处理中…' : 'AI 修改'}</button>
          {noteModelBusy && <small role="status">正在读取或保存全局模型…</small>}
          {noteModelError && <small role="alert">{noteModelError} <button type="button" onClick={() => void onLoadModels()}>重试</button></small>}
          {noteModels?.catalog.failures.length ? <small title={noteModels.catalog.failures.map(failure => `${failure.name}：${failure.message}`).join('\n')}>部分提供商的模型列表无法加载 <button type="button" disabled={noteModelBusy} onClick={() => void onLoadModels()}>重试</button></small> : null}
          {assistPreview !== null && <div className="pc-note-assist-preview">
            <div className="pc-markdown" aria-label="AI 修改预览"><MarkdownText text={assistPreview} labels={labels}/></div>
            <div>
              <button type="button" disabled={saving} onClick={() => { text.current = assistPreview; setDraft(assistPreview); setAssistPreview(null) }}>采用修改</button>
              <button type="button" onClick={() => setAssistPreview(null)}>放弃</button>
            </div>
          </div>}
        </div>}
        {!expanded && <div className="pc-resize" title="调整卡片大小" onPointerDown={e => cardGesture(e, 'resize', p, zoom, onFocus, onPosition, onPositionEnd)} />}
      </>}
    </div>
    {!expanded && !p.collapsed && !editing && <CardComposer open={!!composer} near={near} loadPreview={loadPreview} onOpen={onCompose} onClose={onCloseCompose} onSubmit={onSubmitCompose} />}
  </article>
  return expanded ? createPortal(<div ref={overlay} className="pc-note-fullscreen" role="dialog" aria-modal="true" aria-label="笔记阅读"
    onPointerDown={event => event.stopPropagation()} onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); toggleExpanded() }
      if (event.key !== 'Tab') return
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),textarea:not(:disabled),input:not(:disabled),select:not(:disabled),a[href]'))
      const first = controls[0], last = controls.at(-1)
      if (!first || !last) { event.preventDefault(); return }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }}><div className="pc-note-reader">{card}</div></div>, expanded) : card
}
