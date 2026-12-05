import { DICTIONARY } from '../../foundation/constants'

/** 左/右弯撇号、修饰符撇号、锐音符与全角撇号统一为直撇号。 */
const APOSTROPHE_PATTERN = /[‘’ʼ´＇]/g

/**
 * 词典查询词规范化：去首尾空白、转小写、弯撇号转直撇号。
 * 选区分类已完成词形判定，这里只做词典缓存键与 MW 查询所需的规范化。
 */
export function normalizeDictionaryQuery(word: string): string {
  if (typeof word !== 'string') return ''
  return word.trim().toLowerCase().replace(APOSTROPHE_PATTERN, "'")
}

/** 构造 MW Learner's 查询 URL；查询词与 Key 都按 encodeURIComponent 编码。 */
export function buildLookupUrl(query: string, key: string): string {
  return `${DICTIONARY.endpoint}/${encodeURIComponent(query)}?key=${encodeURIComponent(key)}`
}
