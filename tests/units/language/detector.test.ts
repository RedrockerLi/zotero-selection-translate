import { describe, expect, it } from 'vitest'
import { createLanguageDetector } from '../../../src/units/language'

const detector = createLanguageDetector()

function detect(text: string) {
  return detector.detect(text)
}

describe('脚本统计与未知输入', () => {
  it('空串返回 unknown', () => {
    expect(detect('')).toEqual({ code: 'unknown', confidence: 0 })
    expect(detect('   ')).toEqual({ code: 'unknown', confidence: 0 })
  })

  it('纯数字、标点与符号返回 unknown', () => {
    expect(detect('12345 67890 !?.,;: ...')).toEqual({ code: 'unknown', confidence: 0 })
    expect(detect('@#$%^&*()_+-=[]{}')).toEqual({ code: 'unknown', confidence: 0 })
  })

  it('其他文字（希腊文）返回 unknown', () => {
    expect(detect('Καλημέρα κόσμε').code).toBe('unknown')
  })

  it('其他文字（阿拉伯文）返回 unknown', () => {
    expect(detect('مرحبا بالعالم').code).toBe('unknown')
  })
})

describe('日语', () => {
  it('平假名与片假名均判定为 ja', () => {
    expect(detect('これは日本語のテストです。').code).toBe('ja')
    expect(detect('テスト').code).toBe('ja')
  })

  it('假名优先于 Han：汉字占多数仍为 ja', () => {
    expect(detect('漢字漢字漢字カナ').code).toBe('ja')
  })

  it('ja 的检测置信度不低于 0.8', () => {
    expect(detect('これはテストです').confidence).toBeGreaterThanOrEqual(0.8)
  })
})

describe('韩语', () => {
  it('Hangul 占比 60% 时判定为 ko', () => {
    // Hangul 6 个字母，Latin 4 个字母，恰好 60%。
    expect(detect('한국어테스트abcd').code).toBe('ko')
  })

  it('Hangul 不足 60% 时返回 unknown', () => {
    expect(detect('한국어테스트abcde').code).toBe('unknown')
  })
})

describe('西里尔文字', () => {
  it('Cyrillic 占比 80% 且无特征字母时判定为 ru', () => {
    // Cyrillic 8 个字母，Latin 2 个字母，恰好 80%。
    expect(detect('Это тестыab').code).toBe('ru')
  })

  it('Cyrillic 不足 80% 时返回 unknown', () => {
    expect(detect('Это тест abcde').code).toBe('unknown')
  })

  it('含乌克兰特征字母时返回 unknown', () => {
    expect(detect('Це їхній тест українською').code).toBe('unknown')
    expect(detect('Це ґанок').code).toBe('unknown')
  })

  it('含白俄罗斯语特征字母时返回 unknown', () => {
    expect(detect('Гэта ўсё').code).toBe('unknown')
  })

  it('含保加利亚语特征字母时返回 unknown', () => {
    expect(detect('Това ѝ е тест').code).toBe('unknown')
  })
})

describe('中文简繁', () => {
  it('只有简体特征字时判定为 zh-Hans', () => {
    expect(detect('这是一个用于测试的中文句子，包含简体特征字。').code).toBe('zh-Hans')
  })

  it('只有繁体特征字时判定为 zh-Hant', () => {
    expect(detect('這是一個用於測試的中文句子，包含繁體特徵字。').code).toBe('zh-Hant')
  })

  it('简繁特征字同时出现时返回有歧义的 zh', () => {
    expect(detect('這個简体混合文本').code).toBe('zh')
  })

  it('没有任何简繁特征字时返回有歧义的 zh', () => {
    expect(detect('中文句子在此。').code).toBe('zh')
  })

  it('繁体文本中的共用字形不会被误判为简体', () => {
    // 后 在繁体文本中也可作“皇后”，傷 是繁体特征字；两者共存时按歧义处理。
    expect(detect('皇后很傷心').code).toBe('zh')
    // 于 在繁体人名中也可能出现，不应单独作为简体证据。
    expect(detect('于右任先生').code).toBe('zh')
  })

  it('Han 占比 60% 的边界仍按中文处理', () => {
    // Han 3 个字母，Latin 2 个字母，恰好 60%。
    expect(detect('中文句ab').code).toBe('zh')
  })

  it('Han 不足 60% 时不按中文处理', () => {
    expect(detect('中文abc').code).toBe('unknown')
  })
})

describe('拉丁语种', () => {
  it('英文', () => {
    expect(detect('The quick brown fox jumps over the lazy dog.').code).toBe('en')
  })

  it('法文', () => {
    expect(detect('Le chat est sur la table avec les livres.').code).toBe('fr')
  })

  it('德文', () => {
    expect(detect('Der Hund ist auf der Straße und spielt.').code).toBe('de')
  })

  it('西班牙文', () => {
    expect(detect('El gato está sobre la mesa y duerme.').code).toBe('es')
  })

  it('变音符号可辅助西班牙文判定', () => {
    expect(detect('El niño rápido corre').code).toBe('es')
  })

  it('只有变音符号、没有停用词命中时返回 unknown', () => {
    // 越南文虽然含拉丁变音符号，但不应因此被判为 fr/de/es。
    expect(detect('Tôi yêu tiếng Việt').code).toBe('unknown')
  })

  it('最佳分数恰好超过 15% 阈值时判定成功', () => {
    // 6 个 token，仅命中 1 个英文停用词：1 / 6 ≈ 16.7%。
    expect(detect('the alpha bravo charlie delta echo').code).toBe('en')
  })

  it('最佳分数低于 15% 阈值时返回 unknown', () => {
    // 7 个 token，仅命中 1 个英文停用词：1 / 7 ≈ 14.3%。
    expect(detect('the alpha bravo charlie delta echo foxtrot').code).toBe('unknown')
  })

  it('领先第二名恰好 20% 时判定成功', () => {
    // en 5 / 9，fr 4 / 9，相对领先 (5/9 - 4/9) / (5/9) = 20%。
    expect(detect('a on the and is le la zzz yyy').code).toBe('en')
  })

  it('领先第二名不足 20% 时返回 unknown', () => {
    // en 6 / 9 ≈ 0.667，fr 5 / 9 ≈ 0.556，相对领先约 16.7%。
    expect(detect('a on me la de le the and is').code).toBe('unknown')
  })

  it('少于 4 个 token 时要求更强证据', () => {
    // 强停用词仍可判定。
    expect(detect('the cat').code).toBe('en')
    // 仅靠变音符号不足以在短文本中判定。
    expect(detect('café').code).toBe('unknown')
    expect(detect('bonjour monde').code).toBe('unknown')
  })

  it('拉丁语种置信度在 0..1 之间', () => {
    for (const text of [
      'The quick brown fox jumps over the lazy dog.',
      'Le chat est sur la table avec les livres.',
      'Der Hund ist auf der Straße und spielt.',
      'El gato está sobre la mesa y duerme.',
    ]) {
      const result = detect(text)
      expect(result.confidence).toBeGreaterThan(0)
      expect(result.confidence).toBeLessThanOrEqual(1)
    }
  })
})

describe('isSameLanguage', () => {
  it('word 分支源语言固定为 en', () => {
    expect(detector.isSameLanguage('bonjour', 'word', 'en')).toBe(true)
    expect(detector.isSameLanguage('hello', 'word', 'en')).toBe(true)
    expect(detector.isSameLanguage('hello', 'word', 'fr')).toBe(false)
    expect(detector.isSameLanguage('hello', 'word', 'zh-Hans')).toBe(false)
  })

  it('sentence 分支使用检测结果，且要求代码完全相等', () => {
    const english = 'The quick brown fox jumps over the lazy dog.'
    expect(detector.isSameLanguage(english, 'sentence', 'en')).toBe(true)
    expect(detector.isSameLanguage(english, 'sentence', 'de')).toBe(false)
  })

  it('zh 歧义结果不等于 zh-Hans 或 zh-Hant', () => {
    const ambiguous = '中文句子在此。'
    expect(detect(ambiguous).code).toBe('zh')
    expect(detector.isSameLanguage(ambiguous, 'sentence', 'zh-Hans')).toBe(false)
    expect(detector.isSameLanguage(ambiguous, 'sentence', 'zh-Hant')).toBe(false)
  })

  it('unknown 不等于任何目标语言', () => {
    expect(detector.isSameLanguage('12345 !!!', 'sentence', 'en')).toBe(false)
    expect(detector.isSameLanguage('12345 !!!', 'sentence', 'zh-Hans')).toBe(false)
  })

  it('简繁各自只与对应目标语言相等', () => {
    const simplified = '这是一个用于测试的中文句子。'
    const traditional = '這是一個用於測試的中文句子。'
    expect(detector.isSameLanguage(simplified, 'sentence', 'zh-Hans')).toBe(true)
    expect(detector.isSameLanguage(simplified, 'sentence', 'zh-Hant')).toBe(false)
    expect(detector.isSameLanguage(traditional, 'sentence', 'zh-Hant')).toBe(true)
    expect(detector.isSameLanguage(traditional, 'sentence', 'zh-Hans')).toBe(false)
  })
})

describe('置信度', () => {
  it('未知结果置信度为 0，歧义中文置信度不超过 0.5', () => {
    expect(detect('12345').confidence).toBe(0)
    expect(detect('中文句子在此。').confidence).toBeLessThanOrEqual(0.5)
  })
})

describe('性能', () => {
  it('1 KiB 拉丁文本平均检测耗时低于 10ms', () => {
    const unit = 'The quick brown fox jumps over the lazy dog. '
    const sample = unit.repeat(Math.ceil(1024 / unit.length)).slice(0, 1024)

    detect(sample)
    const iterations = 20
    const start = performance.now()
    for (let index = 0; index < iterations; index += 1) {
      detect(sample)
    }
    const average = (performance.now() - start) / iterations
    expect(average).toBeLessThan(10)
  })
})
