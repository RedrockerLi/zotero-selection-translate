import { describe, expect, it } from 'vitest'
import { DICTIONARY } from '../../../src/foundation/constants'
import { isPronunciationUrl, pronunciationUrl } from '../../../src/units/mw-tools/pronunciation'

const base = DICTIONARY.audioBase

describe('pronunciationUrl', () => {
  it('applies the Merriam-Webster subdirectory rules', () => {
    expect(pronunciationUrl('apple001')).toBe(`${base}/a/apple001.mp3`)
    expect(pronunciationUrl('bix001')).toBe(`${base}/bix/bix001.mp3`)
    expect(pronunciationUrl('gg001')).toBe(`${base}/gg/gg001.mp3`)
    expect(pronunciationUrl('3d000001')).toBe(`${base}/number/3d000001.mp3`)
    expect(pronunciationUrl('_x1')).toBe(`${base}/number/_x1.mp3`)
    expect(pronunciationUrl('Apple001')).toBe(`${base}/a/Apple001.mp3`)
  })

  it('rejects ids outside the audio whitelist', () => {
    expect(pronunciationUrl('')).toBeUndefined()
    expect(pronunciationUrl('go:1')).toBeUndefined()
    expect(pronunciationUrl('bad/id')).toBeUndefined()
    expect(pronunciationUrl('../secret')).toBeUndefined()
    expect(pronunciationUrl('bad id')).toBeUndefined()
    expect(pronunciationUrl('bad.mp3')).toBeUndefined()
  })
})

describe('isPronunciationUrl', () => {
  it('accepts exact Merriam-Webster media addresses', () => {
    expect(isPronunciationUrl(`${base}/a/apple001.mp3`)).toBe(true)
    expect(isPronunciationUrl(`${base}/bix/bix001.mp3`)).toBe(true)
    expect(isPronunciationUrl(`${base}/gg/gg001.mp3`)).toBe(true)
    expect(isPronunciationUrl(`${base}/number/3d000001.mp3`)).toBe(true)
    expect(isPronunciationUrl(pronunciationUrl('apple001')!)).toBe(true)
    expect(isPronunciationUrl(pronunciationUrl('_x1')!)).toBe(true)
  })

  it('rejects other schemes, hosts, ports, credentials and paths', () => {
    expect(isPronunciationUrl(`${base}/a/apple001.mp3?key=x`)).toBe(false)
    expect(isPronunciationUrl(`${base}/a/apple001.mp3#fragment`)).toBe(false)
    expect(isPronunciationUrl(`http://media.merriam-webster.com/audio/prons/en/us/mp3/a/apple001.mp3`))
      .toBe(false)
    expect(isPronunciationUrl(`https://evil.test/audio/prons/en/us/mp3/a/apple001.mp3`)).toBe(false)
    expect(isPronunciationUrl(`https://media.merriam-webster.com.evil.test/audio/prons/en/us/mp3/a/apple001.mp3`))
      .toBe(false)
    expect(isPronunciationUrl(`https://user@media.merriam-webster.com/audio/prons/en/us/mp3/a/apple001.mp3`))
      .toBe(false)
    expect(isPronunciationUrl(`https://media.merriam-webster.com:443/audio/prons/en/us/mp3/a/apple001.mp3`))
      .toBe(false)
    expect(isPronunciationUrl(`${base}/A/apple001.mp3`)).toBe(false)
    expect(isPronunciationUrl(`${base}/aa/apple001.mp3`)).toBe(false)
    expect(isPronunciationUrl(`${base}/a/../../secret.mp3`)).toBe(false)
    expect(isPronunciationUrl(`${base}/a/apple001.MP3`)).toBe(false)
    expect(isPronunciationUrl(`${base}/a/apple001`)).toBe(false)
  })

  it('rejects whitespace and trailing line terminators', () => {
    expect(isPronunciationUrl(` ${base}/a/apple001.mp3`)).toBe(false)
    expect(isPronunciationUrl(`${base}/a/apple001.mp3 `)).toBe(false)
    expect(isPronunciationUrl(`${base}/a/apple001.mp3\n`)).toBe(false)
    expect(isPronunciationUrl(`${base}/a/apple001.mp3\r\n`)).toBe(false)
    expect(isPronunciationUrl('https://media.merriam-webster.com/audio/prons/en/us/mp3/a/apple 001.mp3'))
      .toBe(false)
  })

  it('rejects non-string input', () => {
    expect(isPronunciationUrl(null as unknown as string)).toBe(false)
    expect(isPronunciationUrl(undefined as unknown as string)).toBe(false)
  })
})
