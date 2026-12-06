# Zotero 划词翻译

在 Zotero 阅读器中选中文本，点击选区弹窗底部的“翻译”，即可在选区旁查看翻译结果。

- 英文单词：Merriam-Webster's Learner's Dictionary with Audio（词条、词性、音标、官方发音、英文释义）+ AI 判断语境后的中文语境义；词典未命中或义项未匹配时只显示 AI 中文语境义。
- 句子或其他非单词选区：AI 翻译，流式逐段显示。
- 支持 PDF、EPUB 与网页快照；不支持只读阅读器、无文本层的扫描 PDF 与 Zotero Web 版。

## 环境要求

- Zotero 10.0 或更高版本（桌面版，Windows / macOS / Linux）。
- 一个兼容的 AI 服务：OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 或 Gemini。
- 可选：Merriam-Webster's Learner's Dictionary with Audio API Key。没有 Key 时仍可使用 AI 翻译，但单词卡片只显示 AI 语境义，不显示词性、音标、发音或英文释义。

## 安装

1. 运行 `npm install && npm run build`。
2. 在 Zotero 中打开“工具 → 插件”，点击齿轮菜单的“Install Plugin From File…”。
3. 选择 `dist/zotero-selection-translate-0.1.0.xpi`。

升级时重复以上步骤并选择新 XPI 即可；插件设置与缓存会保留。

## 配置

打开 Zotero“编辑 → 设置 → 划词翻译”：

| 分区 | 内容 |
| --- | --- |
| AI 服务 | 协议、Base URL、模型、API Key；可点击“测试连接”验证 AI 服务 |
| Merriam-Webster 词典 | 可选的 MW API Key；可点击“测试连接”验证词典服务 |
| 翻译语言 | 简体中文、繁体中文、英语、日语、韩语、法语、德语、西班牙语、俄语 |
| 提示词 | 词典/无词典提示词，可恢复默认；保存时校验缺失或未知变量 |
| 缓存 | 词典与发音缓存的条数、占用，可分别清除 |
| 关于与隐私 | 版本、隐私说明、Merriam-Webster 官方标志与署名 |

API Key 只显示“已保存”和尾号掩码，不会回显明文。Key 按以下顺序保存：Zotero OSKeyStore 加密 → 用户数据目录中的加密凭据文件（权限 0600）→ Zotero 登录管理器 → 仅当前会话内存。设置页会提示是否仅在本次会话有效。

## 使用

1. 在阅读器中选中英文单词或任意句子。
2. 点击选区弹窗底部的“翻译”。
3. 点击卡片外部、按 Esc、滚动页面或切换标签页会关闭卡片并取消在途请求。

## 隐私与数据

- 选中的文本会发送给用户配置的 AI 服务；有词典时还会发送词典引用，词典查询词会发送给 Merriam-Webster。
- AI 返回的译文、释义、上下文与选中文本不会写入数据库、笔记或日志；插件日志只记录事件名和字段名。
- 本地缓存只保存 Merriam-Webster 词典结果与发音音频，用于加速重复查询；句子翻译不写缓存。
- 缓存与凭据默认位于 Zotero 数据目录下的 `zotero-selection-translate/`。
- 卸载插件会清除插件偏好、凭据与缓存目录。
- 除用户配置的 AI 服务与 Merriam-Webster 外，插件不连接其他远程服务，不加载远程图片、字体或样式。

### AI 数据发送范围

有词典时，单词分支会把单词、所在句子（若可提取）与词典引用发送给 AI；无词典时，单词分支发送选区词、所在句子与目标语言。句子分支只发送选区文本的 trim 结果，不附加前后句、段落标题或文献元数据。自定义提示词可能改变发送内容，请自行审查。

### Merriam-Webster 使用限制

词典数据来自 Merriam-Webster's Learner's Dictionary with Audio API，需遵守其 API 条款；免费 Key 通常仅限非商业用途。商业分发或商业使用前，请向 Merriam-Webster 申请相应授权。设置页显示随明暗主题切换的 Merriam-Webster 官方标志（50×50）、完整产品名与 Merriam-Webster 官网链接；单词卡不显示 MW 标志或文字署名。

- https://dictionaryapi.com/
- https://dictionaryapi.com/products/api-learners-dictionary

## 开发

```bash
npm install
npm run typecheck    # 源码与测试类型检查
npm test             # 单元测试
npm run test:e2e     # Mock Zotero 宿主端到端测试
npm run build        # 构建 dist/，生成 XPI
npm run verify       # typecheck + 单元测试
```

技术栈：TypeScript、esbuild（IIFE 打包）、Vitest、jsdom。运行时不依赖 npm 包。

## 目录

```
src/foundation/     共享类型、错误、常量、端口与服务接口
src/units/          24 个功能单元（各自实现与测试）
src/main/           组合根与 Zotero 运行时适配器
src/bootstrap/      插件生命周期入口
src/static/         manifest、默认偏好、设置页静态资源、图标
locale/             简体中文与英文本地化
tests/              单元测试、Mock Zotero 宿主与端到端场景
```

## 许可证

见 [LICENSE](LICENSE)。
