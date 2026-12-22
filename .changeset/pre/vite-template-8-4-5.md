---
'create-vite-taro': patch
---

### 变更

- 299359a4：默认模板使用 Vite `8.4.5`，与插件要求的版本一致。TypeScript 和 `@types/react` 分别更新至 `^7.1.2` 和 `^19.3.4`。

### 升级说明

生成器从 `0.8.19-beta.1` 升级到 `0.8.19-beta.2`。使用新版模板创建项目：

```sh
pnpm create vite-taro@0.8.19-beta.2 my-app
```

已有项目升级插件时，请同步更新 Vite：`pnpm add -D --save-exact vite-plugin-taro@0.8.19-beta.2 vite@8.4.5`。
