---
name: verify-x-reader
description: 修改 Capybara 的 X 帖子归属、引用、媒体、键盘、下载或白板保存逻辑时运行，复查生产代码与穷举验证的边界。
---

在项目根目录用 Node v26.7.0 运行 `node --test tests/x-reader-verification.mjs tests/x-timeline.test.mjs`。无需登录。出现失败时先保留最小反例，核查生产代码实际接收的输入。若真实用户能构造反例，修复产品逻辑。若是模型与协议不一致，先写明改变的产品约定，调整枚举空间和独立的预期值，保留原缺陷的回归用例。

覆盖位置和必须复核的调用方如下。

- `src/shared/x-reader-actions.ts` 中 resolveTarget 和 attachmentSelection 对应 `src/preload/x-timeline.ts` 的 target、asset、showMenu、shortcut，经 `src/main/sources/x-timeline-reader.ts` 的 command 到 `src/main/sources/x-browser.ts` 的 performTimelineAction。外层帖子和引用可以有同名媒体。已失效目标必须被拒绝。
- previewKey、nextImage 对应 `src/renderer/src/components/XPostPreview.tsx` 的捕获监听和函数式更新。同步检查 `App.tsx`、`XReadingTools.tsx` 和 `src/main/sources/x-post-preview.ts` 的 Esc 归属。
- assetDisposition 对应 `src/main/sources/x-collection.ts` 的 collectXPost。核查下载完成、已有资产、链接和失败的语义，及 `src/main/db.ts` 的 addCard 和 addLink 持久化。
- 穷举结果只覆盖上述纯函数。在 macOS 运行 `npm run build && node_modules/.bin/electron tests/x-timeline-replay.cjs` 验证实际 Electron 事件、IPC、文件与白板。范围和反例见 `docs/x-reader-verification.md`。

负对照直接读取生产源码，在内存中逐一制造五个错误，验证检查器能捕获。若替换字符串因重构找不到，更新到等价的错误变体，不能删掉断言。扩展媒体上限、键、引用层次、目标或保存结果时同步扩展输入集合及反例。

同步基线为 e20f16bfb99da3b5816d0db2f959f442e7b73c30 加 0.7.238 工作区变更，验证新增文件尚未提交。用 `git status --short` 同时检查未跟踪文件。仅当确认新提交与模型逐项对应、正反两组验证均通过后才前移本记录的提交号。
