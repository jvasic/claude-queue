export type QueueTask = {
  id?: string
  reason?: string
  foresight?: string
  accepted?: boolean
  title: string
  tag: string
  branch?: string
  agent?: string
  question?: string
  merged?: string
}

export type ToolSeen = { text: string; at: number }

/** The usage-limit pause, as .claude/queue/.limit-pause holds it. */
export type LimitPause = {
  /** The window that went over: five_hour, seven_day, or a gateway's spend_limit. */
  kind: string
  percent: number
  /** When that window resets (ISO 8601); absent when the reading gave none. */
  resetsAt?: string
  /** When the pause began (ISO 8601). */
  since: string
}

export type PeerSession = { name: string; status: string; kind: string }

declare module 'claude-code' {
  interface PluginState {
    'task-queue': {
      isActive: boolean
      tasks: QueueTask[]
      maxWorkers: number
      lastTool: Record<string, ToolSeen>
      firstSeen: Record<string, number>
      now: number
      nickname: string
      sessions: PeerSession[]
      /** Why the last read of queue.md failed; '' when it succeeded. */
      queueError: string
      /** The usage-limit pause in force; null when the queue runs. */
      limitPause: LimitPause | null
    }
  }
}
