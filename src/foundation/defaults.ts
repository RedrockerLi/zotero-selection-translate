export const DEFAULT_WORD_PROMPT = `Explain only the marked occurrence in the sentence.
A dictionary reference may be provided below. If it is available, choose the lemma and sense ID that best fit the sentence.
Use the selected sense's dictionary definition for english_definition when the sense is valid.
If the reference is unavailable or no sense applies, write a concise English definition yourself.
If the sentence is unavailable, use the most common meaning of the word.
Write meaning_in_context in {{target_language}}; keep it short and do not include the part of speech in the meaning.
Word: {{word}}
Sentence: {{sentence}}
Dictionary reference:
{{dictionary}}`

export const DEFAULT_SENTENCE_PROMPT = `Translate the following text into {{target_language}}.
Preserve meaning, tone, and paragraph breaks. Do not add explanations.
Text:
{{text}}`

export const WORD_PROMPT_SUFFIX = `Return only a JSON object with exactly these fields:
{"lemma":"","context_sense_id":"","part_of_speech":"","meaning_in_context":"","english_definition":""}
No markdown fences, no explanations, no extra text.`

export const SENTENCE_PROMPT_SUFFIX = `Return only the translation. Do not include the original text, quotes, labels, or markdown fences.`

export const WORD_PROMPT_VARIABLES = [
  '{{word}}',
  '{{sentence}}',
  '{{dictionary}}',
  '{{target_language}}',
] as const

export const SENTENCE_PROMPT_VARIABLES = ['{{text}}', '{{target_language}}'] as const

export const RESPONSE_FIELDS = [
  'lemma',
  'context_sense_id',
  'part_of_speech',
  'meaning_in_context',
  'english_definition',
] as const

export function defaultPrompts(): { word: string; sentence: string } {
  return { word: DEFAULT_WORD_PROMPT, sentence: DEFAULT_SENTENCE_PROMPT }
}
