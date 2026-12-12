import assert from 'node:assert/strict'
import { test } from 'node:test'
import { codexDesktopLink } from '../shared/codex-desktop.mts'

const thread = '01900000-0000-7000-8000-000000000001'
const session = { agent: 'codex', agentId: thread, parent: null, running: false } as const

test('open a stopped Codex session by its provider thread ID', () => {
  assert.equal(codexDesktopLink(session), `codex://threads/${thread}`)
  assert.equal(codexDesktopLink({ ...session, codexProfile: { id: 'default', name: 'Codex', home: null } }), `codex://threads/${thread}`)
})

test('a Codex desktop link needs an unambiguous default profile thread without an active LARP process or role', () => {
  for (const other of [
    { ...session, agent: 'claude' as const },
    { ...session, agentId: null },
    { ...session, agentId: `${thread}?other=true` },
    { ...session, running: true },
    { ...session, parent: thread },
    { ...session, kind: 'helper' as const },
    { ...session, manager: true },
    { ...session, codexProfile: { id: 'team', name: 'Team', home: '/home/user/team' } }
  ]) assert.equal(codexDesktopLink(other), null)
})
