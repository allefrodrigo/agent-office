import * as THREE from 'three'
import type { FloorView } from '@shared/remote'
import type { ProjectFloor, SquadInfo } from '@shared/types'
import { brandOf, releaseLogos } from '../world/brand'
import { disposeTree } from '../world/dispose'
import * as L from '../world/layout'
import { buildUpperFloor } from '../world/upper-floor'
import { Tag } from '../world/overlays'
import { GameBase } from './base'
import { RIDE_S, SPAWN_POINT, type Actor } from './types'

/** Elevator and floors: rides between floors, the project floors and which one is drawn. */
export abstract class GameFloors extends GameBase {
  /**
   * Takes an avatar to another floor: it walks into the elevator, rides, and steps
   * out upstairs (or downstairs). `then` runs on arrival if the goal is still the same.
   */
  protected travel(actor: Actor, floor: number, instant: boolean, then: () => void): void {
    const av = actor.avatar
    if (av.floor === floor) return then()
    if (instant) {
      av.floor = floor
      av.placeAt(SPAWN_POINT.x, SPAWN_POINT.z + 1)
      return then()
    }
    const trip = actor.trip
    this.route(av, L.SPAWN_TILE, SPAWN_POINT, () => {
      if (actor.trip !== trip || actor.goal === 'leave') return
      this.ding(av.floor)
      actor.riding = true
      setTimeout(() => {
        av.floor = floor
        av.placeAt(SPAWN_POINT.x, SPAWN_POINT.z)
        av.face(0)
        this.ding(floor)
        actor.riding = false
        if (!this.actors.has(actor.id) || actor.goal === 'leave') return
        if (actor.trip === trip) then()
        else {
          actor.goal = null
          this.reconcile(actor)
        }
      }, RIDE_S * 1000 + 600)
    })
  }

  // ---------- floors ----------

  /**
   * Builds the project floors again when the floors or their squads change, from the first one
   * that did: a paired computer that comes or goes leaves the floors below it as they were.
   */
  setProjects(projects: FloorView[], squads: SquadInfo[], notify = true): void {
    const squadsOf = (p: ProjectFloor) => squads.filter((q) => q.cwd === p.cwd)
    // Every floor has its Estúdio criativo room while Codex is ready (without Codex it is not built) and its Sala de reunião.
    // A floor of a paired computer has neither: those rooms open this computer's things.
    const plans = projects.map((p) => L.projectPlan(squadsOf(p), this.studios && !p.peer, !p.peer))
    const logoKey = (p: ProjectFloor) => (p.logo ? `${p.logo.length}:${p.logo.slice(-48)}` : '')
    const keys = projects.map((p, i) => JSON.stringify([p.id, p.name, this.studios && !p.peer, squadsOf(p).length, plans[i].sectors.map((r) => [r.name, r.desks.length]), logoKey(p), p.brandColor, !!p.uniform]))
    const old = this.upperKeys
    if (old && keys.length === old.length && keys.every((k, i) => k === old[i])) return
    /** Floors 1..keep stay on screen untouched. */
    let keep = 0
    while (old && keep < keys.length && keys[keep] === old[keep]) keep++
    this.upperKeys = keys
    const playerOn = this.upperOf(this.player.floor)?.project.id
    const wasFar = !!this.currentFar

    for (const m of this.members.values()) if (m.avatar.floor > keep) this.memberGone(m)
    this.uppers.forEach((u, i) => {
      if (i < keep) return
      // the whole floor leaves the GPU: walls, furniture, screens, signs and their textures
      disposeTree(u.scene.group)
      this.engine.scene.remove(u.scene.group)
      this.overlays.clearLabels(i + 1)
      if (u.boardTag) this.overlays.remove(u.boardTag)
      if (u.studioTag) this.overlays.remove(u.studioTag)
      if (u.meetingTag) this.overlays.remove(u.meetingTag)
      this.overlays.remove(u.alarmTag)
      this.overlays.remove(u.moneyTag)
      this.overlays.remove(u.routinesTag)
      for (const t of u.stepTags) this.overlays.remove(t)
    })
    const kept = this.uppers.slice(0, keep)
    kept.forEach((u, i) => (u.project = projects[i]))
    const built = projects.slice(keep).map((project, at) => {
      const i = keep + at
      const n = i + 1
      const plan = plans[i]
      const scene = buildUpperFloor(plan, brandOf(project))
      scene.reducedMotion = this.reducedEffects
      scene.setNight(this.engine.night)
      this.engine.scene.add(scene.group)
      this.overlays.label('Diretoria', (L.DIRECTOR_RECT[0] + L.DIRECTOR_RECT[2]) / 2, 9.4, n)
      for (const r of [...plan.team, ...plan.sectors, ...(plan.studio ? [plan.studio] : []), ...(plan.meeting ? [plan.meeting] : [])]) this.overlays.label(r.name, (r.rect[0] + r.rect[2]) / 2, r.top ? 9.4 : r.rect[3] - 0.6, n)
      let boardTag: Tag | null = null
      if (squadsOf(project).length && !project.peer) {
        boardTag = this.overlays.add(new Tag(scene.board, '▶ Contratar squad', false, () => this.hooks.onRunSquad(project)))
        boardTag.setDot('term')
      }
      let studioTag: Tag | null = null
      if (scene.studioBoard) {
        studioTag = this.overlays.add(new Tag(scene.studioBoard, '🎨 Abrir estúdio criativo', false, () => this.hooks.onStudio(project)))
        studioTag.setDot('term')
      }
      const meetingTag = scene.meetingAnchor ? this.meetingTagFor(scene.meetingAnchor, project.id) : null
      const stepTags = plan.directors.map((d) => {
        const anchor = new THREE.Object3D()
        anchor.position.set(d.x + d.w / 2, 0.95, d.z + 1.2)
        scene.group.add(anchor)
        const tag = this.overlays.add(new Tag(anchor, ''))
        tag.el.classList.add('tag-step')
        return tag
      })
      return { project, scene, boardTag, studioTag, meetingTag, stepTags, alarmTag: this.alarmTagFor(scene.alarm), moneyTag: this.moneyTagFor(scene.money), routinesTag: this.routinesTagFor(scene.routines) }
    })
    this.uppers = [...kept, ...built]
    // the money, the routines and the plan limits of another computer are not shown here
    for (const u of built) if (u.project.peer) for (const thing of [u.scene.money.group, u.scene.routines.group, u.scene.alarm.group]) thing.visible = false
    this.office.setFloors(projects.length + 1)
    for (const u of this.uppers) u.scene.setFloors(projects.length + 1)
    // a meeting going on keeps its sign and timer on the new floor
    this.syncMeetingRooms()

    // The player stays with the same project, wherever its floor is now; a floor that is gone sends them down.
    const at = playerOn ? this.uppers.findIndex((u) => u.project.id === playerOn) + 1 : 0
    if (this.player.floor > 0 && at === 0) this.goFloor(0)
    else this.player.floor = at
    // Everyone on a rebuilt floor starts over on the new plans, on their project's floor (or downstairs if it is gone).
    for (const actor of this.actors.values()) {
      const a = this.state.person(actor.id)
      if (!a || actor.goal === 'leave' || (actor.avatar.floor <= keep && this.homeFloor(a) <= keep)) continue
      actor.goal = null
      // inside the elevator: the ride ends on a floor that may be another one now
      if (actor.riding) actor.trip++
      actor.avatar.floor = this.homeFloor(a)
      this.reconcile(actor, true)
    }
    for (const h of this.helpers.values()) h.avatar.floor = this.actors.get(h.parentId)?.avatar.floor ?? 0
    // Your floor went with its computer: agents that were waiting for you to come back can walk over.
    if (wasFar && !this.currentFar) for (const actor of this.actors.values()) this.reconcile(actor)
    // Uniforms follow the floor settings, even for agents that did not move.
    for (const actor of this.actors.values()) {
      const a = this.state.person(actor.id)
      if (a) this.dress(actor.avatar, a)
    }
    for (const h of this.helpers.values()) {
      const a = this.state.person(h.parentId)
      if (a) h.avatar.setUniform(this.uniformFor(a))
    }
    // everyone wears the current logos now: patches of replaced or removed ones go
    releaseLogos(new Set(projects.flatMap((p) => (p.logo ? [p.logo] : []))))
    this.syncBoards()
    // the new floors' routines boards are blank until drawn
    this.routinesIn = 0
    if (notify) this.hooks.onFloor(this.player.floor)
  }

  /** Codex is ready: every floor builds its Estúdio criativo room. */
  setStudios(on: boolean): void {
    if (on === this.studios) return
    this.studios = on
    this.setProjects(this.state.floors, this.state.everySquad, false)
  }

  get floors(): string[] {
    return ['Térreo', ...this.uppers.map((u) => u.project.name)]
  }

  get currentFloor(): number {
    return this.player.floor
  }

  /** The project of the floor the player is on; null on the ground floor and on a paired computer's floor. */
  get currentProject(): ProjectFloor | null {
    const p = this.upperOf(this.player.floor)?.project
    return p && !p.peer ? p : null
  }

  /** The paired computer's floor the player is on; null on the floors of this one. */
  get currentFar(): FloorView | null {
    const p = this.upperOf(this.player.floor)?.project
    return p?.peer ? p : null
  }

  /** The player takes the elevator: out on the other floor, with the camera. */
  goFloor(n: number): void {
    if (n === this.player.floor || n < 0 || n > this.uppers.length) return
    const p = this.player
    const wasFar = !!this.currentFar
    p.stop()
    p.pose = 'stand'
    p.seatY = 0
    this.ding(p.floor)
    p.floor = n
    p.placeAt(SPAWN_POINT.x, SPAWN_POINT.z)
    p.face(0)
    this.ding(n)
    this.engine.jumpTo(p.position.x, p.position.z)
    this.follow = true
    this.route(p, [L.SPAWN_TILE[0], L.SPAWN_TILE[1] + 1], null, () => undefined)
    // agents that need you stop following (or start again) when you leave this computer's floors
    if (wasFar !== !!this.currentFar) for (const actor of this.actors.values()) this.reconcile(actor)
    this.hooks.onFloor(n)
  }

  /** Only the floor the player is on is drawn. */
  protected showFloor(): void {
    const view = this.player.floor
    this.office.group.visible = view === 0
    this.overlays.floor = view
    for (const a of this.actors.values()) {
      const here = a.avatar.floor === view
      a.avatar.root.visible = here
      a.tag.hidden = !here
    }
    for (const h of this.helpers.values()) {
      h.avatar.root.visible = h.avatar.floor === view
      h.tag.hidden = h.avatar.floor !== view
    }
    for (const m of this.members.values()) {
      m.avatar.root.visible = m.avatar.floor === view
      m.tag.hidden = m.avatar.floor !== view
    }
    this.uppers.forEach((u, i) => {
      const here = view === i + 1
      u.scene.group.visible = here
      if (u.boardTag) u.boardTag.hidden = !here
      if (u.studioTag) u.studioTag.hidden = !here
      if (u.meetingTag) u.meetingTag.hidden = !here
      const seated = here ? this.directorsOn(i + 1) : null
      u.stepTags.forEach((t, d) => (t.hidden = !seated?.has(d)))
    })
    this.skull.tag.hidden = view !== 0
    this.pcTag.hidden = view !== 0
    this.alarmTag.hidden = view !== 0 || !this.office.alarm.on
    this.moneyTag.hidden = view !== 0
    this.routinesTag.hidden = view !== 0
    this.coffeeTag.hidden = view !== 0
    this.meetingTag.hidden = view !== 0
    this.uppers.forEach((u, i) => {
      u.alarmTag.hidden = view !== i + 1 || !u.scene.alarm.on
      u.moneyTag.hidden = view !== i + 1 || !!u.project.peer
      u.routinesTag.hidden = view !== i + 1 || !!u.project.peer
    })
  }
}
