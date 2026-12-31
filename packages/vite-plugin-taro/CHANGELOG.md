# vite-plugin-taro

## 0.8.21

### 变更

- e5c58756：内置 Taro 升级至 `4.4.0`。小程序的 `pxTransform` 按原始小数值换算尺寸，例如在 2 倍比例下，`pxTransform(12.5)` 返回 `25rpx`。H5 新增媒体预览、图片压缩、录音和批量读写缓存等能力。
- e5c58756：微信小程序生成的 WXML 对每个节点的 `id`、`data-sid` 和同名原生事件只绑定一次。
- 65140eda：小程序执行 React Fast Refresh 时，同一路径的多个页面实例各自保留打开时的路由参数，包括处于后台的页面。
- 78c7d2d2：小程序样式处理器 `@weapp-tailwindcss/postcss` 更新至 `4.1.4`。

### 升级说明

从 `0.8.20` 升级到 `0.8.21`。如果项目通过 `overrides` 或 `resolutions` 固定了 `@tarojs/shared`，请同步更新至 `4.4.0`。

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.21
```

## 0.8.20

### 变更

- 38eff1e9：插件要求使用 Vite `8.4.6`，并将 Rolldown 更新至 `1.6.0`。小程序构建支持 Rolldown 为 `import(...).then(...)` 生成的新辅助函数，模块加载完成后执行回调并返回其结果。
- 38eff1e9：React 插件 `@vitejs/plugin-react` 更新至 `^6.4.0`，小程序样式处理器 `@weapp-tailwindcss/postcss` 更新至 `4.1.3`。

### 升级说明

从 `0.8.19` 升级到 `0.8.20` 时，请同步更新 Vite。如果项目通过 `overrides` 或 `resolutions` 固定了 Vite 或 Rolldown，请先将对应版本改为 `8.4.6` 和 `1.6.0`。

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.20 vite@8.4.6
```

## 0.8.19

### 变更

- 40fef449、75fbbf43：微信开发者工具热更新时保留已挂载的 glass-easel 页面实例，修复更新后输入框和页面导航失效的问题，并消除重新执行页面入口时的模块重复注册警告。
- 352f1d39、1b61a6fb、bd68c8df：小程序使用 Rolldown `1.5.1`，运行中的 App 按需请求热更新补丁。即使 Vite 项目根目录与 Rolldown 工作目录不同，首次打开页面也能使用更新后的组件。
- 8965b810：复用渲染器的语法树读取页面热更新信息，减少开发服务器启动时的解析开销。
- 299359a4：运行 `vite build --watch` 时，Rolldown 写入小程序构建产物后，插件更新 `hmr/watch.js`，通知开发者工具重新加载。
- 299359a4：插件要求使用 Vite `8.4.5`，并将 `core-js` 更新至 `^3.52.0`、小程序样式处理器 `@weapp-tailwindcss/postcss` 更新至 `4.1.2`。

### 升级说明

从 `0.8.18` 升级到 `0.8.19` 时，请同步更新 Vite。如果项目通过 `overrides` 或 `resolutions` 固定了 Vite 或 Rolldown，请先将对应版本改为 `8.4.5` 和 `1.5.1`。

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.19 vite@8.4.5
```

## 0.8.19-beta.2

### 变更

- 299359a4：插件要求使用 Vite `8.4.5`，并将 `core-js` 更新至 `^3.52.0`、小程序样式处理器 `@weapp-tailwindcss/postcss` 更新至 `4.1.2`。
- 299359a4：运行 `vite build --watch` 时，Rolldown 写入小程序构建产物后，插件更新 `hmr/watch.js`，通知开发者工具重新加载。

### 升级说明

从 `0.8.19-beta.1` 升级到 `0.8.19-beta.2` 时，请同步更新 Vite。如果项目通过 `overrides` 或 `resolutions` 固定了 Vite，请先将版本改为 `8.4.5`。

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.19-beta.2 vite@8.4.5
```

安装完成后重启开发服务器或监听构建进程。

## 0.8.19-beta.1

### 变更

- 75fbbf43：修复微信开发者工具热更新时重新执行页面入口引发的模块重复注册警告。
- bd68c8df：统一页面组件与热更新补丁使用的模块 ID，确保首次打开页面时使用已更新的组件。
- 8965b810：复用渲染器的语法树读取页面热更新信息，减少开发启动时的解析开销，并兼容 Rolldown 输出中的空格、注释和换行变化。

### 升级说明

从 `0.8.19-beta.0` 升级到 `0.8.19-beta.1`，执行以下命令后重启开发服务器：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.19-beta.1
```

## 0.8.19-beta.0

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

## 0.8.18

### 变更

- fbbfd1d3：小程序模块重新导出命名空间时，写在 `import * as ns` 之前和之后的导出别名都指向同一个命名空间对象。
- cced8c18：插件使用 Vite `8.4.2` 和 Rolldown `1.4.0`。小程序开发服务器在构建失败时会报告错误，保留上一次成功的构建产物。

### 升级说明

从 `0.8.17` 升级到 `0.8.18` 时，请同步更新 Vite：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.18 vite@8.4.2
```

如果项目在 `overrides` 中固定了 Rolldown，请先将其改为 `1.4.0`。安装完成后重启开发服务器。

## 0.8.17

### 变更

- bccf16b4：小程序开发模式合并同一次文件保存触发的监听事件，避免热更新编译尚未写完的源文件。

### 升级说明

从 `0.8.16` 升级到 `0.8.17`，然后重启小程序开发服务器：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.17
```

## 0.8.16

### 变更

- 2b21ed94：插件使用 Vite `8.4.1`，React 快速刷新插件 `@vitejs/plugin-react` 更新至 `6.3.1`，小程序样式转换器 `@weapp-tailwindcss/postcss` 更新至 `4.1.0`。

### 升级说明

从 `0.8.15` 升级到 `0.8.16` 时，请同步将 Vite 更新至 `8.4.1`，然后重启开发服务器：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.16 vite@8.4.1
```

## 0.8.15

### 变更

- 00831592：修复小程序连续保存时页面样式可能被清空的问题。热更新会等待 Rolldown 完成当前扫描，再根据模块依赖生成页面样式。

### 升级说明

从 `0.8.14` 升级到 `0.8.15`，然后重启小程序开发服务器。现有配置无需修改：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.15
```

## 0.8.14

### 变更

- bd4b5627：修复共享组件使用 SWC Stage 3 装饰器时小程序构建失败的问题（#54）。解构赋值会在每次写入时更新导出绑定；转发具名导入或默认导入时，所有导出别名也会随上游更新。
- c849a6d0：小程序模块通过 `import * as ns` 导入并导出命名空间时，在执行到导出语句时发布别名，与 Babel 的行为一致。

### 升级说明

从 `0.8.13` 升级到 `0.8.14` 后重新构建小程序即可，无需调整 SWC 或插件配置：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.14
```

## 0.8.13

### 变更

- b899295b：插件使用 Vite `8.4.0` 和 Rolldown `1.3.4`，小程序样式转换器 `@weapp-tailwindcss/postcss` 更新至 `4.0.8`。
- 071a6abf、34622b5a：小程序首包和热更新补丁共享同一个全局对象；HMR 运行时可在应用模块加载器之前启动。
- 679abdef：小程序开发构建保留函数和类的原名。同名类的首包和补丁兼容 ES2018，高阶组件可继续使用 React Fast Refresh。

### 升级说明

从 `0.8.12` 升级到 `0.8.13` 时，插件和 Vite 需一起更新：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.13 vite@8.4.0
```

如果项目在 `overrides` 中固定了 Rolldown，请将其改为 `1.3.4` 后重新安装依赖。重启开发服务器以加载新的 HMR 运行时。

## 0.8.12

### 变更

- 3e53c16f、b28ad0cf：支持通过 `pages[].subpackage` 声明页面分包。分包名作为路由前缀，页面源码路径不变；小程序在分包内同步注册页面。
- 0d268937、10f1d92f：自动分包预算计入页面样式。抖音将按需加载的代码放入通用分包。
- 9115dc8f：小程序样式转换器 `@weapp-tailwindcss/postcss` 更新至 `4.0.6`。

### 升级说明

从 `0.8.11` 升级到 `0.8.12`：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.12
```

已有页面配置无需修改。要将页面放入分包，在该页声明中添加 `subpackage`，并将跳转地址更新为 `/<subpackage>/<path>`。小程序首页保留在主包。

## 0.8.11

### 变更

- ef87d83f、97e1e9c2：支持为一个页面设置 `entry: true`，将其在所有构建目标中排到首位，其余页面保持声明顺序。
- 6c05bb02、97e1e9c2：统一小程序 App 和页面入口的生成方式，确保完整构建和增量重建使用同一份页面清单。
- cea2cc31：更新 Vite 至 `8.3.8`、Rolldown 至 `1.2.19`、`@weapp-tailwindcss/postcss` 至 `4.0.5`，并同步 Taro 依赖至 `4.3.3`。

### 升级说明

从 `0.8.10` 升级到 `0.8.11`，同时更新插件和 Vite：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.11 vite@8.3.8
```

运行时随插件自动升级。如果项目在 `overrides` 或 `resolutions` 中固定了 Vite 或 Rolldown，将对应版本同步到 `8.3.8` 或 `1.2.19`。已有 `pages` 配置无需修改；需要指定首页时，在该页面配置中添加 `entry: true`。安装后重启开发服务器并重新构建应用。

## 0.8.10

### 修复

- b932fed7：编译器、原生插件、MagicString、开发引擎及 HMR 运行时统一复用 Vite 所属的 Rolldown 实例，保证编译边界使用同一套 API。
- 08b968df：H5 根据 App 的 `tabBar` 配置初始化 Taro 标签栏布局，支持内置标签栏及自定义标签栏（[#49](https://github.com/sep2/vite-plugin-taro/issues/49)）。

### 升级说明

从 `0.8.9` 升级到 `0.8.10`：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.10
```

运行时随插件自动升级到 `0.8.10`。已有项目先删除 `overrides` 或 `resolutions` 中为 VPT 添加的 Rolldown 条目；若直接依赖 Rolldown 仅用于 VPT，执行 `pnpm remove -D rolldown`。项目自身调用 Rolldown API 时保留所需直接依赖，VPT 使用 Vite 所属的编译器实例。重新安装依赖、重启开发服务器并重新构建应用。

H5 内置标签栏使用 `appJson.tabBar.list` 注册标签页。使用自定义 React 标签栏的项目同时设置 `appJson.tabBar.custom: true`，通过 `Taro.switchTab()` 切换已注册标签页，以保留页面实例与 React 状态。

## 0.8.9

### 变更

- e2ede48f：新增小红书 `xhs` 目标，支持 XHSML/SJS 模板、原生 API 与组件、CSS、共享及私有项目配置，以及 DevTools 和解释器热更新。构建输出声明 CommonJS 模块作用域；页面使用原生对象形式的初始数据，在 onLoad 阶段挂载 React。
- e2ede48f：开发模式按 Vite 项目根目录解析相对输出路径。
- 07e5004b：XHS 的动态导入代码保留在主包，通过 SystemJS 按需执行；其他目标沿用各自的自动分包策略。
- 9b8a6006：XHS 分享回调按页面或组件配置显式启用。

### 升级说明

从 `0.8.8` 升级到 `0.8.9`：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.9
```

运行时随插件自动升级到 `0.8.9`。现有目标保持原配置；安装后重启开发服务器并重新构建应用。

接入小红书时设置 `target: 'xhs'`、`renderer: 'template'`，通过 `projectConfigJson` 配置小红书 App ID，通过 `projectPrivateConfigJson` 配置本地开发者工具选项，并将构建目录导入小红书开发者工具。XHS 页面统一采用 `prerender: false`，在 onLoad 阶段挂载 React。动态导入保持延迟执行，相关代码计入主包体积。

需要小红书分享功能的页面按需设置 `enableShareAppMessage`、`enableShareChat` 或 `enableShareTimeline` 并提供对应回调；分享回调的配套要求遵循小红书平台规则。

## 0.8.8

### 变更

- 847f00b0：更新 Vite 至 `8.3.7`、Rolldown 至 `1.2.18`、Tailwind CSS 至 `4.3.5`、React 插件至 `^6.3.0`，同步构建工具与类型依赖。
- 847f00b0：更新小程序样式转换依赖 `@weapp-tailwindcss/postcss` 至 `4.0.2`。

### 升级说明

从 `0.8.7` 升级到 `0.8.8`，所有目标的应用同步更新插件、Vite 和 Rolldown：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.8 vite@8.3.7 rolldown@1.2.18
```

如项目在 overrides 或 resolutions 中固定了 Vite、Rolldown 版本，同步改为 `8.3.7` 和 `1.2.18`；引用直接依赖的 `$rolldown` 配置保持不变。运行时随插件自动升级到 `0.8.8`。安装后重启开发服务器并重新构建应用；小程序项目在开发者工具中重新编译。

## 0.8.7

### 修复

- 45d2bff3：升级 `@weapp-tailwindcss/postcss` 至 `4.0.1`，支持 Tailwind CSS `4.3.4` 的小程序变量初始化。
- 45d2bff3：转换 `var()` 嵌套回退值中的 px 单位，并保留透明混色中的动态透明度及其回退值。

### 升级说明

从 `0.8.6` 升级到 `0.8.7`，使用 Tailwind CSS 的小程序项目更新插件以应用样式转换修复：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.7
```

运行时随插件自动升级到 `0.8.7`。安装后重启开发服务器、重新构建应用，并在开发者工具中重新编译。

## 0.8.6

### 变更

- 784bfcae：更新 Vite 至 `8.3.6`、Rolldown 至 `1.2.16`、Tailwind CSS 至 `4.3.4`、React 插件至 `^6.2.1`，同步构建依赖。
- 784bfcae：更新 `@tarojs/shared` 至 `4.3.2`，配套运行时升级至 `0.8.6`。

### 升级说明

从 `0.8.5` 升级到 `0.8.6`，所有目标的应用同步更新插件、Vite 和 Rolldown：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.6 vite@8.3.6 rolldown@1.2.16
```

如项目在 overrides 或 resolutions 中固定了 Vite、Rolldown 版本，同步改为 `8.3.6` 和 `1.2.16`；引用直接依赖的 `$rolldown` 配置保持不变。运行时随插件自动升级到 `0.8.6`。完成安装后重启开发服务器并重新构建应用；小程序项目在开发者工具中重新编译。

## 0.8.5

### 修复

- 20f1a489：小程序开发模式通过压缩器保留 Fast Refresh 所需的函数与类名称，在保持压缩的同时输出 ES2018 兼容代码，修复同名类生成静态初始化块的问题（[#44](https://github.com/sep2/vite-plugin-taro/issues/44)）。
- 20f1a489：新增同名类的初始构建与增量补丁语法回归测试，验证 HOC 组件名称与 React Refresh 边界识别。

### 升级说明

从 `0.8.4` 升级到 `0.8.5`：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.5
```

运行时随插件自动升级到 `0.8.5`。小程序项目升级后完整重启 Vite 开发服务器，并重新编译开发者工具中的项目；生产构建保持原有配置。

开发模式保留打包后的函数与类名称。同名绑定会使用唯一名称，例如 `ReadableStream$1`；依赖精确 `.name` 值的业务代码应改用显式稳定标识。

## 0.8.4

### 新增与改进

- 274baa3c：新增淘宝小程序目标 `target: 'tb'`，复用支付宝 AXML 编译器、Taro API 与运行时，支持自动分包、原生组件及 React 自定义标签栏。
- 274baa3c、d5c1ee62：提供淘宝 HMR 传输，兼容开发工具省略 WebSocket 子协议的握手，同时保留令牌认证和 Host 校验。
- d5c1ee62：HMR 断线提示携带原生连接失败、错误和关闭详情，便于诊断连接问题。

### 升级说明

从 `0.8.3` 升级到 `0.8.4`：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.4
```

运行时随插件自动升级到 `0.8.4`。完成升级后完整重启 Vite 开发服务器，并重新编译开发者工具中的项目。

淘宝项目设置 `target: 'tb'`、`hmr.mode: 'interpreter'`，使用支付宝兼容的应用和项目配置，并在 `appJson` 中设置 `subPackageBuildType: 'shared'`。

`VptTarget` 新增 `'tb'`。穷举该类型的配置函数需增加淘宝分支；仅支持部分平台的应用应声明明确的目标联合类型，例如 `'wx' | 'zfb' | 'tt'`。

## 0.8.3

### 修复

- cf8d3603：配套运行时更新至 `0.8.3`，修复小程序开发模式中 React 元素被直接误传为宿主属性时的 Fiber 引用泄漏（[#42](https://github.com/sep2/vite-plugin-taro/issues/42)）。

### 升级说明

从 `0.8.2` 升级到 `0.8.3`：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.3
```

运行时随插件自动升级到 `0.8.3`。微信、支付宝、抖音项目重启开发服务器以加载新运行时；React 19、组件 props、children 与状态保留 HMR 保持兼容。

## 0.8.2

### 新增与改进

- 06e2281b：新增跨端 `virtual:taro/shared` 入口，提供与 Taro 运行时共享状态的 `@tarojs/shared` 工具函数和类型。
- 2f77e288：新增 `react` 配置，透传内置 `@vitejs/plugin-react` 选项，支持启用 React Compiler。
- 51521ea7：更新 Vite 至 `8.3.5`、Rolldown 至 `1.2.15`、core-js 至 `3.51.0`，React 与 React DOM 的 peer 依赖范围更新为 `^19.3.1`。

### 升级说明

从 `0.8.1` 升级到 `0.8.2`，同步更新应用的 React 和构建依赖：

```sh
pnpm add 'react@^19.3.1' 'react-dom@^19.3.1'
pnpm add -D --save-exact vite-plugin-taro@0.8.2 vite@8.3.5 rolldown@1.2.15
```

微信、支付宝、抖音与 H5 项目完成依赖升级后重新构建应用；运行时随插件自动升级到 `0.8.2`。已有组件、页面和渲染配置保持兼容。

需要启用 React Compiler 的项目，安装 `pnpm add -D 'oxc-transform-react@^0.152.0'`，并在现有 `vpt({ ... })` 中设置 `react: { compiler: true }`。其他 React 插件选项也通过此 `react` 配置传入。

## 0.8.1

### 变更

- fa2b4450：将 `@tarojs/shared` 从 `4.3.0` 升级至 `4.3.1`，与统一运行时使用的 Taro 版本保持一致。

### 升级说明

从 `0.8.0` 升级到 `0.8.1`：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.1
```

微信、支付宝、抖音与 H5 项目完成依赖升级后重新构建应用；运行时随插件自动升级到 `0.8.1`。

## 0.8.0

### 新增与改进

- 9fa90a01、15db5f26：微信、抖音新增原生 DOM 渲染链路，支持原生组件、事件与属性同步，并在 SDK 能力不可用时回退到模板渲染。
- 00abba00、054048ae：微信、抖音 DOM 模式支持 HTML 元素映射，保留语义样式、换行及点击事件。
- 4d15cdda、60465290、c863709e：统一页面挂载与原生生命周期衔接，支持 DOM 首屏预渲染和布局透明的微信 Page 根节点，复用首屏挂载状态并支持页面退出转场。
- ea96811a：抖音使用对象形式的页面初始数据，兼容共享页面配置中的预渲染声明。
- 0b39dbfa、b301d0d8：修复微信 ShareElement 转场 key 映射，并按显式配置转发 ScrollView padding。
- 63c09667、b5d472a5：支付宝自定义 tabBar 自动生成隐藏的原生占位组件；小程序 SystemJS 产物保留函数名称。

### 升级说明

从 `0.7.13` 升级到 `0.8.0`：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.0
```

默认渲染模式仍为 `template`。微信、抖音项目如需启用原生 DOM 渲染，在 `vpt({ ... })` 中设置 `renderer: 'dom'`；保留 `renderer: 'template'` 或省略该选项即可继续使用递归模板与 setData。支付宝继续使用模板渲染，H5 使用浏览器渲染。运行时随插件自动升级到同版稳定版本；现有应用的组件与页面配置接口保持兼容。

已使用 `0.8.0-beta.0` 的项目可使用上述命令切换到稳定版，渲染配置保持不变。

## 0.8.0-beta.0

### 新增与改进

- 9fa90a01、15db5f26：微信、抖音新增原生 DOM 渲染链路，支持原生组件、事件与属性同步，并在 SDK 能力不可用时回退到模板渲染。
- 00abba00、054048ae：微信、抖音 DOM 模式支持 HTML 元素映射，保留语义样式、换行及点击事件。
- 4d15cdda、60465290、c863709e：统一页面挂载与原生生命周期衔接，支持 DOM 首屏预渲染和布局透明的微信 Page 根节点，复用首屏挂载状态并支持页面退出转场。
- ea96811a：抖音使用对象形式的页面初始数据，兼容共享页面配置中的预渲染声明。
- 0b39dbfa、b301d0d8：修复微信 ShareElement 转场 key 映射，并按显式配置转发 ScrollView padding。
- 63c09667、b5d472a5：支付宝自定义 tabBar 自动生成隐藏的原生占位组件；小程序 SystemJS 产物保留函数名称。

### 升级说明

从 `0.7.13` 升级到 `0.8.0-beta.0`：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.0-beta.0
```

默认渲染模式仍为 `template`。微信、抖音项目如需启用原生 DOM 渲染，在 `vpt({ ... })` 中设置 `renderer: 'dom'`；保留 `renderer: 'template'` 或省略该选项即可继续使用递归模板与 setData。支付宝继续使用模板渲染，H5 使用浏览器渲染。运行时随插件自动升级到同版 beta；现有应用的组件与页面配置接口保持兼容。

## 0.7.13

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.7.12` 升级到 `0.7.13`：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.7.13
```

## 0.7.12

### 变更

- 4b22bb4f：构建依赖更新为 Vite `8.3.4` 和 Rolldown `1.2.13`，适配新版 Vite 的小程序样式热更新。

### 新增

- b3a63768、cb867c93：新增 `pages[].prerender`，支持在微信 glass-easel 页面的原生 `onLoad` 前提供首屏节点，用于 Skyline 共享元素转场等场景。默认关闭，配置方式见[页面预渲染](https://vpt.js.org/guides/configuration/#pagesprerender)。
- 9c1ab314：小程序热更新支持 `import.meta.hot.dispose()`，在模块替换前清理资源，避免原生监听器重复注册。

### 修复

- 93667c4e：修复微信 glass-easel 页面热更新后，后续真实页面生命周期可能被错误跳过的问题。
- 4b22bb4f：修复小程序 JavaScript 产物以行注释结尾时生成无效代码、导致模块无法加载的问题。

### 升级说明

从 `0.7.11` 升级到 `0.7.12`：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.7.12 vite@8.3.4 rolldown@1.2.13
```

Vite 与插件需使用同一版本的 Rolldown。pnpm 项目在 `pnpm-workspace.yaml` 的 `overrides` 中设置 `rolldown: 1.2.13`；npm / Bun 项目在 `package.json` 的 `overrides` 中设置 `"rolldown": "1.2.13"`；Yarn 项目在 `resolutions` 中设置 `"rolldown": "1.2.13"`。使用 `$rolldown` 引用直接依赖的覆盖项会随依赖升级。合并已有配置，若另有 Vite 版本覆盖，也需同步为 `8.3.4`。

## 0.7.12-beta.1

### 变更

- 4b22bb4f：Vite 依赖要求更新为 `8.3.4`，Rolldown 更新为 `1.2.13`，并适配新版 Vite 的小程序样式热更新；升级时需同步项目的构建依赖版本。

### 修复

- 4b22bb4f：修复小程序 JavaScript 产物以行注释结尾时生成无效代码、导致模块无法加载的问题。

### 升级说明

从 `0.7.12-beta.0` 升级到 `0.7.12-beta.1`：运行 `pnpm add -D --save-exact vite-plugin-taro@0.7.12-beta.1 vite@8.3.4 rolldown@1.2.13`。

Vite 与插件需要使用同一版本的 Rolldown。pnpm 项目在 `pnpm-workspace.yaml` 的 `overrides` 中设置 `rolldown: 1.2.13`；npm / Bun 项目在 `package.json` 的 `overrides` 中设置 `"rolldown": "1.2.13"`；Yarn 项目在 `package.json` 的 `resolutions` 中设置 `"rolldown": "1.2.13"`。已使用 `$rolldown` 引用直接依赖的覆盖项会随依赖升级。合并已有配置，若已固定 Vite 版本，也需将对应覆盖项同步更新为 `8.3.4`。

## 0.7.12-beta.0

### 新增

- b3a63768、cb867c93：新增 `pages[].prerender?: boolean`，默认关闭。开启后，微信 glass-easel 页面在原生数据工厂中同步生成 App/Page 初始视图，便于 Skyline `ShareElement` 在首帧找到目标节点；后续 `onLoad` 保留同一 React 实例、状态与事件。App 尚未就绪时保留原有异步初始化。
- 9c1ab314：小程序热更新支持 `import.meta.hot.dispose()`，在模块替换前执行资源清理，避免原生监听器重复注册。

预渲染要求宿主支持原生 Page 数据工厂：微信使用 glass-easel，路由监听要求基础库 3.5.5+，WebView 模式要求 3.8.12+。首次 React effects 可能早于原生 `onLoad`，依赖原生页面实例的操作应放在 `useLoad` / `useReady` 中。配置方式见[页面配置](https://vpt.js.org/guides/configuration/)与 [Skyline 指南](https://vpt.js.org/guides/skyline-mode/)。

### 修复

- 93667c4e：修复微信 glass-easel 页面热更新后，后续真实页面生命周期可能被错误跳过的问题；热更新保留原生页面实例和数据工厂，不重放生命周期。

### 升级说明

从 `0.7.11` 升级到 `0.7.12-beta.0`：运行 `pnpm add -D --save-exact vite-plugin-taro@0.7.12-beta.0`。

## 0.7.11

### 变更

- 04ef9b37、6294bab7：Vite、Rolldown 或 `vite-plugin-taro-runtime` 版本不匹配时改为输出兼容性警告，不再抛错阻止构建或开发服务器启动；运行时版本按 VPT 自身的发布版本检查。

### 修复

- a1ddbbd8：Rolldown 升级为 `1.2.12`，避免 macOS 文件监听器在监听路径未变化时被无谓重启并漏掉保存事件，改善小程序开发与监听构建的更新可靠性。

### 升级说明

从 `0.7.10` 升级到 `0.7.11`：运行 `pnpm add -D --save-exact vite-plugin-taro@0.7.11 vite@8.3.1 rolldown@1.2.12`。

**固定了 Rolldown 版本覆盖的项目**：pnpm 项目将 `pnpm-workspace.yaml` 中的 `overrides.rolldown` 更新为 `1.2.12`；npm / Bun 项目将 `package.json` 中的 `overrides.rolldown` 更新为 `1.2.12`；Yarn 项目将 `resolutions.rolldown` 更新为 `1.2.12`，使 Vite 与 VPT 使用同一版本。已使用 `$rolldown` 引用直接依赖的覆盖项无需改动。

## 0.7.10

### 变更

- 1d3a0f4c: Vite 依赖要求更新为 `8.3.1`，Rolldown 更新为 `1.2.11`；升级时需同步项目的构建依赖版本。
- 9790a683、d09e83fe: 微信、支付宝和抖音小程序的样式默认按 App 与页面拆分，不再将所有页面样式合并为全局样式；App 导入的样式全局生效，其余样式仅在引用它们的页面生效。开发与生产构建均遵循 Vite 的 `build.cssCodeSplit` 设置。
- 6d26fa6b: 小程序构建默认不再计算和显示 gzip 压缩体积。

### 修复

- 812de025: 修复部分页面热更新被误判为循环依赖，导致不必要的整包重编译和页面状态丢失的问题。
- 820e6a64、4012604c: 修复无实际变化的回调或持续快速编辑不断推迟小程序热更新的问题，更新不再等待编辑停止后才发布。
- dddbc265: 小程序热更新遇到原生 CSS 转换错误时保留受影响样式的最后有效版本，并继续更新有效 JavaScript 和其他样式，避免修复 CSS 后因更新中断而触发整包重编译；完整构建仍会报告并拒绝无效样式。
- f4c37fd4: 修复小程序开发服务快速重启后，开发者工具不再响应后续热更新的问题；新构建写入前不再提前删除现有产物，启动失败时保留旧文件（#33）。
- d059ca18: 修复微信小程序页面从临时语法错误中恢复后，热更新偶发触发整包重编译并丢失页面状态的问题（#34）。
- 9fc75d03: 修复小程序 `vite build --watch` 启动时清理开发者工具项目配置和本地偏好的问题。
- b7ffb919: 小程序开发构建的进度日志遵循 Vite 的 `logLevel`，在 `silent`、`warn` 或 `error` 级别下不再输出转换模块、渲染分块等进度信息。
- 4f8f8af0、da7d0e6b: 小程序热更新连接意外断开时提示恢复操作，完整重编译日志补充触发原因。

### 升级说明

从 `0.7.9` 升级到 `0.7.10`：运行 `pnpm add -D --save-exact vite-plugin-taro@0.7.10 vite@8.3.1 rolldown@1.2.11`。

**依赖跨页面全局样式的小程序需要调整**：页面及其依赖导入的样式不再自动影响其他页面。将需要全局共享的样式改为从 App 入口（如 `src/app.tsx`）导入；如需整体保留旧版行为，在 **Vite 顶层配置**中设置 `build: { cssCodeSplit: false }`，不要放入 `vpt()` 选项。H5 与原生组件自带样式不受此变更影响。

**统一构建依赖版本**：Vite 与插件需要使用同一版本的 Rolldown。pnpm 项目在 `pnpm-workspace.yaml` 的 `overrides` 中设置 `rolldown: 1.2.11`；npm / Bun 项目在 `package.json` 的 `overrides` 中设置 `"rolldown": "1.2.11"`；Yarn 项目在 `package.json` 的 `resolutions` 中设置 `"rolldown": "1.2.11"`。合并已有配置，若已固定 Vite 版本，也需将对应覆盖项同步更新为 `8.3.1`。

## 0.7.10-beta.1

### 变更

- 1d3a0f4c: Vite 依赖要求更新为 `8.3.1`，Rolldown 更新为 `1.2.11`；升级时需同步项目的构建依赖版本。

### 修复

- f4c37fd4: 修复小程序开发服务快速重启后，开发者工具不再响应后续热更新的问题；新构建写入前不再提前删除现有产物，启动失败时保留旧文件（#33）。
- b7ffb919: 小程序开发构建的进度日志遵循 Vite 的 `logLevel`，在 `silent`、`warn` 或 `error` 级别下不再输出转换模块、渲染分块等进度信息。

### 升级说明

从 `0.7.10-beta.0` 升级到 `0.7.10-beta.1`：运行 `pnpm add -D --save-exact vite-plugin-taro@0.7.10-beta.1 vite@8.3.1 rolldown@1.2.11`。

Vite 与插件需要使用同一版本的 Rolldown。pnpm 项目在 `pnpm-workspace.yaml` 的 `overrides` 中设置 `rolldown: 1.2.11`；npm / Bun 项目在 `package.json` 的 `overrides` 中设置 `"rolldown": "1.2.11"`；Yarn 项目在 `package.json` 的 `resolutions` 中设置 `"rolldown": "1.2.11"`。合并已有配置，若已固定 Vite 版本，也需将对应覆盖项同步更新为 `8.3.1`。

## 0.7.10-beta.0

### 变更

- 9790a683、d09e83fe: 微信、支付宝和抖音小程序的样式默认按 App 与页面拆分，不再将所有页面样式合并为全局样式；App 导入的样式全局生效，其余样式仅在引用它们的页面生效。开发与生产构建均遵循 Vite 的 `build.cssCodeSplit` 设置。
- 6d26fa6b: 小程序构建默认不再计算和显示 gzip 压缩体积。

### 修复

- 812de025: 修复部分页面热更新被误判为循环依赖，导致不必要的整包重编译和页面状态丢失的问题。
- 820e6a64、4012604c: 修复无实际变化的回调或持续快速编辑不断推迟小程序热更新的问题，更新不再等待编辑停止后才发布。
- dddbc265: 小程序热更新遇到原生 CSS 转换错误时保留受影响样式的最后有效版本，并继续更新有效 JavaScript 和其他样式，避免修复 CSS 后因更新中断而触发整包重编译；完整构建仍会报告并拒绝无效样式。
- 9fc75d03: 修复小程序 `vite build --watch` 启动时清理开发者工具项目配置和本地偏好的问题。
- 4f8f8af0、da7d0e6b: 小程序热更新连接意外断开时提示恢复操作，完整重编译日志补充触发原因。

### 升级说明

从 `0.7.9` 升级到 `0.7.10-beta.0`：运行 `pnpm add -D vite-plugin-taro@0.7.10-beta.0`。

**依赖跨页面全局样式的小程序需要调整**：页面及其依赖导入的样式不再自动影响其他页面。将需要全局共享的样式改为从 App 入口（如 `src/app.tsx`）导入；如需整体保留旧版行为，在 **Vite 顶层配置**中设置 `build: { cssCodeSplit: false }`，不要放入 `vpt()` 选项。H5 与原生组件自带样式不受此变更影响。

## 0.7.9

### 修复

- 82c3f01: 修复小程序开发模式下 `publicDir` 静态资源未复制到输出目录，导致图标等资源缺失的问题；开发启动和完整重建均会同步这些资源。
- fd58c56: 修复小程序页面在首次打开前完成热更新后，首次进入时仍渲染旧页面内容的问题。

### 升级说明

从 `0.7.8` 升级到 `0.7.9`：运行 `pnpm add -D vite-plugin-taro@0.7.9`。

## 0.7.8

### 修复

- 728c08e: 修复小程序开发模式下高阶组件名称被压缩后，React Fast Refresh 无法正确保留页面状态的问题。
- 46396c9: 修复微信开发者工具的项目配置在开发服务重启时被清理，导致后续热更新无法更新页面的问题。

### 升级说明

从 `0.7.7` 升级到 `0.7.8`：运行 `pnpm add -D vite-plugin-taro@0.7.8`。

## 0.7.7

### 修复

- 378387d: 修复抖音 iOS 环境中全局对象获取结果为 `undefined` 的问题。

### 升级说明

从 `0.7.6` 升级到 `0.7.7`：运行 `pnpm add -D vite-plugin-taro@0.7.7`。

## 0.7.6

### 修复

- 101e9b4: 小程序 `vite build --watch` 自动关闭微信、支付宝与抖音开发者工具的原生热重载，避免监听构建受到干扰；普通开发服务与单次构建不受影响。

### 升级说明

从 `0.7.5` 升级到 `0.7.6`：运行 `pnpm add -D vite-plugin-taro@0.7.6`。

## 0.7.5

### 变更

- 487e88e: 新增抖音小程序支持。
- f0b24f3: 小程序不再自动注入 Taro 的 `window`。

### 升级说明

从 `0.7.4` 升级到 `0.7.5`：运行 `pnpm add -D vite-plugin-taro@0.7.5`。

若小程序代码或依赖使用旧版自动注入的 Taro `window`，运行 `pnpm add vite-plugin-taro-runtime@0.7.5`，并在 Vite 顶层 `build.rolldownOptions.transform.inject` 中加入 `window: ['vite-plugin-taro-runtime/runtime/mini', 'window']`。H5 不受影响。

## 0.7.5-beta.1

### 修复

- 94a6ae8: 修复抖音小程序默认模板产生的重复属性编译警告。
- acbe3b0: 修复抖音小程序压缩构建后找不到分包模块的问题。

### 升级说明

从 `0.7.5-beta.0` 升级到 `0.7.5-beta.1`：运行 `pnpm add -D vite-plugin-taro@0.7.5-beta.1`。

## 0.7.5-beta.0

### 变更

- 487e88e: 新增抖音小程序支持。

### 升级说明

从 `0.7.4` 升级到 `0.7.5-beta.0`：运行 `pnpm add -D vite-plugin-taro@0.7.5-beta.0`，然后重启开发服务器。

## 0.7.4

### 更新内容

- 765a019: 新增 `polyfills` 选项，按需补充小程序缺失的 JavaScript / Web API；`URL` 和 `URLSearchParams` 不再由插件自动注入。
- 8a78bd0: 默认压缩小程序生产构建的全局样式，减小样式产物体积。
- 6a7536e: 修复支付宝小程序开发编译因动态导入而报错的问题。
- 79c51ac: 小程序生产构建不再将 `performance.now()` 替换为 `Date.now()`。

### 升级说明

从 `0.7.3` 升级到 `0.7.4`：运行 `pnpm add -D vite-plugin-taro@0.7.4`，然后重启开发服务。

- **使用 `URL` / `URLSearchParams` 的小程序（包括依赖中的用法）**：旧版的自动注入已移除。运行环境缺失这些 API 时，在 `vpt()` 选项中添加 `polyfills: ['web.url']`；仅需 `URLSearchParams` 时可选 `['web.url-search-params']`。无需另行安装 core-js。可通过裸 `URL` / `URLSearchParams` 或 `globalThis.URL` / `globalThis.URLSearchParams` 访问这些 API，无需额外配置。H5 不受此变更影响。
- **生产代码使用 `performance.now()` 的小程序**：确认运行环境提供该 API。若需保留旧版的替换行为，在 **Vite 顶层配置**添加 `define: { 'performance.now': 'Date.now' }`，并合并已有的 `define` 配置。

## 0.7.4-beta.0

### 更新内容

- 765a019: 新增小程序 `polyfills` 选项，可按需选择 core-js 模块补充 JavaScript / Web API，无需额外安装或手动导入。
- 8a78bd0: 小程序生产构建使用 Lightning CSS 压缩全局样式，减小样式产物体积。
- 6a7536e: 修复小程序原生代码块中的动态导入导致支付宝开发编译失败的问题。
- 79c51ac、65cecb6: 将 `performance.now` 兼容处理限定在开发服务中，并在非生产环境自动补充 `queueMicrotask`，避免影响生产环境原生 API。

### 升级说明

从 `0.7.3` 升级到 `0.7.4-beta.0`：运行 `pnpm add -D vite-plugin-taro@0.7.4-beta.0`，无需修改现有代码或配置。需要补充 URL API 时，在插件选项中添加 `polyfills: ['web.url']`，即可通过裸标识符或 `globalThis` 访问。本版本为 beta，建议先在测试项目验证。

## 0.7.3

### 更新内容

- 9a8fe85: 修复微信小程序 `vite build --watch` 重建输出目录后，开发者工具仍使用旧文件缓存的问题（#23）。
- 405d933: 微信和支付宝小程序支持 HTML 标签及 Taro DOM/BOM API，可直接使用 `document`、`window` 等名称。
- a817d8e: 补充 HTML 标签的默认显示样式，`span`、`a` 使用行内布局，表单元素使用相应行内块布局，`template`、`datalist` 默认隐藏；应用样式仍可覆盖。
- d499ab2: 小程序 JavaScript 输出使用固定文件名，共享代码放入 `common/`。

### 升级说明

从 `0.7.2` 或 `0.7.3-beta.2` 升级时，将 `vite-plugin-taro` 更新到 `0.7.3`，重启开发或监听命令，并在发布前执行一次完整构建。从 `0.7.3-beta.2` 升级无需修改代码或配置。

从 `0.7.2` 升级时，如有脚本直接引用旧的 `assets/*-<hash>.js`，请按新的输出目录结构调整；原生页面路由无需修改。微信监听构建仍需设置 `projectConfigJson.setting.compileHotReLoad: false`，不要在开发者工具打开项目时手动删除输出目录。

无需额外安装 HTML 插件；已有的 `span` 行内显示补丁可移除，字体、颜色和边框等样式仍由应用自行配置。

## 0.7.3-beta.2

### 更新内容

- a817d8e: 为小程序中的 HTML 标签补充共享显示默认值：`span`、`a` 使用行内布局，`button`、`input`、`textarea`、`progress` 使用行内块布局，`template`、`datalist` 默认隐藏。应用样式仍可覆盖这些默认值，不改变应用的层叠层顺序。

### 升级说明

从 `0.7.3-beta.1` 升级时，将 `vite-plugin-taro` 更新到 `0.7.3-beta.2` 并重新启动开发服务器。无需安装额外的 HTML 插件；已有的 `span` 行内显示补丁可移除，字体、颜色和边框等样式仍由应用自行配置。

## 0.7.3-beta.1

### 更新内容

- 405d933: 微信和支付宝小程序支持 HTML 标签及 Taro DOM/BOM API，可直接使用 `document`、`window` 等名称。
- d499ab2: 小程序 JavaScript 输出使用固定文件名，共享代码放入 `common/`；监听构建不再逐轮清空输出目录。

### 升级说明

从 `0.7.3-beta.0` 升级到 `0.7.3-beta.1` 后，请重启开发或监听命令，并在发布前执行一次完整构建。如有脚本直接引用旧的 `assets/*-<hash>.js`，请按新的输出目录结构调整。原生页面路由无需修改。

## 0.7.3-beta.0

### 修复与改进

- a281f91、9a8fe85: 修复微信小程序 `vite build --watch` 重建输出目录后，开发者工具仍使用旧文件缓存的问题（#23）。支付宝、单次构建及开发服务器 HMR 行为不变；监听构建失败时不会保留上一轮完整产物。

### 升级说明

从 `0.7.2` 升级到 `0.7.3-beta.0`：安装 `vite-plugin-taro@0.7.3-beta.0` 后重启监听命令。微信监听构建仍需设置 `projectConfigJson.setting.compileHotReLoad: false`；不要在开发者工具打开项目时手动删除输出目录。正式发布前请运行不带 `--watch` 的完整构建。

## 0.7.2

### 修复与改进

- 修复微信开发者工具点击「编译」后，小程序 HMR 出现补丁序号缺失和 `SocketTask.readyState is not OPEN` 的问题（#22）。

  - 新 App 在 Socket 打开后报告启动；若当前构建已发布过补丁，自动完整重建代码基线。
  - Socket 打开前跳过补丁执行，避免重放不完整的历史；仅在连接打开时发送报告。
  - 补丁应用失败时先请求完整重建，再关闭连接并停止后续补丁安装。
  - 补充启动恢复、Socket 生命周期及 Rolldown 增量补丁交付的回归测试。
- 同步依赖 `vite-plugin-taro-runtime@0.7.2`。

## 0.7.1

### 更新内容

- 将 Taro 运行时、React 渲染器及平台适配统一整合至 `vite-plugin-taro-runtime`。
- 使用静态 API 门面和显式 Hook 导出替代基于 Babel 的 API 转换。
- 修复 HMR 中 React Refresh 前置检查代码的处理。
- 新增 Vite 和 Rolldown 版本校验。
- 简化微信、支付宝模板，并为仓库示例补充支付宝支持。
- 移除未使用的钉钉 SDK 依赖。
- 脚手架生成的插件版本与脚手架自身发布版本保持一致。
- 扩展跨平台测试覆盖，并将发布流程迁移至 Changesets。

## 0.7.1-beta.2

### Patch Changes

- vite-plugin-taro-runtime@0.7.1-beta.2

Releases through 0.7.1-beta.1 are recorded in the [historical changelog](../../CHANGELOG.md).
