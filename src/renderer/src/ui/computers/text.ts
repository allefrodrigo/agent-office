import { fromPeerId } from '@shared/remote'
import { GROUND_FLOOR_ID } from '@shared/meeting-map'
import type { Peer, PeerLink, RemoteLevel, TailscaleInfo } from '@shared/types'

// What the pairing screens say, in one place (Configurações → Computadores, the elevator and the ribbon).

/** The system's name in the player's words, from process.platform (or Tailscale's own name). */
export function systemName(platform: string): string {
  const p = platform.toLowerCase()
  if (p === 'darwin' || p === 'macos') return 'Mac'
  if (p === 'win32' || p === 'windows') return 'Windows'
  return p === 'linux' ? 'Linux' : platform
}

/** How a connection goes: the dot, the word beside it and what to do. */
export const LINK: Record<PeerLink, { dot: string; label: string; help?: string }> = {
  off: { dot: 'stopped', label: 'Andares escondidos aqui' },
  connecting: { dot: 'starting', label: 'Conectando…' },
  online: { dot: 'working', label: 'Conectado' },
  offline: { dot: 'stopped', label: 'Fora do ar', help: 'O computador está desligado, dormindo ou fora do Tailscale. O escritório tenta de novo sozinho.' },
  closed: { dot: 'stopped', label: 'App fechado', help: 'O computador está ligado, mas o Agent Office está fechado ou com o acesso pausado.' },
  denied: { dot: 'error', label: 'Sem permissão', help: 'O outro computador desligou o seu acesso ou desfez o pareamento. Libere por lá, ou esqueça e pareie de novo.' },
  outdated: { dot: 'error', label: 'Versões diferentes', help: 'Atualize o Agent Office nos dois computadores.' },
}

/** What a paired computer may do in this office, from nothing to everything. `warn` = asked before it goes up to this. */
export const LEVELS: { value: RemoteLevel; label: string; hint: string; warn?: string }[] = [
  { value: 'off', label: 'Nada', hint: 'Não vê este escritório.' },
  { value: 'view', label: 'Só ver', hint: 'Vê os agentes dos andares marcados: o que fazem, o que perguntam e o que entregam.' },
  {
    value: 'talk',
    label: 'Conversar',
    hint: 'Também lê a conversa dos agentes, manda mensagens e arquivos, e interrompe.',
    warn: 'Quem conversa com um agente pode fazê-lo mexer nos arquivos e rodar comandos aqui, até onde a permissão dele deixa.',
  },
  {
    value: 'command',
    label: 'Comandar',
    hint: 'Também chama e dispensa agentes, responde às permissões, lê as mudanças e faz commit.',
    warn: 'Quem estiver nele roda código neste computador como se fosse você: chama agentes nos andares marcados e aprova o que eles pedem.',
  },
]

/** Shown here by choice and still out: the page crashed with these floors on it (RemoteDesk.pageCrashed). */
export const RESTING = 'A janela caiu com estes andares na tela, então eles ficaram fora. Clique em Tentar agora para trazê-los de volta.'

export function tailscaleLine(t: TailscaleInfo): { dot: string; text: string } {
  if (t.error) return { dot: 'error', text: t.error }
  switch (t.state) {
    case 'ready':
      return { dot: 'working', text: 'Tailscale conectado.' }
    case 'missing':
      return { dot: 'error', text: 'O Tailscale não está instalado. Instale nos dois computadores, com a mesma conta.' }
    case 'login':
      return { dot: 'error', text: 'O Tailscale pede login. Abra o Tailscale e entre na sua conta.' }
    case 'stopped':
      return { dot: 'error', text: 'O Tailscale está desligado. Abra o Tailscale e conecte.' }
    default:
      return { dot: 'starting', text: 'Lendo o Tailscale…' }
  }
}

/** Number of a paired computer's floor inside its own group of the elevator: T, 1, 2… */
export function farFloorLabel(floorId: string, siblings: string[]): string {
  const own = (id: string) => fromPeerId(id)?.id ?? id
  if (own(floorId) === GROUND_FLOOR_ID) return 'T'
  return String(siblings.filter((id) => own(id) !== GROUND_FLOOR_ID).indexOf(floorId) + 1)
}

const listed = (names: string[]) => (names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} e ${names.at(-1)}`)

/** "Notebook está vendo este escritório", and which of them also command it; null when nobody is there. */
export function watchersLine(peers: Pick<Peer, 'name' | 'watching' | 'level'>[]): string | null {
  const here = peers.filter((p) => p.watching)
  if (!here.length) return null
  const line = `${listed(here.map((p) => p.name))} ${here.length === 1 ? 'está' : 'estão'} vendo este escritório`
  const bosses = here.filter((p) => p.level === 'command')
  if (!bosses.length) return line
  if (bosses.length === here.length) return `${line} e ${here.length === 1 ? 'pode' : 'podem'} comandar`
  return `${line}. ${listed(bosses.map((p) => p.name))} ${bosses.length === 1 ? 'pode' : 'podem'} comandar`
}

/** "4:07" until `until`; "0:00" once it passed. */
export function countdown(until: number, now: number): string {
  const s = Math.max(0, Math.ceil((until - now) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
