import { GROUND_FLOOR_ID } from '@shared/meeting-map'
import { fromPeerId } from '@shared/remote'
import { allows, FAR_LIMITS, FAR_MODES, type FarMode } from '@shared/remote-calls'
import type { State } from '../../state'
import { h, icon } from '../dom'
import { cleanError, field, modal } from '../modals/common'
import { brainFields, meterField, MODES } from '../modals/brain'
import { MicButton } from '../voice'

// "Novo agente" on a paired computer this one commands. The other side picks the folder (the floor's
// own), the accounts and whether it works in an isolated copy.

/** The computers that take a new agent from here: commanded, connected and with a project floor on show. */
export function hirable(state: State): { id: string; name: string }[] {
  return state.remote.peers.filter((p) => allows(state.paired.level(p.id), 'command') && floorsOf(state, p.id).length).map((p) => ({ id: p.id, name: p.name }))
}

/** The ground floor has no folder to work in. */
const floorsOf = (state: State, peer: string) => state.floors.filter((f) => f.peer?.id === peer && fromPeerId(f.id)?.id !== GROUND_FLOOR_ID)

/** "Onde": this computer or one of the others. Null when there is nothing to choose. */
export function whereField(state: State, now: string, pick: (peer: string) => void): HTMLElement | null {
  const others = hirable(state)
  if (!others.length) return null
  const select = h('select', { class: 'input' }, h('option', { value: '' }, 'Este computador'), ...others.map((p) => h('option', { value: p.id }, p.name)))
  select.value = now
  select.addEventListener('change', () => pick(select.value))
  return field('Onde', select)
}

export interface FarHireOptions {
  peer: string
  /** The floor to start on (with its computer in the id). */
  floor?: string
  /** Typed before the player chose another computer. */
  task?: string
  toast(text: string, kind?: 'info' | 'ok' | 'err'): void
  /** Another place was picked in "Onde"; '' = this computer. */
  elsewhere(peer: string, task: string): void
  hired(agentId: string): void
}

export function openFarHire(root: HTMLElement, state: State, o: FarHireOptions): void {
  const peer = state.paired.peer(o.peer)
  const floors = floorsOf(state, o.peer)
  if (!peer || !floors.length) return o.toast('Nenhum andar com projeto aparece aqui. Mostre um no outro computador, em Configurações → Computadores.', 'err')
  const floor = h('select', { class: 'input' }, ...floors.map((f) => h('option', { value: f.id }, f.name)))
  if (floors.some((f) => f.id === o.floor)) floor.value = o.floor!
  const name = h('input', { class: 'input', maxlength: FAR_LIMITS.name, placeholder: 'Ele escolhe um' })
  const task = h('textarea', { class: 'input', rows: 5, maxlength: FAR_LIMITS.task, placeholder: 'Ex.: Rode os testes e corrija o que quebrar. Vazio: ele chega e espera você falar.' })
  task.value = o.task ?? ''
  const brain = brainFields({ model: '', effort: '' })
  const modes = MODES.filter((m) => (FAR_MODES as readonly string[]).includes(m.value))
  const mode = h('select', { class: 'input' }, ...modes.map((m) => h('option', { value: m.value }, m.label)))
  const modeHint = h('span', {})
  const sync = () => (modeHint.textContent = modes.find((m) => m.value === mode.value)!.hint)
  mode.addEventListener('change', sync)
  sync()
  const go = h('button', { class: 'btn btn-primary', type: 'button' }, icon('plus', 16), 'Chamar')
  const close = () => el.remove()

  const submit = async () => {
    if (go.disabled) return
    go.disabled = true
    try {
      const a = await window.office.farCall('hire', { floor: floor.value, name: name.value.trim(), task: task.value.trim(), ...brain.value(), permissionMode: mode.value as FarMode })
      o.toast(`${a.name} está chegando em ${peer.name}.`, 'ok')
      close()
      o.hired(a.agentId)
    } catch (err) {
      o.toast(cleanError(err), 'err')
      go.disabled = false
    }
  }
  go.addEventListener('click', () => void submit())

  const where = whereField(state, o.peer, (next) => {
    close()
    o.elsewhere(next, task.value)
  })
  const el = modal(
    `Novo agente · ${peer.name}`,
    [
      ...(where ? [where] : []),
      field('Projeto', floor, `Ele trabalha na pasta desse andar, em ${peer.name}, com a conta de lá.`),
      field('Nome', name),
      field('Tarefa', task),
      field('Modelo', brain.model, brain.hint),
      meterField('Esforço', brain.meter),
      field('Permissões', mode, modeHint),
    ],
    [h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancelar'), new MicButton(task).el, go],
    close,
  )
  // Enter breaks lines in the task; ⌘/Ctrl+Enter sends from anywhere.
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || !(e.metaKey || e.ctrlKey)) return
    e.preventDefault()
    void submit()
  })
  root.append(el)
  task.focus()
}
