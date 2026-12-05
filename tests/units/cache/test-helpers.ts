import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { FilePort, Logger } from '../../../src/foundation/ports'

export class NodeFilePort implements FilePort {
  join(...parts: string[]): string {
    return path.join(...parts)
  }

  dirname(filePath: string): string {
    return path.dirname(filePath)
  }

  async exists(filePath: string): Promise<boolean> {
    try {
      await stat(filePath)
      return true
    }
    catch {
      return false
    }
  }

  async makeDir(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true })
  }

  async readText(filePath: string): Promise<string> {
    return readFile(filePath, 'utf8')
  }

  async writeAtomic(
    filePath: string,
    data: string | Uint8Array,
    options?: { mode?: number },
  ): Promise<void> {
    await writeFile(filePath, data)
    if (options?.mode !== undefined) await chmod(filePath, options.mode)
  }

  async move(from: string, to: string): Promise<void> {
    await rename(from, to)
  }

  async removeTree(target: string): Promise<void> {
    await rm(target, { recursive: true, force: true })
  }

  async setPermissions(target: string, mode: number): Promise<void> {
    await chmod(target, mode)
  }
}

export class RecordingLogger implements Logger {
  readonly records: Array<{
    level: 'debug' | 'info' | 'warn' | 'error'
    event: string
    fields?: Record<string, unknown>
  }> = []

  debug(event: string, fields?: Record<string, unknown>): void {
    this.records.push({ level: 'debug', event, fields })
  }

  info(event: string, fields?: Record<string, unknown>): void {
    this.records.push({ level: 'info', event, fields })
  }

  warn(event: string, fields?: Record<string, unknown>): void {
    this.records.push({ level: 'warn', event, fields })
  }

  error(event: string, fields?: Record<string, unknown>): void {
    this.records.push({ level: 'error', event, fields })
  }

  warnings(): string[] {
    return this.records.filter(record => record.level === 'warn').map(record => record.event)
  }
}

export async function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix))
}

export async function removeTempDir(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true })
}
