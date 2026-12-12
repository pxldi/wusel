import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { localDictationSetup, transcribeDictation } from '../src/main/local-dictation.mts'

test('local dictation reports an absent or unavailable model before recording', async () => {
  assert.match((await localDictationSetup()).reason ?? '', /Choose a Whisper model/)
  assert.match((await localDictationSetup('relative.bin')).reason ?? '', /model is unavailable/)
})

test('local dictation passes a recording through both local tools and removes the audio', { skip: process.platform === 'win32' }, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'larp-voice-test-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const model = join(temp, 'my model.bin')
  const seen = join(temp, 'seen')
  const writeExecutable = (name: string, source: string): Promise<void> =>
    writeFile(join(temp, name), '#!/usr/bin/env node\n' + source, { mode: 0o700 })
  await writeFile(model, 'test model')
  await writeExecutable('ffmpeg', `
    const { copyFileSync } = require('node:fs')
    const args = process.argv.slice(2)
    copyFileSync(args[args.indexOf('-i') + 1], args.at(-1))
  `)
  assert.match((await localDictationSetup(model, temp)).reason ?? '', /whisper-cli/)
  await writeExecutable('whisper-cli', `
    const { readFileSync, writeFileSync } = require('node:fs')
    const args = process.argv.slice(2)
    if (args[args.indexOf('-m') + 1] !== ${JSON.stringify(model)} || args[args.indexOf('-l') + 1] !== 'auto') process.exit(1)
    const audio = args[args.indexOf('-f') + 1]
    if (readFileSync(audio).at(-1) !== 123) process.exit(1)
    writeFileSync(${JSON.stringify(seen)}, audio)
    writeFileSync(args[args.indexOf('-of') + 1] + '.txt', '  Erstes Wort.\\n Zweites Wort.\\n')
  `)
  const setup = await localDictationSetup(model, temp)
  assert.equal(setup.reason, null)

  const audio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 123])
  await assert.rejects(transcribeDictation(setup, new Uint8Array([1, 2, 3]), new AbortController().signal), /valid recording/)
  await assert.rejects(transcribeDictation(setup, audio, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(await transcribeDictation(setup, audio, new AbortController().signal), 'Erstes Wort. Zweites Wort.')
  await assert.rejects(stat(await readFile(seen, 'utf8')), { code: 'ENOENT' })
})
