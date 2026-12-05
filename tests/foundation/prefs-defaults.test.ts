import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SENTENCE_PROMPT,
  DEFAULT_WORD_PROMPT,
} from '../../src/foundation/defaults'
import { DEFAULT_AI_PROTOCOL, DEFAULT_TARGET_LANGUAGE } from '../../src/foundation/constants'

const root = path.resolve(__dirname, '../..')

describe('prefs.js defaults', () => {
  it('declares the six spec prefs with defaults matching the runtime constants', async () => {
    const source = await readFile(path.join(root, 'src/static/prefs.js'), 'utf8')
    const values: Record<string, unknown> = {}
    const run = new Function('pref', `${source}\n`)
    run((name: string, value: unknown) => {
      values[name] = value
    })

    expect(Object.keys(values)).toEqual([
      'extensions.zotero.zoteroSelectionTranslate.targetLanguage',
      'extensions.zotero.zoteroSelectionTranslate.ai.protocol',
      'extensions.zotero.zoteroSelectionTranslate.ai.baseUrl',
      'extensions.zotero.zoteroSelectionTranslate.ai.model',
      'extensions.zotero.zoteroSelectionTranslate.ai.prompt.word',
      'extensions.zotero.zoteroSelectionTranslate.ai.prompt.sentence',
    ])
    expect(values['extensions.zotero.zoteroSelectionTranslate.targetLanguage'])
      .toBe(DEFAULT_TARGET_LANGUAGE)
    expect(values['extensions.zotero.zoteroSelectionTranslate.ai.protocol'])
      .toBe(DEFAULT_AI_PROTOCOL)
    expect(values['extensions.zotero.zoteroSelectionTranslate.ai.baseUrl']).toBe('')
    expect(values['extensions.zotero.zoteroSelectionTranslate.ai.model']).toBe('')
    expect(values['extensions.zotero.zoteroSelectionTranslate.ai.prompt.word'])
      .toBe(DEFAULT_WORD_PROMPT)
    expect(values['extensions.zotero.zoteroSelectionTranslate.ai.prompt.sentence'])
      .toBe(DEFAULT_SENTENCE_PROMPT)
  })

  it('never stores credentials in prefs', async () => {
    const source = await readFile(path.join(root, 'src/static/prefs.js'), 'utf8')
    expect(source.toLowerCase()).not.toContain('apikey')
    expect(source).not.toMatch(/\.key"/)
    expect(source).not.toContain('mw.key')
  })
})
