import { cleanCode, CODE_LENGTH, formatCode, validCode } from '@shared/remote'
import { GROUND_FLOOR_ID } from '@shared/meeting-map'
import { allows } from '@shared/remote-calls'
import type { Peer, RemoteLevel, TailnetDevice } from '@shared/types'
import type { State } from '../../state'
import { announce, keepFocus } from '../a11y'
import { h, icon } from '../dom'
import { cleanError, confirmDialog, field } from '../modals'
import './computers.css'
import { countdown, LEVELS, LINK, RESTING, systemName, tailscaleLine } from './text'

// Configurações → Computadores: pair two offices, choose what each one sees, pause and forget.

type Toast = (text: string, kind?: 'info' | 'ok' | 'err') => void

/** Marks what this office shows to another computer. A floor starts unchecked: nothing goes out by accident. */
function floorChecks(state: State, picked: string[], onChange: (ids: string[]) => void, keyPrefix = ''): HTMLElement {
  const ids = new Set(picked)
  const row = (id: string, label: string) => {
    const box = h('input', { type: 'checkbox', 'data-focus-key': `${keyPrefix}floor:${id}` }) as HTMLInputElement
    box.checked = ids.has(id)
    box.addEventListener('change', () => {
      if (box.checked) ids.add(id)
      else ids.delete(id)
      onChange([...ids])
    })
    return h('label', { class: 'check' }, box, label)
  }
  return h('div', { class: 'peer-floors' }, row(GROUND_FLOOR_ID, 'Térreo'), ...state.settings.projects.map((p) => row(p.id, p.name)))
}

/** `leave` = another tab opened: the code only works while it is on the screen. */
export function computersPanel(root: HTMLElement, state: State, toast: Toast): { el: HTMLElement; leave(): void; dispose(): void } {
  const fail = (err: unknown) => toast(cleanError(err), 'err')
  const run = (job: Promise<unknown>) => void job.catch(fail)

  const body = h('div', { class: 'computers bridge-box' })
  /** Which screen is open. The two pairing screens keep what was typed: they are drawn once. */
  let screen: 'list' | 'accept' | 'connect' = 'list'
  let drawn = ''
  let clock: ReturnType<typeof setInterval> | null = null

  const show = (next: typeof screen) => {
    screen = next
    if (ending) clearTimeout(ending)
    ending = null
    drawn = ''
    render()
    body.querySelector<HTMLElement>('[data-first]')?.focus()
  }

  // ---------- this computer and the paired ones ----------

  const thisComputer = () => {
    const { remote } = state
    const line = tailscaleLine(remote.tailscale)
    const name = h('input', { class: 'input', value: remote.name, maxlength: 40, 'data-focus-key': 'name' })
    name.addEventListener('change', () => {
      if (name.value.trim()) run(window.office.remoteRename(name.value.trim()))
      else name.value = state.remote.name
    })
    const pause = h('input', { type: 'checkbox', 'data-focus-key': 'pause' }) as HTMLInputElement
    pause.checked = remote.paused
    pause.addEventListener('change', () => run(window.office.remotePause(pause.checked)))
    const link = remote.tailscale.link
    return h(
      'div',
      { class: 'bridge-box' },
      h('div', { class: 'bridge-title' }, icon('laptop', 16), 'Este computador'),
      field('Nome que os outros veem', name),
      h('div', { class: 'bridge-status' }, h('span', { class: `dot dot-${line.dot}` }), line.text),
      link ? h('button', { class: 'btn', type: 'button', onclick: () => run(window.office.openExternal(link)) }, icon('external', 14), 'Abrir a página do Tailscale que resolve') : null,
      remote.vault ? null : h('div', { class: 'confirm-warn' }, icon('alert', 16), h('span', {}, 'O cofre de senhas do sistema não está disponível. Sem ele não dá para guardar a chave do pareamento.')),
      remote.peers.length ? h('label', { class: 'check' }, pause, 'Pausar o acesso: ninguém vê este escritório, e os pareamentos ficam') : null,
    )
  }

  const peerCard = (p: Peer) => {
    const link = p.watch && p.link === 'off' ? { ...LINK.off, help: RESTING } : LINK[p.link]
    const view = state.paired.peer(p.id)
    const update = (patch: Parameters<typeof window.office.remoteUpdatePeer>[1]) => run(window.office.remoteUpdatePeer(p.id, patch))
    const box = (key: string, on: boolean, change: (on: boolean) => void) => {
      const el = h('input', { type: 'checkbox', 'data-focus-key': `${p.id}:${key}` }) as HTMLInputElement
      el.checked = on
      el.addEventListener('change', () => change(el.checked))
      return el
    }
    const at = LEVELS.find((l) => l.value === p.level)!
    /** Going up asks first: this screen is the only place where a computer gets more power over this one. */
    const setLevel = async (select: HTMLSelectElement) => {
      const next = LEVELS.find((l) => l.value === (select.value as RemoteLevel))!
      if (next.warn && !allows(p.level, next.value)) {
        const yes = await confirmDialog(root, {
          title: `Deixar ${p.name} ${next.value === 'command' ? 'comandar' : 'conversar com'} os agentes daqui?`,
          warn: next.warn,
          text: 'Libere só para um computador seu, que pede senha para entrar. Terminal, contas, configurações e o modo "Sem pedir nada" nunca são liberados. Dá para voltar atrás a qualquer hora, aqui ou no Pausar.',
          confirm: next.value === 'command' ? 'Deixar comandar' : 'Deixar conversar',
          cancel: 'Agora não',
          danger: true,
        })
        if (!yes) return void (select.value = p.level)
      }
      update({ level: next.value })
    }
    const level = h('select', { class: 'input', 'data-focus-key': `${p.id}:level` }, ...LEVELS.map((l) => h('option', { value: l.value }, l.label))) as HTMLSelectElement
    level.value = p.level
    level.addEventListener('change', () => void setLevel(level))
    const forget = async () => {
      const yes = await confirmDialog(root, {
        title: `Esquecer ${p.name}?`,
        text: 'A conexão cai agora e nenhum dos dois vê mais o outro. Para voltar, pareie de novo com um código.',
        confirm: 'Esquecer',
        cancel: 'Manter',
        danger: true,
      })
      if (yes) run(window.office.remoteForget(p.id))
    }
    return h(
      'div',
      { class: 'bridge-box peer-card', style: `--peer:${view?.color ?? 'var(--line)'}` },
      h(
        'div',
        { class: 'peer-head' },
        h('div', { class: 'bridge-title' }, icon('laptop', 16), p.name, h('span', { class: 'chip' }, systemName(p.platform))),
        h('div', { class: 'bridge-status' }, h('span', { class: `dot dot-${link.dot}` }), link.label),
      ),
      link.help ? h('div', { class: 'field-hint' }, link.help) : null,
      h('label', { class: 'check' }, box('watch', p.watch, (watch) => update({ watch })), `Mostrar aqui os andares de ${p.name}`),
      field(`O que ${p.name} pode fazer neste escritório`, level, at.hint),
      p.level === 'off'
        ? null
        : h('div', { class: 'peer-sees' }, h('div', { class: 'field-hint' }, p.floors.length ? 'Só nos andares marcados:' : 'Nenhum andar marcado: ele não vê nada.'), floorChecks(state, p.floors, (floors) => update({ floors }), `${p.id}:`)),
      p.watching ? h('div', { class: 'peer-watching' }, icon('eye', 14), 'Está vendo agora.') : null,
      h(
        'div',
        { class: 'bridge-row bridge-row-start' },
        p.watch && p.link !== 'online' ? h('button', { class: 'btn', type: 'button', 'data-focus-key': `${p.id}:retry`, onclick: () => run(window.office.remoteRetry()) }, icon('reset', 14), 'Tentar agora') : null,
        h('button', { class: 'btn btn-danger-soft', type: 'button', 'data-focus-key': `${p.id}:forget`, onclick: () => void forget() }, icon('trash', 14), 'Esquecer'),
      ),
    )
  }

  const list = () => {
    const { peers, vault } = state.remote
    return [
      h('div', { class: 'bridge-title' }, icon('laptop', 16), 'Computadores'),
      h('p', { class: 'field-hint' }, 'Pareie dois computadores seus pelo Tailscale para ver, daqui, os andares e os agentes do outro. A conversa vai direto de um para o outro, cifrada. Cada um decide, na própria tela, o que o outro pode fazer: só ver, conversar ou comandar. Contas e custos não saem do computador deles. As mudanças aqui valem na hora.'),
      thisComputer(),
      ...peers.map(peerCard),
      h(
        'div',
        { class: 'peer-add' },
        h('button', { class: 'btn btn-primary', type: 'button', disabled: !vault, 'data-first': true, 'data-focus-key': 'connect', onclick: () => show('connect') }, icon('plug', 15), 'Conectar a um computador'),
        h('button', { class: 'btn', type: 'button', disabled: !vault, 'data-focus-key': 'accept', onclick: () => void startAccept() }, icon('plus', 15), 'Aceitar um computador'),
      ),
      h('p', { class: 'field-hint' }, 'No computador que vai ser visto, escolha Aceitar: aparece um código. No outro, escolha Conectar e digite o código.'),
    ]
  }

  // ---------- accept: the code, then who typed it ----------

  /** The offer was on the screen: when it goes, it ended (paired, refused or out of time). */
  let hadOffer = false
  let before = new Map<string, number>()
  let accepted = false
  let ending: ReturnType<typeof setTimeout> | null = null
  /** The pairing made since this screen opened (the same computer again counts: it has a new date). */
  const fresh = () => state.remote.peers.find((p) => before.get(p.id) !== p.pairedAt)

  const startAccept = async () => {
    hadOffer = false
    accepted = false
    before = new Map(state.remote.peers.map((p) => [p.id, p.pairedAt]))
    show('accept')
    try {
      await window.office.remoteOffer()
    } catch (err) {
      fail(err)
      if (screen === 'accept') show('list')
    }
  }

  const leaveAccept = () => {
    hadOffer = false
    if (state.remote.offer) run(window.office.remoteCancelOffer())
    show('list')
  }

  const accept = () => {
    const offer = state.remote.offer
    if (!offer) {
      return [h('p', { class: 'field-hint' }, accepted ? 'Terminando o pareamento…' : 'Abrindo a porta no Tailscale…')]
    }
    if (!offer.guest) {
      const left = h('b', { class: 'code-left' }, countdown(offer.until, Date.now()))
      clock = setInterval(() => (left.textContent = countdown(offer.until, Date.now())), 500)
      return [
        h('p', { class: 'field-hint' }, 'No outro computador, abra Configurações → Computadores → Conectar a um computador, escolha este e digite:'),
        h('div', { class: 'pair-code', 'aria-label': `Código ${offer.code.split('').join(' ')}` }, formatCode(offer.code)),
        h('p', { class: 'field-hint' }, 'Vale por ', left, ', uma vez só. Não mande por mensagem: leia na tela.'),
        h('div', { class: 'bridge-row bridge-row-start' }, h('button', { class: 'btn', type: 'button', 'data-first': true, 'data-focus-key': 'back', onclick: leaveAccept }, 'Cancelar')),
      ]
    }
    let floors: string[] = []
    const g = offer.guest
    const watch = h('input', { type: 'checkbox', 'data-focus-key': 'new:watch' }) as HTMLInputElement
    watch.checked = g.share
    const yes = h('button', { class: 'btn btn-primary', type: 'button', 'data-focus-key': 'yes' }, icon('check', 15), 'Deixar ver')
    yes.addEventListener('click', () => {
      yes.disabled = true
      accepted = true
      ending = setTimeout(() => {
        if (screen !== 'accept' || fresh()) return
        toast('O outro computador saiu antes de terminar. Gere um código novo.', 'err')
        show('list')
      }, 10_000)
      window.office.remoteAccept(floors, watch.checked).catch((err) => {
        accepted = false
        fail(err)
        show('list')
      })
    })
    return [
      h('div', { class: 'pair-guest' }, icon('laptop', 16), h('span', {}, h('b', {}, g.name), ` (${systemName(g.platform)}${g.device && g.device !== g.name ? `, no Tailscale "${g.device}"` : ''}) digitou o código e quer ver este escritório.`)),
      h('div', { class: 'peer-sees' }, h('div', { class: 'field-hint' }, 'Marque os andares que ele pode ver. Dá para mudar depois.'), floorChecks(state, [], (ids) => (floors = ids), 'new:')),
      h('p', { class: 'field-hint' }, 'Ele vê os agentes desses andares: o que fazem agora, o que perguntam e o que entregam. Não vê contas nem custos, e não manda em ninguém. Para ele conversar ou comandar, mude depois nesta tela.'),
      g.share ? h('label', { class: 'check' }, watch, `Mostrar aqui os andares que ${g.name} oferece`) : null,
      h('div', { class: 'bridge-row bridge-row-start' }, yes, h('button', { class: 'btn btn-danger-soft', type: 'button', 'data-focus-key': 'no', onclick: leaveAccept }, 'Recusar')),
    ]
  }

  // ---------- connect: pick the computer, type the code ----------

  const connect = () => {
    const pick = h('select', { class: 'input', 'data-first': true })
    const none = h('div', { class: 'field-hint' }, 'Lendo os computadores do Tailscale…')
    const code = h('input', { class: 'input pair-input', placeholder: 'XXXX-XXXX-XXXX', maxlength: 20, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'characters' })
    let share: string[] = []
    const go = h('button', { class: 'btn btn-primary', type: 'button', disabled: true }, icon('plug', 15), 'Conectar')
    let busy = false
    const ready = () => (go.disabled = busy || !pick.value || !validCode(cleanCode(code.value)))
    const fill = (devices: TailnetDevice[]) => {
      const kept = pick.value
      pick.replaceChildren(...devices.map((d) => h('option', { value: d.address }, `${d.name} (${systemName(d.os)})${d.online ? '' : ', fora do ar'}`)))
      if (devices.some((d) => d.address === kept)) pick.value = kept
      pick.classList.toggle('hidden', !devices.length)
      none.textContent = devices.length ? '' : tailscaleHint()
      none.classList.toggle('hidden', !!devices.length)
      ready()
    }
    const tailscaleHint = () => (state.remote.tailscale.state === 'ready' ? 'Nenhum outro computador na sua conta do Tailscale. Instale lá, com a mesma conta, e atualize a lista.' : tailscaleLine(state.remote.tailscale).text)
    const load = () => void window.office.remoteDevices().then(fill, (err) => (fill([]), fail(err)))
    code.addEventListener('input', () => {
      const clean = cleanCode(code.value).slice(0, CODE_LENGTH)
      // Only while typing at the end, so a fix in the middle does not lose its place.
      if (code.selectionStart === code.value.length) code.value = formatCode(clean)
      ready()
    })
    const start = async () => {
      if (go.disabled) return
      busy = true
      ready()
      note.textContent = 'Conectando. Se o código estiver certo, aceite no outro computador.'
      try {
        await window.office.remotePair(pick.value, code.value, share)
        toast('Pareado. Os andares dele aparecem no elevador.', 'ok')
        if (screen === 'connect') show('list')
      } catch (err) {
        note.textContent = cleanError(err)
        announce(note.textContent, 'assertive')
      } finally {
        busy = false
        ready()
      }
    }
    go.addEventListener('click', () => void start())
    code.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void start()
    })
    pick.addEventListener('change', ready)
    const note = h('div', { class: 'field-hint pair-note', role: 'status' })
    load()
    return [
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Computador'), h('div', { class: 'path-row' }, pick, h('button', { class: 'icon-btn', type: 'button', title: 'Atualizar a lista', 'aria-label': 'Atualizar a lista', onclick: load }, icon('reset', 15))), none),
      field('Código que está na tela dele', code, 'São 12 letras e números. Aparece em Configurações → Computadores → Aceitar um computador.'),
      h('details', { class: 'peer-share' }, h('summary', {}, 'Mostrar também este escritório para ele (opcional)'), floorChecks(state, [], (ids) => (share = ids), 'share:')),
      note,
      h('div', { class: 'bridge-row bridge-row-start' }, go, h('button', { class: 'btn', type: 'button', onclick: () => show('list') }, 'Voltar')),
    ]
  }

  // ---------- drawing ----------

  const render = () => {
    const { remote } = state
    if (screen === 'accept') {
      if (remote.offer) hadOffer = true
      else if (hadOffer) {
        // Over: paired, refused, out of tries or out of time. After a yes, the pairing itself comes a moment later.
        const peer = fresh()
        if (peer || !accepted) {
          if (peer) toast(`${peer.name} pareado.`, 'ok')
          else toast('O código não vale mais. Gere outro se ainda precisar.')
          hadOffer = false
          return show('list')
        }
      }
    }
    const key = screen === 'list' ? JSON.stringify([remote, state.settings.projects.map((p) => [p.id, p.name])]) : screen === 'accept' ? JSON.stringify([remote.offer, accepted]) : 'connect'
    if (key === drawn) return
    // A name being typed is not thrown away by an update of the connection.
    const a = document.activeElement
    if (screen === 'list' && drawn && a instanceof HTMLInputElement && a.type !== 'checkbox' && body.contains(a) && a.value !== remote.name) return
    drawn = key
    if (clock) clearInterval(clock)
    clock = null
    keepFocus(body, () => body.replaceChildren(...(screen === 'list' ? list() : screen === 'accept' ? accept() : connect()).filter((x): x is HTMLElement => !!x)))
    if (screen === 'accept' && remote.offer?.guest) announce(`${remote.offer.guest.name} quer ver este escritório.`, 'assertive')
  }

  const off = state.onChange(render)
  render()
  // Reads Tailscale now; the answer comes as a `remote` event.
  run(window.office.remoteState())
  return {
    el: h('div', { class: 'set-sections' }, body),
    leave: () => (screen === 'accept' ? leaveAccept() : undefined),
    dispose: () => {
      off()
      if (clock) clearInterval(clock)
      if (ending) clearTimeout(ending)
      if (screen === 'accept' && state.remote.offer) run(window.office.remoteCancelOffer())
    },
  }
}
