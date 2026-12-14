#!/usr/bin/env node
/**
 * Contraste dos textos do HUD (AO-38): lê as cores de verdade dos estilos (styles/), compõe os
 * fundos translúcidos (cartão sobre o mundo) e calcula a razão WCAG 2.x de cada par.
 *
 *   node scripts/contrast.mjs          tabela com todos os pares
 *   node scripts/contrast.mjs --check  sai com erro se algum ficar abaixo de AA (4,5:1)
 *
 * O mundo atrás dos cartões é a cena 3D: varia. Para fundos translúcidos o script usa o
 * pior caso, o mundo branco; para o texto solto sobre a cena (marca e estatísticas no
 * topo), a cor clara do gradiente do #world, já que lá a sombra do texto ajuda.
 *
 * O Chat dos bots (CB-08) tem o tema próprio em ui/chat/chat.css, com os tokens --ch-* em
 * .chat-screen: o script lê esse arquivo também. A tela é opaca, então o mundo não entra.
 *
 * A Sala de CRM (CR-04) faz o mesmo em ui/crm/crm.css, com os tokens --crm-* em .crm-screen (e
 * nas janelas sobre ela, .backdrop-crm-form). Também opaca.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CSS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../src/renderer/src/styles')

/** styles/index.css with its `@import`s inlined, in cascade order. */
function readStyles(file) {
  return readFileSync(join(CSS_DIR, file), 'utf8').replace(/@import '\.\/([\w-]+\.css)';/g, (_, f) => readStyles(f))
}
const AA = 4.5

/** Rules as [selectors[], declarations{}], in file order, ignoring @media bodies' nesting. */
function parseRules(css) {
  const rules = []
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(clean))) {
    const selectors = m[1].split(',').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean)
    const decls = {}
    for (const d of m[2].split(';')) {
      const i = d.indexOf(':')
      if (i > 0) decls[d.slice(0, i).trim()] = d.slice(i + 1).trim().replace(/\s*!important$/, '')
    }
    rules.push([selectors, decls])
  }
  return rules
}

const CHAT_CSS = join(CSS_DIR, '../ui/chat/chat.css')
const CRM_CSS = join(CSS_DIR, '../ui/crm/crm.css')
const rules = [...parseRules(readStyles('index.css')), ...parseRules(readFileSync(CHAT_CSS, 'utf8')), ...parseRules(readFileSync(CRM_CSS, 'utf8'))]
/** :root, plus the Chat tokens (all --ch-*) and the CRM's (all --crm-*), so they never shadow the app's. */
const vars = Object.fromEntries(
  rules
    .filter(([s]) => s.includes(':root') || s.includes('.chat-screen') || s.includes('.crm-screen'))
    .flatMap(([, d]) => Object.entries(d).filter(([k]) => k.startsWith('--'))),
)

/** The last value a selector sets for a property (later rules win, like the cascade). */
function prop(selector, name) {
  let v
  for (const [sels, decls] of rules) if (sels.includes(selector) && decls[name] !== undefined) v = decls[name]
  if (v === undefined) throw new Error(`${selector} não define ${name} nos estilos (styles/, ui/chat/chat.css e ui/crm/crm.css)`)
  return v
}

function resolve(v) {
  for (let i = 0; i < 5 && v.includes('var('); i++) v = v.replace(/var\((--[\w-]+)(?:,\s*([^)]+))?\)/g, (_, n, fb) => vars[n] ?? fb ?? '')
  return v.trim()
}

/** '#abc', '#aabbcc', 'rgb(…)', 'rgba(…)' or a few names → [r, g, b, a]. */
function parseColor(raw) {
  const v = resolve(raw).toLowerCase()
  if (v === '#fff' || v === 'white') return [255, 255, 255, 1]
  if (v === 'transparent' || v === 'none') return [0, 0, 0, 0]
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v)
  if (m) {
    const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(1)
  }
  m = /^rgba?\(([^)]+)\)$/.exec(v)
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number)
    return [p[0], p[1], p[2], p[3] ?? 1]
  }
  throw new Error(`cor que o script não entende: ${raw}`)
}

/** Paints `top` (with alpha) over an opaque `under`. */
function over(top, under) {
  const a = top[3]
  return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1)
}

function luminance([r, g, b]) {
  const ch = (c) => {
    c /= 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
}

export function ratio(fg, bg) {
  const [l1, l2] = [luminance(fg), luminance(bg)].sort((a, b) => b - a)
  return (l1 + 0.05) / (l2 + 0.05)
}

// ---------- fundos ----------

const WHITE = [255, 255, 255, 1]
const WORLD = parseColor('#2a2b45') // centro do gradiente do #world (styles/base.css)
const css = (selector, name = 'background') => parseColor(prop(selector, name))
/** A stack of layers, bottom first, flattened to one opaque color. */
const stack = (...layers) => layers.reduce((under, top) => over(top, under))

const CARD = stack(WHITE, css('.card'))
const INFO = stack(WHITE, css('.info'))
const BG = {
  card: CARD,
  'card + linha pendente': stack(CARD, css('.roster-row.has-pending')),
  'card + hover': stack(CARD, css('.roster-row:hover')),
  info: INFO,
  'info + chip': stack(INFO, css('.info-chip')),
  'info + chip cheio': stack(INFO, css('.info-chip.ctx-full')),
  'info + led': stack(INFO, css('.info-led')),
  toast: stack(WHITE, css('.toast')),
  mundo: WORLD,
  'mundo + versão': stack(WORLD, css('.brand-version')),
  'card + andar atual': stack(CARD, css('.floor-btn.on')),
  // Sala de reunião (RN-12): fundo opaco; de dia o mundo atrás é claro, de noite escuro.
  'ata (dia)': stack(WHITE, css('.mt-ata')),
  'ata (noite)': stack(WORLD, css('.mt-ata')),
  'conversa (dia)': stack(WHITE, css('.mt-chat')),
  'conversa (noite)': stack(WORLD, css('.mt-chat')),
  'detalhe do ticket': stack(WHITE, css('.tdetail')),
}

// Chat dos bots (CB-08): fundos opacos, do mais escuro (o fio) ao mais claro (a linha escolhida).
const CHAT = css('.chat-screen')
const SIDE = css('.ch-side')
const CARD_CH = stack(CHAT, css('.ch-card'))
const MENU = stack(CHAT, css('.ch-menu'))
Object.assign(BG, {
  'chat: fio': CHAT,
  'chat: lateral': SIDE,
  'chat: lateral + hover': stack(SIDE, css('.ch-row-btn:hover')),
  'chat: lateral + atual': stack(SIDE, css('.ch-row.on .ch-row-btn')),
  'chat: balão do bot': stack(CHAT, css('.ch-msg-bot .ch-bubble')),
  'chat: balão seu': stack(CHAT, css('.ch-msg-you .ch-bubble')),
  'chat: cartão': CARD_CH,
  'chat: opção': stack(CARD_CH, css('.ch-option')),
  'chat: aviso': stack(CHAT, css('.ch-notice')),
  'chat: aviso de erro': stack(CHAT, css('.ch-notice.tone-error')),
  'chat: caixa': stack(CHAT, css('.ch-pill')),
  'chat: pedido na caixa': stack(CHAT, css('.ch-reply')),
  'chat: botão': stack(CHAT, css('.chat-screen .btn')),
  'chat: select': stack(CHAT, css('.ch-select', 'background-color')),
  'chat: perfil': stack(CHAT, css('.ch-profile')),
  'chat: perfil + gasto': stack(CHAT, css('.ch-profile'), css('.ch-spend div')),
  'chat: modelo + hover': stack(CHAT, css('.ch-tpl:hover')),
  'chat: menu': MENU,
  'chat: menu + hover': stack(MENU, css('.ch-menu-item:hover')),
})

// Automações e Conexões (CB-14 a CB-16): cartões opacos sobre o fio.
const AUTO = stack(CHAT, css('.ch-auto-row'))
const WEEK = stack(CHAT, css('.ch-week-scroll'))
const SENTENCE = stack(CHAT, css('.ch-sentence'))
Object.assign(BG, {
  'chat: rodapé atual': stack(SIDE, css(".ch-foot-btn[aria-current='true']")),
  'chat: escolha marcada': stack(CHAT, css('.ch-seg'), css('.ch-seg-opt input:checked + span')),
  'chat: alerta': stack(CHAT, css('.ch-banner')),
  'chat: alerta de erro': stack(CHAT, css('.ch-banner.err')),
  'chat: frase': SENTENCE,
  'chat: proposta': stack(SENTENCE, css('.ch-proposal')),
  'chat: automação + hover': stack(AUTO, css('.ch-auto-main:hover')),
  'chat: semana': WEEK,
  'chat: semana + hoje': stack(WEEK, css('.ch-week-grid td.today')),
  'chat: ficha que já passou': stack(WEEK, css('.ch-wchip.past:not(.paused)')),
  'chat: perfil + automação': stack(CHAT, css('.ch-profile'), css('.ch-auto-link:hover')),
  'chat: conexão': stack(CHAT, css('.ch-conn-row')),
})

// Navegação da beta.15: pastas dos andares, atalhos, Novidades, faixa de rodadas, resumo e "Ir para…".
const INBOX_CARD = stack(CHAT, css('.ch-inbox-card'))
const TABS = stack(CHAT, css('.ch-inbox-tabs'))
const PALETTE = stack(CHAT, css('.ch-palette'))
Object.assign(BG, {
  'chat: atalho atual': stack(SIDE, css(".ch-shortcut[aria-current='true']")),
  'chat: pasta + hover': stack(SIDE, css('.ch-folder-btn:hover')),
  'chat: Ir para': stack(SIDE, css('.ch-goto')),
  'chat: novidade': INBOX_CARD,
  'chat: novidade + hover': stack(CHAT, css('.ch-inbox-card:hover')),
  'chat: abas': TABS,
  'chat: aba ligada': stack(TABS, css(".ch-inbox-tab[aria-pressed='true']")),
  'chat: faixa de rodadas': stack(CHAT, css('.ch-runs')),
  'chat: resumo': stack(CHAT, css('.ch-inspector')),
  'chat: resumo + rodada': stack(CHAT, css('.ch-inspector'), css('.ch-insp-run')),
  'chat: paleta': PALETTE,
  'chat: paleta + escolhida': stack(PALETTE, css(".ch-pal-opt[aria-selected='true']")),
})

// Sala de CRM (CR-04): fundos opacos. O mais claro de cada lugar é o pior caso (hover, linha atual).
const CRM = css('.crm-screen')
const CRM_TOP = css('.crm-top')
const CRM_HEAD = css('.crm-thead')
const CRM_COL = css('.crm-col')
const CRM_DEAL = stack(CRM_COL, css('.crm-deal:hover'))
const CRM_DRAWER = css('.crm-drawer')
const CRM_HITS = css('.crm-hits')
const CRM_MENU = css('.crm-menu')
const CRM_SUBTAB = stack(CRM, css('.crm-subtab.on'))
const MODAL = stack(WHITE, css('.modal'))
Object.assign(BG, {
  'crm: fundo': CRM,
  'crm: topo': CRM_TOP,
  'crm: campo de busca': stack(CRM_TOP, css('.crm-search')),
  'crm: busca': CRM_HITS,
  'crm: busca + atual': stack(CRM_HITS, css('.crm-hit.on')),
  'crm: cabeçalho': CRM_HEAD,
  'crm: filtro': stack(CRM_HEAD, css('.crm-filter')),
  'crm: linha + hover': stack(CRM, css('.crm-row:hover')),
  'crm: menu + hover': stack(CRM_MENU, css('.crm-menu-check:hover')),
  'crm: aba de pagamentos': CRM_SUBTAB,
  'crm: campo': stack(CRM, css('.crm-input')),
  'crm: coluna': CRM_COL,
  'crm: cartão + hover': CRM_DEAL,
  'crm: gaveta': CRM_DRAWER,
  'crm: gaveta + item': stack(CRM_DRAWER, css('.crm-mini:hover')),
  'crm: janela': MODAL,
  'crm: janela + item': stack(MODAL, css('.crm-mini:hover')),
  // Conversas (CR-14)
  'crm: conversa atual': stack(CRM, css('.crm-conv-list'), css('.crm-conv-row.on')),
  'crm: balão recebido': stack(CRM, css('.crm-msg-bubble')),
  'crm: balão enviado': stack(CRM, css('.crm-msg.out .crm-msg-bubble')),
  'crm: rascunho': stack(CRM, css('.crm-draft')),
  'crm: aviso no fio': stack(CRM, css('.crm-notice')),
})

// Etiqueta "bot" no nome do agente (CB-11): texto escuro sobre a cor do bot, uma por BOT_COLORS
// (world/bot-tag.ts aceita só essas). A lista vem do contrato, para uma cor nova entrar sozinha.
const BOTS_TS = join(CSS_DIR, '../../../shared/types/bots.ts')
const BOT_COLORS = [...(/BOT_COLORS = \[([^\]]+)\]/.exec(readFileSync(BOTS_TS, 'utf8'))?.[1] ?? '').matchAll(/'(#[0-9a-f]{6})'/gi)].map((m) => m[1])
if (!BOT_COLORS.length) throw new Error('não achei BOT_COLORS em src/shared/types/bots.ts')
for (const c of BOT_COLORS) BG[`etiqueta bot ${c}`] = parseColor(c)
// A ficha da Semana: 26% da cor do bot sobre --ch-raise-2 (o hover, o fundo mais claro).
for (const c of BOT_COLORS) BG[`chat: ficha ${c}`] = over([...parseColor(c).slice(0, 3), 0.26], parseColor('var(--ch-raise-2)'))

/** [what, text selector, background name or [selector, prop] over a named background]. */
const PAIRS = [
  ['Estatísticas no topo', '.brand-stats', 'mundo'],
  ['Versão', '.brand-version', 'mundo + versão'],
  ['Contagem de agentes', '.roster-count', 'card'],
  ['Atividade do agente', '.roster-activity', 'card'],
  ['Atividade (linha pendente)', '.roster-activity', 'card + linha pendente'],
  ['Custo do agente', '.roster-cost', 'card'],
  ['Chip', '.chip', ['.chip', 'card']],
  ['Chip terminal', '.chip-term', ['.chip-term', 'card']],
  ['Chip ajudantes', '.chip-helpers', ['.chip-helpers', 'card']],
  ['Chip esperando', '.chip-wait', ['.chip-wait', 'card']],
  ['Chip resultado', '.chip-done', ['.chip-done', 'card']],
  ['Chip erro', '.chip-err', ['.chip-err', 'card']],
  ['Chip ticket', '.chip-ticket', ['.chip-ticket', 'card']],
  ['Chip branch (no GitHub)', '.chip-branch', ['.chip-branch', 'card']],
  ['Chip branch (só neste computador)', '.chip-branch-local', ['.chip-branch-local', 'card']],
  ['Badge pendente', '.badge', ['.badge', 'card']],
  ['Badge revisão', '.badge-review', ['.badge-review', 'card']],
  ['Botão de ícone', '.icon-btn', 'card'],
  ['Botão do dock', '.dock-btn', 'card'],
  ['Botão do dock ligado', '.dock-btn.on', 'card'],
  ['Botão do dock pulsando', '.dock-btn.pulse', 'card'],
  ['Novo agente', '.dock-primary', ['.dock-primary', 'card']],
  ['Novo agente (hover)', '.dock-primary', ['.dock-primary:hover', 'card']],
  ['Botão principal', '.btn-primary', ['.btn-primary', 'card']],
  ['Botão principal (hover)', '.btn-primary', ['.btn-primary:hover', 'card']],
  ['Zoom', '.zoom button', 'card'],
  ['Caixa: texto', '.inbox-text', 'card'],
  ['Caixa: hora', '.inbox-time', 'card'],
  ['Caixa: vazia', '.inbox-empty', 'card'],
  ['Toast', 'body', 'toast'],
  ['Limites: faixa', '.info-strip', 'info'],
  ['Limites: chip', '.info-chip', 'info + chip'],
  ['Limites: chip alerta', '.info-chip.ctx-warn', 'info + chip'],
  ['Limites: chip cheio', '.info-chip.ctx-full', 'info + chip cheio'],
  ['Limites: desatualizado', '.info-stale', ['.info-stale', 'info']],
  ['Limites: led ok', '.info-led', 'info + led'],
  ['Limites: led alerta', '.info-led.ctx-warn', 'info + led'],
  ['Limites: led cheio', '.info-led.ctx-full', 'info + led'],
  ['Limites: título', '.info-head', 'info'],
  ['Limites: cabeçalho da tabela', '.info-table th', 'info'],
  ['Limites: renovação', '.info-table small', 'info'],
  ['Limites: agentes na conta', '.info-agents', ['.info-agents', 'info']],
  ['Limites: sem login', '.info-flag', ['.info-flag', 'info']],
  ['Limites: zero', '.info-zero', 'info'],
  ['Sistema: rótulo', '.info-sys-k', 'info'],
  ['Sistema: processos', '.info-procs', 'info'],
  ['Sistema: números', '.info-procs b', 'info'],
  ['Porcentagem', '.ctx-num', 'info'],
  ['Porcentagem alerta', '.ctx-warn .ctx-num', 'info'],
  ['Porcentagem cheia', '.ctx-full .ctx-num', 'info'],
  ['Elevador: título', '.floors-head', 'card'],
  ['Elevador: andar', '.floor-btn', 'card'],
  ['Elevador: andar atual', '.floor-btn.on', 'card + andar atual'],
  ['Elevador: número atual', '.floor-btn.on .floor-num', ['.floor-btn.on .floor-num', 'card']],
  ['Elevador: novo andar', '.floor-btn.floor-add', 'card'],
  ['Elevador: andar com pedido', '.floor-btn.pulse', 'card'],
  ...['dia', 'noite'].flatMap((t) => [
    [`Ata (${t}): seu texto`, '.mt-block-user', `ata (${t})`],
    [`Ata (${t}): texto da IA`, '.mt-block-ai', `ata (${t})`],
    [`Ata (${t}): legenda sua`, '.mt-legend-user', `ata (${t})`],
    [`Ata (${t}): legenda da IA`, '.mt-legend-ai', `ata (${t})`],
    [`Ata (${t}): título dos itens`, '.mt-actions-title', `ata (${t})`],
    [`Ata (${t}): dono e prazo`, '.mt-action-meta', `ata (${t})`],
    [`Ata (${t}): ticket criado`, '.mt-ticket-chip', ['.mt-ticket-chip', `ata (${t})`]],
    [`Ata (${t}): gerando`, '.mt-ata-progress', ['.mt-ata-progress', `ata (${t})`]],
    [`Ata (${t}): aviso`, '.mt-ata-warn', ['.mt-ata-warn', `ata (${t})`]],
    [`Ata (${t}): vazia`, '.mt-ata-empty', `ata (${t})`],
    [`Conversa (${t}): pergunta`, '.mt-msg-user', ['.mt-msg-user', `conversa (${t})`]],
    [`Conversa (${t}): resposta`, '.mt-msg-assistant', `conversa (${t})`],
    [`Conversa (${t}): citação`, '.mt-cite-link', ['.mt-cite-link', `conversa (${t})`]],
    [`Conversa (${t}): escopo`, '.mt-scope-btn', ['.mt-scope', `conversa (${t})`]],
    [`Conversa (${t}): vazia`, '.mt-chat-empty', `conversa (${t})`],
  ]),
  ['Quadro: link da reunião', '.tmeeting-link', ['.tmeeting-link', 'detalhe do ticket']],
  ['Botão Chat: não lidas', '.chat-launch-badge', ['.chat-launch-badge', 'card']],
  // Chat dos bots, a lateral: o pior caso é a linha escolhida, o fundo mais claro
  ['Chat: título', '.ch-title', 'chat: lateral'],
  ['Chat: Ir para…', '.ch-goto', 'chat: Ir para'],
  ['Chat: tecla', '.ch-kbd', ['.ch-kbd', 'chat: Ir para']],
  ['Chat: atalho', '.ch-shortcut', 'chat: lateral + hover'],
  ['Chat: atalho atual', ".ch-shortcut[aria-current='true']", 'chat: atalho atual'],
  ['Chat: contagem', '.ch-count', ['.ch-count', 'chat: lateral']],
  ['Chat: contagem de novidades', '.ch-count.c-all', ['.ch-count.c-all', 'chat: lateral']],
  ['Chat: contagem esperando', '.ch-count.c-waiting', ['.ch-count.c-waiting', 'chat: lateral']],
  ['Chat: contagem rodando', '.ch-count.c-running', ['.ch-count.c-running', 'chat: lateral']],
  ['Chat: andar', '.ch-folder-btn', 'chat: pasta + hover'],
  ['Chat: contagem do andar', '.ch-folder-count', 'chat: pasta + hover'],
  ['Chat: Bots e Canais', '.ch-sub-btn', 'chat: lateral'],
  ['Chat: pasta vazia', '.ch-folder-empty', 'chat: lateral'],
  ['Chat: grupo', '.ch-group-title', 'chat: lateral'],
  ['Chat: grupo vazio', '.ch-group-empty', 'chat: lateral'],
  ['Chat: nome do bot', '.ch-row-btn', 'chat: lateral + atual'],
  ['Chat: hora na lateral', '.ch-row-time', 'chat: lateral + atual'],
  ['Chat: hora não lida', '.ch-row.unread .ch-row-time', 'chat: lateral + atual'],
  ['Chat: estado', '.ch-row-status', 'chat: lateral + atual'],
  ['Chat: esperando', '.chat-screen .tone-wait', 'chat: lateral + atual'],
  ['Chat: trabalhando', '.chat-screen .tone-work', 'chat: lateral + atual'],
  ['Chat: falhou', '.chat-screen .tone-fail', 'chat: lateral + atual'],
  ['Chat: sem mensagens', '.chat-screen .tone-none', 'chat: lateral + atual'],
  ['Chat: fixado', '.ch-pin', 'chat: lateral + atual'],
  ['Chat: não lidas', '.ch-unread', ['.ch-unread', 'chat: lateral']],
  ['Chat: ⋯ da linha', '.ch-row-more', ['.ch-row-more', 'chat: lateral + hover']],
  ['Chat: mostrar escondidos', '.ch-show-hidden', 'chat: lateral'],
  ['Chat: rodapé', '.ch-foot-btn', 'chat: lateral'],
  ['Chat: rodapé (em breve)', '.ch-foot-btn small', 'chat: lateral'],
  ['Chat: novo bot', '.ch-foot-btn.ch-new', 'chat: lateral + hover'],
  // o cabeçalho e o fio
  ['Chat: texto', '.chat-screen', 'chat: fio'],
  ['Chat: linha do cabeçalho', '.ch-head-sub', 'chat: fio'],
  ['Chat: modelo (select)', '.ch-select', 'chat: select'],
  ['Chat: botão de ícone', '.ch-icon-btn', 'chat: fio'],
  ['Chat: botão de ícone ligado', '.ch-icon-btn.on', ['.ch-icon-btn.on', 'chat: fio']],
  ['Chat: dia', '.ch-day', 'chat: fio'],
  ['Chat: autor e hora', '.ch-meta', 'chat: fio'],
  ['Chat: autor', '.ch-author', 'chat: fio'],
  ['Chat: balão do bot', '.ch-msg-bot .ch-bubble', 'chat: balão do bot'],
  ['Chat: seu balão', '.ch-msg-you .ch-bubble', 'chat: balão seu'],
  ['Chat: anexo (balão do bot)', '.ch-file', ['.ch-file', 'chat: balão do bot']],
  ['Chat: tamanho do anexo', '.ch-file small', ['.ch-file', 'chat: balão do bot']],
  ['Chat: anexo (seu balão)', '.ch-file', ['.ch-msg-you .ch-file', 'chat: balão seu']],
  ['Chat: rodada', '.ch-run', 'chat: fio'],
  ['Chat: rodada (nome)', '.ch-run-label', 'chat: fio'],
  ['Chat: rodada falhou', '.ch-run.s-failed .ch-run-text', 'chat: fio'],
  ['Chat: rodada pulada', '.ch-run.s-skipped .ch-run-text', 'chat: fio'],
  ['Chat: rodada ao vivo', '.ch-run.s-running .ch-run-text', 'chat: fio'],
  ['Chat: hora', '.ch-time', 'chat: cartão'],
  ['Chat: passo', '.ch-step', 'chat: fio'],
  ['Chat: ferramenta do passo', '.ch-step-tool', 'chat: fio'],
  ['Chat: passo com erro', '.ch-step.k-error', 'chat: fio'],
  ['Chat: decisão', '.ch-decided', 'chat: fio'],
  ['Chat: o que foi decidido', '.ch-decided-what', 'chat: fio'],
  ['Chat: aviso', '.ch-notice', 'chat: aviso'],
  ['Chat: aviso de alerta', '.ch-notice.tone-warn', 'chat: aviso'],
  ['Chat: aviso de erro', '.ch-notice.tone-error', 'chat: aviso de erro'],
  ['Chat: conversa entre bots', '.ch-aside', 'chat: fio'],
  ['Chat: vazio', '.ch-empty', 'chat: fio'],
  ['Chat: sugestão', '.ch-suggestion', ['.ch-suggestion', 'chat: fio']],
  ['Chat: busca no fio', '.ch-search-count', ['.ch-search-bar', 'chat: fio']],
  ['Chat: nova mensagem ↓', '.ch-newpill', ['.ch-newpill', 'chat: fio']],
  ['Chat: link', '.ch-link', 'chat: cartão'],
  // a faixa de rodadas, Novidades, o resumo do bot e "Ir para…"
  ['Chat: faixa de rodadas', '.ch-runs-title', 'chat: faixa de rodadas'],
  ['Chat: faixa (resumo)', '.ch-runs-sum', 'chat: faixa de rodadas'],
  ['Chat: aba', '.ch-inbox-tab', 'chat: abas'],
  ['Chat: aba ligada', ".ch-inbox-tab[aria-pressed='true']", 'chat: aba ligada'],
  ['Chat: aba (esperando)', '.tab-waiting .ch-inbox-count', ['.ch-inbox-count', 'chat: abas']],
  ['Chat: aba (rodando)', '.tab-running .ch-inbox-count', ['.ch-inbox-count', 'chat: abas']],
  ['Chat: aba (com erro)', '.tab-failed .ch-inbox-count', ['.ch-inbox-count', 'chat: abas']],
  ['Chat: filtro de andar', '.ch-inbox-floor', 'chat: fio'],
  ['Chat: ficha do andar', '.ch-floor-chip', 'chat: novidade + hover'],
  ['Chat: novidade (relatório)', '.ch-inbox-report', 'chat: novidade + hover'],
  ['Chat: novidade (linha)', '.ch-inbox-line', 'chat: novidade + hover'],
  ['Chat: novidade (linha apagada)', '.ch-inbox-line.dim', 'chat: novidade + hover'],
  ['Chat: novidade (hora)', '.ch-inbox-time', 'chat: novidade + hover'],
  ['Chat: novidade (hora, não lida)', '.ch-inbox-card.unread .ch-inbox-time', 'chat: novidade + hover'],
  ['Chat: novidade (rodapé)', '.ch-inbox-foot', 'chat: novidade + hover'],
  ['Chat: novidade (esperando)', '.chat-screen .tone-wait', ['.ch-state-chip', 'chat: novidade + hover']],
  ['Chat: novidade (trabalhando)', '.chat-screen .tone-work', ['.ch-state-chip', 'chat: novidade + hover']],
  ['Chat: novidade (falhou)', '.chat-screen .tone-fail', ['.ch-state-chip', 'chat: novidade + hover']],
  ['Chat: novidade vazia', '.ch-inbox-empty', 'chat: fio'],
  ['Chat: resumo (frase)', '.ch-insp-tagline', 'chat: resumo'],
  ['Chat: resumo (rótulo)', '.ch-insp-fact dt', 'chat: resumo'],
  ['Chat: resumo (última rodada)', '.ch-insp-run small', 'chat: resumo + rodada'],
  ['Chat: Ir para (dica)', '.ch-pal-input::placeholder', 'chat: paleta'],
  ['Chat: Ir para (grupo)', '.ch-pal-group', 'chat: paleta'],
  ['Chat: Ir para (linha)', '.ch-pal-sub', 'chat: paleta + escolhida'],
  ['Chat: Ir para (vazio)', '.ch-pal-empty', 'chat: paleta'],
  ['Chat: Ir para (rodapé)', '.ch-pal-foot', 'chat: paleta'],
  // pedidos: aprovação, pergunta e plano
  ['Chat: pedido (título)', '.ch-card-head', 'chat: cartão'],
  ['Chat: pedido sensível', '.ch-card.sensitive .ch-card-head', 'chat: cartão'],
  ['Chat: pedido (resumo)', '.ch-card-sub', 'chat: cartão'],
  ['Chat: pedido (texto)', '.ch-card-title', 'chat: cartão'],
  ['Chat: pedido (detalhe)', '.ch-card-detail', ['.ch-card-detail', 'chat: cartão']],
  ['Chat: pedido (nota)', '.ch-card-note', 'chat: cartão'],
  ['Chat: pedido (risco)', '.ch-card-warn', 'chat: cartão'],
  ['Chat: opção', '.ch-option', 'chat: opção'],
  ['Chat: opção (descrição)', '.ch-option-desc', 'chat: opção'],
  ['Chat: opção escolhida', '.ch-option', [".ch-option[aria-pressed='true']", 'chat: opção']],
  ['Chat: Outra…', '.ch-option-other', ['.ch-option-other', 'chat: cartão']],
  ['Chat: botão', '.chat-screen .btn', 'chat: botão'],
  ['Chat: botão (hover)', '.chat-screen .btn', ['.chat-screen .btn:hover', 'chat: fio']],
  ['Chat: botão principal', '.chat-screen .ch-btn-accent', ['.chat-screen .ch-btn-accent', 'chat: cartão']],
  ['Chat: botão principal (hover)', '.chat-screen .ch-btn-accent', ['.chat-screen .ch-btn-accent:hover', 'chat: cartão']],
  ['Chat: botão discreto', '.chat-screen .ch-btn-quiet', 'chat: cartão'],
  ['Chat: botão de perigo', '.chat-screen .btn-danger-soft', ['.chat-screen .btn-danger-soft', 'chat: cartão']],
  // a caixa de mensagem
  ['Chat: caixa (dica)', '.ch-input::placeholder', 'chat: caixa'],
  ['Chat: caixa (texto)', '.ch-input', 'chat: caixa'],
  ['Chat: Enviar', '.ch-send', ['.ch-send', 'chat: caixa']],
  ['Chat: Enviar (hover)', '.ch-send', ['.ch-send:hover', 'chat: caixa']],
  ['Chat: Parar', '.ch-send.stop', ['.ch-send.stop', 'chat: caixa']],
  ['Chat: dica embaixo', '.ch-hint', 'chat: fio'],
  ['Chat: responder ao pedido', '.ch-reply', 'chat: pedido na caixa'],
  ['Chat: pedido citado', '.ch-reply span', 'chat: pedido na caixa'],
  ['Chat: qual dos dois?', '.ch-ask-text', ['.ch-ask', 'chat: fio']],
  // perfil, galeria e formulário
  ['Chat: seção do perfil', '.ch-sec-title', 'chat: perfil'],
  ['Chat: rótulo', '.ch-field-label', 'chat: perfil'],
  ['Chat: dica do campo', '.ch-field-hint', 'chat: perfil'],
  ['Chat: erro do campo', '.ch-field-hint.err', 'chat: perfil'],
  ['Chat: explicação da opção', '.ch-check small', 'chat: perfil'],
  ['Chat: em breve', '.ch-soon', 'chat: perfil'],
  ['Chat: tamanho da memória', '.ch-mem-size', 'chat: perfil'],
  ['Chat: memória cheia', '.ch-mem-size.over', 'chat: perfil'],
  ['Chat: pasta', '.ch-path-label', 'chat: perfil'],
  ['Chat: gasto (rótulo)', '.ch-spend dt', 'chat: perfil + gasto'],
  ['Chat: histórico', '.ch-hist-status', 'chat: lateral + hover'],
  ['Chat: campo', '.chat-screen .input', ['.chat-screen .input', 'chat: perfil']],
  ['Chat: frase da galeria', '.ch-gallery-pitch', 'chat: fio'],
  ['Chat: modelo (nome)', '.ch-tpl', 'chat: modelo + hover'],
  ['Chat: modelo (frase)', '.ch-tpl-line', 'chat: modelo + hover'],
  ['Chat: modelo (automação)', '.ch-tpl-auto', 'chat: modelo + hover'],
  ['Chat: erro do formulário', '.ch-form-error', 'chat: fio'],
  ['Chat: menu', '.ch-menu-item', 'chat: menu + hover'],
  ['Chat: menu (perigo)', '.ch-menu-item.danger', 'chat: menu + hover'],
  ['Chat: menu (dica)', '.ch-menu-hint', 'chat: menu + hover'],
  // Automações: barra, frase, proposta, lista e semana
  ['Chat: rodapé (tela atual)', ".ch-foot-btn[aria-current='true']", 'chat: rodapé atual'],
  ['Automações: escolha', '.ch-seg-opt span', ['.ch-seg', 'chat: fio']],
  ['Automações: escolha marcada', '.ch-seg-opt input:checked + span', 'chat: escolha marcada'],
  ['Automações: alerta', '.ch-banner', 'chat: alerta'],
  ['Automações: alerta de erro', '.ch-banner.err', 'chat: alerta de erro'],
  ['Automações: dica da frase', '.ch-field-hint', 'chat: frase'],
  ['Automações: link da frase', '.ch-link', 'chat: frase'],
  ['Automações: proposta (rótulo)', '.ch-proposal-row dt', 'chat: proposta'],
  ['Automações: proposta (bot novo)', '.ch-proposal-bot small', 'chat: proposta'],
  ['Automações: erro da proposta', '.ch-form-error', 'chat: proposta'],
  ['Automações: automação', '.ch-auto-main', 'chat: automação + hover'],
  ['Automações: próxima execução', '.ch-auto-next', 'chat: automação + hover'],
  ['Automações: bot da automação', '.ch-auto-bot', 'chat: automação + hover'],
  ['Automações: pausada', '.ch-auto-row.paused .ch-auto-name', 'chat: automação + hover'],
  ['Semana: dia', '.ch-week-grid thead th', 'chat: semana'],
  ['Semana: hoje', '.ch-week-grid thead th.today', 'chat: semana'],
  ['Semana: horário', '.ch-week-grid th.ch-week-time', 'chat: semana'],
  ['Semana: nada marcado', '.ch-week-grid td.ch-week-none', 'chat: semana'],
  ['Semana: ficha pausada', '.ch-wchip.paused', 'chat: semana + hoje'],
  ['Semana: ficha que já passou', '.ch-wchip.past:not(.paused)', 'chat: ficha que já passou'],
  ['Semana: faixa', '.ch-week-strip-title', 'chat: fio'],
  ...BOT_COLORS.map((c) => [`Semana: ficha ${c}`, '.ch-wchip', `chat: ficha ${c}`]),
  ['Automações: frase do evento', '.ch-auto-sentence', ['.ch-auto-sentence', 'chat: fio']],
  ['Perfil: automação', '.ch-auto-link', 'chat: perfil + automação'],
  ['Perfil: automação (quando)', '.ch-auto-link-text span', 'chat: perfil + automação'],
  // Conexões
  ['Conexões: introdução', '.ch-conn-intro', 'chat: fio'],
  ['Conexões: estado', '.ch-conn-status', 'chat: conexão'],
  ['Conexões: ligado', '.ch-conn-status.tone-ok', 'chat: conexão'],
  ['Conexões: alerta', '.ch-conn-status.tone-warn', 'chat: conexão'],
  ['Conexões: falhou', '.ch-conn-status.tone-fail', 'chat: conexão'],
  ['Conexões: quem usa', '.ch-conn-who', 'chat: conexão'],
  ['Conexões: todos os bots', '.ch-conn-all', 'chat: conexão'],
  ['Conexões: chip do escritório', '.ch-chip', ['.ch-chip', 'chat: conexão']],
  ['Conexões: como conectar', '.ch-conn-how p', 'chat: fio'],
  ['Conexões: código', '.ch-conn-code', ['.ch-conn-code', 'chat: fio']],
  ['Conexões: código no texto', '.ch-conn-how p code', ['.ch-conn-how p code', 'chat: fio']],
  // os canais (CB-20)
  ['Chat: ＋ Canal', '.ch-group-add', 'chat: lateral'],
  ['Chat: # do canal', '.ch-row-hash', ['.ch-row-hash', 'chat: lateral + atual']],
  ['Chat: # do canal não lido', '.ch-row-channel.unread .ch-row-hash', ['.ch-row-hash', 'chat: lateral + atual']],
  ['Chat: # no cabeçalho', '.ch-head-hash', ['.ch-head-hash', 'chat: fio']],
  ['Chat: membros a mais', '.ch-face-more', 'chat: fio'],
  ['Chat: andar do canal', '.ch-field-static', 'chat: fio'],
  ['Chat: membro (frase)', '.ch-check small', ['.ch-member', 'chat: fio']],
  ['Chat: @menção', '.ch-mention', 'chat: balão seu'],
  ['Chat: para quem foi', '.ch-route', 'chat: fio'],
  ['Chat: escolhendo quem responde', '.ch-route.pending', 'chat: fio'],
  ['Chat: para quem é?', '.ch-route.nobody .ch-route-to', 'chat: fio'],
  ['Chat: trocar', '.ch-route-pick', 'chat: fio'],
  ['Chat: pergunta entre bots', '.ch-aside-who', 'chat: fio'],
  ['Chat: estado da pergunta', '.ch-aside-status', 'chat: fio'],
  ['Chat: esperando a resposta', '.ch-aside.s-asked .ch-aside-status', 'chat: fio'],
  ['Chat: pergunta sem resposta', '.ch-aside.s-failed .ch-aside-status', 'chat: fio'],
  ['Chat: lista do @ (nome)', '.ch-mention-opt', ['.ch-mention-opt.on', 'chat: menu']],
  ['Chat: lista do @ (frase)', '.ch-mention-line', ['.ch-mention-opt.on', 'chat: menu']],
  // Sala de CRM (CR-04 a CR-06): o botão do HUD, o topo, a tabela, o quadro, a ficha e as janelas
  ['Botão CRM: esperando você', '.crm-launch-badge', ['.crm-launch-badge', 'card']],
  ['CRM: título', '.crm-title', 'crm: topo'],
  ['CRM: aba', '.crm-tab', 'crm: topo'],
  ['CRM: aba atual', '.crm-tab.on', 'crm: topo'],
  ['CRM: busca (dica)', '.crm-search-input::placeholder', 'crm: campo de busca'],
  ['CRM: busca (texto)', '.crm-search-input', 'crm: campo de busca'],
  ['CRM: achado (tipo)', '.crm-hit-kind', 'crm: busca + atual'],
  ['CRM: achado (nome)', '.crm-hit-title', 'crm: busca + atual'],
  ['CRM: achado (detalhe)', '.crm-hit-detail', 'crm: busca + atual'],
  ['CRM: nada achado', '.crm-hit-none', 'crm: busca'],
  ['CRM: ＋ Novo', '.crm-screen .crm-btn-accent', ['.crm-screen .crm-btn-accent', 'crm: topo']],
  ['CRM: ＋ Novo (hover)', '.crm-screen .crm-btn-accent', ['.crm-screen .crm-btn-accent:hover', 'crm: topo']],
  ['CRM: botão de ícone', '.crm-icon-btn', 'crm: topo'],
  ['CRM: botão', '.crm-screen .btn', ['.crm-screen .btn', 'crm: fundo']],
  ['CRM: botão (hover)', '.crm-screen .btn', ['.crm-screen .btn:hover', 'crm: fundo']],
  ['CRM: botão discreto', '.crm-screen .crm-btn-quiet', 'crm: fundo'],
  ['CRM: botão de perigo', '.crm-screen .crm-btn-danger', ['.crm-screen .crm-btn-danger', 'crm: gaveta']],
  ['CRM: cabeçalho da coluna', '.crm-sort', 'crm: cabeçalho'],
  ['CRM: seta da ordenação', '.crm-sort-mark', 'crm: cabeçalho'],
  ['CRM: filtro (dica)', '.crm-filter::placeholder', 'crm: filtro'],
  ['CRM: filtro (texto)', '.crm-filter', 'crm: filtro'],
  ['CRM: célula', '.crm-td', 'crm: linha + hover'],
  ['CRM: célula cancelada', '.crm-row.s-canceled .crm-td', 'crm: linha + hover'],
  ['CRM: rodapé da tabela', '.crm-table-foot', 'crm: fundo'],
  ['CRM: Colunas', '.crm-menu-check', 'crm: menu + hover'],
  ['CRM: Colunas (sempre)', '.crm-menu-check small', 'crm: menu + hover'],
  ['CRM: vazio', '.crm-empty', 'crm: fundo'],
  ['CRM: vazio (título)', '.crm-empty-title', 'crm: fundo'],
  ['CRM: aba de pagamentos', '.crm-subtab', 'crm: fundo'],
  ['CRM: aba de pagamentos atual', '.crm-subtab.on', 'crm: aba de pagamentos'],
  ['CRM: contagem da aba', '.crm-subtab-count', ['.crm-subtab-count', 'crm: aba de pagamentos']],
  ['CRM: contagem de atrasados', '.crm-subtab.alert .crm-subtab-count', ['.crm-subtab.alert .crm-subtab-count', 'crm: fundo']],
  ['CRM: campo (texto)', '.crm-input', 'crm: campo'],
  ['CRM: campo (dica)', '.crm-input::placeholder', 'crm: campo'],
  ['CRM: contagem do quadro', '.crm-board-count', 'crm: fundo'],
  ['CRM: dica do teclado', '.crm-keys-hint', 'crm: fundo'],
  ['CRM: etapa', '.crm-col-name', 'crm: coluna'],
  ['CRM: etapa (quantos)', '.crm-col-count', 'crm: coluna'],
  ['CRM: etapa (soma)', '.crm-col-total', 'crm: coluna'],
  ['CRM: etapa vazia', '.crm-col-empty', 'crm: coluna'],
  ['CRM: cartão (cliente)', '.crm-deal-who', 'crm: cartão + hover'],
  ['CRM: cartão (serviço)', '.crm-deal-title', 'crm: cartão + hover'],
  ['CRM: cartão (valor)', '.crm-deal-value', 'crm: cartão + hover'],
  ['CRM: cartão (dias)', '.crm-deal-age', 'crm: cartão + hover'],
  ['CRM: cartão parado', '.crm-deal.still .crm-deal-age', 'crm: cartão + hover'],
  ['CRM: cartão (próximo passo)', '.crm-deal-next', 'crm: cartão + hover'],
  ['CRM: cartão (andar, tickets)', '.crm-chip', ['.crm-chip', 'crm: cartão + hover']],
  ['CRM: ficha (nome)', '.crm-card-name', 'crm: gaveta'],
  ['CRM: ficha (tipo)', '.crm-card-sub', 'crm: gaveta'],
  ['CRM: ficha (seção)', '.crm-sec-title', 'crm: gaveta'],
  ['CRM: ficha (rótulo)', '.crm-dl dt', 'crm: gaveta'],
  ['CRM: ficha (dado)', '.crm-dl dd', 'crm: gaveta'],
  ['CRM: etiqueta', '.crm-tag', ['.crm-tag', 'crm: gaveta']],
  ['CRM: permissão', '.crm-consent-label', 'crm: gaveta'],
  ['CRM: permissão (detalhe)', '.crm-consent-detail', 'crm: gaveta'],
  ['CRM: permissão negada', '.crm-consent-mark', 'crm: gaveta'],
  ['CRM: permissão dada', '.crm-consent-row.on .crm-consent-mark', 'crm: gaveta'],
  ['CRM: pediu para sair', '.crm-consent-row.out .crm-consent-detail', 'crm: gaveta'],
  ['CRM: aviso', '.crm-warn', ['.crm-warn', 'crm: gaveta']],
  ['CRM: item da ficha', '.crm-mini', 'crm: gaveta + item'],
  ['CRM: item da ficha (detalhe)', '.crm-mini-meta', 'crm: gaveta + item'],
  ['CRM: item da ficha (valor)', '.crm-mini-value', 'crm: gaveta + item'],
  ['CRM: nada na seção', '.crm-none', 'crm: gaveta'],
  ['CRM: ticket (chave)', '.crm-ticket-key', 'crm: gaveta'],
  ['CRM: ticket (título)', '.crm-ticket-title', 'crm: gaveta'],
  ['CRM: linha do tempo (quando)', '.crm-tl-when', 'crm: gaveta'],
  ['CRM: linha do tempo (texto)', '.crm-tl-text', 'crm: gaveta'],
  ['CRM: linha do tempo (pago)', '.crm-tl.k-paid .crm-tl-text', 'crm: gaveta'],
  ['CRM: erro do campo', '.crm-field-error', 'crm: janela'],
  ['CRM: erro do formulário', '.crm-form-error', ['.crm-form-error', 'crm: janela']],
  ['CRM: grupo do formulário', '.crm-fieldset legend', 'crm: janela'],
  ['CRM: explicação da opção', '.crm-check small', 'crm: janela'],
  ['CRM: prévia da recorrência', '.crm-preview', ['.crm-preview', 'crm: janela']],
  ['CRM: linha que fica de fora', '.crm-import-skip', 'crm: janela'],
  ['CRM: recorrência na lista', '.crm-mini', 'crm: janela + item'],
  ['CRM: recorrência (detalhe)', '.crm-mini-meta', 'crm: janela + item'],
  ['CRM: ticket do negócio (chave)', '.crm-ticket-key', 'crm: janela'],
  ['CRM: rótulo do pagamento', '.crm-dl-modal dt', 'crm: janela'],
  // Conversas e Parar tudo (CR-14)
  ['CRM: Parar tudo', '.crm-screen .crm-stop', ['.crm-screen .crm-stop:hover', 'crm: topo']],
  ['CRM: Parar tudo ligado', '.crm-screen .crm-stop.on', ['.crm-screen .crm-stop.on', 'crm: topo']],
  ['CRM: grupo da lista', '.crm-conv-group', 'crm: conversa atual'],
  ['CRM: nome na lista', '.crm-conv-row', 'crm: conversa atual'],
  ['CRM: hora na lista', '.crm-conv-time', 'crm: conversa atual'],
  ['CRM: prévia na lista', '.crm-conv-sub', 'crm: conversa atual'],
  ['CRM: esperando você na lista', '.crm-conv-sub.waiting', 'crm: conversa atual'],
  ['CRM: não lidas', '.crm-conv-unread', ['.crm-conv-unread', 'crm: conversa atual']],
  ['CRM: bot na conversa', '.crm-conv-bot', 'crm: fundo'],
  ['CRM: conversa com você', '.crm-conv-bot.handed', 'crm: fundo'],
  ['CRM: dia no fio', '.crm-thread-day', 'crm: fundo'],
  ['CRM: hora da mensagem', '.crm-msg-meta', 'crm: fundo'],
  ['CRM: envio que falhou', '.crm-msg.out.failed .crm-msg-meta', 'crm: fundo'],
  ['CRM: mensagem recebida', '.crm-screen', 'crm: balão recebido'],
  ['CRM: anexo recebido', '.crm-msg-media', 'crm: balão recebido'],
  ['CRM: link na mensagem', '.crm-msg-link', 'crm: balão enviado'],
  ['CRM: domínio do link', '.crm-msg-host', ['.crm-msg-host', 'crm: balão enviado']],
  ['CRM: aviso no fio', '.crm-notice', 'crm: aviso no fio'],
  ['CRM: aviso de alerta no fio', '.crm-notice.t-warn', 'crm: aviso no fio'],
  ['CRM: aviso de erro no fio', '.crm-notice.t-error', 'crm: aviso no fio'],
  ['CRM: rascunho (cabeçalho)', '.crm-draft-head', 'crm: rascunho'],
  ['CRM: rascunho (motivo)', '.crm-draft-note', 'crm: rascunho'],
  ['CRM: rascunho esperando (motivo)', '.crm-draft.t-held .crm-draft-note', 'crm: rascunho'],
  ['CRM: rascunho barrado (motivo)', '.crm-draft.t-blocked .crm-draft-note', 'crm: rascunho'],
  ['CRM: aviso da caixa de escrever', '.crm-composer-note', 'crm: fundo'],
  ['CRM: título da ficha curta', '.crm-side-block h4', 'crm: fundo'],
  ['CRM: número conferido', '.crm-side-ok', 'crm: fundo'],
  // a etiqueta "bot" no nome do agente, em cada cor de bot
  ...BOT_COLORS.map((c) => [`Etiqueta bot ${c}`, '.tag-bot', `etiqueta bot ${c}`]),
]

export function measure() {
  return PAIRS.map(([what, sel, bgRef]) => {
    const bg = Array.isArray(bgRef) ? stack(BG[bgRef[1]], css(bgRef[0])) : BG[bgRef]
    const fg = stack(bg, css(sel, 'color'))
    return { what, selector: sel, color: resolve(prop(sel, 'color')), ratio: ratio(fg, bg) }
  })
}

const rows = measure()
const failing = rows.filter((r) => r.ratio < AA)
if (process.argv.includes('--check')) {
  for (const r of failing) console.error(`abaixo de AA: ${r.what} (${r.selector}, ${r.color}) ${r.ratio.toFixed(2)}:1`)
  process.exit(failing.length ? 1 : 0)
}
for (const r of rows) console.log(`${r.ratio < AA ? 'FALHA' : 'ok   '} ${r.ratio.toFixed(2).padStart(5)}:1  ${r.what.padEnd(30)} ${r.selector} (${r.color})`)
console.log(`\n${rows.length - failing.length}/${rows.length} pares passam AA (${AA}:1).`)
