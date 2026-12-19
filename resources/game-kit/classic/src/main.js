import { createUI } from '../engine/ui.js'

const LEVEL = [
  '################',
  '#P....#......*.#',
  '#.##..#.#####..#',
  '#......*.......#',
  '#.####...###.#.#',
  '#....#.......#.#',
  '#.*..##.##.....#',
  '#..........#...#',
  '#.###.###..#.*.#',
  '#.....#........#',
  '#.*.......#...E#',
  '################'
]
const STRINGS = {
  title: { ar: 'متاهة الضوء', en: 'Light Maze' },
  objective: { ar: 'اجمع البلورات واذهب إلى المخرج قبل انتهاء الوقت. تحرّك بالأسهم أو WASD.', en: 'Collect the crystals and reach the exit before time runs out. Move with arrow keys or WASD.' },
  play: { ar: 'ابدأ', en: 'Play' },
  paused: { ar: 'إيقاف مؤقت', en: 'Paused' },
  resume: { ar: 'متابعة', en: 'Resume' },
  retry: { ar: 'إعادة المحاولة', en: 'Retry' },
  won: { ar: 'اكتملت المتاهة', en: 'Maze complete' },
  lost: { ar: 'انتهى الوقت', en: 'Time expired' },
  ArrowLeft: { ar: 'يسار', en: 'Left' },
  ArrowRight: { ar: 'يمين', en: 'Right' },
  ArrowUp: { ar: 'أعلى', en: 'Up' },
  ArrowDown: { ar: 'أسفل', en: 'Down' }
}
const CELL = 16
const ROUND_SECONDS = 35
const MOVES = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const ALIASES = { KeyA: 'ArrowLeft', KeyD: 'ArrowRight', KeyW: 'ArrowUp', KeyS: 'ArrowDown' }
const ui = createUI({ strings: STRINGS })
const canvas = document.querySelector('canvas')
const ctx = canvas.getContext('2d')
const pause = document.querySelector('[data-ui=pause]')
const layout = LEVEL.flatMap((row, y) => Array.from(row, (tile, x) => ({ tile, x, y })))
const spawn = layout.find(({ tile }) => tile === 'P')
const crystals = layout.filter(({ tile }) => tile === '*')
const held = new Map()
const diag = { state: 'menu', player: { x: spawn.x, y: spawn.y }, collected: 0, timeLeft: ROUND_SECONDS, errors: [] }
window.__game = diag
window.addEventListener('error', (event) => diag.errors.push(event.message))
canvas.setAttribute('aria-label', ui.t('title'))
pause.textContent = 'Ⅱ'
pause.setAttribute('aria-label', ui.t('paused'))
let remaining = new Set(crystals)
let nextStep = 0

function draw() {
  for (const cell of layout) {
    const { tile, x, y } = cell
    const px = x * CELL
    const py = y * CELL
    ctx.fillStyle = tile === '#' ? '#23384a' : (x + y) % 2 ? '#101e2b' : '#132331'
    ctx.fillRect(px, py, CELL, CELL)
    if (tile === '#') {
      ctx.fillStyle = '#335165'
      ctx.fillRect(px + 1, py + 1, 14, 2)
    } else if (tile === 'E' || remaining.has(cell)) {
      ctx.fillStyle = tile === 'E' ? (remaining.size ? '#698495' : '#6df2b7') : '#ffcf68'
      ctx.fillRect(px + 5, py + 5, 6, 6)
    }
  }
  const { x, y } = diag.player
  ctx.fillStyle = '#6df2b7'
  ctx.fillRect(x * CELL + 3, y * CELL + 3, 10, 10)
  ctx.fillStyle = '#102937'
  ctx.fillRect(x * CELL + 5, y * CELL + 6, 6, 2)
  ui.set('score', `${diag.collected}/${crystals.length} · ${Math.ceil(diag.timeLeft)}`)
}

function play() {
  held.clear()
  diag.state = 'playing'
  ui.play()
  canvas.focus()
}

function start() {
  remaining = new Set(crystals)
  Object.assign(diag, { player: { x: spawn.x, y: spawn.y }, collected: 0, timeLeft: ROUND_SECONDS })
  play()
  draw()
}

function menu(state, title, action, onClick, body) {
  held.clear()
  diag.state = state
  ui.menu({ title: ui.t(title), body, actions: [{ label: ui.t(action), primary: true, onClick }] })
}

function step(key) {
  const [dx, dy] = MOVES[key]
  const x = diag.player.x + dx
  const y = diag.player.y + dy
  const cell = layout[y * LEVEL[0].length + x]
  if (cell.tile === '#') return
  diag.player = { x, y }
  if (remaining.delete(cell)) diag.collected++
  if (cell.tile === 'E' && !remaining.size) menu('won', 'won', 'retry', start)
}

function togglePause() {
  if (diag.state === 'playing') menu('paused', 'paused', 'resume', play)
  else if (diag.state === 'paused') play()
}

pause.addEventListener('click', togglePause)
window.addEventListener('keydown', (event) => {
  if (event.code === 'Escape' && !event.repeat) togglePause()
  const key = ALIASES[event.code] ?? event.code
  if (diag.state !== 'playing' || !Object.hasOwn(MOVES, key)) return
  event.preventDefault()
  if (!event.repeat) {
    held.set(event.code, key)
    step(key)
    nextStep = performance.now() + 180
  }
})
window.addEventListener('keyup', (event) => held.delete(event.code))
window.addEventListener('blur', () => held.clear())
for (const button of document.querySelectorAll('[data-move]')) {
  const key = button.dataset.move
  button.setAttribute('aria-label', ui.t(key))
  button.addEventListener('click', () => {
    if (diag.state !== 'playing') return
    step(key)
    draw()
  })
}
let previous = performance.now()
function frame(now) {
  const dt = Math.min(0.1, (now - previous) / 1000)
  previous = now
  if (diag.state === 'playing') {
    const key = Array.from(held.values()).at(-1)
    if (key && now >= nextStep) {
      step(key)
      nextStep = now + 105
    }
    if (diag.state === 'playing') {
      diag.timeLeft = Math.max(0, diag.timeLeft - dt)
      if (!diag.timeLeft) menu('lost', 'lost', 'retry', start)
    }
    draw()
  }
  requestAnimationFrame(frame)
}
draw()
menu('menu', 'title', 'play', start, ui.t('objective'))
requestAnimationFrame(frame)
