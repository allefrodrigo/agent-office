import { spawn } from 'node:child_process'

/**
 * Runs a program for as long as this app lives: however the app ends, a crash included, the
 * program ends too. Windows does it by itself (libuv puts the children in a job that closes with
 * the app). Elsewhere a shell watches its stdin, which closes when the app is gone, and takes the
 * whole group down: on the Mac, `tailscale` may be a script that starts the real program.
 */

export interface Held {
  /** What it wrote so far. */
  said(): string
  stop(): void
  /** It is over, asked to or not. */
  ended: Promise<void>
}

const WATCHED = ['exec 3<&0', '{ cat <&3; kill -TERM 0; } >/dev/null 2>&1 &', '"$@" 3<&- </dev/null', 'trap "" TERM', 'kill -TERM 0'].join('\n')

export function hold(bin: string, args: string[], env: NodeJS.ProcessEnv = process.env): Held {
  const windows = process.platform === 'win32'
  const child = windows
    ? spawn(bin, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn('/bin/sh', ['-c', WATCHED, 'sh', bin, ...args], { env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let said = ''
  const hear = (b: Buffer) => void (said = (said + b.toString()).slice(-4_000))
  child.stdout?.on('data', hear)
  child.stderr?.on('data', hear)
  child.stdin?.on('error', () => undefined)
  const ended = new Promise<void>((resolve) => {
    child.on('error', () => resolve())
    child.on('close', () => resolve())
  })
  return {
    said: () => said,
    ended,
    stop: () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
      try {
        if (windows) child.kill()
        else process.kill(-child.pid, 'SIGTERM')
      } catch {
        // it ended meanwhile
      }
    },
  }
}
