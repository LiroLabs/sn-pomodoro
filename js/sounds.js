/*
 * Three synthesized sounds (no audio files), scheduled on the Web Audio clock
 * so they play on time even when the window is in the background.
 *   workEnd  – bright rising bell arpeggio, played twice ("sprint done")
 *   breakEnd – two-tone call repeated three times ("back to work")
 *   alert    – soft double wood-block tick (recurring reminder)
 */
;(function (root) {
  'use strict'

  function Sounds() {
    let ctx = null
    let master = null
    let volume = 0.7

    function ensure() {
      if (ctx) return ctx
      const AC = root.AudioContext || root.webkitAudioContext
      if (!AC) return null
      ctx = new AC()
      master = ctx.createGain()
      master.gain.value = volume
      master.connect(ctx.destination)
      return ctx
    }

    function tone(dest, t, freq, dur, type, peak, attack) {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.type = type
      o.frequency.setValueAtTime(freq, t)
      g.gain.setValueAtTime(0.0001, t)
      g.gain.exponentialRampToValueAtTime(peak, t + (attack || 0.006))
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
      o.connect(g)
      g.connect(dest)
      o.start(t)
      o.stop(t + dur + 0.05)
    }

    const voices = {
      workEnd(dest, t) {
        const notes = [523.25, 659.25, 783.99, 1046.5]
        for (let r = 0; r < 2; r++) {
          notes.forEach((f, i) => {
            const s = t + r * 1.15 + i * 0.14
            tone(dest, s, f, 1.1, 'sine', 0.32)
            tone(dest, s, f * 2.01, 0.45, 'sine', 0.06)
          })
        }
      },
      breakEnd(dest, t) {
        for (let r = 0; r < 3; r++) {
          const s = t + r * 0.6
          tone(dest, s, 880, 0.2, 'triangle', 0.3)
          tone(dest, s + 0.22, 587.33, 0.28, 'triangle', 0.3)
        }
      },
      alert(dest, t) {
        tone(dest, t, 1318.5, 0.12, 'sine', 0.22, 0.002)
        tone(dest, t + 0.14, 987.77, 0.16, 'sine', 0.18, 0.002)
      },
    }

    return {
      /** True when sounds can actually be heard right now. */
      isRunning() {
        return !!ctx && ctx.state === 'running'
      },
      /** Browsers may block audio until the user clicks inside the plugin. */
      unlock() {
        const c = ensure()
        if (c && c.state !== 'running') return c.resume().catch(() => {})
        return Promise.resolve()
      },
      init() {
        ensure()
        if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {})
        return ctx
      },
      onStateChange(cb) {
        const c = ensure()
        if (c) c.addEventListener('statechange', cb)
      },
      setVolume(v) {
        volume = v
        if (master) master.gain.setTargetAtTime(v, ctx.currentTime, 0.02)
      },
      /** Schedule a sound `inMs` milliseconds from now. Returns a handle for cancel(). */
      schedule(type, inMs) {
        const c = ensure()
        if (!c || !voices[type]) return null
        const bus = c.createGain()
        bus.connect(master)
        const start = c.currentTime + Math.max(0.02, inMs / 1000)
        voices[type](bus, start)
        return { bus, start }
      },
      play(type) {
        return this.schedule(type, 0)
      },
      cancel(handle) {
        if (!handle || !ctx) return
        if (handle.start > ctx.currentTime + 0.01) {
          try {
            handle.bus.disconnect()
          } catch (e) {
            /* already disconnected */
          }
        }
      },
    }
  }

  root.Sounds = Sounds
})(window)
