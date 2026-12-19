---
'create-vite-taro': patch
---

### 变更

- 352f1d39：默认模板使用 Vite `8.4.4`，与插件要求的版本一致。
- 5db9677c：默认模板的 `@types/node` 依赖更新至 `^26.6.12`。

### 升级说明

生成器从 `0.8.18` 升级到 `0.8.19-beta.0`。使用新版模板创建项目：

```sh
pnpm create vite-taro@0.8.19-beta.0 my-app
```

已有项目请执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.19-beta.0 vite@8.4.4`。如果项目固定了 Rolldown，请先将其覆盖版本改为 `1.5.1`。
