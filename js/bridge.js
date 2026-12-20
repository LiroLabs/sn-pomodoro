/*
 * Minimal bridge to the Standard Notes component API (postMessage protocol).
 * Implements only what this plugin uses: registration, themes, the open note
 * (stream-context-item), plugin data (set-component-data) and set-size.
 */
;(function (root) {
  'use strict'

  function uuid() {
    if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID()
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
    })
  }

  class SNBridge {
    constructor({ onReady, onThemesChange } = {}) {
      this.onReady = onReady
      this.onThemesChange = onThemesChange
      this.origin = undefined
      this.sessionKey = undefined
      this.data = {}
      this.info = {}
      this.queue = []
      this.callbacks = new Map()
      this.themeUrls = []
      this.registered = false
      this._onMessage = this._onMessage.bind(this)
      root.addEventListener('message', this._onMessage, false)
      // Older Android webviews deliver messages on document
      root.document.addEventListener('message', this._onMessage, false)
      root.addEventListener('click', () => this._post('click', {}), false)
    }

    get isEmbedded() {
      return root.parent && root.parent !== root
    }

    _onMessage(event) {
      if (root.document.referrer) {
        try {
          if (new URL(root.document.referrer).origin !== new URL(event.origin).origin) return
        } catch (e) {
          /* ignore malformed referrer */
        }
      }
      let msg = event.data
      if (typeof msg === 'string') {
        try {
          msg = JSON.parse(msg)
        } catch (e) {
          return
        }
      }
      if (!msg || typeof msg !== 'object' || !msg.action) return

      if (this.origin === undefined && msg.action === 'component-registered') {
        this.origin = event.origin
      } else if (event.origin !== this.origin) {
        return
      }

      switch (msg.action) {
        case 'component-registered': {
          this.sessionKey = msg.sessionKey
          this.data = msg.componentData || {}
          this.info = msg.data || {}
          this.registered = true
          this._applyThemes(this.info.activeThemeUrls || [])
          const queued = this.queue
          this.queue = []
          queued.forEach((q) => this._post(q.action, q.data, q.callback))
          this._post('themes-activated', {})
          if (this.onReady) this.onReady(this.data, this.info)
          break
        }
        case 'themes':
          this._applyThemes((msg.data && msg.data.themes) || [])
          break
        default: {
          const id = msg.original && msg.original.messageId
          const cb = id && this.callbacks.get(id)
          if (cb) cb(msg.data || {})
        }
      }
    }

    _post(action, data, callback) {
      if (!this.sessionKey) {
        this.queue.push({ action, data, callback })
        return
      }
      const message = { action, data, messageId: uuid(), sessionKey: this.sessionKey, api: 'component' }
      if (callback) this.callbacks.set(message.messageId, callback) // kept: streams reply many times
      root.parent.postMessage(message, this.origin)
    }

    _applyThemes(urls) {
      const head = root.document.head
      const wanted = urls.filter(Boolean)
      Array.from(head.querySelectorAll('link.custom-theme')).forEach((el) => {
        if (!wanted.includes(el.getAttribute('href'))) el.remove()
      })
      wanted.forEach((url) => {
        if (head.querySelector(`link.custom-theme[href="${CSS.escape(url)}"]`)) return
        const link = root.document.createElement('link')
        link.rel = 'stylesheet'
        link.href = url
        link.className = 'custom-theme'
        link.media = 'screen,print'
        head.appendChild(link)
      })
      this.themeUrls = wanted
      if (this.onThemesChange) this.onThemesChange(wanted)
    }

    /** Calls back with the note currently open in Standard Notes, now and whenever it changes. */
    streamContextItem(callback) {
      this._post('stream-context-item', {}, (data) => {
        if (data && data.item) callback(data.item)
      })
    }

    getData(key) {
      return this.data ? this.data[key] : undefined
    }

    /** Stored encrypted inside the user's Standard Notes preferences and synced. */
    setData(key, value) {
      this.data = { ...this.data, [key]: value }
      this._post('set-component-data', { componentData: this.data })
    }

    setHeight(px) {
      this._post('set-size', { type: 'container', width: '100%', height: Math.ceil(px) })
    }
  }

  root.SNBridge = SNBridge
})(window)
