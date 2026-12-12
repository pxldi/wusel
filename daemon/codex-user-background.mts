import { randomUUID } from 'node:crypto'
import type { CodexBackgroundTerminal } from '../shared/protocol.ts'

type Client = { request<T>(method: string, params: object): Promise<T>; close(): void }
type Result = { exitCode: number; stdout: string; stderr: string }
type Job = { terminal: CodexBackgroundTerminal; client: Client; stopping?: Promise<boolean> }

const OUTPUT_BYTES = 4096
const FINISHED_LIMIT = 12

/** Each explicit user job owns its sandboxed App Server connection and never creates an agent turn. */
export class CodexUserBackground {
  private jobs = new Map<string, Job>()
  private finished: CodexBackgroundTerminal[] = []
  private closed = false

  private readonly cwd: string
  private readonly connect: () => Promise<Client>
  private readonly publish: (jobs: CodexBackgroundTerminal[]) => void

  constructor(cwd: string, connect: () => Promise<Client>, publish: (jobs: CodexBackgroundTerminal[]) => void) {
    this.cwd = cwd
    this.connect = connect
    this.publish = publish
  }

  async start(command: string): Promise<void> {
    if (this.closed) throw new Error('The Codex session has ended.')
    const client = await this.connect()
    if (this.closed) {
      client.close()
      throw new Error('The Codex session has ended.')
    }
    const processId = randomUUID()
    const terminal = { itemId: `larp-command:${processId}`, processId, command, cwd: this.cwd, seenAt: Date.now() }
    const job = { terminal, client }
    this.jobs.set(terminal.itemId, job)
    this.update()
    void this.run(job)
  }

  private async run(job: Job): Promise<void> {
    const { terminal, client } = job
    let exit: number | null = null
    let text: string
    try {
      const result = await client.request<Result>('command/exec', {
        command: ['/bin/sh', '-c', terminal.command],
        processId: terminal.processId,
        cwd: this.cwd,
        outputBytesCap: OUTPUT_BYTES,
        disableTimeout: true,
        sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true },
        env: { LARP_SESSION: null, LARP_SOCKET: null }
      })
      exit = result.exitCode
      text = [result.stdout, result.stderr].filter(Boolean).join('\n')
    } catch (error) {
      text = error instanceof Error ? error.message : String(error)
    }
    const stopped = await (job.stopping ?? Promise.resolve(false)).catch(() => false)
    client.close()
    this.jobs.delete(terminal.itemId)
    if (this.closed) return
    const outcome: NonNullable<CodexBackgroundTerminal['outcome']> = {
      at: Date.now(), status: stopped ? 'stopped' : exit === 0 ? 'ok' : 'failed', exit, text
    }
    this.finished = [{ ...terminal, outcome }, ...this.finished].slice(0, FINISHED_LIMIT)
    this.update()
  }

  private update(): void {
    this.publish([...this.jobs.values()].map(({ terminal }) => terminal).concat(this.finished))
  }

  async stop(itemId: string, processId: string): Promise<boolean | undefined> {
    if (!itemId.startsWith('larp-command:')) return undefined
    const job = this.jobs.get(itemId)
    if (this.closed || !job || job.terminal.processId !== processId) return false
    return this.terminate(job)
  }

  private async terminate(job: Job): Promise<boolean> {
    const { client, terminal } = job
    job.stopping ??= client.request('command/exec/terminate', { processId: terminal.processId }).then(() => true)
    try {
      return await job.stopping
    } catch (error) {
      job.stopping = undefined
      throw error
    }
  }

  close(): void {
    this.closed = true
    for (const job of this.jobs.values()) {
      // Give App Server a chance to end the process group before closing its stdio.
      const timeout = setTimeout(() => job.client.close(), 2000)
      timeout.unref()
      void this.terminate(job).catch(() => {}).finally(() => {
        clearTimeout(timeout)
        job.client.close()
      })
    }
    this.jobs.clear()
    this.finished = []
  }
}
