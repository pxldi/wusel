import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { asRef, findRefs, hrefRef, kindOf, langOf, mentionedPaths, parseDiff } from '../shared/files.mts'
import { absolutePath, changes, editorCommand, inside, Mentions, readRef, type Where } from '../src/main/files.mts'
import { highlightLines } from '../src/renderer/src/lib/highlight.mts'

// src/main/files.mts still checks paths the POSIX way (rel with /, case-sensitive allow-lists); porting it is a later step.
const NOT_WIN = { skip: process.platform === 'win32' && 'files.mts paths are not ported to Windows yet' }

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'larp-files-')))
after(() => rmSync(tmp, { recursive: true, force: true }))

describe('file references in the chat', () => {
  test('paths with and without lines', () => {
    const refs = findRefs('See src/main/files.mts:42 and `App.tsx`, /etc/hosts.conf, ~/notes/a.md#L7 and ./x/y.ts:3:9.')
    assert.deepEqual(
      refs.map((r) => [r.path, r.line]),
      [
        ['src/main/files.mts', 42],
        ['App.tsx', null],
        ['/etc/hosts.conf', null],
        ['~/notes/a.md', 7],
        ['./x/y.ts', 3]
      ]
    )
  })

  test('not files: URLs, versions, abbreviations, domains, mail', () => {
    for (const t of ['https://example.com/a/b.ts', 'version 1.2.3', 'e.g. this', 'example.com', 'me@example.com', 'PROJ-123', 'Node.js', 'built with Next.js'])
      assert.deepEqual(findRefs(t), [], t)
  })

  test('a code span is a reference only when it is one whole', () => {
    assert.deepEqual(asRef('src/a.ts:12'), { path: 'src/a.ts', line: 12 })
    assert.equal(asRef('npm run build'), null)
    assert.equal(asRef('a.ts b.ts'), null)
    assert.deepEqual(asRef('Makefile'), { path: 'Makefile', line: null })
  })

  test('link targets: file refs and file:// only', () => {
    assert.deepEqual(hrefRef('src/a%20b/c.ts:4'), null)
    assert.deepEqual(hrefRef('src/ab/c.ts:4'), { path: 'src/ab/c.ts', line: 4 })
    assert.deepEqual(hrefRef('Panes.tsx:42'), { path: 'Panes.tsx', line: 42 })
    assert.deepEqual(hrefRef('file:///home/x/a.md'), { path: '/home/x/a.md', line: null })
    assert.deepEqual(hrefRef('./out/preview.png'), { path: './out/preview.png', line: null })
    assert.deepEqual(hrefRef('clip.mp4'), { path: 'clip.mp4', line: null })
    assert.deepEqual(hrefRef('scene.blend'), { path: 'scene.blend', line: null })
    assert.deepEqual(hrefRef('assets.zip'), { path: 'assets.zip', line: null })
    assert.equal(hrefRef('https://example.com/a.ts'), null)
    assert.equal(hrefRef('mailto:a@b.md'), null)
  })

  test('what a transcript item mentions: its text and the file arguments of a tool call', () => {
    assert.deepEqual(mentionedPaths({ k: 'assistant', text: 'Changed `src/a.ts:3`.' }), ['src/a.ts'])
    assert.deepEqual(mentionedPaths({ k: 'tool', args: { file_path: '/x/y.ts', command: 'ls' } }), ['/x/y.ts'])
    // Tool output lists paths nobody linked (a find, a fetched page).
    assert.deepEqual(mentionedPaths({ k: 'result', text: '/etc/secret.conf\n/home/u/.ssh/config.bak' }), [])
  })

  test('kinds and languages', () => {
    assert.equal(kindOf('a/b.PNG'), 'image')
    assert.equal(kindOf('README.md'), 'markdown')
    assert.equal(kindOf('x.ts'), 'code')
    assert.equal(langOf('x.tsx'), 'typescript')
    assert.equal(langOf('Makefile'), 'makefile')
    assert.equal(langOf('notes.unknownext'), null)
  })
})

describe('path checks', () => {
  const root = join(tmp, 'repo')
  const outside = join(tmp, 'outside')
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(root, 'src/a.ts'), 'export const a = 1\n')
  writeFileSync(join(root, 'bin.dat'), Buffer.from([1, 2, 0, 3]))
  writeFileSync(join(root, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  writeFileSync(join(outside, 'secret.txt'), 'no\n')
  writeFileSync(join(outside, 'linked.md'), '# yes\n')
  symlinkSync(join(outside, 'secret.txt'), join(root, 'escape.txt'))

  const mentions = new Mentions()
  const where: Where = { roots: [root], cwd: root, home: tmp, mentioned: (abs) => mentions.has('s1', abs) }

  test('inside and absolutePath', NOT_WIN, () => {
    assert.ok(inside('/a/b', '/a/b'))
    assert.ok(inside('/a/b', '/a/b/c/d.ts'))
    assert.ok(!inside('/a/b', '/a/bc'))
    assert.ok(!inside('/a/b', '/a'))
    assert.equal(absolutePath('~/x.md', '/w', '/home/u'), '/home/u/x.md')
    assert.equal(absolutePath('src/a.ts', '/w', '/home/u'), '/w/src/a.ts')
    assert.equal(absolutePath('file:///a%20b/c.ts', '/w', '/home/u'), '/a b/c.ts')
  })

  test('a file inside the folder reads, relative or absolute', NOT_WIN, async () => {
    const v = await readRef(where, 'src/a.ts')
    assert.equal(v.kind, 'text')
    assert.equal(v.rel, 'src/a.ts')
    assert.equal(v.kind === 'text' && v.text, 'export const a = 1\n')
    assert.equal((await readRef(where, join(root, 'src/a.ts'))).kind, 'text')
  })

  test('.. out of the folder is refused', async () => {
    assert.equal((await readRef(where, '../outside/secret.txt')).kind, 'refused')
    assert.equal((await readRef(where, join(outside, 'secret.txt'))).kind, 'refused')
  })

  test('a symlink inside that points out is refused', async () => {
    const v = await readRef(where, 'escape.txt')
    assert.equal(v.kind, 'refused')
  })

  test('an outside file opens once the chat mentions it, and only that one', NOT_WIN, async () => {
    mentions.note('s1', { k: 'assistant', text: `Wrote ${join(outside, 'linked.md')}:1` }, [root], tmp)
    const v = await readRef(where, join(outside, 'linked.md'))
    assert.equal(v.kind, 'text')
    assert.equal(v.rel, null)
    assert.equal((await readRef(where, join(outside, 'secret.txt'))).kind, 'refused')
    // A path seen only in tool output stays refused.
    mentions.note('s1', { k: 'result', text: join(outside, 'secret.txt') }, [root], tmp)
    assert.equal((await readRef(where, join(outside, 'secret.txt'))).kind, 'refused')
    // Another session's mentions do not count.
    const other: Where = { ...where, mentioned: (abs) => mentions.has('s2', abs) }
    assert.equal((await readRef(other, join(outside, 'linked.md'))).kind, 'refused')
  })

  test('missing, binary, image, folder', NOT_WIN, async () => {
    assert.equal((await readRef(where, 'src/nope.ts')).kind, 'missing')
    assert.equal((await readRef(where, 'bin.dat')).kind, 'binary')
    const img = await readRef(where, 'pic.png')
    assert.equal(img.kind, 'image')
    assert.ok(img.kind === 'image' && img.url.startsWith('data:image/png;base64,'))
    assert.equal((await readRef(where, 'src')).kind, 'dir')
  })
})

describe('diff parsing', () => {
  test('modified, with line numbers and no-newline marker', () => {
    const [f] = parseDiff(
      [
        'diff --git a/src/a.ts b/src/a.ts',
        'index 1111111..2222222 100644',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1,3 +1,3 @@ export',
        ' one',
        '-two',
        '+TWO',
        ' three',
        '\\ No newline at end of file',
        ''
      ].join('\n')
    )
    assert.equal(f.path, 'src/a.ts')
    assert.equal(f.status, 'modified')
    assert.equal(f.added, 1)
    assert.equal(f.removed, 1)
    assert.deepEqual(
      f.hunks[0].lines.map((l) => [l.kind, l.old, l.new, l.text]),
      [
        ['ctx', 1, 1, 'one'],
        ['del', 2, null, 'two'],
        ['add', null, 2, 'TWO'],
        ['ctx', 3, 3, 'three']
      ]
    )
  })

  test('added, deleted, renamed, binary, paths with spaces', () => {
    const files = parseDiff(
      [
        'diff --git a/new file.md b/new file.md',
        'new file mode 100644',
        'index 0000000..e69de29',
        '--- /dev/null',
        '+++ b/new file.md',
        '@@ -0,0 +1,2 @@',
        '+# Hi',
        '+there',
        'diff --git a/gone.ts b/gone.ts',
        'deleted file mode 100644',
        '--- a/gone.ts',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-x',
        'diff --git a/old name.ts b/new name.ts',
        'similarity index 90%',
        'rename from old name.ts',
        'rename to new name.ts',
        '--- a/old name.ts',
        '+++ b/new name.ts',
        '@@ -1 +1 @@',
        '-a',
        '+b',
        'diff --git a/img b/c.png b/img b/c.png',
        'index 1..2 100644',
        'Binary files a/img b/c.png and b/img b/c.png differ',
        'diff --git a/pure.ts b/moved/pure.ts',
        'similarity index 100%',
        'rename from pure.ts',
        'rename to moved/pure.ts',
        ''
      ].join('\n')
    )
    assert.deepEqual(
      files.map((f) => [f.status, f.path, f.oldPath, f.binary, f.added, f.removed]),
      [
        ['added', 'new file.md', null, false, 2, 0],
        ['deleted', 'gone.ts', null, false, 0, 1],
        ['renamed', 'new name.ts', 'old name.ts', false, 1, 1],
        ['modified', 'img b/c.png', null, true, 0, 0],
        ['renamed', 'moved/pure.ts', 'pure.ts', false, 0, 0]
      ]
    )
  })

  test('quoted paths with UTF-8 bytes', () => {
    const [f] = parseDiff(['diff --git "a/\\303\\244.ts" "b/\\303\\244.ts"', '--- "a/\\303\\244.ts"', '+++ "b/\\303\\244.ts"', '@@ -1 +1 @@', '-a', '+b', ''].join('\n'))
    assert.equal(f.path, 'ä.ts')
  })
})

describe('changes in a repository', () => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, env, encoding: 'utf8' })

  test('commits on the branch, uncommitted edits and untracked files, against the base branch', async () => {
    const repo = join(tmp, 'git')
    mkdirSync(repo)
    git(repo, 'init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'a.ts'), 'one\ntwo\n')
    writeFileSync(join(repo, 'b.ts'), 'keep\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'base')
    git(repo, 'checkout', '-q', '-b', 'feat/x')
    writeFileSync(join(repo, 'a.ts'), 'one\nTWO\n')
    git(repo, 'commit', '-q', '-am', 'change a')
    writeFileSync(join(repo, 'b.ts'), 'keep\nmore\n')
    writeFileSync(join(repo, 'new thing.md'), '# new\n')
    // Committed on main after the branch left it: not the session's change.
    git(repo, 'checkout', '-q', 'main')
    writeFileSync(join(repo, 'c.ts'), 'main only\n')
    git(repo, 'add', 'c.ts')
    git(repo, 'commit', '-q', '-m', 'main moves on')
    git(repo, 'checkout', '-q', 'feat/x')
    const c = await changes(repo)
    assert.equal(c.error, null)
    assert.equal(c.branch, 'feat/x')
    assert.equal(c.base?.ref, 'main')
    assert.deepEqual(
      c.files.map((f) => [f.path, f.status, f.untracked, f.added, f.removed]),
      [
        ['a.ts', 'modified', false, 1, 1],
        ['b.ts', 'modified', false, 1, 0],
        ['new thing.md', 'added', true, 1, 0]
      ]
    )
  })

  test('a session in a subfolder sees the changes in that subfolder, relative to it', async () => {
    const repo = join(tmp, 'mono')
    mkdirSync(join(repo, 'app'), { recursive: true })
    mkdirSync(join(repo, 'lib'), { recursive: true })
    git(repo, 'init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'app/a.ts'), 'a\n')
    writeFileSync(join(repo, 'lib/b.ts'), 'b\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'base')
    writeFileSync(join(repo, 'app/a.ts'), 'A\n')
    writeFileSync(join(repo, 'lib/b.ts'), 'B\n')
    writeFileSync(join(repo, 'app/new.ts'), 'n\n')
    writeFileSync(join(repo, 'lib/other.ts'), 'o\n')
    const c = await changes(join(repo, 'app'))
    assert.equal(c.root, join(repo, 'app'))
    assert.deepEqual(c.files.map((f) => f.path), ['a.ts', 'new.ts'])
  })

  test('outside git', async () => {
    const dir = join(tmp, 'plain')
    mkdirSync(dir)
    const c = await changes(dir)
    assert.equal(c.root, null)
    assert.ok(c.error)
  })
})

describe('the editor', () => {
  test('LARP_EDITOR template, known desktop editors, else none', () => {
    assert.deepEqual(editorCommand('/a b.ts', 7, { LARP_EDITOR: 'code -g {file}:{line}' }, null), { cmd: 'code', args: ['-g', '/a b.ts:7'] })
    assert.deepEqual(editorCommand('/a.ts', null, { LARP_EDITOR: 'myed' }, null), { cmd: 'myed', args: ['/a.ts'] })
    assert.deepEqual(editorCommand('/a.ts', 3, {}, 'org.kde.kate.desktop'), { cmd: 'kate', args: ['--line', '3', '/a.ts'] })
    assert.deepEqual(editorCommand('/a.ts', 3, {}, 'code.desktop'), { cmd: 'code', args: ['-g', '/a.ts:3'] })
    assert.equal(editorCommand('/a.ts', 3, {}, 'org.gnome.Nautilus.desktop'), null)
  })
})

describe('highlighting by line', () => {
  test('a block comment across lines keeps its class on every line', () => {
    const lines = highlightLines('/* a\nb */\nconst x = 1', 'typescript')
    assert.equal(lines.length, 3)
    assert.equal(lines[0][0].c, 'hljs-comment')
    assert.equal(lines[1][0].c, 'hljs-comment')
    assert.equal(lines[2].map((t) => t.t).join(''), 'const x = 1')
    assert.ok(lines[2].some((t) => t.c === 'hljs-keyword' && t.t === 'const'))
  })

  test('no language: plain lines, empty lines kept', () => {
    assert.deepEqual(highlightLines('a\n\nb', null), [[{ t: 'a', c: null }], [], [{ t: 'b', c: null }]])
  })
})
