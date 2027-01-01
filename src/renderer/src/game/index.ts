import type { FloorView } from '@shared/remote'
import type { SquadInfo } from '@shared/types'
import type { State } from '../state'
import { Aura } from '../world/aura'
import type { Avatar } from '../world/avatar'
import { PixelPainter } from '../pixel/painter'
import { figureOf } from '../pixel/people'
import type * as THREE from 'three'
import { WindowSky } from '../world/textures'
import { GROUND_FLOOR_ID } from '@shared/meeting-map'
import { GameInput } from './input'
import { LOUNGE_AFTER_MS, type GameHooks } from './types'
import { Visitors } from './visitors'

export type { GameHooks } from './types'

/**
 * The office world: the floors, the player, the agents and their helpers. Split by
 * responsibility in game/*.ts, each part extending the previous one (base.ts first).
 */
export class Game extends GameInput {
  /** The players of the paired computers. */
  private readonly visitors: Visitors

  constructor(container: HTMLElement, overlayRoot: HTMLElement, state: State, hooks: GameHooks) {
    super(container, overlayRoot, state, hooks)
    this.visitors = new Visitors({ engine: this.engine, overlays: this.overlays, uppers: () => this.uppers, floorOf: (n) => this.floorOf(n), peer: (id) => state.paired.peer(id) })
    this.paintFloor()
    this.setProjects(state.floors, state.everySquad, false)
    for (const a of state.everyone()) this.addActor(a, false)
    for (const [id, at] of state.visitors) this.visitors.set(id, at)
    state.onVisitor((id, at) => {
      this.visitors.set(id, at)
      this.wake()
    })
    state.onChange(() => {
      this.sync()
      this.wake()
    })
    this.bindInput(container)
  }

  override setProjects(projects: FloorView[], squads: SquadInfo[], notify = true): void {
    const before = this.upperKeys
    super.setProjects(projects, squads, notify)
    if (this.upperKeys !== before) this.visitors.refresh()
  }

  /** Where the player stands, for the paired computers. */
  get standing(): { floor: string; x: number; z: number; angle: number } {
    const p = this.player
    const cm = (n: number) => Math.round(n * 100) / 100
    return { floor: this.upperOf(p.floor)?.project.id ?? GROUND_FLOOR_ID, x: cm(p.position.x), z: cm(p.position.z), angle: cm(Math.atan2(Math.sin(p.facing), Math.cos(p.facing))) }
  }

  /** The painter reads the floor on screen and who stands on it. */
  private paintFloor(): void {
    new PixelPainter(this.engine, {
      floor: () => this.floorOf(this.player.floor),
      people: () => {
        const view = this.player.floor
        const here = (av: Avatar) => av.floor === view && av.root.visible
        const out = here(this.player) ? [this.player] : []
        for (const a of this.actors.values()) if (here(a.avatar)) out.push(a.avatar)
        for (const h of this.helpers.values()) if (here(h.avatar)) out.push(h.avatar)
        for (const m of this.members.values()) if (here(m.avatar)) out.push(m.avatar)
        for (const av of this.visitors.avatars()) if (here(av)) out.push(av)
        return out
      },
      skeleton: () => (this.player.floor === 0 ? this.skull.root : null),
      hover: () => (this.hover.visible ? { x: this.hover.position.x, z: this.hover.position.z, ok: (this.hover.material as THREE.LineBasicMaterial).color.getHex() === 0xffffff } : null),
      time: () => this.time,
    })
  }

  // ---------- loop ----------

  /**
   * True while something on screen moves: an avatar on this floor walks or turns, the
   * camera eases, an effect plays, the player steers or just touched the mouse. Otherwise
   * the loop drops to a slow tick (typing hands and monitors still move, only less often).
   */
  get busy(): boolean {
    if (performance.now() < this.wakeUntil || this.keys.size || this.dragging || this.doomed.size) return true
    if (this.engine.moving || this.engine.dirty || this.effects.active) return true
    const view = this.player.floor
    const moving = (av: Avatar) => av.floor === view && av.isMoving
    if (moving(this.player)) return true
    for (const a of this.actors.values()) if (moving(a.avatar)) return true
    for (const h of this.helpers.values()) if (moving(h.avatar)) return true
    for (const m of this.members.values()) if (moving(m.avatar)) return true
    for (const av of this.visitors.avatars()) if (moving(av)) return true
    return false
  }

  /** Sparks, smoke and the alarm toned down (Configurações → Vídeo, or prefers-reduced-motion). */
  setReducedEffects(on: boolean): void {
    this.effects.reduced = on
    Aura.reduced = on
    this.office.reducedMotion = on
    for (const u of this.uppers) u.scene.reducedMotion = on
    this.reducedEffects = on
  }

  /** Modo noturno: main lights off; windows, screens and lamps light the floors. */
  setNight(on: boolean): void {
    WindowSky.forceNight = on
    this.engine.setNight(on)
    this.office.setNight(on)
    for (const u of this.uppers) u.scene.setNight(on)
  }

  /** Moves everything by dt seconds; draws nothing (see draw). */
  update(dt: number): void {
    this.time += dt
    this.moveWithKeys(dt)
    this.player.update(dt)
    for (const actor of this.actors.values()) {
      actor.avatar.update(dt)
      if (actor.arrived && actor.goal === 'boss' && actor.avatar.pose === 'wave' && this.time > actor.waveUntil) {
        const a = this.state.person(actor.id)
        if (a) this.pose(actor, a)
      }
    }
    this.updateHelpers(dt)
    this.updateMembers(dt)
    this.visitors.update(dt)
    this.office.update(dt)
    for (const u of this.uppers) u.scene.update(dt)
    this.boardsIn -= dt
    if (this.boardsIn <= 0) this.syncBoards()
    this.showFloor()
    this.visitors.show(this.player.floor)
    this.tickMeeting()
    this.updateSkull()
    this.updateRoutines(dt)
    this.effects.update(dt)

    this.recheck -= dt
    if (this.recheck <= 0) {
      this.recheck = 0.4
      this.checkVisitors()
      this.checkDesks()
      for (const actor of this.actors.values()) {
        if (actor.chatUntil && this.time >= actor.chatUntil) {
          actor.chatUntil = 0
          actor.goal = null
          this.reconcile(actor)
          continue
        }
        if (actor.goal === 'desk' && actor.restSince !== null && Date.now() - actor.restSince >= LOUNGE_AFTER_MS) this.reconcile(actor)
      }
    }

    this.updateWatch()
    if (this.follow) this.engine.target.set(this.player.position.x, 0, this.player.position.z)
    this.engine.step(dt)
  }

  /** Draws the floor and moves the HTML tags along. Skipped while the window is hidden. */
  draw(): void {
    this.engine.render()
    this.overlays.update()
  }

  /** The agent's sprite, standing, for the reading screen; null without a sheet. */
  figure(agentId: string, wave = false): HTMLCanvasElement | null {
    const actor = this.actors.get(agentId)
    return actor ? figureOf(actor.avatar, wave) : null
  }
}
