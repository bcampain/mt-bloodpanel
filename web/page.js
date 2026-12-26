// Everything the compiled panel can't do itself: fetch, know your time zone, and hold real text.
// The panel decides what's on screen. This file feeds it data and follows it.

const REFRESH_MS = 3000
const LOG_MS = 2000
const LOG_KEEP = 2000 // lines

const $ = id => document.getElementById(id)
const surface = $('surface'), slot = $('slot'), log = $('log'), retry = $('retry')
let panel = null
let data = { runs: [], counts: {} }
let tag = ''
let tapped = 0, shownRun = ''
let whole = false // the whole pipeline's log, not just one step's
let source = '', from = null, logTimer = 0, logSerial = 0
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
  if (!(s >= 0)) return ''
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor(m % 1440 / 60)}h`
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
    whole = false
  }
  document.body.classList.toggle('pale', run.status === 'failed')
  retry.hidden = !run.retry
  if ($('command').textContent !== run.retry) $('command').textContent = run.retry
  const name = whole || !step ? 'pipeline' : step.name
  const next = `${encodeURIComponent(run.id)}/${encodeURIComponent(name)}`
  if (next !== source) open(next, name)
}

// ── The log ──────────────────────────────────────────────────────────────────

const NAMES = { handbrake: 'HandBrake', normalize: 'Normalize', promote: 'Promote', pipeline: 'the whole pipeline' }

function open(next, name) {
  source = next
  from = null
  log.replaceChildren()
  $('log-name').textContent = `From ${NAMES[name] ?? name}`
  $('whole').textContent = whole ? 'Back to one step' : 'Whole pipeline'
  clearTimeout(logTimer)
  readLog()
}

async function readLog() {
  const mine = ++logSerial, asked = source
  const run = data.runs.find(r => source.startsWith(`${encodeURIComponent(r.id)}/`))
  try {
    if (!document.hidden) {
      const r = await fetch(`api/log/${source}${from === null ? '' : `?from=${from}`}`, { cache: 'no-store' })
      const text = r.ok ? await r.text() : ''
      // You may have picked another log while this one was on its way.
      if (mine !== logSerial || asked !== source) return
      if (r.ok) {
        const next = Number(r.headers.get('X-Log-Next'))
        if (from !== null && next < from) log.replaceChildren()
        from = next
        append(text)
      }
      if (!log.childElementCount) log.dataset.empty = run?.status === 'running' ? 'No results yet' : 'This run has no log for that step'
    }
  } catch { /* refresh() already says when the server is away */ }
  if (mine === logSerial && run?.status === 'running') logTimer = setTimeout(readLog, LOG_MS)
}

function append(text) {
  if (!text) return
  const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 24
  const lines = document.createDocumentFragment()
  for (const line of text.replace(/\n$/, '').split('\n')) {
    const div = document.createElement('div')
    // The date is already at the top of the screen, so show only the time.
    div.textContent = line.replace(/^\d{4}-\d\d-\d\d /, '') || ' '
    if (/\[ERROR\]/i.test(line)) div.className = 'bad'
    else if (/\[WARN\]/i.test(line)) div.className = 'warn'
    lines.append(div)
  }
  log.append(lines)
  while (log.childElementCount > LOG_KEEP) log.firstChild.remove()
  // Keep up with new lines, unless you scrolled back to read.
  if (atEnd) log.scrollTop = log.scrollHeight
}

// ── Buttons ──────────────────────────────────────────────────────────────────

surface.addEventListener('pointerup', () => { tapped = performance.now() }, true)

$('whole').addEventListener('click', () => { whole = !whole; follow() })

$('copy').addEventListener('click', async e => {
  const text = $('command').textContent, button = e.currentTarget
  let ok = false
  try {
    await navigator.clipboard.writeText(text)
    ok = true
  } catch {
    // Browsers keep the clipboard API for HTTPS pages. This older way works on plain HTTP.
    const range = document.createRange()
    range.selectNodeContents($('command'))
    getSelection().removeAllRanges()
    getSelection().addRange(range)
    ok = document.execCommand('copy')
    if (ok) getSelection().removeAllRanges()
  }
  button.textContent = ok ? 'Copied' : 'Selected. Now copy it'
  setTimeout(() => { button.textContent = 'Copy command' }, 2500)
})

// ── Start ────────────────────────────────────────────────────────────────────

// Over HTTPS browsers offer the GPU, and Blood would use it. It blends see-through colors
// differently, so the glass looks greyer. Until that's sorted out, only ?gpu in the address uses it.
if (!new URLSearchParams(location.search).has('gpu')) Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true })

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
