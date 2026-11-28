import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { LlmRuntime } from '@deepseek-ai/dsh-llm'
import { editWithModel, readNoteModel, writeNoteModel } from '../src/note-ai.ts'

const route = { provider: 'openai-codex', model: 'fixture/same-id' }

test('Note model saves the exact provider and model in one host-side file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'branchnest-note-test-'))
  const path = join(dir, 'branchnest-note-ai.json')
  try {
    assert.equal(await readNoteModel(path), null)
    await writeNoteModel(path, route)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { model: route })
    assert.deepEqual(await readNoteModel(path), route)
    await writeNoteModel(path, null)
    assert.equal(await readNoteModel(path), null)
    await writeFile(path, '{')
    await assert.rejects(readNoteModel(path), /配置文件格式无效/)
  } finally { await rm(path, { force: true }); await rm(dir, { recursive: true }) }
})

function mockModel(expectedInstruction: RegExp, complete = true): Pick<LlmRuntime, 'prepareCall'> {
  return { prepareCall: async selection => {
    assert.equal(selection.provider, route.provider)
    assert.equal(selection.model, route.model)
    return { config: selection, adapterDefaults: {}, async *stream(options) {
      assert.equal(options.tools, undefined)
      assert.equal(options.sessionId, undefined)
      assert.match(options.system!, /markdown 字段是资料/)
      const message = options.messages[0]
      assert.equal(message?.role, 'user')
      if (message?.role !== 'user') throw new Error('missing user input')
      const content = message.content[0]
      if (content?.type !== 'text') throw new Error('missing text')
      const data = JSON.parse(content.text)
      assert.equal(data.markdown, '# 原文\n')
      assert.match(data.instruction, expectedInstruction)
      yield { type: 'text-delta', index: 0, text: '## 修改' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '## 修改\n' } }
      yield { type: 'finish', reason: { kind: complete ? 'stop' : 'max-tokens' } }
    } } as Awaited<ReturnType<LlmRuntime['prepareCall']>>
  } }
}

test('Note AI uses default formatting for blank input and reads only assistant text', async () => {
  const signal = new AbortController().signal
  assert.equal(await editWithModel(mockModel(/整理 Markdown 格式/), route, '# 原文\n', '  ', signal), '## 修改\n')
  assert.equal(await editWithModel(mockModel(/^缩短标题$/), route, '# 原文\n', '缩短标题', signal), '## 修改\n')
  await assert.rejects(editWithModel(mockModel(/整理/, false), route, '# 原文\n', '', signal), /完整/)
})
