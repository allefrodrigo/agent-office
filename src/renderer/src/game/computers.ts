import * as THREE from 'three'
import { isPeerId } from '@shared/remote'
import type { AgentSummary } from '@shared/types'
import { deskMonitors } from '../world/desk-setups'
import { GameMeetings } from './meetings'
import type { Point } from './types'

/** How close to the agent's chair "Ver a tela" shows. */
const REACH = 2.6
/** Pixels around a monitor that still count as it, and the least width of what you aim at (2D, zoomed out). */
const SLACK = 5
const TARGET = 30

/** The monitors on the desks: which one is under the mouse, which one the player stands by. */
export abstract class GameComputers extends GameMeetings {
  /** The agent whose desk the player is at. */
  private byDesk: string | null = null
  /** The agent whose monitor the mouse is over. */
  private overDesk: string | null = null

  /** The agent working right beside the player, for the O key. */
  get deskNear(): string | null {
    return this.byDesk && this.atDesk(this.byDesk) ? this.byDesk : null
  }

  /** The monitors of an agent's desk on the page, as four corners each; empty when its floor is not on screen. */
  private monitorsOf(a: AgentSummary): Point[][] {
    const floor = this.homeFloor(a)
    if (floor !== this.player.floor) return []
    const desk = this.deskOf(a)
    // the upper floors start their setups two desks later (world/upper-floor.ts)
    if (desk) return deskMonitors(floor ? desk.index + 2 : desk.index).map((m) => m.map((c) => this.engine.project(c.add(new THREE.Vector3(desk.x + 1, 0, desk.z + 0.5)))))
    const d = this.directorDesk(a)
    if (!d) return []
    // the back of the monitor in the Diretoria (furniture.ts, monitorBack)
    const [x, z] = [d.seat.x - 0.2, d.z + 0.35]
    return [[[-0.43, 0.96], [0.43, 0.96], [0.43, 1.45], [-0.43, 1.45]].map(([along, up]) => this.engine.project(new THREE.Vector3(x + along, up, z)))]
  }

  /** The agent whose monitor is under the mouse. */
  protected monitorAt(x: number, y: number): string | null {
    for (const a of this.state.agents.values()) if (this.monitorsOf(a).some((m) => inside(m, x, y))) return a.id
    return null
  }

  /** Where the agent's own screen is on the page; null when it is not in sight. */
  monitorRect(agentId: string): { left: number; top: number; width: number; height: number } | null {
    const a = this.state.agents.get(agentId)
    const m = a && this.monitorsOf(a)[0]
    if (!m) return null
    const [xs, ys] = [m.map((p) => p.x), m.map((p) => p.y)]
    const [left, top] = [Math.min(...xs), Math.min(...ys)]
    const r = { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top }
    return r.left > innerWidth || r.top > innerHeight || r.left + r.width < 0 || r.top + r.height < 0 ? null : r
  }

  protected hoverMonitor(id: string | null): void {
    if (id === this.overDesk) return
    const before = this.overDesk
    this.overDesk = id
    this.showScreenTag(before)
    this.showScreenTag(id)
  }

  /** The nearest agent sitting at its computer, as the player walks. */
  protected checkDesks(): void {
    const p = this.player.position
    let near: string | null = null
    let best = REACH
    for (const actor of this.actors.values()) {
      // The screen of an agent on a paired computer stays there: only what its office lets out gets here.
      if (actor.avatar.floor !== this.player.floor || isPeerId(actor.id) || !this.atDesk(actor.id)) continue
      const d = Math.hypot(actor.avatar.position.x - p.x, actor.avatar.position.z - p.z)
      if (d >= best) continue
      best = d
      near = actor.id
    }
    if (near === this.byDesk) return
    const before = this.byDesk
    this.byDesk = near
    this.showScreenTag(before)
    this.showScreenTag(near)
  }

  /** Sitting at its desk (not on the way, in your office or in the lounge). */
  private atDesk(id: string): boolean {
    const actor = this.actors.get(id)
    return !!actor && actor.goal === 'desk' && actor.arrived && !actor.down && !actor.avatar.isWalking
  }

  private showScreenTag(id: string | null): void {
    if (id) this.actors.get(id)?.tag.setScreen(id === this.byDesk || id === this.overDesk, () => this.hooks.onMonitor(id))
  }
}

/** Is the point in the polygon, or a little outside it? The corners go around, either way. */
function inside(poly: Point[], x: number, y: number): boolean {
  const xs = poly.map((p) => p.x)
  const ys = poly.map((p) => p.y)
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const slack = Math.max(SLACK, (TARGET - Math.min(x1 - x0, y1 - y0)) / 2)
  if (x < x0 - slack || x > x1 + slack || y < y0 - slack || y > y1 + slack) return false
  let sign = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1
    const side = ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) / len
    if (Math.abs(side) <= slack) continue
    if (sign && Math.sign(side) !== sign) return false
    sign = Math.sign(side)
  }
  return true
}
