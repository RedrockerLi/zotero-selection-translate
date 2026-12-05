import type { PrefsPort } from '../../src/foundation/ports'

export class FakePrefs implements PrefsPort {
  private readonly values: Map<string, unknown>

  constructor(initial: Record<string, unknown> = {}) {
    this.values = new Map(Object.entries(initial))
  }

  get(key: string): unknown {
    return this.values.has(key) ? this.values.get(key) : undefined
  }

  set(key: string, value: unknown): void {
    this.values.set(key, value)
  }

  clear(key: string): void {
    this.values.delete(key)
  }

  has(key: string): boolean {
    return this.values.has(key)
  }

  snapshot(): Record<string, unknown> {
    return Object.fromEntries(this.values)
  }

  setAll(values: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(values)) this.set(key, value)
  }
}
