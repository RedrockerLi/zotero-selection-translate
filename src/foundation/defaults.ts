export const DEFAULT_DICTIONARY_PROMPT = `Explain the meaning of the marked word as it is used in the sentence.
When a sentence is provided, the target word is marked with [ ] in it.
A Merriam-Webster dictionary reference is provided below. First determine the word's meaning in the sentence, then choose the lemma and sense ID that best match it.
Use only a lemma and sense ID that appear in the reference.
Return the selected lemma and sense ID.
The contextual meaning must be a short {{target_language}} equivalent of the word as it is used in this sentence.
Do not translate or paraphrase the dictionary definition of the selected sense.
Do not include the part of speech or an English definition.
If no sense fits, do not select a sense ID, but still provide the contextual meaning from the sentence.
If the sentence is unavailable, choose the most common lemma and sense, and give its most common meaning.
Word: {{word}}
Sentence: {{sentence}}
Dictionary reference:
{{dictionary}}`

export const DEFAULT_PLAIN_PROMPT = `Translate the selected text into {{target_language}}.
If the selection is a single word, give a short target-language equivalent of the word as used in the context below. When a context is provided, the target word is marked with [ ] in it. Do not list other senses, do not include the part of speech, and do not write a definition.
If the selection is a sentence or longer passage, translate it naturally and preserve paragraph breaks; ignore the context field.
If the selection is a word and the context is unavailable, use its most common meaning.
Do not add explanations.
Selection:
{{selection}}
Context:
{{context}}`

export const DICTIONARY_PROMPT_SUFFIX = `Return only a JSON object with exactly these fields:
{"meaning_in_context":"","lemma":"","context_sense_id":""}
Field definitions:
- "meaning_in_context": the word's contextual meaning in the requested target language, as a short target-language equivalent of the word itself; not a translated or paraphrased dictionary definition.
- "lemma": the lemma of the selected sense; empty when context_sense_id is empty.
- "context_sense_id": the ID of the selected sense; empty if no sense fits.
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
  'meaning_in_context',
  'lemma',
  'context_sense_id',
] as const

export function defaultPrompts(): { dictionary: string; plain: string } {
  return { dictionary: DEFAULT_DICTIONARY_PROMPT, plain: DEFAULT_PLAIN_PROMPT }
}
