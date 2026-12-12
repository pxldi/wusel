import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CodexSubagents } from '../daemon/codex-subagents.mts'

const root = '01900000-0000-7000-8000-000000000001'
const child = '01900000-0000-7000-8000-000000000002'
const nested = '01900000-0000-7000-8000-000000000003'
const other = '01900000-0000-7000-8000-000000000004'
const turn = '01900000-0000-7000-8000-000000000005'
const nextTurn = '01900000-0000-7000-8000-000000000006'
const start = '2026-01-01T00:00:00Z'
const later = '2026-01-01T00:00:10Z'
const spawn = {
  type: 'collabAgentToolCall', tool: 'spawnAgent', senderThreadId: root,
  receiverThreadIds: [child], prompt: 'Check the fixtures', model: 'gpt-test',
  agentsStates: { [child]: { status: 'pendingInit' } }
}

test('Codex subagent updates become LARP card and result rows', () => {
  const agents = new CodexSubagents(root)
  const [tool, row] = agents.update(root, spawn, start)
  assert.ok(tool?.k === 'tool' && row?.k === 'agent')
  assert.equal(tool.tool, 'Agent')
  assert.equal(row.toolUseId, tool.id)
  assert.equal(row.description, 'Check the fixtures')
  assert.equal(row.parent, null)
  assert.equal(agents.running(), 1)
  assert.deepEqual(agents.update(root, spawn, later), [])
  const [done, result] = agents.update(root, {
    ...spawn, tool: 'wait', agentsStates: { [child]: { status: 'completed', message: 'All checks passed.' } }
  }, later)
  assert.ok(done?.k === 'agent' && result?.k === 'result')
  assert.equal(done.finished, true)
  assert.equal(result.ok, true)
  assert.equal(result.id, tool.id)
  assert.equal(result.text, 'All checks passed.')
  assert.equal(agents.running(), 0)
})

test('Codex subagent updates stay within the known session tree', () => {
  const agents = new CodexSubagents(root)
  assert.deepEqual(agents.update(other, { ...spawn, senderThreadId: other }, start), [])
  assert.deepEqual(agents.update(root, { ...spawn, senderThreadId: other }, start), [])
  assert.deepEqual(agents.update(root, { ...spawn, receiverThreadIds: [root, '../../../some-path'], agentsStates: {} }, start), [])
  agents.update(root, spawn, start)
  const [, row] = agents.update(child, { ...spawn, senderThreadId: child, receiverThreadIds: [nested], agentsStates: {} }, start)
  assert.ok(row?.k === 'agent')
  assert.equal(row.parent, child)
  assert.equal(agents.running(), 2)
  const [stopped] = agents.update(root, { type: 'subAgentActivity', agentThreadId: nested, kind: 'interrupted' }, later)
  assert.ok(stopped?.k === 'agent')
  assert.equal(stopped.parent, child)
  assert.equal(stopped.stopped, true)
  assert.equal(agents.running(), 1)
})

test('Codex controls expose only the current turn of a known child', () => {
  const agents = new CodexSubagents(root)
  agents.turn(root, { id: turn }, true, start)
  agents.turn(other, { id: turn }, true, start)
  agents.turn(child, { id: turn }, true, start)
  assert.deepEqual(agents.activeTurns(), {})
  assert.equal(agents.activeTurn(child), undefined)

  agents.update(root, spawn, start)
  assert.deepEqual(agents.activeTurns(), { [child]: turn })
  assert.equal(agents.activeTurn(other), undefined)
  assert.equal(agents.activeTurn(root), undefined)
  assert.equal(agents.activeTurn(child), turn)

  const [stopped] = agents.turn(child, { id: turn, status: 'interrupted' }, false, later)
  assert.ok(stopped?.k === 'agent' && stopped.finished && stopped.stopped)
  assert.deepEqual(agents.activeTurns(), {})
  assert.equal(agents.running(), 0)
  assert.deepEqual(agents.update(root, spawn, later), [])

  const [resumed] = agents.turn(child, { id: nextTurn }, true, later)
  assert.ok(resumed?.k === 'agent' && !resumed.finished && !resumed.stopped)
  assert.deepEqual(agents.turn(child, { id: turn, status: 'completed' }, false, later), [])
  assert.equal(agents.activeTurn(child), nextTurn)
})

test('Codex child cards reflect an active turn and its real command activity', () => {
  const agents = new CodexSubagents(root)
  const command = { type: 'commandExecution', command: 'git status --short' }
  agents.update(root, spawn, start)
  const [working] = agents.turn(child, { id: turn }, true, start)
  assert.ok(working?.k === 'agent')
  assert.equal(working.last, 'Working…')
  assert.deepEqual(agents.update(other, command, later), [])
  assert.deepEqual(agents.update(root, command, later), [])

  const [running] = agents.update(child, command, later)
  assert.ok(running?.k === 'agent')
  assert.equal(running.tools, 1)
  assert.equal(running.last, 'Running git status --short')
  const [ran] = agents.update(child, command, later, true)
  assert.ok(ran?.k === 'agent')
  assert.equal(ran.tools, 1)
  assert.equal(ran.last, 'Ran git status --short')
  const [progress] = agents.update(child, { type: 'agentMessage', text: 'Worktree is clean.' }, later, true)
  assert.ok(progress?.k === 'agent')
  assert.equal(progress.last, 'Worktree is clean.')
})

test('only a new successful or failed turn of a known direct Codex child wakes its parent', () => {
  let wakes = 0
  const agents = new CodexSubagents(root, () => { wakes++ })
  const finish = (agent: string, id: string, status = 'completed') => agents.turn(agent, { id, status }, false, later)

  agents.turn(other, { id: turn }, true, start)
  finish(other, turn)
  agents.update(root, spawn, start)
  agents.update(child, { ...spawn, senderThreadId: child, receiverThreadIds: [nested], agentsStates: {} }, start)
  agents.turn(nested, { id: turn }, true, start)
  finish(nested, turn)
  agents.turn(child, { id: turn }, true, start)
  finish(child, turn, 'interrupted')
  assert.equal(wakes, 0)

  agents.turn(child, { id: nextTurn }, true, start)
  finish(child, turn) // A late completion of the previous turn.
  assert.equal(wakes, 0)
  const rootSide = { id: `subagent-completed-${nextTurn}`, type: 'subAgentActivity', agentThreadId: child, kind: 'completed' }
  agents.update(root, rootSide, later, true)
  finish(child, nextTurn)
  agents.update(root, rootSide, later, true)
  agents.turn(child, { id: nextTurn }, true, later) // Repeated start for the same finished turn.
  finish(child, nextTurn)
  assert.equal(wakes, 1)

  const failed = '01900000-0000-7000-8000-000000000010'
  agents.turn(child, { id: failed }, true, later)
  finish(child, failed, 'failed')
  assert.equal(wakes, 2)
})
