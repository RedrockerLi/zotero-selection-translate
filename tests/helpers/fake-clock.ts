import type { Clock } from '../../src/foundation/ports'

export class FakeClock implements Clock {
  private current = 0
  private nextId = 1
  private readonly timers = new Map<number, { at: number; callback: () => void }>()

  now(): number {
    return this.current
  }

  setTimeout(callback: () => void, ms: number): number {
    const id = this.nextId++
    this.timers.set(id, { at: this.current + Math.max(0, ms), callback })
    return id
  }

  clearTimeout(id: number): void {
    this.timers.delete(id)
  }

  pending(): number {
    return this.timers.size
  }

  advance(ms: number): void {
    const target = this.current + Math.max(0, ms)
    for (;;) {
      let nextId: number | undefined
      let nextAt = Number.POSITIVE_INFINITY
      for (const [id, timer] of this.timers) {
        if (timer.at <= target && timer.at < nextAt) {
          nextId = id
          nextAt = timer.at
        }
      }
      if (nextId === undefined) break
      const timer = this.timers.get(nextId)
      this.timers.delete(nextId)
      this.current = nextAt
      timer?.callback()
    }
    this.current = target
  }

  async advanceAsync(ms: number): Promise<void> {
    const target = this.current + Math.max(0, ms)
    for (;;) {
      let nextId: number | undefined
      let nextAt = Number.POSITIVE_INFINITY
      for (const [id, timer] of this.timers) {
        if (timer.at <= target && timer.at < nextAt) {
          nextId = id
          nextAt = timer.at
        }
      }
      if (nextId === undefined) break
      const timer = this.timers.get(nextId)
      this.timers.delete(nextId)
      this.current = nextAt
      timer?.callback()
      await Promise.resolve()
    }
    this.current = target
  }

  reset(): void {
    this.timers.clear()
    this.current = 0
  }
}
