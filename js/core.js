/*
 * Pomodoro Tracker for Standard Notes — core logic.
 * Pure functions only: no DOM, no timers, no Standard Notes calls.
 * Every action takes (state, now) and returns { state, events }.
 * Timing is stored as wall-clock timestamps, so the timer survives
 * the plugin reloading (Standard Notes reloads it on every note switch).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.PomoCore = factory()
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const MIN = 60000
  const MAX_RECENTS = 15
  const MIN_SEGMENT_MS = 1000

  const DEFAULT_SETTINGS = Object.freeze({
    pomodoros: true,
    workMin: 50,
    shortMin: 10,
    longMin: 15,
    longAfter: 4,
    alertsOn: true,
    alertMin: 10,
    volume: 0.7,
  })

  const OPTIONS = Object.freeze({
    workMin: [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90],
    shortMin: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30],
    longMin: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30],
    longAfter: [2, 3, 4, 5, 6, 7, 8],
    alertMin: [5, 10, 15, 20, 30],
  })

  // ---------- helpers ----------

  const clone = (o) => JSON.parse(JSON.stringify(o))
  const pad = (n) => String(n).padStart(2, '0')

  function dayKey(ms) {
    const d = new Date(ms)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }

  function idleTimer() {
    return {
      phase: 'idle', // idle | work | short | long
      running: false,
      accumulated: 0, // active ms before the current running stretch
      runStart: null, // wall ms when the current running stretch began
      duration: null, // phase length in ms; null = open-ended (pomodoros off)
      sprintId: null,
      session: null,
      day: null,
      segStart: null, // wall ms when the current note segment began
      segBase: 0, // active ms of the phase when the segment began
      segNote: null, // note uuid of the current segment
    }
  }

  function createState() {
    return {
      version: 1,
      settings: { ...DEFAULT_SETTINGS },
      current: null, // { uuid, title } note being worked on
      recents: [], // [{ u, l }] uuid + last used
      titles: {}, // uuid -> last known title
      cycle: { day: null, count: 0 }, // completed sprints toward the long break
      lastSession: null, // { d, n }
      timer: idleTimer(),
      log: [], // [{ d, n, u, a, b, s }] day, session, uuid, start, end, tracked seconds
      ui: { collapsed: false },
    }
  }

  function pickNumber(value, allowed, fallback) {
    const n = Number(value)
    return allowed.includes(n) ? n : fallback
  }

  /** Invalid values fall back to `fallback` (the defaults, or the previous settings). */
  function normalizeSettings(raw, fallback) {
    const f = fallback || DEFAULT_SETTINGS
    const s = { ...f, ...(raw || {}) }
    const vol = Number(s.volume)
    return {
      pomodoros: s.pomodoros !== false,
      workMin: pickNumber(s.workMin, OPTIONS.workMin, f.workMin),
      shortMin: pickNumber(s.shortMin, OPTIONS.shortMin, f.shortMin),
      longMin: pickNumber(s.longMin, OPTIONS.longMin, f.longMin),
      longAfter: pickNumber(s.longAfter, OPTIONS.longAfter, f.longAfter),
      alertsOn: s.alertsOn !== false,
      alertMin: pickNumber(s.alertMin, OPTIONS.alertMin, f.alertMin),
      volume: Number.isFinite(vol) ? Math.min(1, Math.max(0, vol)) : f.volume,
    }
  }

  /** Accepts whatever was stored (or nothing) and returns a valid state. */
  function loadState(raw) {
    const base = createState()
    if (!raw || typeof raw !== 'object') return base
    const s = clone(raw)
    return {
      version: 1,
      settings: normalizeSettings(s.settings),
      current: s.current && s.current.uuid ? { uuid: s.current.uuid, title: s.current.title || 'Untitled' } : null,
      recents: Array.isArray(s.recents) ? s.recents.filter((r) => r && r.u).slice(0, MAX_RECENTS) : [],
      titles: s.titles && typeof s.titles === 'object' ? s.titles : {},
      cycle: s.cycle && typeof s.cycle === 'object' ? { day: s.cycle.day || null, count: Number(s.cycle.count) || 0 } : base.cycle,
      lastSession: s.lastSession && s.lastSession.d ? s.lastSession : null,
      timer: s.timer && typeof s.timer === 'object' ? { ...idleTimer(), ...s.timer } : idleTimer(),
      log: Array.isArray(s.log) ? s.log.filter((e) => e && e.u && Number.isFinite(e.a) && Number.isFinite(e.b)) : [],
      ui: { collapsed: !!(s.ui && s.ui.collapsed) },
    }
  }

  // ---------- timer maths ----------

  function activeElapsed(timer, now) {
    return timer.accumulated + (timer.running && timer.runStart != null ? Math.max(0, now - timer.runStart) : 0)
  }

  function phaseEndAt(timer) {
    if (!timer.running || timer.duration == null || timer.phase === 'idle') return null
    return timer.runStart + (timer.duration - timer.accumulated)
  }

  function remaining(timer, now) {
    if (timer.duration == null) return null
    return Math.max(0, timer.duration - activeElapsed(timer, now))
  }

  function isBreak(phase) {
    return phase === 'short' || phase === 'long'
  }

  function titleOf(state, uuid) {
    return state.titles[uuid] || (state.current && state.current.uuid === uuid ? state.current.title : '') || 'Untitled'
  }

  // ---------- internal mutations (operate on a cloned state) ----------

  function touchRecent(s, uuid, now) {
    s.recents = [{ u: uuid, l: now }, ...s.recents.filter((r) => r.u !== uuid)].slice(0, MAX_RECENTS)
  }

  function closeSegment(s, at) {
    const t = s.timer
    if (t.phase !== 'work' || !t.segNote || t.segStart == null) return
    const tracked = activeElapsed(t, at) - t.segBase
    if (tracked >= MIN_SEGMENT_MS) {
      const entry = { d: t.day, n: t.session, u: t.segNote, a: t.segStart, b: at, s: Math.round(tracked / 1000) }
      // de-duplicate (two devices may close the same segment)
      s.log = s.log.filter((e) => !(e.u === entry.u && e.a === entry.a))
      s.log.push(entry)
    }
  }

  function openSegment(s, uuid, at) {
    const t = s.timer
    t.segStart = at
    t.segBase = activeElapsed(t, at)
    t.segNote = uuid
  }

  function doFinishWork(s, at, auto, events) {
    const t = s.timer
    closeSegment(s, at)
    events.push({ type: 'workEnd', at, key: 'we:' + t.sprintId, auto })
    if (!s.settings.pomodoros) {
      s.timer = idleTimer()
      return
    }
    s.cycle.count += 1
    const long = s.cycle.count >= s.settings.longAfter
    if (long) s.cycle.count = 0
    s.timer = {
      ...idleTimer(),
      phase: long ? 'long' : 'short',
      running: true,
      runStart: at,
      duration: (long ? s.settings.longMin : s.settings.shortMin) * MIN,
      sprintId: t.sprintId,
      session: t.session,
      day: t.day,
    }
  }

  function doFinishBreak(s, at, auto, events) {
    events.push({ type: 'breakEnd', at, key: 'be:' + s.timer.sprintId, auto })
    s.timer = idleTimer()
  }

  function doStartSprint(s, now, events) {
    const day = dayKey(now)
    const session = (s.lastSession && s.lastSession.d === day ? s.lastSession.n : 0) + 1
    s.lastSession = { d: day, n: session }
    if (s.cycle.day !== day) s.cycle = { day, count: 0 }
    s.timer = {
      ...idleTimer(),
      phase: 'work',
      running: true,
      runStart: now,
      duration: s.settings.pomodoros ? s.settings.workMin * MIN : null,
      sprintId: 's' + now,
      session,
      day,
    }
    openSegment(s, s.current.uuid, now)
    touchRecent(s, s.current.uuid, now)
    events.push({ type: 'workStart', at: now, key: 'ws:' + s.timer.sprintId, auto: false })
  }

  // ---------- public actions ----------

  /** Advance automatically through any phase that has ended. */
  function tick(state, now) {
    const s = clone(state)
    const events = []
    for (let guard = 0; guard < 4; guard++) {
      const end = phaseEndAt(s.timer)
      if (end == null || now < end) break
      if (s.timer.phase === 'work') doFinishWork(s, end, true, events)
      else doFinishBreak(s, end, true, events)
    }
    return { state: events.length ? s : state, events }
  }

  /** Assign (or switch) the note being worked on. Splits the running sprint. */
  function setCurrentNote(state, note, now) {
    if (!note || !note.uuid) return { state, events: [] }
    const ticked = tick(state, now)
    const s = clone(ticked.state)
    const title = note.title || s.titles[note.uuid] || 'Untitled'
    s.titles[note.uuid] = title
    const same = s.current && s.current.uuid === note.uuid
    if (!same && s.timer.phase === 'work') {
      closeSegment(s, now)
      openSegment(s, note.uuid, now)
    }
    s.current = { uuid: note.uuid, title }
    touchRecent(s, note.uuid, now)
    return { state: s, events: ticked.events.concat(same ? [] : [{ type: 'noteSwitch', at: now, auto: false }]) }
  }

  function startSprint(state, now) {
    const ticked = tick(state, now)
    if (!ticked.state.current) return { state: ticked.state, events: ticked.events, error: 'no-note' }
    if (ticked.state.timer.phase === 'work') return ticked
    const s = clone(ticked.state)
    const events = ticked.events.slice()
    doStartSprint(s, now, events)
    return { state: s, events }
  }

  function pause(state, now) {
    const ticked = tick(state, now)
    const t = ticked.state.timer
    if (t.phase === 'idle' || !t.running) return ticked
    const s = clone(ticked.state)
    s.timer.accumulated = activeElapsed(s.timer, now)
    s.timer.running = false
    s.timer.runStart = null
    return { state: s, events: ticked.events }
  }

  function resume(state, now) {
    const t = state.timer
    if (t.phase === 'idle' || t.running) return { state, events: [] }
    const s = clone(state)
    s.timer.running = true
    s.timer.runStart = now
    return { state: s, events: [] }
  }

  /** Skip: end the sprint now and go to the break / end the break and start the next sprint. */
  function skip(state, now) {
    const ticked = tick(state, now)
    const s = clone(ticked.state)
    const events = ticked.events.slice()
    if (s.timer.phase === 'work') {
      doFinishWork(s, now, false, events)
    } else if (isBreak(s.timer.phase)) {
      doFinishBreak(s, now, false, events)
      if (s.current) doStartSprint(s, now, events)
    } else {
      return ticked
    }
    return { state: s, events }
  }

  /** Stop everything and go back to idle (the sprint so far is still logged). */
  function stop(state, now) {
    const ticked = tick(state, now)
    if (ticked.state.timer.phase === 'idle') return ticked
    const s = clone(ticked.state)
    if (s.timer.phase === 'work') closeSegment(s, now)
    s.timer = idleTimer()
    return { state: s, events: ticked.events.concat([{ type: 'stopped', at: now, auto: false }]) }
  }

  function updateSettings(state, patch) {
    const s = clone(state)
    s.settings = normalizeSettings({ ...s.settings, ...patch }, s.settings)
    return { state: s, events: [] }
  }

  /** Keep stored titles in sync when a note is opened. Returns the same object if nothing changed. */
  function updateTitle(state, uuid, title) {
    if (!uuid) return state
    const known = state.titles[uuid] !== undefined || (state.current && state.current.uuid === uuid)
    const clean = title || 'Untitled'
    if (!known || state.titles[uuid] === clean) return state
    const s = clone(state)
    s.titles[uuid] = clean
    if (s.current && s.current.uuid === uuid) s.current.title = clean
    return s
  }

  function forgetRecent(state, uuid) {
    if (state.current && state.current.uuid === uuid) return state
    const s = clone(state)
    s.recents = s.recents.filter((r) => r.u !== uuid)
    return s
  }

  // ---------- sounds ----------

  /** Alert thresholds (in active ms) crossed between two active-time readings of a work phase. */
  function alertCrossings(state, prevActive, active) {
    const t = state.timer
    const st = state.settings
    if (t.phase !== 'work' || !st.alertsOn) return []
    const step = st.alertMin * MIN
    const out = []
    for (let k = Math.floor(prevActive / step) + 1; k * step <= active; k++) {
      if (t.duration != null && k * step >= t.duration) break // coincides with sprint end: end sound only
      out.push({ type: 'alert', key: `al:${t.sprintId}:${k}`, activeAt: k * step })
    }
    return out
  }

  /** Future sounds if the timer keeps running: [{ type, key, at }] within the horizon. */
  function upcomingSounds(state, now, horizonMs) {
    const t = state.timer
    const st = state.settings
    const until = now + horizonMs
    const out = []
    if (!t.running || t.phase === 'idle') return out
    const active = activeElapsed(t, now)
    if (t.phase === 'work') {
      if (st.alertsOn) {
        const step = st.alertMin * MIN
        for (let k = Math.floor(active / step) + 1; ; k++) {
          if (t.duration != null && k * step >= t.duration) break
          const at = t.runStart + (k * step - t.accumulated)
          if (at > until) break
          out.push({ type: 'alert', key: `al:${t.sprintId}:${k}`, at })
        }
      }
      const end = phaseEndAt(t)
      if (end != null && end <= until) {
        out.push({ type: 'workEnd', key: 'we:' + t.sprintId, at: end })
        if (st.pomodoros) {
          const long = state.cycle.count + 1 >= st.longAfter
          const breakEnd = end + (long ? st.longMin : st.shortMin) * MIN
          if (breakEnd <= until) out.push({ type: 'breakEnd', key: 'be:' + t.sprintId, at: breakEnd })
        }
      }
    } else {
      const end = phaseEndAt(t)
      if (end != null && end <= until) out.push({ type: 'breakEnd', key: 'be:' + t.sprintId, at: end })
    }
    return out.filter((u) => u.at > now)
  }

  // ---------- totals ----------

  /** Tracked ms for a day, optionally for one note, including the live segment. */
  function trackedOnDay(state, day, now, uuid) {
    let ms = 0
    for (const e of state.log) if (e.d === day && (!uuid || e.u === uuid)) ms += e.s * 1000
    const t = state.timer
    if (t.phase === 'work' && t.day === day && (!uuid || t.segNote === uuid)) {
      ms += Math.max(0, activeElapsed(t, now) - t.segBase)
    }
    return ms
  }

  // ---------- CSV ----------

  const CSV_HEADERS = ['Día', 'Sesión', 'Note', 'Start', 'End', 'Time Tracked']

  function formatDay(d) {
    const [y, m, dd] = d.split('-')
    return `${dd}/${m}/${y}`
  }

  function formatClock(ms) {
    const d = new Date(ms)
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  function formatDuration(totalSeconds) {
    const s = Math.max(0, Math.round(totalSeconds))
    return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
  }

  function csvCell(value) {
    let v = String(value == null ? '' : value)
    if (/^[=+\-@\t\r]/.test(v)) v = "'" + v // avoid formula injection in Excel
    if (/[";\r\n]/.test(v)) v = '"' + v.replace(/"/g, '""') + '"'
    return v
  }

  function entriesInRange(state, fromDay, toDay) {
    return state.log
      .filter((e) => (!fromDay || e.d >= fromDay) && (!toDay || e.d <= toDay))
      .sort((x, y) => x.a - y.a)
  }

  function buildCsv(state, fromDay, toDay) {
    const lines = [CSV_HEADERS.map(csvCell).join(';')]
    for (const e of entriesInRange(state, fromDay, toDay)) {
      lines.push(
        [formatDay(e.d), e.n, titleOf(state, e.u), formatClock(e.a), formatClock(e.b), formatDuration(e.s)]
          .map(csvCell)
          .join(';'),
      )
    }
    return lines.join('\r\n') + '\r\n'
  }

  return {
    MIN,
    DEFAULT_SETTINGS,
    OPTIONS,
    CSV_HEADERS,
    dayKey,
    createState,
    loadState,
    normalizeSettings,
    activeElapsed,
    phaseEndAt,
    remaining,
    isBreak,
    titleOf,
    tick,
    setCurrentNote,
    startSprint,
    pause,
    resume,
    skip,
    stop,
    updateSettings,
    updateTitle,
    forgetRecent,
    alertCrossings,
    upcomingSounds,
    trackedOnDay,
    entriesInRange,
    buildCsv,
    formatDuration,
    formatClock,
    formatDay,
  }
})
