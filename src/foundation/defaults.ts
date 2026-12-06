export const DEFAULT_DICTIONARY_PROMPT = `Explain only the marked occurrence of the word in the sentence.
A Merriam-Webster dictionary reference is provided below. Choose the lemma and sense ID that best fit the sentence.
Use only a lemma and sense ID that appear in the reference.
Return the selected lemma, its sense ID, and a short meaning in {{target_language}} for this occurrence.
Do not write an English definition or a part of speech.
If no sense fits, leave context_sense_id empty.
If the sentence is unavailable, choose the most common sense.
Word: {{word}}
Sentence: {{sentence}}
Dictionary reference:
{{dictionary}}`

export const DEFAULT_PLAIN_PROMPT = `Translate the selected text into {{target_language}}.
If the selection is a single word, give the meaning it has in the context below; do not list other senses, do not include the part of speech, and do not write an English definition.
If the selection is a sentence or longer passage, translate it naturally and preserve paragraph breaks; ignore the context field.
If the selection is a word and the context is unavailable, use its most common meaning.
Do not add explanations.
Selection:
{{selection}}
Context:
{{context}}`

export const DICTIONARY_PROMPT_SUFFIX = `Return only a JSON object with exactly these fields:
{"lemma":"","context_sense_id":"","meaning_in_context":""}
No markdown fences, no explanations, no extra text.`

export const PLAIN_PROMPT_SUFFIX = `Return only the requested text. Do not include the original text, quotes, labels, or markdown fences.`

export const DICTIONARY_PROMPT_VARIABLES = [
  '{{word}}',
  '{{sentence}}',
  '{{dictionary}}',
  '{{target_language}}',
] as const

export const PLAIN_PROMPT_VARIABLES = [
  '{{selection}}',
  '{{context}}',
  '{{target_language}}',
] as const

export const RESPONSE_FIELDS = [
  'lemma',
  'context_sense_id',
  'meaning_in_context',
] as const

export function defaultPrompts(): { dictionary: string; plain: string } {
  return { dictionary: DEFAULT_DICTIONARY_PROMPT, plain: DEFAULT_PLAIN_PROMPT }
}
