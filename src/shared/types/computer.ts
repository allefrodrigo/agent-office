// The agent's computer (ui/computer): what its screen shows, read from the session transcript and its folder.

/** A picture inside the transcript (a screenshot, an image read, one you sent); the bytes come by computerImage. */
export interface ComputerImage {
  /** Key for computerImage. */
  key: string
  mime: string
}

/** Lines of a file after an edit, as the CLI reported them (1-based). */
export interface ComputerHunk {
  /** First line of the change in the new file; 0 = unknown (find `added` in the text). */
  line: number
  removed: string[]
  added: string[]
}

interface ItemBase {
  /** The tool_use id (or the message's uuid); a later item with the same id replaces it. */
  id: string
  t: number
  tool?: string
  /** False while the tool still runs. */
  done: boolean
  isError?: boolean
  images?: ComputerImage[]
}

/** One thing the agent did on its computer. */
export type ComputerItem = ItemBase &
  (
    | { kind: 'command'; command: string; note?: string; output: string; cut?: boolean }
    | { kind: 'write'; path: string; created: boolean; hunks: ComputerHunk[] }
    | { kind: 'read'; path: string; line?: number }
    /** Grep and Glob: a search in the folder, shown in the terminal. */
    | { kind: 'find'; query: string; output: string; cut?: boolean }
    | { kind: 'page'; url: string; text: string; cut?: boolean }
    | { kind: 'search'; query: string; links: ComputerLink[]; text: string }
    /** Something it wrote to you, or a picture you sent it. */
    | { kind: 'say'; text: string; mine?: boolean }
    /** Any other tool (MCP, tickets, subagents): one line of what it is. */
    | { kind: 'tool'; label: string; output: string; cut?: boolean }
  )

export interface ComputerLink {
  url: string
  title: string
}

/** What changed since the last call. `reset`: forget what you had, `items` is everything. */
export interface ComputerFeed {
  cursor: string
  reset: boolean
  items: ComputerItem[]
  /** Folder the agent works in: the root of its file window. */
  root: string
  /** False when the session has no transcript on this machine (yet). */
  found: boolean
}

/** A row of the file window. */
export interface ComputerEntry {
  name: string
  /** Absolute. */
  path: string
  dir: boolean
  size?: number
  modified?: number
  /** Changed since the last commit (or since the agent's branch began, in a worktree). */
  status?: 'added' | 'modified' | 'deleted'
}

/** A file opened on the agent's computer. */
export interface ComputerFile {
  path: string
  name: string
  size: number
  modified: number
  kind: ComputerFileKind
  /** Text and code only. */
  text?: string
  /** Only the first part came: the file is too big to show here. */
  cut?: boolean
}

export type ComputerFileKind = 'text' | 'markdown' | 'image' | 'video' | 'audio' | 'binary'
