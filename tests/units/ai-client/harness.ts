import { createAiClient } from '../../../src/units/ai-client'
import { FakeClock } from '../../helpers/fake-clock'
import type { SseParser } from '../../../src/foundation/interfaces'
import {
  FakeAdapter,
  FakeLogger,
  FakeTransport,
  registryOf,
  SseFactory,
} from './fakes'

export interface HarnessOptions {
  clock?: FakeClock
  logger?: FakeLogger
  sseFactory?: () => SseParser
}

export interface Harness {
  adapter: FakeAdapter
  transport: FakeTransport
  sse: SseFactory
  clock: FakeClock
  logger: FakeLogger
  client: ReturnType<typeof createAiClient>
}

export function createHarness(
  adapter: FakeAdapter = new FakeAdapter(),
  options: HarnessOptions = {},
): Harness {
  const transport = new FakeTransport()
  const sse = new SseFactory()
  const clock = options.clock ?? new FakeClock()
  const logger = options.logger ?? new FakeLogger()
  const client = createAiClient({
    registry: registryOf(adapter),
    transport,
    sse: options.sseFactory ?? sse.make,
    clock,
    logger,
  })
  return { adapter, transport, sse, clock, logger, client }
}
