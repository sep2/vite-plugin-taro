# vite-plugin-taro-runtime

## 0.8.21

### 变更

- 65140eda：小程序 React Fast Refresh 后，`useRouter()` 保留各页面实例挂载时的路由参数，`useRouter(true)` 继续跟随当前页面。
- e5c58756：运行时升级至 Taro `4.4.0`，小程序的 `pxTransform` 保留输入的小数部分参与换算。新增 `vite-plugin-taro-runtime/runtime/raf` 入口，供小程序启动时使用 Taro 的动画帧调度器。
- e5c58756：H5 支持 `previewMedia`、`compressImage`、`getRecorderManager` 以及批量读写缓存等 API。
- 1b3210e6：H5 日历导出依赖 `ics` 更新至 `^3.14.1`。
- e5c58756：运行时要求 Node.js `>=22.13.0`。

### 升级说明

运行时随插件从 `0.8.20` 自动升级到 `0.8.21`。使用插件的项目请执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.21`。

直接依赖运行时的项目请执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.21`。如果 Node.js 版本低于 `22.13.0`，请先升级 Node.js。

## 0.8.20

### 变更

- 38eff1e9：H5 日历导出依赖 `ics` 更新至 `^3.14.0`。

### 升级说明

运行时随插件从 `0.8.19` 自动升级到 `0.8.20`。使用插件的项目请执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.20 vite@8.4.6`；直接依赖运行时的项目请执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.20`。

## 0.8.19

### 变更

- 299359a4：H5 日历导出依赖 `ics` 更新至 `^3.13.3`。

### 升级说明

运行时随插件从 `0.8.18` 自动升级到 `0.8.19`。使用插件的项目请执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.19 vite@8.4.5`；直接依赖运行时的项目请执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.19`。

## 0.8.19-beta.2

### 变更

- 299359a4：H5 日历导出依赖 `ics` 更新至 `^3.13.3`。

### 升级说明

运行时随插件从 `0.8.19-beta.1` 自动升级到 `0.8.19-beta.2`。使用插件的项目请执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.19-beta.2 vite@8.4.5`；直接依赖运行时的项目请执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.19-beta.2`。

## 0.8.19-beta.1

### 变更

本包无面向用户的变更。

### 升级说明

运行时随插件从 `0.8.19-beta.0` 自动升级到 `0.8.19-beta.1`。使用插件的项目请执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.19-beta.1`；直接依赖运行时的项目请执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.19-beta.1`。

## 0.8.19-beta.0

### 变更

- 5db9677c：H5 日历导出依赖 `ics` 更新至 `^3.13.0`。

### 升级说明

运行时随插件从 `0.8.18` 自动升级到 `0.8.19-beta.0`。使用插件的项目请执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.19-beta.0 vite@8.4.4`；直接依赖运行时的项目请执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.19-beta.0`。

## 0.8.18

### 变更

- fbbfd1d3：H5 视频播放依赖 `hls.js` 更新至 `^1.7.5`，日历导出依赖 `ics` 更新至 `^3.12.4`。
- cced8c18：小程序的 React 框架运行时仅加载 React 渲染器，修复开发服务器启动时尝试解析 `preact` 导致的构建失败。

### 升级说明

运行时随插件从 `0.8.17` 自动升级到 `0.8.18`。使用插件的项目请执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.18 vite@8.4.2`；直接依赖运行时的项目请执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.18`。

## 0.8.17

### 变更

本包无面向用户的变更。

### 升级说明

执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.17` 后，运行时会随插件从 `0.8.16` 自动升级到 `0.8.17`。直接依赖运行时的项目请执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.17`。

## 0.8.16

### 变更

- 818b0b68：H5 手势库 `hammerjs` 的依赖范围更新至 `^2.0.10`。

### 升级说明

运行时随插件从 `0.8.15` 自动升级到 `0.8.16`。使用插件的项目请执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.16 vite@8.4.1`；直接依赖运行时的项目请同步执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.16`。

## 0.8.15

### 变更

本包无面向用户的变更。

### 升级说明

运行时随插件从 `0.8.14` 自动升级到 `0.8.15`。执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.15` 即可；直接依赖运行时的应用请同步执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.15`。

## 0.8.14

### 变更

本包无面向用户的变更。

### 升级说明

运行时随插件从 `0.8.13` 自动升级到 `0.8.14`。执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.14` 即可；直接依赖运行时的应用请同步执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.14`。

## 0.8.13

### 变更

- b899295b：H5 手势库 `hammerjs` 的依赖范围更新至 `^2.0.9`。

### 升级说明

运行时随插件从 `0.8.12` 自动升级到 `0.8.13`。执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.13 vite@8.4.0` 即可；如果应用直接依赖运行时，请同时执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.13`。

## 0.8.12

### 变更

- 48f7c5ac：将 `abortcontroller-polyfill` 依赖范围更新为 `^1.7.8`。

### 升级说明

运行时随插件从 `0.8.11` 自动升级到 `0.8.12`。执行 `pnpm add -D --save-exact vite-plugin-taro@0.8.12` 即可；直接依赖运行时的应用请同步执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.12`。

## 0.8.11

### 变更

- cea2cc31：将内置 Taro 更新至 `4.3.3`，同步 React 渲染器、平台适配包和小程序生命周期补丁。

### 升级说明

从 `0.8.10` 升级到 `0.8.11`：运行时随插件自动升级。

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.11 vite@8.3.8
```

如果应用直接依赖运行时，执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.11`，使插件和运行时版本一致。重启开发服务器并重新构建应用。

## 0.8.10

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.8.9` 升级到 `0.8.10`：运行时随 `vite-plugin-taro@0.8.10` 自动升级。应用升级插件：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.10
```

如应用直接声明了运行时依赖，同步执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.10`。插件与运行时统一使用 `0.8.10`；安装后重启开发服务器并重新构建应用。插件的 Rolldown 依赖迁移按其升级说明执行。

## 0.8.9

### 变更

- e2ede48f：内置 `@tarojs/plugin-platform-xhs@1.2.2` 的运行时、React 组件和平台元数据，提供小红书平台导出，并将平台声明中的组件依赖定位到本包内置类型。

### 升级说明

从 `0.8.8` 升级到 `0.8.9`：运行时随 `vite-plugin-taro@0.8.9` 自动升级。应用升级插件：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.9
```

如应用直接声明了运行时依赖，同步执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.9`。插件与运行时统一使用 `0.8.9`；XHS 平台依赖由运行时提供。安装后重启开发服务器并重新构建应用。

## 0.8.8

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.8.7` 升级到 `0.8.8`：运行时随 `vite-plugin-taro@0.8.8` 自动升级。应用同步更新插件及其构建依赖：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.8 vite@8.3.7 rolldown@1.2.18
```

如应用直接声明了运行时依赖，同步执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.8`。插件与运行时统一使用 `0.8.8`，升级后重启开发服务器并重新构建应用。

## 0.8.7

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.8.6` 升级到 `0.8.7`：运行时随 `vite-plugin-taro@0.8.7` 自动升级。应用升级插件：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.7
```

如应用直接声明了运行时依赖，同步执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.7`。插件与运行时统一使用 `0.8.7`，升级后重启开发服务器并重新构建应用。

## 0.8.6

### 变更

- 784bfcae：内置 Taro 从 `4.3.1` 升级至 `4.3.2`，同步渲染器、平台适配包和运行时补丁。
- 784bfcae：节点克隆保留独立的 dataset 属性写入顺序，移除映射到同一 dataset 键的属性时恢复剩余属性的值。
- 784bfcae：更新 H5 依赖 hls.js 至 `^1.7.4`、tslib 至 `^2.9.1`。

### 升级说明

从 `0.8.5` 升级到 `0.8.6`：运行时随 `vite-plugin-taro@0.8.6` 自动升级。应用同步更新插件及其构建依赖：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.6 vite@8.3.6 rolldown@1.2.16
```

如应用直接声明了运行时依赖，同步执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.6`。插件与运行时统一使用 `0.8.6`，升级后重启开发服务器并重新构建应用。

## 0.8.5

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.8.4` 升级到 `0.8.5`：运行时随 `vite-plugin-taro@0.8.5` 自动升级。应用升级插件：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.5
```

如应用直接声明了运行时依赖，同步执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.5`。插件与运行时统一使用 `0.8.5`，升级后重启开发服务器并重新构建应用。

## 0.8.4

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.8.3` 升级到 `0.8.4`：运行时随 `vite-plugin-taro@0.8.4` 自动升级。应用升级插件：

```sh
pnpm add -D --save-exact vite-plugin-taro@0.8.4
```

如应用直接声明了运行时依赖，同步执行 `pnpm add --save-exact vite-plugin-taro-runtime@0.8.4`。插件与运行时统一使用 `0.8.4`，升级后重新构建应用。

## 0.8.3

### 修复

- cf8d3603：开发模式以 O(1) 检查过滤直接误传为宿主属性的 React 元素，阻止 Fiber 引用进入初始渲染和增量更新的原生数据（[#42](https://github.com/sep2/vite-plugin-taro/issues/42)）。
- cf8d3603：属性从普通值变为 React 元素时清除旧值，并在首次出现时提示属性名。检查保留 React 19 状态保留 HMR，生产构建保持原有逻辑。

### 升级说明

从 `0.8.2` 升级到 `0.8.3`：运行时随 `vite-plugin-taro@0.8.3` 自动升级。应用中如直接声明了运行时依赖，请同步执行：

```sh
pnpm add --save-exact vite-plugin-taro-runtime@0.8.3
```

插件与运行时统一使用 `0.8.3`，完成升级后重启开发服务器。开发态出现属性警告时，将用于渲染的 React 元素作为 children 传入，避免通过属性展开传给原生节点。

## 0.8.2

### 变更

- 51521ea7：更新 H5 依赖 Swiper 至 `12.2.0`、ics 至 `^3.12.1`、universal-router 至 `^9.2.1`；React 与 React DOM 的 peer 依赖范围更新为 `^19.3.1`。

### 升级说明

从 `0.8.1` 升级到 `0.8.2`：运行时随 `vite-plugin-taro@0.8.2` 自动升级。应用同步更新 React 和 React DOM：

```sh
pnpm add 'react@^19.3.1' 'react-dom@^19.3.1'
```

应用中如直接声明了运行时依赖，请同步执行：

```sh
pnpm add --save-exact vite-plugin-taro-runtime@0.8.2
```

插件与运行时统一使用 `0.8.2`，完成依赖升级后重新构建应用。

## 0.8.1

### 变更

- fa2b4450：内置 Taro 从 `4.3.0` 升级至 `4.3.1`，同步 Taro React 渲染器、平台适配包与运行时补丁。
- fa2b4450：节点插入在移动节点或消费 DocumentFragment 前校验引用节点，非法引用保持源树、目标树、事件索引及更新队列不变。

### 升级说明

从 `0.8.0` 升级到 `0.8.1`：运行时随 `vite-plugin-taro@0.8.1` 自动升级。应用中如直接声明了运行时依赖，请同步执行：

```sh
pnpm add --save-exact vite-plugin-taro-runtime@0.8.1
```

插件与运行时统一使用 `0.8.1`，完成依赖升级后重新构建应用。

## 0.8.0

### 新增与改进

- 90e73eb1、11f2847b、4d15cdda：提供页面渲染上下文、原生节点克隆委托及挂载与生命周期衔接，支撑微信、抖音 DOM 渲染。
- 16869643、e562c488：批量转发 React 样式更新；同级节点重排复用原生节点，保留 React 状态、ref 和事件。
- 767f5264、9ef5fbff、766a5fed：回调替换时保留原生事件订阅，使用 SDK 提供的事件目标数据，并优化子树事件索引清理。
- d0c458fb、981aab17、1308a145：按需生成 MutationObserver 记录，将模板序列化与属性分类限定在模板渲染链路。
- 6b291f21、d554043a、09611bce：按需分配样式与事件处理表，优化模板上下文查找，减少 DOM 模式下的分配与遍历。
- bc6e98df、96ee29ff：修复带厂商前缀的样式属性访问，以及移除未注册监听器时的事件处理。

### 升级说明

从 `0.7.13` 升级到 `0.8.0`：运行时随 `vite-plugin-taro@0.8.0` 自动升级，通常无需单独安装。应用中如直接声明了运行时依赖，请同步执行：

```sh
pnpm add --save-exact vite-plugin-taro-runtime@0.8.0
```

现有 Taro/React 组件调用方式保持兼容；请同时升级插件与运行时，使用同一稳定版本。

## 0.8.0-beta.0

### 新增与改进

- 90e73eb1、11f2847b、4d15cdda：提供页面渲染上下文、原生节点克隆委托及挂载与生命周期衔接，支撑微信、抖音 DOM 渲染。
- 16869643、e562c488：批量转发 React 样式更新；同级节点重排复用原生节点，保留 React 状态、ref 和事件。
- 767f5264、9ef5fbff、766a5fed：回调替换时保留原生事件订阅，使用 SDK 提供的事件目标数据，并优化子树事件索引清理。
- d0c458fb、981aab17、1308a145：按需生成 MutationObserver 记录，将模板序列化与属性分类限定在模板渲染链路。
- 6b291f21、d554043a、09611bce：按需分配样式与事件处理表，优化模板上下文查找，减少 DOM 模式下的分配与遍历。
- bc6e98df、96ee29ff：修复带厂商前缀的样式属性访问，以及移除未注册监听器时的事件处理。

### 升级说明

从 `0.7.13` 升级到 `0.8.0-beta.0`：运行时随 `vite-plugin-taro@0.8.0-beta.0` 自动升级，通常无需单独安装。应用中如直接声明了运行时依赖，请同步执行：

```sh
pnpm add --save-exact vite-plugin-taro-runtime@0.8.0-beta.0
```

现有 Taro/React 组件调用方式保持兼容；请同时升级插件与运行时，使用同一 beta 版本。

## 0.7.13

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.7.12` 升级到 `0.7.13`：运行时随 `vite-plugin-taro@0.7.13` 自动升级。

## 0.7.12

### 新增

- 21a496b2、978a8ead：预渲染页面在原生 `onLoad` 中复用已准备的页面实例，保留首次渲染的 React 状态、节点和事件绑定。

### 修复

- 3795c2db：小程序 `tap` 事件采用 React 离散事件优先级，及时处理点击触发的状态更新。
- 90572cab：H5 运行时的 Swiper 升级至 `12.1.2`，修复原型污染漏洞 CVE-2026-27212（GHSA-hmx5-qpq5-p643）。

### 升级说明

从 `0.7.11` 升级到 `0.7.12`：运行时随 `vite-plugin-taro@0.7.12` 自动升级。

## 0.7.12-beta.1

### 修复

- 90572cab：将 H5 运行时的 Swiper 升级至 `12.1.2`，修复原型污染漏洞 CVE-2026-27212（GHSA-hmx5-qpq5-p643）。

### 升级说明

从 `0.7.12-beta.0` 升级到 `0.7.12-beta.1`：运行时随 `vite-plugin-taro@0.7.12-beta.1` 自动升级，无需单独安装。

## 0.7.12-beta.0

### 新增

- 21a496b2、978a8ead：支持预渲染页面在原生 `onLoad` 中复用已准备的路由身份，避免重复挂载 React 页面，保留首次渲染的状态、节点和事件绑定。

### 升级说明

从 `0.7.11` 升级到 `0.7.12-beta.0`：运行时随 `vite-plugin-taro@0.7.12-beta.0` 自动升级，无需单独安装。

## 0.7.11

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.7.10` 升级到 `0.7.11`：运行时随 `vite-plugin-taro@0.7.11` 自动升级，无需单独操作。

## 0.7.10

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.7.9` 升级到 `0.7.10`：运行时随 `vite-plugin-taro@0.7.10` 自动升级，无需单独操作。

## 0.7.10-beta.1

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.7.10-beta.0` 升级到 `0.7.10-beta.1`：运行时随 `vite-plugin-taro@0.7.10-beta.1` 自动升级，无需单独操作。

## 0.7.10-beta.0

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.7.9` 升级到 `0.7.10-beta.0`：运行时随 `vite-plugin-taro@0.7.10-beta.0` 自动升级，无需单独操作。

## 0.7.9

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.7.8` 升级到 `0.7.9`：运行时随 `vite-plugin-taro@0.7.9` 自动升级，无需单独操作。

## 0.7.8

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.7.7` 升级到 `0.7.8`：运行时随 `vite-plugin-taro@0.7.8` 自动升级，无需单独操作。

## 0.7.7

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.7.6` 升级到 `0.7.7`：运行时随 `vite-plugin-taro@0.7.7` 自动升级，无需单独操作。

## 0.7.6

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.7.5` 升级到 `0.7.6`：运行时随 `vite-plugin-taro@0.7.6` 自动升级，无需单独操作。

## 0.7.5

### 变更

- 24eb74a: 新增抖音小程序支持。

### 升级说明

从 `0.7.4` 升级到 `0.7.5`：运行时随 `vite-plugin-taro@0.7.5` 自动升级，无需单独操作。

## 0.7.5-beta.1

### 变更

本包无面向用户的变更。

### 升级说明

从 `0.7.5-beta.0` 升级到 `0.7.5-beta.1`：运行时随 `vite-plugin-taro@0.7.5-beta.1` 自动升级，无需单独操作。

## 0.7.5-beta.0

### 变更

- 24eb74a: 新增抖音小程序支持。

### 升级说明

从 `0.7.4` 升级到 `0.7.5-beta.0`：通常随插件自动升级；直接依赖本包的项目运行 `pnpm add vite-plugin-taro-runtime@0.7.5-beta.0`。

## 0.7.4

### 更新内容

本包无面向用户的变更。

### 升级说明

从 `0.7.3` 升级到 `0.7.4` 时，运行时随 `vite-plugin-taro@0.7.4` 自动安装，无需单独操作。若项目直接依赖本包，运行 `pnpm add vite-plugin-taro-runtime@0.7.4`。插件配置的迁移请参阅 `vite-plugin-taro` 的升级说明。

## 0.7.4-beta.0

### 更新内容

- f4bc02c: 修复 App 根节点初始化过早缓存组件别名，导致平台组件定义未完整生效的问题。

### 升级说明

从 `0.7.3` 升级到 `0.7.4-beta.0` 无需修改代码或配置；通常随 `vite-plugin-taro@0.7.4-beta.0` 自动升级。若项目直接依赖本包，请同步更新至 `vite-plugin-taro-runtime@0.7.4-beta.0`。本版本为 beta，建议先在测试项目验证。

## 0.7.3

### 更新内容

- 405d933: 提供微信和支付宝小程序 HTML 标签所需的运行时支持。

### 升级说明

运行时随 `vite-plugin-taro@0.7.3` 自动安装，无需单独升级。从 `0.7.2` 或 `0.7.3-beta.2` 升级到 `0.7.3` 无需修改运行时代码或配置；插件的升级注意事项请参阅 `vite-plugin-taro` 的升级说明。

## 0.7.3-beta.2

### 更新内容

本包无面向用户的变更。

### 升级说明

无需额外操作。从 `0.7.3-beta.1` 升级到 `0.7.3-beta.2` 无需修改代码或配置。

## 0.7.3-beta.1

### 更新内容

- 405d933: 提供微信和支付宝小程序 HTML 标签所需的运行时支持。

### 升级说明

无需额外操作。从 `0.7.3-beta.0` 升级到 `0.7.3-beta.1` 无需修改代码或配置。

## 0.7.3-beta.0

### 更新内容

本包无面向用户的变更。

### 升级说明

运行时随 `vite-plugin-taro@0.7.3-beta.0` 自动安装，无需单独升级。从 `0.7.2` 升级到 `0.7.3-beta.0` 无需修改运行时代码或配置；插件的微信监听构建注意事项请参阅 `vite-plugin-taro` 的升级说明。

## 0.7.2

### 更新内容

- 与 `vite-plugin-taro`、`create-vite-taro` 固定版本组同步升级至 `0.7.2`。
- 本包运行时实现无改动；小程序 HMR 启动恢复修复位于 `vite-plugin-taro`。

## 0.7.1

### Patch Changes

- Introduce the unified `vite-plugin-taro-runtime` package, consolidating the patched Taro runtime, React renderer, framework integration, and WX, Alipay, and H5 entries.
- Provide canonical runtime and type exports for plugin consumers.
- Remove the unused DingTalk SDK dependency.

## 0.7.1-beta.2

No changes in this release.

Releases through 0.7.1-beta.1 are recorded in the [historical changelog](../../CHANGELOG.md).
