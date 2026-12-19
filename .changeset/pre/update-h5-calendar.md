---
'vite-plugin-taro-runtime': patch
---

### 变更

- 5db9677c：H5 日历导出依赖 `ics` 更新至 `^3.13.0`。

### 升级说明

运行时随插件从 `0.8.18` 自动升级到 `0.8.19-beta.0`。使用插件的项目请执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.19-beta.0 vite@8.4.4`；直接依赖运行时的项目请执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.19-beta.0`。
