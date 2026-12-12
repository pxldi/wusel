// The desktop records WebM and transcribes it locally with Whisper. Neither the recording nor its
// transcription goes through the daemon or the agent. The renderer inserts the words into its draft.
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const MAX_BYTES = 6 * 1024 * 1024
const MAX_SECONDS = 120
const WEBM_HEADER = Buffer.from([0x1a, 0x45, 0xdf, 0xa3])

type Tools = { ffmpeg: string; whisper: string }
type Ready = { tools: Tools; model: string; reason: null }
type Setup = Ready | { reason: string }

async function executable(name: string, search: string): Promise<string | null> {
  const file = process.platform === 'win32' ? `${name}.exe` : name
  for (const dir of search.split(delimiter)) {
    if (!isAbsolute(dir)) continue
    const path = join(dir, file)
    if (await stat(path).then((f) => f.isFile(), () => false)
      && await access(path, constants.X_OK).then(() => true, () => false)) return path
  }
  return null
}

export async function localDictationSetup(model?: string, search = process.env.PATH ?? ''): Promise<Setup> {
  if (!model) return { reason: 'Choose a Whisper model in Settings → Agents.' }
  if (!isAbsolute(model) || !await stat(model).then((f) => f.isFile(), () => false)
    || !await access(model, constants.R_OK).then(() => true, () => false)) {
    return { reason: 'The selected Whisper model is unavailable. Choose it again in Settings → Agents.' }
  }
  const [ffmpeg, whisper] = await Promise.all([executable('ffmpeg', search), executable('whisper-cli', search)])
  if (!ffmpeg || !whisper) {
    const missing = [!ffmpeg && 'ffmpeg', !whisper && 'whisper-cli'].filter(Boolean).join(' and ')
    return { reason: `Install ${missing} and make it available on LARP’s PATH.` }
  }
  return { tools: { ffmpeg, whisper }, model, reason: null }
}

export async function transcribeDictation(setup: Ready, recording: unknown, signal: AbortSignal): Promise<string> {
  if (!(recording instanceof Uint8Array) || recording.byteLength <= WEBM_HEADER.length
    || recording.byteLength > MAX_BYTES || !Buffer.from(recording.subarray(0, WEBM_HEADER.length)).equals(WEBM_HEADER)) {
    throw new Error('The microphone did not produce a valid recording.')
  }

  signal.throwIfAborted()
  const temp = await mkdtemp(join(tmpdir(), 'larp-voice-'))
  try {
    const input = join(temp, 'capture.webm')
    const wav = join(temp, 'capture.wav')
    const output = join(temp, 'result')
    await writeFile(input, recording, { signal })
    try {
      await exec(setup.tools.ffmpeg, [
        '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', '-f', 'matroska', '-i', input,
        '-t', String(MAX_SECONDS), '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav
      ], { signal, timeout: 15_000, windowsHide: true })
    } catch (e) {
      signal.throwIfAborted()
      throw new Error('Could not read the microphone recording.', { cause: e })
    }
    try {
      await exec(setup.tools.whisper, [
        '-m', setup.model, '-f', wav, '-l', 'auto', '-otxt', '-of', output, '-nt'
      ], { signal, timeout: 180_000, windowsHide: true })
      const words = await readFile(`${output}.txt`, { encoding: 'utf8', signal })
      return words.trim().replace(/\s*\r?\n\s*/g, ' ')
    } catch (e) {
      signal.throwIfAborted()
      throw new Error('Whisper could not transcribe the recording. Check the selected Whisper model.', { cause: e })
    }
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}
