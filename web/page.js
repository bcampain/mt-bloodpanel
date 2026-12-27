// Everything the compiled panel can't do itself: fetch, know your time zone, and hold real text.
// The panel decides what's on screen. This file feeds it data and follows it.

const REFRESH_MS = 3000
const LOG_MS = 2000

const $ = id => document.getElementById(id)
const surface = $('surface'), slot = $('slot')
let panel = null
let data = { runs: [], counts: {} }
let tag = ''
let tapped = 0, shownRun = ''
let last = { height: 0, top: 0, width: 0, slot: 0 }

// ── Times ────────────────────────────────────────────────────────────────────

function when(iso) {
  const d = new Date(iso)
  if (isNaN(d)) return ''
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const day = { month: 'short', day: 'numeric' }
  if (d.getFullYear() !== now.getFullYear()) day.year = 'numeric'
  return d.toLocaleDateString('en-US', day)
}

function took(run) {
  const end = run.completed_at || (run.status === 'running' ? new Date().toISOString() : '')
  const s = Math.floor((new Date(end) - new Date(run.started_at)) / 1000)
  return s >= 0 ? span(s) : ''
}

// The same as `span` in runs/report.blood, except that a run's own time doesn't need its seconds.
function span(s, exact = false) {
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return exact ? `${m}m ${s % 60}s` : `${m}m`
  return m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor(m % 1440 / 60)}h`
}

const ago = iso => Math.max(0, Math.floor((Date.now() - new Date(iso)) / 1000))

// When something `left` seconds after `from` will be. The further off it is, the rougher the guess.
function around(left, from) {
  const step = left > 6 * 3600 ? 3600e3 : left > 3600 ? 900e3 : 300e3
  const at = new Date(Math.round((from + left * 1000) / step) * step), now = new Date()
  const time = at.toLocaleTimeString('en-US', at.getMinutes() ? { hour: 'numeric', minute: '2-digit' } : { hour: 'numeric' })
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 864e5)
  if (days === 0) return time
  return `${time} ${days === 1 ? 'tomorrow' : `on ${at.toLocaleDateString('en-US', days < 7 ? { weekday: 'long' } : { month: 'short', day: 'numeric' })}`}`
}

// ── Data ─────────────────────────────────────────────────────────────────────

// Polling, not a held-open stream: a phone drops streams whenever it locks, and a poll that finds
// nothing new costs a few bytes. A hidden page doesn't poll at all.
async function refresh() {
  if (document.hidden) return
  try {
    const r = await fetch('api/panel', { headers: tag ? { 'If-None-Match': tag } : {}, cache: 'no-store' })
    if (r.status === 200) {
      data = await r.json()
      tag = r.headers.get('ETag') ?? ''
    } else if (r.status !== 304) throw Error(`The server answered ${r.status}`)
    trouble('')
    // Also after a 304, because "running for" keeps counting.
    if (r.status === 200 || data.runs.some(x => x.status === 'running')) deliver()
    if (r.status === 200) stale = true
    readReport()
  } catch (err) {
    trouble(err instanceof TypeError ? 'Lost contact with the server. Still trying.' : err.message)
  }
}

function deliver() {
  for (const run of data.runs) { run.when = when(run.started_at); run.took = took(run) }
  const bytes = new TextEncoder().encode(JSON.stringify(data))
  const ok = panel.call((e, handle) => {
    const at = e.blood_alloc(bytes.length, 16) >>> 0
    new Uint8Array(e.memory.buffer, at, bytes.length).set(bytes)
    try { return e.set_panel(handle, at, bytes.length) } finally { e.blood_free(at, bytes.length) }
  })
  if (!ok) trouble('The panel could not read the data from the server.')
  panel.redraw()
}

function trouble(text) {
  $('error').hidden = !text
  $('error').textContent = text
}

// ── Following the panel ──────────────────────────────────────────────────────

let tall = 0

const ask = what => panel.call((e, handle) => e.ask(handle, what, surface.clientWidth))

// Runs after each frame. The heartbeat makes that 30 times a second, so it only touches the page
// when something moved.
function follow() {
  if (!panel) return
  const now = { height: ask(0), top: ask(1), width: ask(2), slot: last.slot }
  if (now.height !== last.height) {
    surface.parentElement.style.height = `${now.height}px`
    // A new size makes the browser throw the canvas away and draw it all again, which you'd see as
    // a flash. So it has room to spare, and it only grows.
    if (now.height > tall || tall === 0) {
      tall = Math.ceil((now.height + 400) / 800) * 800
      surface.style.height = `${tall}px`
    }
  }
  if (now.top !== last.top) slot.style.top = `${now.top}px`
  if (now.width !== last.width) slot.style.width = `${now.width}px`
  last = now

  const run = data.runs[ask(3)], step = run?.steps[ask(4)]
  slot.hidden = !run
  if (!run) return
  if (run.id !== shownRun) {
    // A run you opened from the chart is at the top of the page, so go there.
    if (performance.now() - tapped < 1000 && scrollY > 200) {
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches
      scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' })
    }
    shownRun = run.id
  }
  document.body.classList.toggle('pale', run.status === 'failed')
  $('open-retry').hidden = !run.retry
  const title = run.status === 'running' ? 'Lab Report' : 'Lab Results'
  if ($('lab-title').textContent !== title) $('lab-title').textContent = title
  const next = step ? `${encodeURIComponent(run.id)}/${encodeURIComponent(step.name)}` : ''
  if (next === source) return
  source = next
  stale = true
  readReport()
}

// ── The lab report ───────────────────────────────────────────────────────────

const NAMES = { handbrake: 'HandBrake', normalize: 'Normalize', promote: 'Promote', pipeline: 'Whole run' }

let source = '', stale = false, asking = '', report = null
const viewed = () => data.runs.find(r => source.startsWith(`${encodeURIComponent(r.id)}/`))

// Asks again only when something changed: another tube, or news from the server.
async function readReport() {
  if (!source || document.hidden) return
  if (!stale) { if (report?.live) tick(); return }
  if (asking === source) return
  const mine = asking = source
  try {
    const r = await fetch(`api/report/${mine}`, { cache: 'no-store' })
    // You may have tapped another tube while this one was on its way.
    if (mine !== source) return
    // A 404 means the manifest was being written. The next refresh tries again.
    if (r.ok) {
      report = { ...await r.json(), read: Date.now() }
      stale = false
      showReport()
    }
  } catch { /* refresh() already says when the server is away */ } finally {
    if (asking === mine) asking = ''
  }
}

// Makes an element. Text always goes in as text, so a file name can't turn into HTML.
function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props)
  e.append(...kids)
  return e
}

function showReport() {
  const r = report
  const card = el('div', { className: 'card' }, el('p', { className: 'lead', textContent: r.verdict.replace(/(\d+[dhm]) (\d+[hms])/g, '$1\u00a0$2') }))
  if (r.starts_in) card.append(el('p', { className: 'soft', id: 'start' }))
  if (r.note) card.append(el('p', { className: 'soft', textContent: r.note }))
  if (r.stats.length) card.append(el('dl', { className: 'stats' }, ...r.stats.map(s =>
    el('div', {}, el('dt', { textContent: s.label }), el('dd', { textContent: s.value, className: s.bad ? 'bad' : '' })))))
  if (r.bars.length) card.append(chart(r), el('div', { className: 'ends' }, el('span', { textContent: r.chart_from }), el('span', { textContent: r.chart_note })))
  const parts = [card]
  if (r.now) parts.push(el('div', { className: 'card' },
    el('p', { className: 'soft', textContent: `Now, file ${r.now.place}` }),
    el('p', { className: 'lead', textContent: r.now.name }),
    ...(r.now.usual ? [el('div', { className: 'track' }, el('div', { id: 'progress' }))] : []),
    el('p', { className: 'soft', id: 'so-far' })))
  if (r.live && r.left) parts.push(el('p', { className: 'soft after', id: 'finish' }))
  if (r.list.length) {
    parts.push(el('h3', { textContent: r.list_title }), el('ul', {}, ...r.list.map(f =>
      el('li', { className: f.bad ? 'bad' : '' }, el('div', {}, el('b', { textContent: f.name }), el('p', { className: 'soft', textContent: f.note }))))))
    if (r.more) parts.push(el('p', { className: 'soft', textContent: `And ${r.more} more` }))
  }
  $('report').replaceChildren(...parts)
  tick()
}

// The parts that count while nothing else changes.
function tick() {
  const r = report, name = NAMES[r.step] ?? r.step
  $('report-name').textContent = r.live && r.started_at ? `${name}, ${span(ago(r.started_at))} so far` : name
  if (r.now) {
    const had = ago(r.now.started_at)
    // There's no real progress to read, so the bar is a guess, and stops short of claiming it's done.
    if (r.now.usual) $('progress').style.width = `${Math.min(had / r.now.usual, .97) * 100}%`
    $('so-far').textContent = `${span(had, true)} so far${r.now.usual ? `, usually ${span(r.now.usual, true)}` : ''}`
  }
  if ($('start')) $('start').textContent = `Should start around ${around(r.starts_in, r.read)}.`
  if ($('finish')) $('finish').textContent = `${name} should finish around ${around(r.left, r.read)}`
}

function chart(r) {
  const svg = (tag, attrs) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const k in attrs) e.setAttribute(k, attrs[k])
    return e
  }
  const W = Math.max(slot.clientWidth - 32, 200), H = 84
  // More files than fit get grouped, and a group is as tall as its slowest file.
  const per = Math.ceil(r.bars.length / Math.floor(W / 2)), bars = []
  for (let i = 0; i < r.bars.length; i += per) {
    const g = r.bars.slice(i, i + per)
    bars.push({ s: Math.max(...g.map(b => b.s)), k: Math.max(...g.map(b => b.k === 1 ? 3 : b.k)) })
  }
  const top = Math.max(...bars.map(b => b.s), 1), step = W / bars.length, wide = Math.max(Math.min(step * .82, 40), 1.2)
  const failed = r.bars.filter(b => b.k === 1).length
  const out = svg('svg', { id: 'chart', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img',
    'aria-label': `Time per file for ${r.bars.length} files. ${r.chart_note}.${failed ? ` ${failed} failed.` : ''}` })
  bars.forEach((b, i) => {
    // A failed file often took no time at all, so it's marked at full height.
    const bad = b.k === 3, h = bad ? H : Math.max(b.s / top * H, 2)
    out.append(svg('rect', { x: (i * step).toFixed(2), y: (H - h).toFixed(2), width: (bad || b.k === 2 ? Math.max(wide, 3) : wide).toFixed(2), height: h.toFixed(2), rx: 1,
      style: `fill: ${bad ? 'var(--amber)' : b.k === 2 ? '#ff5c70' : '#d3203a'}` }))
  })
  if (r.usual) {
    const y = H - r.usual / top * H
    out.append(svg('line', { x1: 0, x2: W, y1: y, y2: y, style: 'stroke: currentColor; opacity: .7', 'stroke-dasharray': '3 4' }))
  }
  return out
}

// ── The full log ─────────────────────────────────────────────────────────────

const full = $('full'), log = $('log'), narrow = matchMedia('(max-width: 699px)')
let logOf = '', from = 0, logTimer = 0, logSerial = 0
let lines = [] // exactly as they are in the file, for copying
let group = null

function openLog() {
  const run = viewed()
  if (!run) return
  $('steps').replaceChildren(...[...run.steps.map(s => s.name), 'pipeline'].map(name => {
    const b = el('button', { type: 'button', className: 'quiet', textContent: NAMES[name] ?? name })
    b.dataset.log = `${encodeURIComponent(run.id)}/${encodeURIComponent(name)}`
    return b
  }))
  $('find').value = ''
  $('problems').ariaPressed = 'false'
  full.showModal()
  log.focus({ preventScroll: true })
  pickLog(source)
}

function pickLog(which) {
  logOf = which
  for (const b of $('steps').children) b.ariaPressed = String(b.dataset.log === which)
  from = 0
  lines = []
  group = null
  log.replaceChildren()
  log.dataset.empty = 'Reading the log'
  log.dataset.none = ''
  clearTimeout(logTimer)
  readLog()
}

async function readLog() {
  const mine = ++logSerial, run = data.runs.find(r => logOf.startsWith(`${encodeURIComponent(r.id)}/`))
  const live = run?.status === 'running'
  try {
    // The server sends up to 256 KB at a time, so a long log takes a few rounds.
    for (let more = !document.hidden; more;) {
      const r = await fetch(`api/log/${logOf}?from=${from}`, { cache: 'no-store' })
      const text = r.ok ? await r.text() : ''
      // You may have closed this log or picked another while it was on its way.
      if (mine !== logSerial || !full.open) return
      if (!r.ok) break
      const first = from === 0, next = Number(r.headers.get('X-Log-Next'))
      if (next < from) { pickLog(logOf); return }
      more = next > from
      from = next
      append(text, live && first)
    }
    if (!lines.length) log.dataset.empty = live ? 'No results yet' : 'This run has no log for that step'
    about(run, live)
  } catch { /* refresh() already says when the server is away */ }
  if (mine === logSerial && live && full.open) logTimer = setTimeout(readLog, LOG_MS)
}

function about(run, live) {
  const n = lines.length, shown = log.querySelectorAll('.ln:not([hidden])').length
  const sifted = $('find').value.trim() || $('problems').ariaPressed === 'true'
  const count = !n ? '' : `${(sifted ? shown : n).toLocaleString('en-US')} ${sifted ? `of ${n.toLocaleString('en-US')} ` : ''}lines`
  // There's no room for the title beside the buttons on a phone, and the count is what changes.
  const parts = [(!n || !narrow.matches) && run?.title, live && 'live', count].filter(Boolean).join(', ')
  $('copy-log').disabled = !n
  $('full-about').textContent = parts && parts[0].toUpperCase() + parts.slice(1)
}

// "2026-12-25 21:15:30 [INFO]  [handbrake]   input:  /incoming/…"
const LINE = /^\d{4}-\d\d-\d\d (\d\d:\d\d:\d\d) \[(\w+)\]\s+(?:\[[\w-]+\]\s*)?(.*)$/
const FILE = /^\[(\d+)\/\d+\] (.+)$/

function append(text, toEnd) {
  if (!text) return
  const atEnd = toEnd || (log.childElementCount > 0 && log.scrollTop + log.clientHeight >= log.scrollHeight - 24)
  const fresh = document.createDocumentFragment()
  for (const raw of text.replace(/\n$/, '').split('\n')) {
    lines.push(raw)
    const [, time = '', level = '', words = raw] = raw.match(LINE) ?? []
    const file = words.match(FILE)
    // A file that a resumed run skipped is one line, so it doesn't need a heading.
    const heading = file && !file[2].endsWith('skipped)')
    if (heading || !group || (group.file && file) || /^Complete:/.test(words)) {
      group = { file: heading, box: el('section', { className: 'file' }), start: time, end: null }
      if (heading) {
        group.end = el('span')
        group.box.append(el('header', {}, el('div', { textContent: `${file[1]}. ${file[2]}` }), group.end))
      }
      fresh.append(group.box)
    }
    const ln = el('div', { className: `ln ${level === 'ERROR' ? 'bad' : level === 'WARN' ? 'warn' : ''}`, hidden: heading }, el('time', { textContent: time }), el('span'))
    ln.dataset.at = lines.length - 1
    // The heading line is still there, for searching and copying, but you don't need to read it twice.
    if (heading) ln.dataset.heading = ''
    write(ln, words)
    group.box.append(ln)
    if (group.end) group.end.textContent = /^✓|^✗|^Skipping/.test(words) ? gap(group.start, time) : group.end.textContent
  }
  log.append(fresh)
  sift()
  // Keep up with new lines, unless you scrolled back to read.
  if (atEnd) toTheEnd()
}

// Files off screen have a guessed height until they're drawn, so getting to the end takes a few goes.
function toTheEnd(goes = 4) {
  log.scrollTop = log.scrollHeight
  if (goes > 1) requestAnimationFrame(() => toTheEnd(goes - 1))
}

function gap(a, b) {
  const s = t => t.split(':').reduce((sum, x) => sum * 60 + Number(x), 0)
  return span((s(b) - s(a) + 86400) % 86400, true)
}

// On a phone a path or a command can fill the screen, so those start short.
function write(ln, words, short = narrow.matches) {
  const at = ln.lastElementChild
  at.textContent = words
  if (!short) return
  const path = words.match(/^((?:input|output|subs):\s+(?:external )?)\/.*(\/[^/]+\/[^/]+)$/)
  const cmd = words.match(/^cmd: \S*?([^/\s]+) /)
  if (path) at.textContent = `${path[1]}…${path[2]}`
  else if (cmd) at.replaceChildren(`cmd: ${cmd[1]} …`, el('button', { type: 'button', textContent: 'Show all' }))
}

// Shows only what you asked for. A file with a problem keeps all its lines, because the lines
// around an error are what explain it.
function sift() {
  const words = $('find').value.trim().toLowerCase(), only = $('problems').ariaPressed === 'true'
  for (const box of log.children) {
    const wanted = !only || box.querySelector('.bad, .warn')
    let any = false
    const named = words && box.firstElementChild.tagName === 'HEADER' && box.firstElementChild.textContent.toLowerCase().includes(words)
    for (const ln of box.querySelectorAll('.ln')) {
      const hit = wanted && (!words || named || lines[ln.dataset.at].toLowerCase().includes(words))
      if (hit) any = true
      ln.hidden = !hit || 'heading' in ln.dataset
    }
    box.hidden = !any
  }
  if (lines.length) log.dataset.none = [...log.children].some(b => !b.hidden) ? '' : only ? 'No problems in this log' : 'Nothing matches'
}

function resift() {
  sift()
  const run = data.runs.find(r => logOf.startsWith(`${encodeURIComponent(r.id)}/`))
  about(run, run?.status === 'running')
}

$('open-log').addEventListener('click', openLog)
$('open-retry').addEventListener('click', () => {
  // Set only here, so the command can't change under you if a new run starts.
  $('command').textContent = viewed()?.retry ?? ''
  $('retry').showModal()
})
for (const d of [full, $('retry')]) {
  d.querySelector('.close').addEventListener('click', () => d.close())
  // A tap outside closes it. The dialog itself is only hit when nothing inside it is.
  d.addEventListener('click', e => {
    const b = d.getBoundingClientRect()
    if (e.target === d && (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)) d.close()
  })
}
full.addEventListener('close', () => { clearTimeout(logTimer); logSerial++; lines = []; log.replaceChildren() })
$('steps').addEventListener('click', e => { const to = e.target.closest('button')?.dataset.log; if (to && to !== logOf) pickLog(to) })
$('find').addEventListener('input', resift)
$('problems').addEventListener('click', e => { e.currentTarget.ariaPressed = String(e.currentTarget.ariaPressed !== 'true'); resift() })
log.addEventListener('click', e => {
  if (e.target.tagName !== 'BUTTON') return
  const ln = e.target.closest('.ln')
  write(ln, lines[ln.dataset.at].match(LINE)?.[3] ?? lines[ln.dataset.at], false)
})
// Selecting across several lines copies them as they are in the file, not as they're laid out here.
log.addEventListener('copy', e => {
  const picked = getSelection()
  const hit = [...log.querySelectorAll('.ln')].filter(ln => (!ln.hidden || 'heading' in ln.dataset) && picked.containsNode(ln, true))
  if (hit.length < 2) return
  e.clipboardData.setData('text/plain', hit.map(ln => lines[ln.dataset.at]).join('\n'))
  e.preventDefault()
})

// ── Buttons ──────────────────────────────────────────────────────────────────

surface.addEventListener('pointerup', () => { tapped = performance.now() }, true)

async function copy(text, button, idle) {
  let ok = false
  try {
    await navigator.clipboard.writeText(text)
    ok = true
  } catch {
    // Browsers keep the clipboard API for HTTPS pages. This older way works on plain HTTP. It has to
    // be inside the pop-up when that's open, because nothing outside it can be selected then.
    const box = el('textarea', { value: text, readOnly: true, style: 'position: fixed; opacity: 0' })
    button.after(box)
    box.select()
    ok = document.execCommand('copy')
    box.remove()
  }
  button.textContent = ok ? 'Copied' : "Couldn't copy"
  setTimeout(() => { button.textContent = idle }, 2500)
}

$('copy').addEventListener('click', e => copy($('command').textContent, e.currentTarget, 'Copy command'))
$('copy-log').addEventListener('click', e => copy(lines.join('\n') + '\n', e.currentTarget, 'Copy all'))

// ── Start ────────────────────────────────────────────────────────────────────

// Over HTTPS browsers offer the GPU, and Blood would use it. In 0.0.23 that's slower for a page like
// this, doesn't finish drawing on an iPhone or iPad, and makes the glass grey. So hide it.
Object.defineProperty(navigator, 'gpu', { value: undefined })

// The panel draws its text once, so the heading font has to be here first. Without one, or on a
// slow connection, headings use the device's own font.
await Promise.race([
  document.fonts.load('700 22px Heading').catch(() => {}),
  new Promise(done => setTimeout(done, 1500)),
])

// The host starts by itself when it finds #surface, so it gets that id only after it's loaded.
surface.removeAttribute('id')
const { start } = await import('./host.js')
surface.id = 'surface'
try {
  await start({
    onReady: p => { panel = p },
    onFrame: follow,
  })
  new ResizeObserver(() => {
    const h = slot.hidden ? 0 : slot.offsetHeight
    if (h === last.slot) return
    last.slot = h
    panel.call((e, handle) => e.set_slot(handle, h))
    panel.redraw()
  }).observe(slot)
  await refresh()
  setInterval(refresh, REFRESH_MS)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })
} catch (err) {
  trouble(`BloodPanel could not start: ${err.message}`)
}
