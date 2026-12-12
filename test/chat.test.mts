// How the chat folds a transcript: runs of tool calls, their summary line, and where the plan goes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TranscriptItem } from '../shared/protocol.ts'
import { chatRows, endedTurn, endOutOfView, lineStats, statsText, summarize, summaryText, type CallData } from '../shared/chat.mts'
import { agentStatus as agentState } from '../shared/agent-view.mts'

let n = 0
const at = '2026-01-01T10:00:00Z'
const user = (text: string): TranscriptItem => ({ k: 'user', id: `u${++n}`, at, text })
const say = (text: string): TranscriptItem => ({ k: 'assistant', id: `m${++n}`, at, text })
const tool = (name: string, args: Record<string, unknown> = {}, id = `t${++n}`): TranscriptItem => ({ k: 'tool', id, at, name, tool: name, summary: '', args })
const ok = (id: string, text = 'ok', images?: string[]): TranscriptItem => ({ k: 'result', id, at, ok: true, text, ...(images ? { images } : {}) })
const fail = (id: string, text = 'exit 1'): TranscriptItem => ({ k: 'result', id, at, ok: false, text })
const turn = (): TranscriptItem => ({ k: 'turn', id: `turn${++n}`, at, ms: 1000 })
/** A tool call and its result. */
const run = (name: string, args: Record<string, unknown> = {}, res: 'ok' | 'fail' | 'none' = 'ok'): TranscriptItem[] => {
  const t = tool(name, args)
  return res === 'none' ? [t] : [t, res === 'ok' ? ok(t.id) : fail(t.id)]
}
const call = (tool: string, args: Record<string, unknown> = {}, result?: CallData['result']): CallData => ({ id: `c${++n}`, name: tool, tool, summary: '', args, result })
const kinds = (items: TranscriptItem[], live?: Parameters<typeof chatRows>[1]) => chatRows(items, live).rows.map((r) => (r.k === 'tools' || r.k === 'agents' ? `${r.k}:${r.calls.length}` : r.k))

test('calls between two texts fold into one run; text splits runs', () => {
  const items = [user('go'), ...run('Bash'), ...run('Read', { file_path: '/a' }), say('half way'), ...run('Edit'), say('done'), turn()]
  assert.deepEqual(kinds(items), ['user', 'tools:2', 'assistant', 'tools:1', 'assistant', 'turn'])
})

test('task list calls are not shown and do not split a run', () => {
  const t = tool('TaskCreate', { subject: 'Step one' })
  const items = [user('go'), ...run('Bash'), t, ok(t.id, 'Task #1 created'), ...run('Bash'), say('ok'), turn()]
  assert.deepEqual(kinds(items), ['user', 'tools:2', 'assistant', 'plan', 'turn'])
})

test('subagents are cards that split a run; parallel ones share a row', () => {
  const items = [user('go'), ...run('Bash'), ...run('Agent', { description: 'a' }), ...run('Task', { description: 'b' }), ...run('Read'), say('x')]
  assert.deepEqual(kinds(items), ['user', 'tools:1', 'agents:2', 'tools:1', 'assistant'])
})

test('a question stays its own line', () => {
  const items = [user('go'), ...run('Bash'), ...run('AskUserQuestion'), ...run('Bash')]
  assert.deepEqual(kinds(items), ['user', 'tools:1', 'ask', 'tools:1'])
})

test('a run keeps its id as calls are added', () => {
  const first = tool('Bash', {}, 'first')
  const a = chatRows([user('go'), first]).rows[1]
  const b = chatRows([user('go'), first, ok('first'), ...run('Read')]).rows[1]
  assert.equal(a.id, b.id)
})

test('summary: kinds in order of first use, files by name, edits summed per file', () => {
  const s = summarize([
    call('Bash'),
    call('Read', { file_path: '/x/a.ts' }),
    call('Bash'),
    call('Edit', { file_path: '/x/server.ts', old_string: 'a\nb\n', new_string: 'a\nc\nd\n' }),
    call('Edit', { file_path: '/x/server.ts', old_string: 'x\n', new_string: 'x\ny\n' }),
    call('Read', { file_path: '/x/b.ts' })
  ])
  assert.equal(summaryText(s), 'Ran 2 commands, read 2 files, edited server.ts +3 −1')
})

test('summary: several files, writes, a single read', () => {
  const s = summarize([
    call('Write', { file_path: '/x/a.ts', content: 'one\ntwo\n' }),
    call('Write', { file_path: '/x/b.ts', content: 'three' }),
    call('Read', { file_path: '/x/c.md' })
  ])
  assert.equal(summaryText(s), 'Wrote 2 files +3, read c.md')
})

test('summary: past three kinds the rest is counted as actions', () => {
  const s = summarize([call('Bash'), call('Read'), call('Grep'), call('WebFetch'), call('WebFetch'), call('mcp__x__y')])
  assert.equal(summaryText(s), 'Ran 1 command, read a file, searched the code, and 3 more actions')
})

test('summary: four kinds are all named', () => {
  const s = summarize([call('Bash'), call('Read'), call('Grep'), call('Grep'), call('WebSearch')])
  assert.equal(summaryText(s), 'Ran 1 command, read a file, searched the code twice, searched the web')
})

test('summary: failed calls are counted, running ones are not', () => {
  const s = summarize([
    call('Bash', {}, { ok: true, text: '' }),
    call('Bash', {}, { ok: false, text: 'exit 1' }),
    call('Bash', {}, { ok: false, text: 'exit 2' }),
    call('Bash')
  ])
  assert.equal(s.failed, 2)
  assert.equal(summaryText(s), 'Ran 4 commands, 2 failed')
})

test('summary: images of the run, in order', () => {
  const s = summarize([call('Read', {}, { ok: true, text: '', images: ['a.png'] }), call('Bash'), call('Read', {}, { ok: true, text: '', images: ['b.png', 'c.png'] })])
  assert.deepEqual(s.images, ['a.png', 'b.png', 'c.png'])
})

test('line counts: edits, multi-edits, writes; a trailing newline is not a line', () => {
  assert.deepEqual(lineStats(call('Edit', { old_string: 'a\nb\nc', new_string: 'a\nB\nc\nd' })), { add: 2, del: 1 })
  assert.deepEqual(
    lineStats(call('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b' }, { old_string: '', new_string: 'x\ny\n' }] })),
    { add: 3, del: 1 }
  )
  assert.deepEqual(lineStats(call('Write', { content: 'one\ntwo\n' })), { add: 2, del: 0 })
  assert.deepEqual(lineStats(call('Write', { content: '' })), { add: 0, del: 0 })
  assert.equal(lineStats(call('Bash')), null)
  assert.equal(statsText({ add: 4, del: 0 }), '+4')
  assert.equal(statsText({ add: 0, del: 3 }), '−3')
  assert.equal(statsText({ add: 0, del: 0 }), '+0')
  assert.equal(statsText({ add: 302, del: 12 }), '+302 −12')
})

const create = (subject: string): TranscriptItem[] => {
  const t = tool('TaskCreate', { subject })
  return [t, ok(t.id, `Task #${subject} created`)]
}
const update = (taskId: string, status: string): TranscriptItem[] => run('TaskUpdate', { taskId, status })
const plans = (items: TranscriptItem[], live?: Parameters<typeof chatRows>[1]) =>
  chatRows(items, live).rows.flatMap((r) => (r.k === 'plan' ? [`${r.live ? 'live' : 'past'}: ${r.tasks.map((t) => `${t.content}=${t.status}`).join(' ')}`] : []))

test('plan: under the newest message of its turn, each turn keeps its own list', () => {
  const items = [
    user('one'),
    ...create('A'),
    ...create('B'),
    say('starting'),
    ...update('A', 'completed'),
    ...update('B', 'completed'),
    say('all done'),
    turn(),
    user('two'),
    ...create('C'),
    ...update('C', 'in_progress'),
    say('working on C'),
    ...run('Bash', {}, 'none')
  ]
  assert.deepEqual(kinds(items), ['user', 'assistant', 'assistant', 'plan', 'turn', 'user', 'assistant', 'plan', 'tools:1'])
  assert.deepEqual(plans(items), ['past: A=completed B=completed', 'live: C=in_progress'])
})

test('plan: a turn that does not touch the list shows none', () => {
  const items = [user('one'), ...create('A'), say('made'), turn(), user('two'), say('hi'), turn()]
  assert.deepEqual(plans(items), ['past: A=pending'])
  // The daemon's list is the transcript's: nothing new for the latest turn.
  assert.deepEqual(plans(items, [{ content: 'A', status: 'pending' }]), ['past: A=pending'])
})

test('plan: the live list wins for the latest turn, also before the transcript has it', () => {
  const items = [user('one'), ...create('A'), say('made'), turn(), user('two'), ...run('Bash', {}, 'none')]
  const live = [
    { content: 'A', status: 'completed' as const },
    { content: 'B', status: 'in_progress' as const }
  ]
  assert.deepEqual(plans(items, live), ['past: A=pending', 'live: A=completed B=in_progress'])
  // No text in the turn yet: right under the prompt.
  assert.deepEqual(kinds(items, live), ['user', 'assistant', 'plan', 'turn', 'user', 'plan', 'tools:1'])
})

test('the transcript ends with a turn only when nothing shown came after it', () => {
  const at = '2026-12-08T10:00:00Z'
  const turn = { k: 'turn', id: 't1', at, ms: 26_000 } as const
  assert.equal(endedTurn([user('go'), turn])?.id, 't1')
  assert.equal(endedTurn([user('go'), turn, { k: 'usage', id: 'u', at, context: 1, model: 'm' }, { k: 'cost', id: 'c', at, usd: 1 }])?.id, 't1')
  assert.equal(endedTurn([user('go'), turn, user('again')]), null)
  assert.equal(endedTurn([user('go')]), null)
  assert.equal(endedTurn([]), null)
})

test('Latest shows only while the end is really out of view', () => {
  // Content shorter than the box: nothing to scroll, whatever the last scroll said.
  assert.equal(endOutOfView(300, 0, 600), false)
  assert.equal(endOutOfView(1000, 400, 600), false)
  assert.equal(endOutOfView(1000, 380, 600), false)
  assert.equal(endOutOfView(1000, 300, 600), true)
})

test('a background subagent runs from its launch receipt until it reports back', () => {
  const a = tool('Agent', { description: 'look', run_in_background: true })
  const note = (status: string): TranscriptItem => ({
    k: 'user',
    id: `u${++n}`,
    at,
    text: `<task-notification>\n<task-id>x1</task-id>\n<tool-use-id>${a.id}</tool-use-id>\n<status>${status}</status>\n<summary>done</summary>\n<result>Found it.</result>\n</task-notification>`
  })
  const card = (items: TranscriptItem[]) => {
    const r = chatRows(items).rows.find((x) => x.k === 'agents')
    return r?.k === 'agents' ? r.calls[0] : undefined
  }
  const started = card([user('go'), a, ok(a.id, 'Async agent launched successfully. agentId: x1'), turn()])!
  assert.equal(started.result, undefined)
  assert.equal(started.launched, true)
  // The parent's turn is over (not live), and the subagent's meta is not there yet: still running.
  assert.equal(agentState(started, undefined, false), 'running')
  const info = { k: 'agent', id: 'agent:x1', at, agentId: 'x1', toolUseId: a.id, type: 'Explore', model: null, description: 'look', background: true, finished: false, tools: 2, last: null, startedAt: at, lastAt: at } as const
  assert.equal(agentState(started, info, false), 'running')
  assert.equal(agentState(started, { ...info, finished: true }, false), 'done')
  const back = card([user('go'), a, ok(a.id, 'Async agent launched successfully. agentId: x1'), turn(), note('completed')])!
  assert.deepEqual(back.result, { ok: true, text: 'Found it.', at })
  assert.equal(agentState(back, info, false), 'done')
  assert.equal(agentState(card([user('go'), a, ok(a.id, 'Async agent launched'), note('failed')])!, info, false), 'failed')
  assert.equal(agentState(card([user('go'), a, ok(a.id, 'Async agent launched'), note('killed')])!, info, false), 'stopped')
})

test('a foreground subagent runs while its parent works, and its result ends it', () => {
  const a = tool('Agent', { description: 'look' })
  const r = chatRows([user('go'), a]).rows.find((x) => x.k === 'agents')
  const c = r?.k === 'agents' ? r.calls[0] : call('Agent')
  assert.equal(agentState(c, undefined, true), 'running')
  assert.equal(agentState(c, undefined, false), 'done')
  assert.equal(agentState({ result: { ok: true, text: 'x' } }, undefined, true), 'done')
})

test("a stopped agent's notification adds no line next to its card; a finished one keeps its line", () => {
  const a = tool('Agent', { description: 'look', run_in_background: true })
  const note = (status: string, summary: string): TranscriptItem => ({
    k: 'user',
    id: `u${++n}`,
    at,
    text: `<task-notification>\n<task-id>x1</task-id>\n<tool-use-id>${a.id}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n<result></result>\n</task-notification>`
  })
  const notes = (st: string, sum: string) => chatRows([user('go'), a, ok(a.id, 'Async agent launched'), note(st, sum)]).rows.filter((r) => r.k === 'note')
  assert.deepEqual(notes('killed', 'Agent "look" was stopped'), [])
  assert.equal(notes('completed', 'Agent "look" completed').length, 1)
})

test('Codex patches count changed lines in rows and edit group totals', () => {
  const update = call('Edit', {
    file_path: 'update.txt',
    patch: [
      '--- a/update.txt', '+++ b/update.txt',
      '@@ -1,2 +1,3 @@', ' context', '---old', '+++new', '+extra',
      '@@ -10 +11 @@', '-last', '+replacement', '\\ No newline at end of file'
    ].join('\n')
  })
  const addition = call('Write', { file_path: 'new.txt', patch: 'one\ntwo\n' })
  const deletion = call('Edit', { file_path: 'deleted.txt', patch_kind: 'delete', patch: 'first\nsecond\nthird' })
  assert.deepEqual(lineStats(update), { add: 3, del: 2 })
  assert.deepEqual(lineStats(addition), { add: 2, del: 0 })
  assert.deepEqual(lineStats(deletion), { add: 0, del: 3 })
  assert.deepEqual(summarize([update, addition, deletion]).phrases[0]?.stats, { add: 5, del: 5 })
  assert.equal(lineStats(call('Edit', { patch: 'unavailable' })), null)
})
