import './tools.css'
import type { MachineView } from '@shared/types'
import { DEFAULT_VIDEO, QUALITY_PRESETS, qualityOf } from '@shared/video'
import type { State } from '../state'
import { ageText, isOrphan, isStopping, ownerText, stopProcess, type Toast } from './backstage/shared'
import { h, icon } from './dom'
import { gauge } from './hud/info'
import { cleanError, confirmDialog, modal } from './modals'

/** 1,2 GB, 640 MB */
const bytes = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1).replace('.', ',')} GB` : `${Math.round(n / 1024 ** 2)} MB`)
const total = (list: { mem?: number }[]) => {
  const n = list.reduce((s, x) => s + (x.mem ?? 0), 0)
  return n ? ` · ${bytes(n)}` : ''
}

/** 12,3% of the whole machine; '' where unknown. */
const percent = (n: number | undefined) => (n === undefined ? '' : `${n.toLocaleString('pt-BR')}%`)

/**
 * "Liberar RAM": idle agents to put to sleep, processes nobody holds and big open apps.
 * "Liberar CPU": the scene's Economia, agents at work, background processes and busy apps.
 */
export function openFree(root: HTMLElement, state: State, toast: Toast, what: 'ram' | 'cpu'): void {
  if (root.querySelector('.backdrop-memory')) return
  let view: MachineView | null = null
  let error = ''
  let busy = false
  const now = h('div', { class: 'tl-total' })
  /** The heaviest item on screen: every bar is drawn against it, since a share of the whole machine would be a sliver. */
  let top = 0
  const sceneEl = h('section', {})
  const workEl = h('section', {})
  const bgEl = h('section', {})
  const idleEl = h('section', {})
  const looseEl = h('section', {})
  const appsEl = h('section', {})

  const section = (el: HTMLElement, title: string, note: string, rows: HTMLElement[], action?: HTMLElement) =>
    el.replaceChildren(h('div', { class: 'tl-sec-head' }, h('h3', {}, title), action ?? null), h('p', { class: 'tl-note' }, note), h('div', { class: 'tl-rows' }, ...rows))
  /** `value`: bytes, or % of the CPU; missing where unknown (no bar then). */
  const row = (title: string, sub: string, value: number | undefined, button: HTMLElement) =>
    h(
      'div',
      { class: 'tl-row' },
      h(
        'span',
        { class: 'tl-main' },
        h('span', { class: 'tl-title' }, title),
        sub ? h('span', { class: 'tl-sub' }, sub) : null,
        value === undefined ? null : h('span', { class: 'tl-meter', 'aria-hidden': 'true' }, h('i', { style: `width:${top ? Math.min(100, (value / top) * 100) : 0}%` })),
      ),
      h('span', { class: 'tl-num' }, value === undefined ? '' : what === 'cpu' ? percent(value) : memOf(value)),
      button,
    )
  const heaviest = (...lists: (number | undefined)[][]) => Math.max(0, ...lists.flat().map((n) => n ?? 0))
  const totalBar = (label: string, pct: number, text: string) => now.replaceChildren(gauge(label, pct), h('p', { class: 'tl-note' }, `${text} As barras dos itens comparam uns com os outros: a cheia é o mais pesado.`))
  const btn = (label: string, aria: string, run: () => void, off = false) => h('button', { class: 'btn btn-small', 'aria-label': aria, disabled: busy || off, onclick: run }, label)

  const reading = (empty: string, some: string, n: number) => (error ? `Não consegui ler: ${error}` : !view ? 'Lendo…' : n ? some : empty)
  const memOf = (n: number) => {
    const all = state.system?.memTotal
    return all ? `${bytes(n)} · ${percent(Math.round((n / all) * 1000) / 10)}` : bytes(n)
  }
  const appRow = (a: MachineView['apps'][number]) => row(a.name, '', what === 'cpu' ? a.cpu : a.mem, btn('Fechar', `Fechar ${a.name}`, () => void quit(a.path, a.name)))

  const drawCpu = () => {
    const work = view?.working ?? []
    const bg = state.backstage.filter((p) => (p.cpu ?? 0) >= 1).sort((a, b) => b.cpu! - a.cpu!)
    const apps = view?.busyApps ?? []
    top = heaviest([state.system?.app.cpu], work.map((a) => a.cpu), bg.map((p) => p.cpu), apps.map((a) => a.cpu))
    if (state.system) totalBar('CPU', state.system.cpu, 'Cada item mostra a média dos últimos instantes, em % da máquina inteira.')
    const video = state.settings.video ?? DEFAULT_VIDEO
    const saver = qualityOf(video) === 'saver'
    section(
      sceneEl,
      'Este escritório',
      saver ? 'O modo Economia está ligado. Para voltar, use Configurações › Vídeo.' : 'O modo Economia desenha a cena a 30 quadros por segundo e com menos efeitos. Os agentes não mudam.',
      state.system ? [row('Agent Office', '', state.system.app.cpu, btn(saver ? 'Economia ligada' : 'Ligar Economia', 'Ligar o modo Economia', () => void economy(), saver))] : [],
    )
    section(
      workEl,
      `Agentes trabalhando (${work.length})`,
      reading('Nenhum agente trabalhando.', 'Conta o que cada um está rodando, como testes e builds. Interromper para a tarefa; a conversa fica salva.', work.length),
      work.map((a) => row(a.name, '', a.cpu, btn('Interromper', `Interromper ${a.name}`, () => void interrupt(a.agentId, a.name)))),
    )
    section(
      bgEl,
      `Processos em segundo plano (${bg.length})`,
      bg.length ? 'O que os agentes deixaram rodando. Confira antes de parar: pode ser algo que você ainda usa.' : 'Nenhum pesando na CPU.',
      bg.map((p) => row(`${p.ports.length ? `:${p.ports[0]} ` : ''}${p.label}`, `${ownerText(p)} · há ${ageText(p.startedAt)}`, p.cpu, btn(isStopping(p.id) ? 'Parando…' : 'Parar', `Parar ${p.label}`, () => void stopProcess(root, p, toast, draw), isStopping(p.id)))),
    )
    section(appsEl, 'Apps que mais usam a CPU', reading('Nenhum app pesando na CPU.', 'Fechar é como apertar ⌘Q: se houver algo sem salvar, o app pergunta.', apps.length), apps.map(appRow))
  }

  const draw = () => {
    appsEl.classList.toggle('hidden', state.platform !== 'darwin')
    if (what === 'cpu') return drawCpu()
    const st = state.system
    const idle = view?.idle ?? []
    const loose = state.backstage.filter(isOrphan)
    const apps = view?.apps ?? []
    top = heaviest([...idle, ...loose, ...apps].map((x) => x.mem))
    if (st) totalBar('RAM', Math.round((st.memUsed / st.memTotal) * 100), `Em uso agora: ${bytes(st.memUsed)} de ${bytes(st.memTotal)}.`)
    section(
      idleEl,
      `Agentes parados (${idle.length})${total(idle)}`,
      reading('Nenhum agente parado ocupando memória.', 'Dormindo, o agente fica no escritório e a conversa volta na próxima mensagem. O "Sempre permitir" dado na sessão pode ser pedido de novo.', idle.length),
      idle.map((a) => row(a.name, '', a.mem, btn('Pôr para dormir', `Pôr ${a.name} para dormir`, () => void sleep([a.agentId])))),
      idle.length > 1 ? btn('Pôr todos para dormir', 'Pôr todos para dormir', () => void sleep(idle.map((a) => a.agentId))) : undefined,
    )
    section(
      looseEl,
      `Processos sem dono (${loose.length})${total(loose)}`,
      loose.length ? 'Sobraram de agentes que já saíram. Confira antes de parar: pode ser algo que você ainda usa.' : 'Nenhum processo esquecido.',
      loose.map((p) => row(`${p.ports.length ? `:${p.ports[0]} ` : ''}${p.label}`, `era de ${p.owner.name} · há ${ageText(p.startedAt)}`, p.mem, btn(isStopping(p.id) ? 'Parando…' : 'Parar', `Parar ${p.label}`, () => void stopProcess(root, p, toast, draw), isStopping(p.id)))),
    )
    section(
      appsEl,
      'Apps que mais usam memória',
      reading('Nenhum app grande aberto.', 'Fechar é como apertar ⌘Q: se houver algo sem salvar, o app pergunta.', apps.length),
      apps.map(appRow),
    )
  }
  const load = async () => {
    try {
      view = await window.office.machineView()
      error = ''
    } catch (err) {
      error = cleanError(err)
    }
    if (el.isConnected) draw()
  }
  const working = async (run: () => Promise<void>) => {
    busy = true
    draw()
    try {
      await run()
    } catch (err) {
      toast(cleanError(err), 'err')
    }
    busy = false
    await load()
  }
  const sleep = (ids: string[]) =>
    working(async () => {
      let n = 0
      for (const id of ids) if (await window.office.sleepAgent(id)) n++
      if (n) toast(n === 1 ? '1 agente dormindo. Mande uma mensagem para acordar.' : `${n} agentes dormindo. Mande uma mensagem para acordar.`, 'ok')
      else toast('Já voltaram ao trabalho: não mexi em ninguém.', 'info')
    })
  const economy = () =>
    working(async () => {
      const video = state.settings.video ?? DEFAULT_VIDEO
      const settings = await window.office.saveSettings({ video: { ...video, ...QUALITY_PRESETS.saver } })
      state.apply({ type: 'settings', settings })
      toast('Modo Economia ligado. Para voltar: Configurações › Vídeo.', 'ok')
    })
  const interrupt = async (agentId: string, name: string) => {
    const ok = await confirmDialog(root, { title: `Interromper ${name}?`, text: 'O trabalho em andamento para agora. O que já foi feito fica salvo e você pode mandar uma nova instrução.', confirm: 'Interromper', cancel: 'Continuar trabalhando', danger: true })
    if (ok) await working(() => window.office.interrupt(agentId))
  }
  const quit = async (path: string, name: string) => {
    const ok = await confirmDialog(root, { title: `Fechar ${name}?`, text: 'Tudo o que roda dentro dele também fecha, inclusive terminais e agentes abertos ali.', confirm: 'Fechar app', cancel: 'Deixar aberto', danger: true })
    if (!ok) return
    await working(async () => {
      await window.office.quitOpenApp(path)
      toast(`Pedi para ${name} fechar.`, 'ok')
      // It takes a moment to leave the process table.
      await new Promise((r) => setTimeout(r, 1500))
    })
  }
  const close = () => {
    clearInterval(timer)
    el.remove()
  }
  const el = modal(what === 'ram' ? 'Liberar RAM' : 'Liberar CPU', what === 'ram' ? [now, idleEl, looseEl, appsEl] : [now, sceneEl, workEl, bgEl, appsEl], [h('button', { class: 'btn', onclick: () => void load() }, icon('history', 14), 'Atualizar'), h('button', { class: 'btn btn-primary', onclick: close }, 'Fechar janela')], close)
  el.classList.add('backdrop-memory')
  // The numbers follow the machine, unless someone is on a button of a list.
  const timer = setInterval(() => {
    if (!busy && !(document.activeElement?.closest('.tl-row, .tl-sec-head') && el.contains(document.activeElement))) void load()
  }, 5000)
  root.append(el)
  draw()
  void load()
}
