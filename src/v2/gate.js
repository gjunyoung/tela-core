// Readers (official HTTP requests) may run concurrently. A CLI task takes the
// gate exclusively so no new HTTP request reaches Tela while the CLI owns the
// GPU. Waiters are FIFO so a pending CLI task cannot be starved by new HTTP
// requests.
export class RequestGate {
  constructor() {
    this.activeRequests = 0
    this.exclusive = false
    this.waiters = []
  }

  async enterRequest() {
    if (!this.exclusive && this.waiters.length === 0) {
      this.activeRequests += 1
      return
    }
    await new Promise((resolve) => {
      this.waiters.push({ type: 'request', resolve })
      this._drain()
    })
  }

  leaveRequest() {
    this.activeRequests = Math.max(0, this.activeRequests - 1)
    this._drain()
  }

  async enterExclusive() {
    if (!this.exclusive && this.activeRequests === 0) {
      this.exclusive = true
      return
    }
    await new Promise((resolve) => {
      this.waiters.push({ type: 'exclusive', resolve })
      this._drain()
    })
  }

  leaveExclusive() {
    this.exclusive = false
    this._drain()
  }

  _drain() {
    while (this.waiters.length) {
      const next = this.waiters[0]
      if (next.type === 'exclusive') {
        if (this.exclusive || this.activeRequests > 0) return
        this.waiters.shift()
        this.exclusive = true
        next.resolve()
        return
      }
      if (this.exclusive) return
      this.waiters.shift()
      this.activeRequests += 1
      next.resolve()
    }
  }
}
