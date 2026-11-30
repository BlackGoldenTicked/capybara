# Capybara 项目开发规范

## 开发完成后自动构建与替换安装

每当完成代码开发、功能修改或 Bug 修复（非纯问答或纯文档改动）后，无需额外询问，自动执行以下步骤将最新版本安装到系统 `/Applications`：

1. **构建并打包 macOS 应用**：在项目根目录运行 `npm run dist`（执行 `electron-vite build && electron-builder`），生成 `release/mac/Capybara.app`。
2. **退出正在运行的实例**：若 `Capybara` 正在运行，先执行 `pkill -x "Capybara" 2>/dev/null || true`。
3. **替换 `/Applications/Capybara.app`**：使用 `rm -rf /Applications/Capybara.app && ditto release/mac/Capybara.app /Applications/Capybara.app`（使用 `ditto` 保留代码签名与扩展属性）。
4. **验证签名**：执行 `codesign -v /Applications/Capybara.app` 确认替换后的应用签名有效。
