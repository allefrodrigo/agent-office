// Gera no Codex as 10 variações do Chat dos bots para a beta.15: node mockups/chat-beta15/gerar.mjs [números…]
// Todas trocam o seletor de andar por pastas de andar na barra lateral. As imagens vão para img/ em JPEG
// (sips, do macOS: o PNG do Codex tem uns 1,5 MB) e o resumo de cada uma para variacoes.json.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codexBin, drawImage } from '../../scripts/pixel/codex.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const out = join(here, 'img')
mkdirSync(out, { recursive: true })

const BASE = `High-fidelity UI design mockup: a flat, straight-on screenshot of one macOS desktop app window (no device frame, no hands, no perspective, no background outside the window). Landscape 3:2.
The app is "Agent Office", screen "Chat": a chat with automation bots that run on schedules and post reports.
Visual style: dark theme, near-black charcoal main area (#141416), sidebar slightly lighter (#1B1B1F), hairline borders (white at 8%), text #ECEAF6, muted text #9A98AD, one warm terracotta-orange accent #D97757 used sparingly. Bot avatars are small, cute, original pixel-art faces in rounded squares. Clean sans-serif typography like Inter; every word crisp and legible. All UI text in Brazilian Portuguese.
REQUIRED, left sidebar: there is NO floor or project dropdown selector anywhere. The floors ("andares") are collapsible folders in a single list, like a file tree: folder "Foodwise" (expanded) with its bots and channel nested and indented under it; folder "Agent Office" (expanded, fewer items); folder "Térreo" (collapsed, chevron pointing right, showing a small count). Bots under Foodwise: Supervisor de Atendimento, Vigia da API, Revisor de atendimento, Do atendimento ao ticket, Semana do suporte, Atendente do WhatsApp; channel "# foodwise". Under Agent Office: bot "Revisor de PR" and channel "# agent-office". At the bottom of the sidebar: "Automações", "Conexões", "+ Novo bot".
Main area: the conversation with the selected bot "Supervisor de Atendimento" (subtitle "Às 12h e 18h · Foodwise"), a scheduled run line "Conforme o cron 0 12,18 · 9 passos · 29s · US$ 0,02" and the bot's report "Atendimento — 14/12 12h: nada ativo e nada pendente." with a small scoreboard (ativos 0, esperando 0, pendências 0, fechados 1) and two short bullets. Composer at the bottom with placeholder "Mensagem para Supervisor de Atendimento".
Use invented sample data only. Make it look like a polished, shippable product, not a wireframe.`

export const VARIACOES = [
  {
    n: 1,
    slug: 'arvore-classica',
    titulo: 'Árvore clássica',
    ideia: 'Pastas de andar como no Finder: seta, ícone de pasta, guias de recuo e contador de não lidas. O resto do Chat muda pouco.',
    prompt: 'Direction: a classic file-tree sidebar like Finder or VS Code: each floor row has a chevron and a folder icon, nested rows have thin vertical indent guide lines, unread counts are small orange pills on the right, each bot row shows its schedule in small muted text under the name. Keep the main area close to a standard chat with rounded message bubbles.',
  },
  {
    n: 2,
    slug: 'secoes-slack',
    titulo: 'Seções por andar',
    ideia: 'Cada andar vira uma seção com "Bots" e "Canais" dentro. No topo, atalhos para Atividade, Menções e Rodando agora. Mensagens em linhas, sem balão.',
    prompt: 'Direction: each floor is a collapsible section header in bold with a chevron and a "+" button shown on hover; inside each floor two small subgroups "Bots" and "Canais". Above the floors, three shortcuts: "Atividade", "Menções", "Rodando agora". Messages are flat full-width rows with the avatar on the left, no bubbles.',
  },
  {
    n: 3,
    slug: 'status-ao-vivo',
    titulo: 'Status ao vivo',
    ideia: 'Ponto de status em cada bot (rodando, parado, erro) e a próxima rodada à direita. A pasta do andar resume "2 rodando". A rodada aparece como linha do tempo de passos.',
    prompt: 'Direction: every bot row has a status dot (green with a soft ring = running now, grey = idle, red = last run failed) and the next run time aligned right in small muted text ("18:00", "16:00"). Each floor folder header shows an aggregate like "2 rodando". In the main area, the run is shown as a compact vertical timeline of steps (Lendo memória, Buscando atendimentos, Escrevendo relatório) above the report.',
  },
  {
    n: 4,
    slug: 'relatorio-documento',
    titulo: 'Relatório como documento',
    ideia: 'O relatório do bot vira uma página limpa, sem balão: título, blocos de números e seções. Uma faixa mostra as últimas 7 rodadas como quadradinhos de status.',
    prompt: 'Direction: the bot report is rendered like a clean document page, not a chat bubble: a heading, a row of four KPI tiles (Ativos 0, Esperando 0, Pendências 0, Fechados 1), then sections with headings. Above it, a slim run-history strip shows the last 7 runs as small colored squares (green ok, one amber warning) with times.',
  },
  {
    n: 5,
    slug: 'tres-colunas',
    titulo: 'Três colunas com painel do bot',
    ideia: 'Barra de pastas, conversa e um painel à direita com agenda, próxima rodada, modelo, conexões, gasto de hoje e os botões Rodar agora e Pausar.',
    prompt: 'Direction: three columns. Left: the floor-folder sidebar. Center: the conversation. Right: an inspector panel for the selected bot with rows "Agenda: 12h e 18h", "Próxima rodada: em 2h 41min", "Modelo: Haiku", "Conexões: foodwise-tickets", "Gasto hoje: US$ 0,04", "Memória: atualizada 12:18", and two buttons "Rodar agora" (orange) and "Pausar" (outline).',
  },
  {
    n: 6,
    slug: 'compacto-paleta',
    titulo: 'Denso, com paleta de comandos',
    ideia: 'Lista compacta de uma linha por bot, avatares pequenos e atalhos de teclado. Uma paleta ⌘K aberta busca bots e canais de todos os andares.',
    prompt: 'Direction: a dense power-user layout: one-line rows with 18px avatars, bot name plus a truncated last-message snippet, keyboard hints. A command palette is open in the center over a dimmed chat: search field "Ir para…" with the query "vig" and fuzzy results across floors ("Vigia da API · Foodwise", "Revisor de PR · Agent Office") with the first result highlighted and shortcut "⌘K" shown.',
  },
  {
    n: 7,
    slug: 'fixados-cores',
    titulo: 'Fixados e cor por andar',
    ideia: 'No topo, uma seção Fixados com bots de andares diferentes, cada um com a etiqueta do andar. Cada pasta de andar tem sua cor e um ícone próprio.',
    prompt: 'Direction: at the top of the sidebar a "Fixados" section with three pinned bots from different floors, each with a tiny floor tag chip ("Foodwise", "Agent Office"). Below it the floor folders, each folder with its own colored glyph (Foodwise green, Agent Office orange, Térreo grey). Show a drag handle on the hovered row.',
  },
  {
    n: 8,
    slug: 'cartoes-de-rodada',
    titulo: 'Cartões de rodada',
    ideia: 'Cada rodada agendada é um cartão que abre e fecha: gatilho, status, duração e custo no cabeçalho. Rodadas antigas ficam numa linha. Atalhos acima do campo de mensagem.',
    prompt: 'Direction: the thread groups each scheduled run as a collapsible card: header with the trigger, a green status chip "ok", duration and cost; the latest card is expanded with the report; older runs are collapsed to a one-line summary under date separators "Hoje" and "Ontem". Above the composer, quick-action chips: "Rodar agora", "Ver memória", "Editar agenda".',
  },
  {
    n: 9,
    slug: 'tema-claro',
    titulo: 'Tema claro',
    ideia: 'O mesmo desenho de pastas num tema claro e quente, para comparar com o escuro.',
    prompt: 'Direction: the same layout in a light theme instead of dark: warm off-white background (#FAF8F5), white cards, ink text (#1F1E24), soft grey borders, the same terracotta-orange accent. Ignore the dark colors given above; everything else stays.',
  },
  {
    n: 10,
    slug: 'caixa-de-entrada',
    titulo: 'Caixa de entrada',
    ideia: 'Abas Tudo, Não lidas e Com erro no topo da barra. A área principal mostra as novidades de todos os bots de todos os andares, para triar e abrir.',
    prompt: 'Direction: at the top of the sidebar a segmented control "Tudo · Não lidas · Com erro", then the floor folders with unread counts. The main area is not a single conversation but a triage feed titled "Novidades": the latest reports from all bots across floors, one item each with avatar, bot name, a floor chip, a one-line summary, time and an "Abrir" link; one item has a red "erro" badge.',
  },
]

const bin = codexBin()
if (!bin) {
  console.error('Não achei o codex no PATH.')
  process.exit(1)
}
const pick = process.argv.slice(2).map(Number).filter(Boolean)
const todo = VARIACOES.filter((v) => !pick.length || pick.includes(v.n))
const manifest = join(here, 'variacoes.json')
const done = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : {}
const save = () => writeFileSync(manifest, JSON.stringify(done, null, 2) + '\n')

const LIMIT = 4
let next = 0
async function worker() {
  while (next < todo.length) {
    const v = todo[next++]
    const name = `${String(v.n).padStart(2, '0')}-${v.slug}.jpg`
    const started = Date.now()
    console.log(`→ ${v.n} ${v.titulo}`)
    try {
      const img = await drawImage(bin, `${BASE}\n\n${v.prompt}`)
      if (process.platform === 'darwin') execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '88', img, '--out', join(out, name)], { stdio: 'ignore' })
      else copyFileSync(img, join(out, name.replace(/\.jpg$/, '.png')))
      done[v.n] = { n: v.n, titulo: v.titulo, ideia: v.ideia, img: `img/${name}` }
      save()
      console.log(`✓ ${v.n} em ${Math.round((Date.now() - started) / 1000)} s`)
    } catch (err) {
      console.log(`✗ ${v.n}: ${err.message}`)
    }
  }
}
await Promise.all(Array.from({ length: LIMIT }, worker))
