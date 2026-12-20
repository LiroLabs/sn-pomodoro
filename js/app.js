/* Pomodoro Tracker for Standard Notes — UI and wiring. */
;(function () {
  'use strict'

  const C = window.PomoCore
  const MIN = C.MIN
  const DATA_KEY = 'pomo'
  const $ = (id) => document.getElementById(id)

  const el = {
    app: $('app'),
    phase: $('phase'),
    time: $('time'),
    main: $('btn-main'),
    skip: $('btn-skip'),
    stop: $('btn-stop'),
    taskBtn: $('task-btn'),
    taskTitle: $('task-title'),
    thisNote: $('this-note'),
    fold: $('fold-btn'),
    bar: $('bar'),
    frameInfo: $('frame-info'),
    adopt: $('adopt-btn'),
    today: $('today'),
    soundBtn: $('sound-btn'),
    exportBtn: $('export-btn'),
    settingsBtn: $('settings-btn'),
    progress: $('progress-fill'),
    hint: $('hint'),
    notesList: $('notes-list'),
    xFrom: $('x-from'),
    xTo: $('x-to'),
    xSummary: $('x-summary'),
    xDownload: $('x-download'),
    xShow: $('x-show'),
    xText: $('x-text'),
  }
  const panels = { notes: $('panel-notes'), settings: $('panel-settings'), export: $('panel-export') }
  const panelButtons = { notes: el.taskBtn, settings: el.settingsBtn, export: el.exportBtn }

  let state = C.createState()
  let openNote = null // note open in Standard Notes right now: { uuid, title }
  let ready = false
  let demo = false
  let openPanel = null
  let hintTimer = null
  let prevActive = null
  let prevSprint = null
  let lastHeight = 0
  let heightRetries = 0
  const MAX_HEIGHT = 320 // taller content scrolls inside the strip

  const sounds = window.Sounds()
  const scheduled = new Map() // key -> { handle, at }
  const played = new Set()

  const bridge = new window.SNBridge({ onReady: (data) => start(data && data[DATA_KEY]) })

  // ---------------- lifecycle ----------------

  function start(stored) {
    if (ready) return
    ready = true
    state = C.loadState(stored)
    el.app.dataset.state = 'ready'
    if (!demo) bridge.streamContextItem(onContextNote)
    sounds.init()
    sounds.setVolume(state.settings.volume)
    sounds.onStateChange(() => {
      reschedule()
      render()
    })
    const caught = C.tick(state, Date.now())
    if (caught.events.length) commit(caught)
    resetAlertTracking()
    fillSettings()
    if (!demo) hideHint()
    reschedule()
    render()
    setInterval(loop, 500)
    setInterval(reschedule, 5 * MIN) // re-sync the audio clock now and then
    setInterval(checkHeight, 1500)
    new ResizeObserver(syncHeight).observe(el.app)
    syncHeight()
  }

  setTimeout(() => {
    if (bridge.registered) return
    if (!bridge.isEmbedded) startDemo()
    else showHint('Waiting for Standard Notes…', true)
  }, 1500)

  function onContextNote(item) {
    const title = (item.content && item.content.title) || 'Untitled'
    openNote = { uuid: item.uuid, title }
    const next = C.updateTitle(state, item.uuid, title)
    if (next !== state) {
      state = next
      persist()
    }
    render()
    if (openPanel === 'notes') renderNotes()
  }

  function persist() {
    if (!demo) bridge.setData(DATA_KEY, state)
  }

  function commit(result) {
    state = result.state
    persist()
    for (const e of result.events) {
      if (e.auto && (e.type === 'workEnd' || e.type === 'breakEnd')) soundEvent(e.key, e.type, e.at)
    }
  }

  function act(fn) {
    const result = fn(state, Date.now())
    if (result.error === 'no-note') {
      showHint('Choose a note first: open it and press “Work on this note”.')
      return
    }
    commit(result)
    resetAlertTracking()
    reschedule()
    render()
    if (openPanel === 'notes') renderNotes()
  }

  function loop() {
    const now = Date.now()
    const caught = C.tick(state, now)
    if (caught.events.length) {
      commit(caught)
      resetAlertTracking()
      reschedule()
    }
    const t = state.timer
    if (t.phase === 'work' && t.running) {
      const active = C.activeElapsed(t, now)
      if (prevSprint === t.sprintId && prevActive != null) {
        for (const a of C.alertCrossings(state, prevActive, active)) {
          soundEvent(a.key, 'alert', now - (active - a.activeAt))
        }
      }
      prevActive = active
      prevSprint = t.sprintId
    }
    render()
  }

  function resetAlertTracking() {
    const t = state.timer
    prevSprint = t.sprintId
    prevActive = t.phase === 'work' ? C.activeElapsed(t, Date.now()) : null
  }

  // ---------------- sounds ----------------

  /** Schedule upcoming sounds on the audio clock (accurate even when the window is in the background). */
  function reschedule() {
    const now = Date.now()
    for (const [key, s] of scheduled) {
      if (s.at <= now + 50) played.add(key)
      else sounds.cancel(s.handle)
    }
    scheduled.clear()
    if (!sounds.isRunning()) return
    for (const u of C.upcomingSounds(state, now, 4 * 60 * MIN)) {
      if (played.has(u.key)) continue
      const handle = sounds.schedule(u.type, u.at - now)
      if (handle) scheduled.set(u.key, { handle, at: u.at })
    }
  }

  /** A sound that is due now (detected by the timer loop). Plays it unless the audio clock already did. */
  function soundEvent(key, type, at) {
    if (played.has(key)) return
    const s = scheduled.get(key)
    if (s) {
      if (s.at <= Date.now() + 50) {
        played.add(key)
        scheduled.delete(key)
      }
      return
    }
    played.add(key)
    if (Date.now() - at < 60000) sounds.play(type) // don't play stale sounds after a long absence
  }

  document.addEventListener('pointerdown', () => sounds.unlock(), true)

  // Read-only diagnostics for the dev console: window.__pomo
  window.__pomo = {
    get state() { return state },
    get scheduled() { return Array.from(scheduled.entries()).map(([k, v]) => ({ key: k, at: new Date(v.at).toLocaleTimeString() })) },
    get played() { return Array.from(played) },
  }

  // ---------------- rendering ----------------

  function fmtTimer(ms, countUp) {
    const total = countUp ? Math.floor(ms / 1000) : Math.ceil(ms / 1000)
    const h = Math.floor(total / 3600)
    const m = Math.floor((total % 3600) / 60)
    const s = total % 60
    const pad = (n) => String(n).padStart(2, '0')
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
  }

  function fmtShort(ms) {
    const mins = Math.floor(ms / MIN)
    if (mins < 60) return `${mins}m`
    return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`
  }

  function setIcon(button, icon) {
    button.querySelector('use').setAttribute('href', '#i-' + icon)
  }

  function render() {
    const now = Date.now()
    const t = state.timer
    const st = state.settings
    const paused = t.phase !== 'idle' && !t.running
    const cur = state.current

    el.app.className = `phase-${t.phase}${paused ? ' paused' : ''}${cur ? '' : ' no-note'}${state.ui.collapsed ? ' folded' : ''}`

    // phase + time
    let label = 'Ready'
    if (t.phase === 'work') label = st.pomodoros ? `Focus ${state.cycle.count + 1}/${st.longAfter}` : 'Tracking'
    else if (t.phase === 'short') label = 'Short break'
    else if (t.phase === 'long') label = 'Long break'
    if (paused) label += ' · paused'
    el.phase.textContent = label

    let ms
    const countUp = t.phase !== 'idle' && t.duration == null
    if (t.phase === 'idle') ms = st.pomodoros ? st.workMin * MIN : 0
    else if (countUp) ms = C.activeElapsed(t, now)
    else ms = C.remaining(t, now)
    el.time.textContent = fmtTimer(ms, countUp)
    el.progress.style.width = t.duration ? `${Math.min(100, (1 - C.remaining(t, now) / t.duration) * 100)}%` : '0%'

    // controls
    if (t.phase === 'idle') {
      setIcon(el.main, 'play')
      el.main.title = cur ? 'Start sprint' : 'Choose a note first'
      el.main.disabled = !cur
    } else if (t.running) {
      setIcon(el.main, 'pause')
      el.main.title = 'Pause'
      el.main.disabled = false
    } else {
      setIcon(el.main, 'play')
      el.main.title = 'Resume'
      el.main.disabled = false
    }
    el.main.setAttribute('aria-label', el.main.title)
    el.skip.hidden = t.phase === 'idle' || !st.pomodoros
    el.skip.title = t.phase === 'work' ? 'End sprint now and take the break' : 'Skip break and start the next sprint'
    el.stop.hidden = t.phase === 'idle'
    el.stop.title = t.phase === 'work' ? 'Stop (time so far is saved)' : 'Stop'

    // task
    const isOpen = cur && openNote && openNote.uuid === cur.uuid
    el.taskTitle.textContent = cur ? cur.title : 'No note selected'
    el.thisNote.hidden = !isOpen
    el.taskBtn.title = cur ? `Working on: ${cur.title}\nClick to switch task` : 'Click to choose a task'
    el.fold.title = state.ui.collapsed ? 'Expand' : 'Collapse'
    el.fold.setAttribute('aria-label', el.fold.title)
    if (el.frameInfo) el.frameInfo.textContent = `(frame ${window.innerHeight}px, asked ${lastHeight}px)`
    const canAdopt = openNote && !isOpen
    el.adopt.hidden = !canAdopt
    el.adopt.textContent = cur && t.phase === 'work' ? 'Switch to this note' : 'Work on this note'
    el.adopt.classList.toggle('attention', !cur)

    el.today.textContent = `Today ${fmtShort(C.trackedOnDay(state, C.dayKey(now), now))}`
    el.soundBtn.hidden = sounds.isRunning() || !ready

    for (const name of Object.keys(panels)) panelButtons[name].setAttribute('aria-expanded', String(openPanel === name))
  }

  function renderNotes() {
    const now = Date.now()
    const today = C.dayKey(now)
    const cur = state.current
    const order = []
    const add = (uuid, title) => {
      if (uuid && !order.some((o) => o.uuid === uuid)) order.push({ uuid, title })
    }
    if (cur) add(cur.uuid, cur.title)
    if (openNote) add(openNote.uuid, openNote.title)
    state.recents.forEach((r) => add(r.u, C.titleOf(state, r.u)))

    el.notesList.innerHTML = ''
    if (!order.length) {
      const li = document.createElement('li')
      li.className = 'empty'
      li.textContent = 'No notes yet.'
      el.notesList.appendChild(li)
      return
    }
    for (const o of order) {
      const isCur = cur && cur.uuid === o.uuid
      const isOpen = openNote && openNote.uuid === o.uuid
      const li = document.createElement('li')
      if (isCur) li.className = 'current'
      const pick = document.createElement('button')
      pick.className = 'note-pick'
      const name = document.createElement('span')
      name.className = 'name'
      name.textContent = o.title
      pick.appendChild(name)
      if (isCur) pick.appendChild(tag('Current'))
      if (isOpen && !isCur) pick.appendChild(tag('Open'))
      const spent = C.trackedOnDay(state, today, now, o.uuid)
      if (spent >= MIN) {
        const meta = document.createElement('span')
        meta.className = 'meta'
        meta.textContent = `${fmtShort(spent)} today`
        pick.appendChild(meta)
      }
      if (!isCur) {
        pick.title = 'Work on this note'
        pick.addEventListener('click', () => {
          act((s, n) => C.setCurrentNote(s, { uuid: o.uuid, title: o.title }, n))
          togglePanel(null)
        })
      }
      li.appendChild(pick)
      if (!isCur && !isOpen) {
        const forget = document.createElement('button')
        forget.className = 'icon-btn small forget'
        forget.title = 'Remove from this list'
        forget.innerHTML = '<svg><use href="#i-close"/></svg>'
        forget.addEventListener('click', () => {
          state = C.forgetRecent(state, o.uuid)
          persist()
          renderNotes()
        })
        li.appendChild(forget)
      }
      el.notesList.appendChild(li)
    }
  }

  function tag(text) {
    const s = document.createElement('span')
    s.className = 'tag'
    s.textContent = text
    return s
  }

  function syncHeight() {
    if (!bridge.registered) return
    const wanted = Math.min(el.app.offsetHeight, MAX_HEIGHT)
    if (wanted !== lastHeight) {
      lastHeight = wanted
      heightRetries = 0
      bridge.setHeight(wanted)
    }
  }

  /** Standard Notes sometimes ignores the first resize request: ask again a few times if the frame didn't change. */
  function checkHeight() {
    if (!bridge.registered || !lastHeight) return
    if (Math.abs(window.innerHeight - lastHeight) > 2 && heightRetries < 5) {
      heightRetries++
      bridge.setHeight(lastHeight)
    }
  }

  function showHint(text, sticky) {
    clearTimeout(hintTimer)
    el.hint.textContent = text
    el.hint.hidden = false
    if (!sticky) hintTimer = setTimeout(hideHint, 4500)
  }

  function hideHint() {
    el.hint.hidden = true
  }

  // ---------------- panels ----------------

  function togglePanel(name) {
    openPanel = openPanel === name ? null : name
    for (const [key, panel] of Object.entries(panels)) panel.hidden = key !== openPanel
    if (openPanel === 'notes') renderNotes()
    if (openPanel === 'export') refreshExport()
    if (openPanel === 'settings') fillSettings()
    render()
  }

  el.taskBtn.addEventListener('click', () => togglePanel('notes'))
  el.settingsBtn.addEventListener('click', () => togglePanel('settings'))
  el.exportBtn.addEventListener('click', () => togglePanel('export'))
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => togglePanel(null)))
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openPanel) togglePanel(null)
  })

  // ---------------- controls ----------------

  el.main.addEventListener('click', () => {
    sounds.unlock()
    const t = state.timer
    if (t.phase === 'idle') act(C.startSprint)
    else if (t.running) act(C.pause)
    else act(C.resume)
  })
  el.skip.addEventListener('click', () => act(C.skip))
  el.stop.addEventListener('click', () => act(C.stop))
  el.adopt.addEventListener('click', () => {
    if (openNote) act((s, n) => C.setCurrentNote(s, openNote, n))
  })
  el.soundBtn.addEventListener('click', () => sounds.unlock().then(() => render()))

  /*
   * Folding is not saved on its own: in current Standard Notes every save hides stack plugins
   * until another note is opened. The fold state is stored with the next real save instead.
   */
  function setFolded(folded) {
    state = { ...state, ui: { ...state.ui, collapsed: folded } }
    if (folded && openPanel) togglePanel(null)
    render()
  }
  el.fold.addEventListener('click', (e) => {
    e.stopPropagation()
    setFolded(!state.ui.collapsed)
  })
  el.bar.addEventListener('click', () => {
    if (state.ui.collapsed) setFolded(false)
  })

  // ---------------- settings ----------------

  const selectLabels = {
    workMin: (n) => `${n}min`,
    shortMin: (n) => `${n}min`,
    longMin: (n) => `${n}min`,
    longAfter: (n) => `${n} work sprints`,
    alertMin: (n) => `Every ${n} min`,
  }

  for (const key of Object.keys(selectLabels)) {
    const sel = $('s-' + key)
    C.OPTIONS[key].forEach((n) => {
      const o = document.createElement('option')
      o.value = n
      o.textContent = selectLabels[key](n)
      sel.appendChild(o)
    })
    sel.addEventListener('change', () => changeSetting({ [key]: Number(sel.value) }))
  }
  $('s-pomodoros').addEventListener('change', (e) => changeSetting({ pomodoros: e.target.checked }))
  $('s-alertsOn').addEventListener('change', (e) => changeSetting({ alertsOn: e.target.checked }))
  $('s-volume').addEventListener('input', (e) => sounds.setVolume(Number(e.target.value)))
  $('s-volume').addEventListener('change', (e) => changeSetting({ volume: Number(e.target.value) }))
  document.querySelectorAll('[data-test]').forEach((b) =>
    b.addEventListener('click', () => sounds.unlock().then(() => sounds.play(b.dataset.test))),
  )

  function changeSetting(patch) {
    state = C.updateSettings(state, patch).state
    persist()
    sounds.setVolume(state.settings.volume)
    fillSettings()
    reschedule()
    render()
  }

  function fillSettings() {
    const st = state.settings
    for (const key of Object.keys(selectLabels)) $('s-' + key).value = String(st[key])
    $('s-pomodoros').checked = st.pomodoros
    $('s-alertsOn').checked = st.alertsOn
    $('s-volume').value = String(st.volume)
    $('pomodoro-sub').classList.toggle('disabled', !st.pomodoros)
    $('alerts-sub').classList.toggle('disabled', !st.alertsOn)
  }

  // ---------------- export ----------------

  function setRange(kind) {
    const now = new Date()
    const today = C.dayKey(now.getTime())
    let from = today
    if (kind === 'week') {
      const d = new Date(now)
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7)) // Monday
      from = C.dayKey(d.getTime())
    } else if (kind === 'month') {
      from = C.dayKey(new Date(now.getFullYear(), now.getMonth(), 1).getTime())
    } else if (kind === 'all') {
      from = state.log.reduce((min, e) => (e.d < min ? e.d : min), today)
    }
    el.xFrom.value = from
    el.xTo.value = today
    refreshExport()
  }

  function refreshExport() {
    if (!el.xFrom.value || !el.xTo.value) {
      setRange('month')
      return
    }
    const rows = C.entriesInRange(state, el.xFrom.value, el.xTo.value)
    const total = rows.reduce((sum, e) => sum + e.s * 1000, 0)
    let text = `${rows.length} ${rows.length === 1 ? 'row' : 'rows'} · ${fmtShort(total)}`
    if (state.timer.phase === 'work') text += ' · the sprint in progress is added when it ends'
    el.xSummary.textContent = text
    el.xDownload.disabled = rows.length === 0
    if (!el.xText.hidden) el.xText.value = C.buildCsv(state, el.xFrom.value, el.xTo.value)
  }

  document.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => setRange(b.dataset.range)))
  el.xFrom.addEventListener('change', refreshExport)
  el.xTo.addEventListener('change', refreshExport)

  el.xDownload.addEventListener('click', () => {
    const from = el.xFrom.value
    const to = el.xTo.value
    const csv = '\ufeff' + C.buildCsv(state, from, to) // BOM so Excel reads accents correctly
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `pomodoros_${from}_${to}.csv`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 15000)
  })

  el.xShow.addEventListener('click', () => {
    el.xText.hidden = !el.xText.hidden
    if (!el.xText.hidden) {
      el.xText.value = C.buildCsv(state, el.xFrom.value, el.xTo.value)
      el.xText.select()
    }
  })

  // ---------------- preview mode (opened outside Standard Notes) ----------------

  function startDemo() {
    demo = true
    const notes = [
      { uuid: 'demo-a', title: 'Informe semanal EWM' },
      { uuid: 'demo-b', title: 'Migración S/4HANA – pruebas' },
      { uuid: 'demo-c', title: 'Curso de inglés' },
    ]
    openNote = notes[0]
    start(undefined)
    el.hint.hidden = false
    el.hint.innerHTML = '<b>Preview mode</b> (not inside Standard Notes). Simulate opening a note: '
    notes.forEach((n) => {
      const b = document.createElement('button')
      b.className = 'btn-pill'
      b.style.margin = '2px 4px'
      b.textContent = n.title
      b.addEventListener('click', () => {
        openNote = n
        render()
        if (openPanel === 'notes') renderNotes()
      })
      el.hint.appendChild(b)
    })
  }

  render()
})()
