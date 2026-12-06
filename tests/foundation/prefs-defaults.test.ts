import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PLAIN_PROMPT,
  DEFAULT_DICTIONARY_PROMPT,
} from '../../src/foundation/defaults'
import {
  DEFAULT_AI_PROTOCOL,
  DEFAULT_TARGET_LANGUAGE,
  PREF_KEYS,
  PREF_PREFIX,
} from '../../src/foundation/constants'

const prefName = (shortKey: string): string => `${PREF_PREFIX}${shortKey}`

const root = path.resolve(__dirname, '../..')

describe('prefs.js defaults', () => {
  it('declares the six spec prefs with defaults matching the runtime constants', async () => {
    const source = await readFile(path.join(root, 'src/static/prefs.js'), 'utf8')
    const values: Record<string, unknown> = {}
    const run = new Function('pref', `${source}\n`)
    run((name: string, value: unknown) => {
      values[name] = value
    })

    expect(Object.keys(values)).toEqual(Object.values(PREF_KEYS).map(prefName))
    expect(values[prefName(PREF_KEYS.targetLanguage)]).toBe(DEFAULT_TARGET_LANGUAGE)
    expect(values[prefName(PREF_KEYS.protocol)]).toBe(DEFAULT_AI_PROTOCOL)
    expect(values[prefName(PREF_KEYS.baseUrl)]).toBe('')
    expect(values[prefName(PREF_KEYS.model)]).toBe('')
    expect(values[prefName(PREF_KEYS.dictionaryPrompt)]).toBe(DEFAULT_DICTIONARY_PROMPT)
    expect(values[prefName(PREF_KEYS.plainPrompt)]).toBe(DEFAULT_PLAIN_PROMPT)
  })

  it('never stores credentials in prefs', async () => {
    const source = await readFile(path.join(root, 'src/static/prefs.js'), 'utf8')
    expect(source.toLowerCase()).not.toContain('apikey')
    expect(source).not.toMatch(/\.key"/)
    expect(source).not.toContain('mw.key')
  })
})
