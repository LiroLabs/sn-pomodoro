// Run with: TZ=Europe/Madrid node --test test/
const test = require('node:test')
const assert = require('node:assert/strict')
const C = require('../js/core.js')

const MIN = 60000
const T0 = new Date(2026, 11, 21, 9, 0, 0).getTime() // Mon 21/12/2026 09:00 local
const A = { uuid: 'note-a', title: 'Informe EWM' }
const B = { uuid: 'note-b', title: 'Migración S4' }

function base(settings) {
  let s = C.createState()
  if (settings) s = C.updateSettings(s, settings).state
  return C.setCurrentNote(s, A, T0 - 1000).state
}

test('cannot start a sprint without a note', () => {
  const r = C.startSprint(C.createState(), T0)
  assert.equal(r.error, 'no-note')
  assert.equal(r.state.timer.phase, 'idle')
})

test('full sprint logs one segment, plays end, auto-starts short break, break end waits', () => {
  let s = C.startSprint(base(), T0).state
  assert.equal(s.timer.phase, 'work')
  assert.equal(s.timer.session, 1)
  let r = C.tick(s, T0 + 50 * MIN + 5)
  assert.deepEqual(r.events.map((e) => e.type), ['workEnd'])
  assert.equal(r.events[0].at, T0 + 50 * MIN)
  assert.equal(r.state.timer.phase, 'short')
  assert.equal(r.state.log.length, 1)
  assert.equal(r.state.log[0].s, 50 * 60)
  r = C.tick(r.state, T0 + 60 * MIN + 1)
  assert.deepEqual(r.events.map((e) => e.type), ['breakEnd'])
  assert.equal(r.state.timer.phase, 'idle')
})

test('catch-up after a long absence advances through sprint and break', () => {
  const s = C.startSprint(base(), T0).state
  const r = C.tick(s, T0 + 3 * 60 * MIN)
  assert.deepEqual(r.events.map((e) => e.type), ['workEnd', 'breakEnd'])
  assert.equal(r.state.timer.phase, 'idle')
})

test('long break after N sprints', () => {
  let s = base({ longAfter: 2 })
  let now = T0
  s = C.startSprint(s, now).state
  s = C.tick(s, (now += 50 * MIN)).state
  assert.equal(s.timer.phase, 'short')
  s = C.tick(s, (now += 10 * MIN)).state
  s = C.startSprint(s, now).state
  assert.equal(s.timer.session, 2)
  s = C.tick(s, (now += 50 * MIN)).state
  assert.equal(s.timer.phase, 'long')
  assert.equal(s.timer.duration, 15 * MIN)
  assert.equal(s.cycle.count, 0)
})

test('switching note mid-sprint splits the time into two rows with the same session', () => {
  let s = C.startSprint(base(), T0).state
  s = C.setCurrentNote(s, B, T0 + 20 * MIN).state
  s = C.tick(s, T0 + 50 * MIN).state
  assert.equal(s.log.length, 2)
  assert.deepEqual(s.log.map((e) => [e.u, e.n, e.s]), [
    ['note-a', 1, 20 * 60],
    ['note-b', 1, 30 * 60],
  ])
})

test('pause time is not tracked and delays the end', () => {
  let s = C.startSprint(base(), T0).state
  s = C.pause(s, T0 + 10 * MIN).state
  s = C.resume(s, T0 + 15 * MIN).state
  let r = C.tick(s, T0 + 50 * MIN + 1)
  assert.equal(r.events.length, 0, 'not finished yet: 5 minutes were paused')
  r = C.tick(s, T0 + 55 * MIN)
  assert.equal(r.state.log[0].s, 50 * 60)
  assert.equal(r.state.log[0].b - r.state.log[0].a, 55 * MIN)
})

test('stop logs partial time and goes idle; skip in break starts next sprint', () => {
  let s = C.startSprint(base(), T0).state
  s = C.stop(s, T0 + 12 * MIN).state
  assert.equal(s.timer.phase, 'idle')
  assert.equal(s.log[0].s, 12 * 60)
  s = C.startSprint(s, T0 + 13 * MIN).state
  assert.equal(s.timer.session, 2)
  s = C.skip(s, T0 + 20 * MIN).state
  assert.equal(s.timer.phase, 'short')
  const r = C.skip(s, T0 + 22 * MIN)
  assert.equal(r.state.timer.phase, 'work')
  assert.equal(r.state.timer.session, 3)
  assert.ok(r.events.every((e) => !e.auto), 'manual actions are never auto')
})

test('session numbering restarts each day', () => {
  let s = C.startSprint(base(), T0).state
  s = C.stop(s, T0 + MIN).state
  const tomorrow = T0 + 24 * 60 * MIN
  s = C.startSprint(s, tomorrow).state
  assert.equal(s.timer.session, 1)
})

test('alerts every 10 min skip the one that coincides with the sprint end', () => {
  const s = C.startSprint(base(), T0).state
  const ups = C.upcomingSounds(s, T0, 5 * 60 * MIN)
  assert.deepEqual(
    ups.map((u) => [u.type, (u.at - T0) / MIN]),
    [
      ['alert', 10],
      ['alert', 20],
      ['alert', 30],
      ['alert', 40],
      ['workEnd', 50],
      ['breakEnd', 60],
    ],
  )
  const cross = C.alertCrossings(s, 9 * MIN, 50 * MIN)
  assert.deepEqual(cross.map((c) => c.activeAt / MIN), [10, 20, 30, 40])
})

test('no alerts when disabled or during breaks', () => {
  let s = C.startSprint(base({ alertsOn: false }), T0).state
  assert.equal(C.upcomingSounds(s, T0, 60 * MIN).filter((u) => u.type === 'alert').length, 0)
  s = C.tick(C.startSprint(base(), T0).state, T0 + 50 * MIN).state
  assert.equal(C.alertCrossings(s, 0, 9 * MIN).length, 0)
})

test('pomodoros off: open-ended tracking, alerts continue, no break', () => {
  let s = C.startSprint(base({ pomodoros: false }), T0).state
  assert.equal(s.timer.duration, null)
  assert.equal(C.tick(s, T0 + 5 * 60 * MIN).events.length, 0)
  assert.equal(C.upcomingSounds(s, T0, 35 * MIN).length, 3)
  s = C.skip(s, T0 + 70 * MIN).state
  assert.equal(s.timer.phase, 'idle')
  assert.equal(s.log[0].s, 70 * 60)
})

test('settings changes apply from the next phase', () => {
  let s = C.startSprint(base(), T0).state
  s = C.updateSettings(s, { workMin: 25 }).state
  assert.equal(s.timer.duration, 50 * MIN)
  assert.equal(C.updateSettings(s, { workMin: 7 }).state.settings.workMin, 25, 'invalid values rejected')
})

test('CSV: headers, formats, semicolons, quoting and date filter', () => {
  let s = C.startSprint(base(), T0).state
  s = C.setCurrentNote(s, { uuid: 'note-c', title: 'Plan; "fase 2"' }, T0 + 20 * MIN).state
  s = C.tick(s, T0 + 50 * MIN).state
  const csv = C.buildCsv(s, '2026-12-21', '2026-12-21')
  const lines = csv.trim().split('\r\n')
  assert.equal(lines[0], 'Día;Sesión;Note;Start;End;Time Tracked')
  assert.equal(lines[1], '21/12/2026;1;Informe EWM;09:00;09:20;00:20:00')
  assert.equal(lines[2], '21/12/2026;1;"Plan; ""fase 2""";09:20;09:50;00:30:00')
  assert.equal(C.buildCsv(s, '2026-12-22', '2026-12-31').trim().split('\r\n').length, 1)
})

test('CSV uses the latest known note title and guards formula injection', () => {
  let s = C.startSprint(base(), T0).state
  s = C.stop(s, T0 + 5 * MIN).state
  s = C.updateTitle(s, 'note-a', '=SUM(A1)')
  assert.ok(C.buildCsv(s).includes(";'=SUM(A1);"))
})

test('loadState repairs missing or corrupt data', () => {
  const s = C.loadState({ settings: { workMin: 'x' }, log: [null, { u: 'a', a: 1, b: 2, s: 1, d: '2026-12-21', n: 1 }], timer: 5 })
  assert.equal(s.settings.workMin, 50)
  assert.equal(s.log.length, 1)
  assert.equal(s.timer.phase, 'idle')
  assert.deepEqual(C.loadState(undefined), C.createState())
})

test('today totals include the live segment', () => {
  let s = C.startSprint(base(), T0).state
  s = C.setCurrentNote(s, B, T0 + 10 * MIN).state
  const now = T0 + 25 * MIN
  assert.equal(C.trackedOnDay(s, '2026-12-21', now), 25 * MIN)
  assert.equal(C.trackedOnDay(s, '2026-12-21', now, 'note-b'), 15 * MIN)
})
