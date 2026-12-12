import type { CodexBackgroundTerminal } from '../shared/protocol.ts'

type Rpc = { request<T>(method: string, params: object): Promise<T> }
type Terminal = Omit<CodexBackgroundTerminal, 'seenAt'>
type Page = { data: Terminal[]; nextCursor?: string | null }

/** Observe the owning App Server's background terminals, including between turns. */
export class CodexBackground {
  private terminals: CodexBackgroundTerminal[] = []
  private timer?: ReturnType<typeof setTimeout>
  private refreshing?: Promise<void>
  private stopped = false

  private readonly client: Rpc
  private readonly threadId: string
  private readonly publish: (terminals: CodexBackgroundTerminal[]) => void

  constructor(client: Rpc, threadId: string, publish: (terminals: CodexBackgroundTerminal[]) => void) {
    this.client = client
    this.threadId = threadId
    this.publish = publish
  }

  refresh(delay = 0): void {
    if (this.stopped) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (this.refreshing) return this.refresh(300)
      this.refreshing = this.read().finally(() => {
        this.refreshing = undefined
        if (!this.timer && this.terminals.length) this.refresh(2000)
      })
    }, delay)
    this.timer.unref()
  }

  private async list(): Promise<Terminal[]> {
    const terminals = []
    let cursor: string | null | undefined
    do {
      const page: Page = await this.client.request('thread/backgroundTerminals/list', { threadId: this.threadId, cursor })
      terminals.push(...page.data)
      cursor = page.nextCursor
    } while (cursor && !this.stopped)
    return terminals
  }

  private async read(): Promise<void> {
    const live = await this.list().catch(() => null)
    if (!live || this.stopped) return
    const now = Date.now()
    const next = live.map(({ itemId, processId, command, cwd }) => ({
      itemId, processId, command, cwd,
      seenAt: this.terminals.find((item) => item.itemId === itemId && item.processId === processId)?.seenAt ?? now
    }))
    if (JSON.stringify(this.terminals) !== JSON.stringify(next)) {
      this.terminals = next
      this.publish(next)
    }
  }

  async terminate(itemId: string, processId: string): Promise<boolean> {
    const matches = (item: Terminal): boolean => item.itemId === itemId && item.processId === processId
    if (this.stopped || !this.terminals.some(matches)) return false
    const current = await this.list()
    if (this.stopped) return false
    if (!current.some(matches)) {
      this.refresh()
      return false
    }
    const result = await this.client.request<{ terminated: boolean }>('thread/backgroundTerminals/terminate', { threadId: this.threadId, processId })
    this.refresh()
    return result.terminated
  }

  close(): void {
    this.stopped = true
    clearTimeout(this.timer)
    if (this.terminals.length) this.publish([])
    this.terminals = []
  }
}
