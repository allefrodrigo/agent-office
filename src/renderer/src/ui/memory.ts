import './tools.css'
import type { MemoryView } from '@shared/types'
import type { State } from '../state'
import { ageText, isOrphan, isStopping, stopProcess, type Toast } from './backstage/shared'
import { h, icon } from './dom'
import { cleanError, confirmDialog, modal } from './modals'

/** 1,2 GB, 640 MB */
const bytes = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1).replace('.', ',')} GB` : `${Math.round(n / 1024 ** 2)} MB`)
const total = (list: { mem?: number }[]) => {
  const n = list.reduce((s, x) => s + (x.mem ?? 0), 0)
  return n ? ` · ${bytes(n)}` : ''
}

/** "Liberar RAM": idle agents to put to sleep, processes nobody holds and big open apps. */
export function openMemory(root: HTMLElement, state: State, toast: Toast): void {
  if (root.querySelector('.backdrop-memory')) return
  let view: MemoryView | null = null
  let error = ''
  let busy = false
  const now = h('p', { class: 'tl-note' })
  const idleEl = h('section', {})
  const looseEl = h('section', {})
  const appsEl = h('section', {})

  const section = (el: HTMLElement, title: string, note: string, rows: HTMLElement[], action?: HTMLElement) =>
    el.replaceChildren(h('div', { class: 'tl-sec-head' }, h('h3', {}, title), action ?? null), h('p', { class: 'tl-note' }, note), h('div', { class: 'tl-rows' }, ...rows))
  const row = (title: string, sub: string, mem: number | undefined, button: HTMLElement) =>
    h('div', { class: 'tl-row' }, h('span', { class: 'tl-main' }, h('span', { class: 'tl-title' }, title), sub ? h('span', { class: 'tl-sub' }, sub) : null), h('span', { class: 'tl-num' }, mem ? bytes(mem) : ''), button)
  const btn = (label: string, aria: string, run: () => void, off = false) => h('button', { class: 'btn btn-small', 'aria-label': aria, disabled: busy || off, onclick: run }, label)

  const draw = () => {
    const st = state.system
    now.textContent = st ? `Em uso agora: ${bytes(st.memUsed)} de ${bytes(st.memTotal)} (${Math.round((st.memUsed / st.memTotal) * 100)}%).` : ''
    const idle = view?.idle ?? []
    section(
      idleEl,
      `Agentes parados (${idle.length})${total(idle)}`,
      error ? `Não consegui ler: ${error}` : !view ? 'Lendo…' : idle.length ? 'Dormindo, o agente fica no escritório e a conversa volta na próxima mensagem. O "Sempre permitir" dado na sessão pode ser pedido de novo.' : 'Nenhum agente parado ocupando memória.',
      idle.map((a) => row(a.name, '', a.mem, btn('Pôr para dormir', `Pôr ${a.name} para dormir`, () => void sleep([a.agentId])))),
      idle.length > 1 ? btn('Pôr todos para dormir', 'Pôr todos para dormir', () => void sleep(idle.map((a) => a.agentId))) : undefined,
    )
    const loose = state.backstage.filter(isOrphan)
    section(
      looseEl,
      `Processos sem dono (${loose.length})${total(loose)}`,
      loose.length ? 'Sobraram de agentes que já saíram. Confira antes de parar: pode ser algo que você ainda usa.' : 'Nenhum processo esquecido.',
      loose.map((p) => row(`${p.ports.length ? `:${p.ports[0]} ` : ''}${p.label}`, `era de ${p.owner.name} · há ${ageText(p.startedAt)}`, p.mem, btn(isStopping(p.id) ? 'Parando…' : 'Parar', `Parar ${p.label}`, () => void stopProcess(root, p, toast, draw), isStopping(p.id)))),
    )
    const apps = view?.apps ?? []
    appsEl.classList.toggle('hidden', state.platform !== 'darwin')
    section(
      appsEl,
      'Apps que mais usam memória',
      !view ? '' : apps.length ? 'Fechar é como apertar ⌘Q: se houver algo sem salvar, o app pergunta.' : 'Nenhum app grande aberto.',
      apps.map((a) => row(a.name, '', a.mem, btn('Fechar', `Fechar ${a.name}`, () => void quit(a.path, a.name)))),
    )
  }
  const load = async () => {
    try {
      view = await window.office.memoryView()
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
  const el = modal('Liberar RAM', [now, idleEl, looseEl, appsEl], [h('button', { class: 'btn', onclick: () => void load() }, icon('history', 14), 'Atualizar'), h('button', { class: 'btn btn-primary', onclick: close }, 'Fechar janela')], close)
  el.classList.add('backdrop-memory')
  // The numbers follow the machine, unless someone is on a button of a list.
  const timer = setInterval(() => {
    if (!busy && !(document.activeElement?.closest('.tl-row, .tl-sec-head') && el.contains(document.activeElement))) void load()
  }, 5000)
  root.append(el)
  draw()
  void load()
}
