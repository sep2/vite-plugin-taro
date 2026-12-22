---
'vite-plugin-taro': patch
---

### 变更

- 299359a4：插件要求使用 Vite `8.4.5`，并将 `core-js` 更新至 `^3.52.0`、小程序样式处理器 `@weapp-tailwindcss/postcss` 更新至 `4.1.2`。
- 299359a4：运行 `vite build --watch` 时，Rolldown 写入小程序构建产物后，插件更新 `hmr/watch.js`，通知开发者工具重新加载。后续插件的写入钩子仍可能失败。

### 升级说明

从 `0.8.19-beta.1` 升级到 `0.8.19-beta.2` 时，请同步更新 Vite。如果项目通过 `overrides` 或 `resolutions` 固定了 Vite，请先将版本改为 `8.4.5`。

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.19-beta.2 vite@8.4.5
```

安装完成后重启开发服务器或监听构建进程。
