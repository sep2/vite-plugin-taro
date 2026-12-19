---
'vite-plugin-taro': patch
---

### 变更

- 40fef449：微信开发者工具热更新时保留已挂载的 glass-easel 页面实例，修复更新后输入框和页面导航失效的问题。
- 352f1d39：插件升级至 Vite `8.4.4` 和 Rolldown `1.5.1`。小程序开发时，运行中的 App 根据已加载的模块按需请求热更新补丁。
- 1b61a6fb：当 Vite 项目根目录与 Rolldown 工作目录不同时，首次打开页面也能使用热更新后的页面组件。

### 升级说明

从 `0.8.18` 升级到 `0.8.19-beta.0` 时，请同步更新 Vite。如果项目通过 `overrides` 或 `resolutions` 固定了 Vite 或 Rolldown，请先将对应版本改为 `8.4.4` 和 `1.5.1`。

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.19-beta.0 vite@8.4.4
```

安装完成后重启开发服务器。
