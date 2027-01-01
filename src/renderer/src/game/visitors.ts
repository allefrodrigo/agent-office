import type { FloorPeer } from '@shared/remote'
import { fromPeerId } from '@shared/remote'
import { GROUND_FLOOR_ID } from '@shared/meeting-map'
import type { RemotePresence } from '@shared/types'
import type { PixelEngine } from '../pixel/engine'
import { Avatar } from '../world/avatar'
import * as L from '../world/layout'
import type { Office } from '../world/office'
import { Tag, type Overlays } from '../world/overlays'
import { tileOf, type Upper } from './types'

// The players of the paired computers, walking on the floors this office shows: yours when they
// come over, theirs when they are at home and you look.

/** A bit faster than a player walks, so the steps that arrive a few times a second never pile up. */
const SPEED = 4.4
/** Farther than this between two steps is not a walk: the floor changed, or news were late. */
const JUMP = 5

/** The desks of a ground floor as the other offices draw it. */
const DRAWN_DESKS = L.projectPlan([]).teamDesks

interface Visitor {
  at: RemotePresence
  /** Null while its floor is not one of this office's. */
  body: { avatar: Avatar; tag: Tag; key: string; label: string } | null
}

export interface VisitorDeps {
  engine: PixelEngine
  overlays: Overlays
  uppers(): readonly Upper[]
  floorOf(n: number): Office
  peer(id: string): FloorPeer | undefined
}

export class Visitors {
  private all = new Map<string, Visitor>()

  constructor(private d: VisitorDeps) {}

  /** News of where a computer's player is; null = nowhere to be seen. */
  set(peerId: string, at: RemotePresence | null): void {
    const v = this.all.get(peerId)
    if (!at) {
      if (v) this.drop(v)
      this.all.delete(peerId)
      return
    }
    if (v) v.at = at
    else this.all.set(peerId, { at, body: null })
    this.place(peerId, false)
  }

  /** The floors or the paired computers changed: everyone takes their place again. */
  refresh(): void {
    for (const id of this.all.keys()) this.place(id, true)
  }

  private drop(v: Visitor): void {
    if (!v.body) return
    v.body.avatar.dispose()
    this.d.engine.scene.remove(v.body.avatar.root)
    this.d.overlays.remove(v.body.tag)
    v.body = null
  }

  /** Where it is in this office: the floor on screen that stands for its floor, and the spot there. */
  private spot(at: RemotePresence): { floor: number; x: number; z: number } | null {
    const uppers = this.d.uppers()
    const ground = at.floor === GROUND_FLOOR_ID
    const floor = ground ? 0 : uppers.findIndex((u) => u.project.id === at.floor) + 1
    if (!ground && !floor) return null
    // Someone over here saw this ground floor drawn as a project's; and the other way around over there.
    const theirs = fromPeerId(at.floor)?.id === GROUND_FLOOR_ID
    const p = ground ? L.acrossGround(at, DRAWN_DESKS, L.DESKS) : theirs ? L.acrossGround(at, L.DESKS, uppers[floor - 1].scene.plan.teamDesks) : at
    const x = Math.min(L.W - 0.5, Math.max(0.5, p.x))
    const z = Math.min(L.H - 0.5, Math.max(0.3, p.z))
    // Its rooms may not be the ones drawn here: never inside a wall or a table.
    const grid = this.d.floorOf(floor).grid
    const [tx, tz] = [Math.floor(x), Math.floor(z)]
    if (grid.walkable(tx, tz)) return { floor, x, z }
    const free = grid.nearestWalkable(tx, tz)
    return free && { floor, x: free[0] + 0.5, z: free[1] + 0.5 }
  }

  private place(peerId: string, fresh: boolean): void {
    const v = this.all.get(peerId)!
    const peer = this.d.peer(peerId)
    const to = peer ? this.spot(v.at) : null
    if (!peer || !to) return this.drop(v)
    const key = JSON.stringify(v.at.look)
    if (v.body && v.body.key !== key) this.drop(v)
    const label = `${v.at.name} · ${peer.name}`
    const isNew = !v.body
    if (!v.body) {
      const avatar = new Avatar(v.at.look, `visitor:${peerId}`)
      avatar.speed = SPEED
      this.d.engine.scene.add(avatar.root)
      const tag = this.d.overlays.add(new Tag(avatar.anchor, label))
      tag.el.classList.add('tag-visitor')
      tag.setDot('you')
      v.body = { avatar, tag, key, label }
    } else if (v.body.label !== label) {
      v.body.label = label
      v.body.tag.setName(label)
    }
    v.body.tag.el.style.setProperty('--peer', peer.color)
    const { avatar } = v.body
    const [ax, az] = tileOf(avatar.position)
    const far = Math.hypot(avatar.position.x - to.x, avatar.position.z - to.z)
    if (isNew || fresh || avatar.floor !== to.floor || far > JUMP) {
      avatar.floor = to.floor
      avatar.placeAt(to.x, to.z)
      avatar.face(v.at.angle, true, true)
      return
    }
    const face = () => avatar.face(v.at.angle)
    if (far < 0.05) return face()
    // Straight there, unless a wall came between two steps.
    const path = Math.max(Math.abs(ax - Math.floor(to.x)), Math.abs(az - Math.floor(to.z))) > 1 ? this.d.floorOf(to.floor).grid.findPath(ax, az, Math.floor(to.x), Math.floor(to.z)) : null
    avatar.walk([...(path ?? []).slice(0, -1).map(([x, z]) => ({ x: x + 0.5, z: z + 0.5 })), { x: to.x, z: to.z }], face)
  }

  update(dt: number): void {
    for (const v of this.all.values()) v.body?.avatar.update(dt)
  }

  /** Only the floor on screen is drawn. */
  show(view: number): void {
    for (const { body } of this.all.values()) {
      if (!body) continue
      body.avatar.root.visible = body.avatar.floor === view
      body.tag.hidden = body.avatar.floor !== view
    }
  }

  *avatars(): Generator<Avatar> {
    for (const { body } of this.all.values()) if (body) yield body.avatar
  }
}
