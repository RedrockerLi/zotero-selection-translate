import type { ClassificationResult } from '../../../src/foundation/types'

export interface SelectionCase {
  label: string
  input: string
  translatable: boolean
  result: ClassificationResult
}

function word(label: string, input: string, normalized: string): SelectionCase {
  return {
    label,
    input,
    translatable: true,
    result: {
      kind: 'word',
      text: normalized,
      word: normalized,
      displayWord: input.trim(),
    },
  }
}

function sentence(label: string, input: string): SelectionCase {
  return {
    label,
    input,
    translatable: true,
    result: { kind: 'sentence', text: input.trim() },
  }
}

function empty(label: string, input: string): SelectionCase {
  return {
    label,
    input,
    translatable: false,
    result: { kind: 'empty', text: '' },
  }
}

/** SPEC 5.2 单词判定示例。 */
export const specCases: SelectionCase[] = [
  word('SPEC: went', 'went', 'went'),
  word('SPEC: went.', 'went.', 'went'),
  word('SPEC: “state-of-the-art”', '“state-of-the-art”', 'state-of-the-art'),
  word('SPEC: don’t', 'don’t', "don't"),
  sentence('SPEC: take off', 'take off'),
  sentence('SPEC: naïve', 'naïve'),
  sentence('SPEC: U.S.', 'U.S.'),
]

/** 单词判定边界。 */
export const boundaryCases: SelectionCase[] = [
  word('首尾空白', '  went  ', 'went'),
  word('双引号单词', '“went”', 'went'),
  word('首尾单引号', "'went'", 'went'),
  word('首尾双引号', '"went"', 'went'),
  word('引号加句号', '“went”.', 'went'),
  word('嵌套引号', '“‘went’”', 'went'),
  word('嵌套双引号', '““went””', 'went'),
  word('中文引号', '「went」', 'went'),
  word('中文书名引号', '『went』', 'went'),
  word('反向书名号引号', '»went«', 'went'),
  word('反向单书名号引号', '›went‹', 'went'),
  word('德语单引号', '‚went‘', 'went'),
  word('德语单引号结尾弯撇号', '‚went’', 'went'),
  word('全角引号', '＂went＂', 'went'),
  word('CJK 双引号', '〝went〞', 'went'),
  word('首尾圆括号', '(went)', 'went'),
  word('首尾方括号', '[went]', 'went'),
  word('首尾花括号', '{went}', 'went'),
  word('全角圆括号', '（went）', 'went'),
  word('全角书名号', '《went》', 'went'),
  word('CJK 尖括号', '〈went〉', 'went'),
  word('嵌套括号与引号', '[("went")]', 'went'),
  word('重复括号与标点', '((went)).', 'went'),
  word('括号内空格', '( went )', 'went'),
  word('连续句号', 'went...', 'went'),
  word('问号', 'went?', 'went'),
  word('感叹号', 'went!', 'went'),
  word('分号', 'went;', 'went'),
  word('冒号', 'went:', 'went'),
  word('逗号', 'went,', 'went'),
  word('全角句号', 'went。', 'went'),
  word('全角逗号', 'went，', 'went'),
  word('全角问号感叹号', 'went？！', 'went'),
  word('连字符单词', 'state-of-the-art', 'state-of-the-art'),
  word('英文撇号', "don't", "don't"),
  word('弯撇号加句号', 'don’t.', "don't"),
  word('专名撇号', "O'Brien.", "O'Brien"),
  word('多撇号', "rock'n'roll", "rock'n'roll"),
  word('大写单词', 'Went', 'Went'),
  word('单字母', 'a', 'a'),
  sentence('短语内部空白保留', '  take   off  '),
  sentence('未配对引号', '“went'),
  sentence('不匹配的混合引号', '“went"'),
  sentence('变音符号', 'naïve'),
  sentence('缩写', 'U.S.'),
  sentence('数字', '42'),
  sentence('全角数字', '１２３'),
  sentence('小数', '3.14'),
  sentence('字母数字混排', 'COVID-19'),
  sentence('下划线', 'snake_case'),
  sentence('连续连字符', 'foo--bar'),
  sentence('前导连字符', '-word'),
  sentence('尾随连字符', 'word-'),
  sentence('中文', '中文'),
  sentence('公式混排', '$x + y$'),
  empty('空串', ''),
  empty('纯空格', '   '),
  empty('纯换行制表符', '\n\t'),
  empty('纯标点', '...'),
  empty('纯问号感叹号', '?!'),
  empty('纯中文标点', '，。；：？！'),
  empty('纯引号括号', '“”()'),
  empty('纯 emoji', '🙂'),
  empty('破折号', '——'),
]

/** 全量用例：单元测试与 e2e 共用，避免两处表漂移。 */
export const selectionCases: SelectionCase[] = [...specCases, ...boundaryCases]

/** 句子原文保留样本：除 trim 外不得改写。 */
export const sentenceSamples: string[] = [
  '  Take off.  ',
  'It’s a “state-of-the-art” system.',
  'Line one\nLine two',
  '“Take off,” she said.',
  'U.S. policy (2024).',
  '  naïve  ',
  'don’t change this sentence.',
]
