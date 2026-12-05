import { describe, expect, it } from 'vitest'
import { createMwTools } from '../../../src/units/mw-tools'
import {
  cleanDictionaryText,
  normalizePartOfSpeech,
} from '../../../src/units/mw-tools/normalize'
import {
  mwBetterResponse,
  mwChildrenResponse,
  mwEntry,
  mwRunningResponse,
  mwSuggestions,
  mwWentResponse,
} from '../../helpers/fixtures'

function definitions(...values: string[]): Array<[definition: string]> {
  return values.map(value => [value])
}

describe('normalize', () => {
  const tools = createMwTools()

  it('follows the went redirect stub and cleans the target entry', () => {
    const lookup = tools.normalize('Went', mwWentResponse)

    expect(lookup.query).toBe('went')
    expect(typeof lookup.fetchedAt).toBe('number')
    expect(lookup.candidates).toHaveLength(1)
    expect(lookup.candidates[0]).toMatchObject({
      entryId: 'go:1',
      lemma: 'go',
      partOfSpeech: 'verb',
      ipa: '/test/',
      audio: 'test001',
    })
    expect(lookup.candidates[0].senses).toEqual([
      { id: 'go:1#0', definition: 'to move or travel to a place' },
      { id: 'go:1#1', definition: 'to leave a place' },
    ])
  })

  it('keeps the target entry order for exact homographs plus one fallback', () => {
    const running = tools.normalize('running', mwRunningResponse)
    expect(running.candidates.map(candidate => candidate.lemma)).toEqual([
      'running',
      'running',
      'run',
    ])
    expect(running.candidates.map(candidate => candidate.partOfSpeech)).toEqual([
      'noun',
      'adjective',
      'verb',
    ])

    const better = tools.normalize('better', mwBetterResponse)
    expect(better.candidates.map(candidate => candidate.lemma)).toEqual(['better', 'good'])
  })

  it('uses a stem fallback when no exact entry has senses', () => {
    const lookup = tools.normalize('children', mwChildrenResponse)
    expect(lookup.candidates.map(candidate => candidate.lemma)).toEqual(['child'])
    expect(lookup.candidates[0].senses[0].definition).toBe('a young person')
  })

  it('treats spelling suggestions and non-array responses as no candidates', () => {
    expect(tools.normalize('gooo', mwSuggestions).candidates).toEqual([])
    expect(tools.normalize('gooo', null).candidates).toEqual([])
    expect(tools.normalize('gooo', { suggestions: mwSuggestions }).candidates).toEqual([])
    expect(tools.normalize('gooo', [null, 42, {}, { hwi: { hw: '' } }]).candidates).toEqual([])
  })

  it('falls back to shortdef when there is no usable def sense', () => {
    const lookup = tools.normalize("Don’t", [
      mwEntry("don't:1", "don't", '', ["don't"], [], {
        shortdef: ['—used as a contraction of do not'],
      }),
    ])

    expect(lookup.query).toBe("don't")
    expect(lookup.candidates[0].senses).toEqual([
      { id: "don't:1#s0", definition: '—used as a contraction of do not' },
    ])
  })

  it('caps candidates at 8, senses per entry at 6 and total senses at 24', () => {
    const manyCandidates = Array.from({ length: 12 }, (_, index) =>
      mwEntry(`word:${index}`, 'word', 'noun', ['word'], [['one sense']]))
    expect(tools.normalize('word', manyCandidates).candidates).toHaveLength(8)

    const manySenses = tools.normalize('word', [
      mwEntry('word:1', 'word', 'noun', ['word'], definitions(
        'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight',
      )),
    ])
    expect(manySenses.candidates[0].senses.map(sense => sense.definition)).toEqual([
      'one', 'two', 'three', 'four', 'five', 'six',
    ])

    const entries = Array.from({ length: 5 }, (_, entryIndex) =>
      mwEntry(
        `word:${entryIndex}`,
        'word',
        'noun',
        ['word'],
        definitions(
          `${entryIndex}-0`,
          `${entryIndex}-1`,
          `${entryIndex}-2`,
          `${entryIndex}-3`,
          `${entryIndex}-4`,
          `${entryIndex}-5`,
        ),
      ))
    const total = tools.normalize('word', entries)
    expect(total.candidates).toHaveLength(4)
    expect(total.candidates.reduce((sum, candidate) => sum + candidate.senses.length, 0)).toBe(24)
    expect(total.candidates.map(candidate => candidate.senses[0].definition)).toEqual([
      '0-0', '1-0', '2-0', '3-0',
    ])
  })

  it('takes the first non-empty IPA and first valid audio file name', () => {
    const raw = [{
      meta: { id: 'go:1', stems: ['go'] },
      hwi: {
        hw: 'go',
        prs: [
          { ipa: '   ', sound: { audio: 'bad/id' } },
          { ipa: '/second/', sound: { audio: 'gg001' } },
          { ipa: '/third/', sound: { audio: 'bix002' } },
        ],
      },
      def: [{ sseq: [[['sense', { dt: [['text', 'to move']] }]]] }],
    }]

    const candidate = tools.normalize('go', raw).candidates[0]
    expect(candidate.ipa).toBe('/second/')
    expect(candidate.audio).toBe('gg001')
  })

  it('drops unusable audio ids and keeps entries without pronunciation', () => {
    const raw = [{
      meta: { id: 'go:1', stems: ['go'] },
      hwi: { hw: 'go', prs: [{ sound: { audio: 'bad/id' } }] },
      def: [{ sseq: [[['sense', { dt: [['text', 'to move']] }]]] }],
    }]
    const candidate = tools.normalize('go', raw).candidates[0]
    expect(candidate.audio).toBeUndefined()
    expect(candidate.ipa).toBeUndefined()
  })

  it('follows a later redirect stub when the first stub has no target', () => {
    const raw = [
      mwEntry('noise', 'noise', '', ['noise']),
      mwEntry('went', 'went', '', ['went', 'go']),
      mwEntry('go:1', 'go', 'verb', ['go', 'went'], [['to move']]),
      mwEntry('air', 'air', 'noun', ['air', 'went off the air'], [['gas mixture']]),
    ]
    expect(tools.normalize('went', raw).candidates.map(candidate => candidate.lemma)).toEqual([
      'go',
    ])
  })

  it('does not use phrase headwords as fallback candidates', () => {
    const raw = [
      mwEntry('air', 'air', 'noun', ['air', 'went off the air'], [['gas mixture']]),
      mwEntry('went off the air', 'went off the air', 'noun', ['went off the air'], [
        ['to stop broadcasting'],
      ]),
    ]
    expect(tools.normalize('went', raw).candidates).toEqual([])
  })

  it('normalizes headwords, query words and part-of-speech labels', () => {
    const raw = [mwEntry('go:1', 'Go*', 'transitive verb', ['go'], [['to move']])]
    const lookup = tools.normalize('Go*', raw)
    expect(lookup.query).toBe('go')
    expect(lookup.candidates[0].lemma).toBe('go')
    expect(lookup.candidates[0].partOfSpeech).toBe('verb')

    expect(normalizePartOfSpeech('Transitive verb')).toBe('verb')
    expect(normalizePartOfSpeech('Adverb')).toBe('adverb')
    expect(normalizePartOfSpeech('proper noun')).toBe('noun')
    expect(normalizePartOfSpeech('definite article')).toBe('determiner')
    expect(normalizePartOfSpeech('combining form')).toBe('combining form')
    expect(normalizePartOfSpeech('   ')).toBeUndefined()
  })

  it('cleans dictionary markup and leading colons', () => {
    expect(cleanDictionaryText('{bc}  sad,   {it}unhappy{/it} : not happy ')).toBe(
      'sad, unhappy: not happy',
    )
    expect(cleanDictionaryText('{bc}plain definition')).toBe('plain definition')
    expect(cleanDictionaryText('{dx}see also{/dx} word')).toBe('see also word')
  })
})
