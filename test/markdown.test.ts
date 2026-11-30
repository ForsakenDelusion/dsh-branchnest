import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { htmlToMarkdown, pasteMarkdown } from '../src/client/markdown.ts'

const { window } = new JSDOM('<textarea></textarea>')
const doc = window.document as Document
const convert = (html: string) => htmlToMarkdown(html, doc)

test('converts meaningful rich text but leaves ordinary layout and IDE HTML alone', () => {
  assert.equal(convert('<h2>Title</h2><p>A <strong>bold</strong> and <i>italic</i> line.</p><blockquote><p>Quote</p></blockquote>'), '## Title\n\nA **bold** and *italic* line.\n\n> Quote')
  assert.equal(convert('<div><span style="color:red">x</span></div><div>  y</div>'), undefined)
  assert.equal(convert('<meta name="vscode-editor-data" content="{}"><pre>  code</pre>'), undefined)
  assert.equal(convert('<div><b></b><i> </i></div>'), undefined)
  // DSH-rendered code blocks carry colored spans; Turndown extracts raw text via textContent
  assert.equal(convert('<pre><code><span style="color:#569CD6">status</span></code></pre>'), '```\nstatus\n```', 'DSH-rendered code block must convert via Turndown')
})

test('preserves nested mixed lists with the width of their parent marker', () => {
  assert.equal(convert('<ol start="10"><li>Parent<ul><li>Child<ol><li>Leaf</li></ol></li></ul></li><li>Next</li></ol>'),
    '10.  Parent\n     -   Child\n         1.  Leaf\n11.  Next')
})

test('converts simple tables and preserves headerless data; complex tables pass through', () => {
  assert.equal(convert('<table><tr><th>Name</th><th>Report</th></tr><tr><td>A | B</td><td><b>OK</b><br>here</td></tr></table>'),
    '| Name | Report |\n| --- | --- |\n| A \\| B | **OK** here |')
  assert.equal(convert('<table><tr><td>one</td></tr></table>'), '|  |\n| --- |\n| one |')
  assert.equal(convert('<h2>Title</h2><table><tr><td colspan="2">merged</td></tr></table>'), undefined)
})

test('retains spaces at inline boundaries and does not wrap empty marks', () => {
  assert.equal(convert('<p>A<b> bold </b>word<i> </i>here<del></del> <span style="font-style:italic">more</span></p>'), 'A **bold** word here *more*')
})

test('retains code indentation and blank lines and picks safe delimiters', () => {
  assert.equal(convert('<pre><code>  foo\n\n\n  ```\n  bar</code></pre><p><code>`x`</code></p>'), '````\n  foo\n\n\n  ```\n  bar\n````\n\n`` `x` ``')
})

test('rejects unsafe and deceptive URLs without discarding visible link text', () => {
  assert.equal(convert('<h3>Links</h3><a href="javascript:alert(1)">js</a> <a href="jav&#9;ascript:foo">obfuscated</a> <a href="/&#92;external">external</a> <a href="//external">relative</a> <a href="data:,x">data</a> <a href="https://example.test/a b">good</a>'),
    '### Links\n\njs obfuscated external relative data [good](<https://example.test/a b>)')
})

function paste(html: string, { types = ['text/html', 'text/plain'], limit = 30, insert = false, failAfterInsert = false } = {}) {
  const field = doc.querySelector('textarea')!
  field.value = 'abCDxy'; field.maxLength = limit; field.focus(); field.setSelectionRange(2, 4)
  let prevented = 0, attempts = 0
  const errors: string[] = []
  doc.execCommand = (command, ui, text) => {
    ++attempts
    assert.equal(command, 'insertText'); assert.equal(ui, false)
    if (insert) field.setRangeText(text!, field.selectionStart, field.selectionEnd, 'end')
    if (failAfterInsert) throw Error('insertion threw')
    return insert
  }
  pasteMarkdown({ currentTarget: field, clipboardData: { types, getData: () => html }, preventDefault: () => { ++prevented } } as never,
    message => errors.push(message))
  return { prevented, attempts, errors, value: field.value, selection: [field.selectionStart, field.selectionEnd] }
}

test('native paste is not cancelled for IDE, layout HTML, or an unavailable edit command', () => {
  const unchanged = { prevented: 0, attempts: 0, errors: [], value: 'abCDxy', selection: [2, 4] }
  assert.deepEqual(paste('<pre>  code</pre>', { types: ['text/html', 'vscode-editor-data'] }), unchanged)
  assert.deepEqual(paste('<div>  code</div>'), unchanged)
  assert.deepEqual(paste('<b>bold</b>'), { ...unchanged, attempts: 1 })
})

test('rejects an oversized replacement before attempting any insertion', () => {
  const result = paste('<b>bold</b>', { limit: 11, insert: true })
  assert.deepEqual(result, { prevented: 1, attempts: 0, errors: ['粘贴后内容将超过 11 字符'], value: 'abCDxy', selection: [2, 4] })
})

test('cancels the default paste once the edit transaction handled the replacement', () => {
  const expected = { prevented: 1, attempts: 1, errors: [''], value: 'ab**bold**xy', selection: [10, 10] }
  assert.deepEqual(paste('<b>bold</b>', { limit: 12, insert: true }), expected)
  assert.deepEqual(paste('<b>bold</b>', { limit: 12, insert: true, failAfterInsert: true }), expected)
})
