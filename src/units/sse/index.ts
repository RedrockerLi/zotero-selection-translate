import { ERROR_CODES, LIMITS } from '../../foundation/constants'
import { createError } from '../../foundation/errors'
import type { SseParser } from '../../foundation/interfaces'
import type { SseEvent } from '../../foundation/types'
import { utf8Bytes } from '../../foundation/util'

const BOM_CHAR = String.fromCharCode(0xfeff)

/**
 * 创建 SSE 帧解析器。feed 接收文本增量并返回本次可派发的事件；
 * end 在流结束时派发剩余尾帧。
 *
 * 解析按 chunk 增量推进，只保留当前未结束的行，避免小 chunk 反复扫描
 * 完整缓冲导致 O(n^2)。行尾兼容 CRLF、LF 与裸 CR；末尾孤立的 CR 会等到
 * 下一块确认是否为 CRLF。
 */
export function createSseParser(): SseParser {
  let partialLine = ''
  let pendingCR = false
  let receivedBytes = 0
  let pendingHighSurrogate = ''
  let dataLines: string[] = []
  let eventName: string | undefined
  let started = false
  let ended = false
  let failed = false

  function dispatch(events: SseEvent[]): void {
    if (dataLines.length > 0) {
      const event: SseEvent = { data: dataLines.join('\n') }
      if (eventName !== undefined) event.event = eventName
      events.push(event)
    }
    dataLines = []
    eventName = undefined
  }

  function handleLine(line: string, events: SseEvent[]): void {
    if (line === '') {
      // 空行结束当前帧；没有 data 行时不派发事件。
      dispatch(events)
      return
    }
    if (line.startsWith(':')) return

    const colon = line.indexOf(':')
    let field = line
    let value = ''
    if (colon >= 0) {
      field = line.slice(0, colon)
      value = line.slice(colon + 1)
      // SSE 规范：字段值仅去掉冒号后的一个前导空格。
      if (value.startsWith(' ')) value = value.slice(1)
    }

    if (field === 'data') {
      dataLines.push(value)
    } else if (field === 'event') {
      // 空 event 名等价于默认 message 事件，不写入可选字段。
      eventName = value === '' ? undefined : value
    }
    // id、retry 及其他未知字段按要求忽略。
  }

  function endLine(events: SseEvent[]): void {
    const line = partialLine
    partialLine = ''
    handleLine(line, events)
  }

  function processChunk(chunk: string, events: SseEvent[]): void {
    let index = 0

    if (pendingCR) {
      pendingCR = false
      endLine(events)
      // 上一块末尾的 CR 与当前块开头的 LF 组成一个 CRLF。
      if (chunk[0] === '\n') index = 1
    }

    while (index < chunk.length) {
      const lf = chunk.indexOf('\n', index)
      const cr = chunk.indexOf('\r', index)
      if (lf === -1 && cr === -1) {
        partialLine += chunk.slice(index)
        return
      }

      // 一次追加整段普通文本，避免逐字符拼接。
      const stop = lf === -1 ? cr : cr === -1 ? lf : Math.min(lf, cr)
      partialLine += chunk.slice(index, stop)

      if (chunk[stop] === '\n') {
        index = stop + 1
        endLine(events)
        continue
      }
      if (stop + 1 >= chunk.length) {
        // 可能是跨 chunk 的 CRLF，留到下一块判断。
        pendingCR = true
        return
      }
      index = chunk[stop + 1] === '\n' ? stop + 2 : stop + 1
      endLine(events)
    }
  }

  /** 按 UTF-8 统计增量字节数；跨 chunk 的代理对只在配对后按 4 字节计。 */
  function addByteLength(chunk: string): void {
    const text = pendingHighSurrogate + chunk
    const last = text.charCodeAt(text.length - 1)
    if (last >= 0xd800 && last <= 0xdbff) {
      pendingHighSurrogate = text.slice(-1)
      receivedBytes += utf8Bytes(text.slice(0, -1))
      return
    }
    pendingHighSurrogate = ''
    receivedBytes += utf8Bytes(text)
  }

  function ensureWithinLimit(): void {
    if (receivedBytes <= LIMITS.maxStreamBytes) return
    failed = true
    throw createError({
      stage: 'stream',
      code: ERROR_CODES.aiResponseTooLarge,
      messageKey: 'error-ai-response-too-large',
      detail: `SSE response exceeded ${LIMITS.maxStreamBytes} bytes`,
    })
  }

  return {
    feed(chunk: string): SseEvent[] {
      if (ended || failed || chunk === '') return []

      if (!started) {
        started = true
        // SSE 规范：忽略流开头的一个 U+FEFF BOM。
        if (chunk.startsWith(BOM_CHAR)) chunk = chunk.slice(1)
        if (chunk === '') return []
      }

      addByteLength(chunk)
      // 累计响应上限同时约束单帧大小，超限立即中止。
      ensureWithinLimit()

      const events: SseEvent[] = []
      processChunk(chunk, events)
      return events
    },

    end(): SseEvent[] {
      if (ended || failed) return []
      ended = true

      const events: SseEvent[] = []
      if (pendingCR) {
        pendingCR = false
        endLine(events)
      }
      if (partialLine !== '') {
        const line = partialLine
        partialLine = ''
        handleLine(line, events)
      }
      // 流结束时未收到空行：按已收集的 data 派发尾帧。
      dispatch(events)
      return events
    },
  }
}
