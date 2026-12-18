---
title: 热更新实现原理
description: vpt 如何通过原生补丁、解释器或完整重建更新微信开发项目。
---

vpt 的微信热更新不是浏览器 HMR 的直接移植。它提供三种开发更新模式：

- `devtools` 把原生 JavaScript 补丁写入 `dist/wx`，借助开发者工具重新执行 Page 入口，更新原有 Taro/React 页面；
- `interpreter` 通过 Vite 已有 WebSocket 推送源码，由 App 中的 Sval 安装模块实现，不重新注册 Page；
- `rebuild` 不交付增量补丁，每次有效源码变化都让 Rolldown 写出完整原生项目并重启 App。

`devtools` 与 `interpreter` 共享补丁序号、模块图更新、React Refresh、样式事务、确认和完整构建恢复，只改变补丁如何到达并安装到存活的 App 运行时。一次开发服务器只选择一种模式，更新路径中没有逐补丁模式判断。

使用方法和常见问题参见[开发热更新](/guides/hot-module-replacement/)。本页解释内部设计。

## 先区分三种变化

微信开发期间会发生三种容易混淆的事情：

| 变化 | 被替换的内容 | 状态结果 |
| --- | --- | --- |
| 模块热更新 | App 内存中的部分 JavaScript 模块 | App 和兼容的 React 组件状态保留 |
| 开发者工具重新执行 Page 入口（仅 `devtools`） | Page JavaScript 注册代码 | glass-easel 保留原生 Page 实例，不重放页面生命周期 |
| 完整构建 | 整个 `dist/wx` 代码基线和 App 运行环境 | 所有运行时状态重置 |

`devtools` 的成功更新通常同时包含前两项，但重新执行入口不等于销毁并重建原生页面。`interpreter` 只执行第一项。`rebuild` 对每次有效变化都直接执行第三项。

在补丁模式中，完整构建是恢复手段。只要局部替换无法证明安全，vpt 就生成新基线并允许开发者工具重启 App。

## 微信环境决定了什么

### 新代码需要环境允许的执行机制

小程序不能把网络收到的源码交给 `eval()` 或 `Function()`。`devtools` 因此先把补丁写入 `dist/wx`，由微信开发者工具编译为原生 JavaScript。`interpreter` 则把源码当作数据交给 Sval 的解析器和解释执行器，不调用动态代码生成 API。

解释器只存在于开发运行时。生产构建仍然全部是开发者工具可编译的静态项目文件。

### `devtools`：改了哪个文件，决定重载多大范围

开发者工具根据发生变化的文件及其已有依赖关系决定如何重载：

- 根入口 `app.js` 或 `app.wxss` 变化，会重建整个 App 运行环境；
- Page 已经直接依赖的 JavaScript 文件变化，可以只重新执行 Page；
- 页面开始重载后才动态发现的新依赖，不能反过来改变这次重载范围。

所以，每个 Page 入口必须从第一次构建起就包含一个字面量依赖：

```js
require('../../hmr/patches.js')
```

路径按页面位置生成，但所有页面最终指向同一个 `hmr/patches.js`。

### React 状态只能存在于没有被销毁的树中

React Refresh 不会把状态序列化后重建。它只能更新仍然存活的 React 树。vpt 必须避免普通更新重启 App，并把模块运行时放在 App 共享的微信全局环境中，而不是放在会被重新执行的 Page 中。

## 初始构建：先注册，按需执行

一个 Vite 项目只启动一个 Rolldown `DevEngine`。在 `devtools` 和 `interpreter` 模式里，原生入口、框架和运行时先构成启动代码。App 和 Page 的组件作为动态导入目标进入同一张模块图。这里的动态边用于让编译器发现应用模块，原生入口依然可以同步注册。

```text
DevEngine
  ├─ 启动代码 → 原生入口、框架、运行时、组件 ID
  ├─ renderPatch（初始）→ 主包和分包的模块工厂
  └─ renderPatch（更新）→ 变化的工厂和新依赖
                                ↓
                      App 共享的 DevRuntime
```

模块工厂是 Rolldown 生成的函数。**注册工厂只记录怎样执行模块，不运行模块里的业务代码。** 运行时分别保存工厂和已执行模块的导出。

1. 主机从启动代码的模块图读取组件 ID，把同一层的动态入口合并为一次 `renderPatch` 请求。Rolldown 一并返回静态依赖。发现下一层动态入口时，主机会告诉编译器已经提供了哪些模块。
2. `hmr/base.js` 登记模块关系和主包工厂。分包使用相同的依赖归属和容量规划规则，把工厂放入各自的 `common/vpt-factories.js`。每个模块体只出现在一个初始文件里。
3. 分包 Page 的同步加载器先用原生 `require` 注册本包工厂。动态导入缺少工厂时，运行时沿静态依赖查找所需的包，使用字面量路径的 `require.async` 并行加载。同一个包的并发请求共享一次加载。
4. App、Page、静态引用和动态导入都通过 Rolldown 的模块缓存取值。需要首次执行时，`initModule(id)` 使用当前工厂；已经执行且未失效的依赖直接复用原有导出。

例如，尚未打开的页面引用了 `price.ts`。连续修改两次价格计算并收到两次确认之后，页面和 `price.ts` 都可以仍然没有执行。首次打开页面时，原来的页面工厂会调用最新的价格计算工厂。即使这时才加载分包，Rolldown 也会根据生成版本拒绝用旧工厂覆盖新工厂。这个顺序同样适用于 [首次动态导入](https://github.com/sep2/vite-plugin-taro/issues/32)。

## 一次保存如何交付

### 编译和累计交付

完整构建生成一个 `buildId`，App 用 `hmr/info.js` 中的地址连接 Vite WebSocket，并发送 `startup` 报告。

每次更新时，主机用 Rolldown 报告的 `staleIds` 请求需要重新生成的工厂，并保留 `changedIds` 供 App 判断哪些已执行模块受影响。每个已输出的模块都有完整的静态依赖。Rolldown 遇到已输出的依赖时就停止向下遍历；即使失效模块藏在未修改的父模块下面，它也会作为独立的请求目标重新生成。主机先完成样式转换和原生样式写入，再给新补丁分配连续序号 `seq`，把它和此前尚未确认的补丁一起发布。

例如，App 已确认第 3 份补丁。主机发布第 4 份后，在收到确认前又生成了第 5 份，就一起发送 `[4, 5]`。如果 App 错过第 4 份，它仍能一次装好两份；如果已经应用第 4 份，它只安装第 5 份。

### 两种交付方式

`devtools` 在同目录写完临时文件后，原子替换 `hmr/patches.js`。重新执行的 Page 在加载页面配置之前调用 `applyPatches()`。多个 Page 读取同一份文件时，只有首次应用会运行工厂注册代码并发送确认。

`interpreter` 通过 Vite WebSocket 向当前 App 发送相同的注册代码，由 App 内的 Sval 执行。整个过程不需要重新注册 Page。

### 查找可以接受更新的位置

运行时先核对构建身份，跳过已应用的序号，再按顺序安装本批所有新工厂。它合并这些补丁的 `changedIds`，只执行一次更新传播和边界刷新。

对于每个已经执行过的变化模块，运行时沿“谁导入了它”向上查找：

- 遇到调用过 `import.meta.hot.accept()` 的模块，就把它作为更新边界；
- 尚未执行过的变化模块无需立即处理，新实现会在第一次导入时生效；
- 如果走到顶层仍找不到更新边界，局部替换不安全；
- 如果传播路径形成循环，运行时也放弃局部替换。

React 项目的更新边界通常由 `@vitejs/plugin-react` 生成，vpt 不另造组件边界。

找到边界后，运行时：

1. 确认每个受影响模块都有可执行的新实现；
2. 保存旧边界注册的接受回调；
3. 在执行任何新模块之前，一次性清除整个受影响集合的旧缓存；
4. 用最新实现重新执行边界；
5. 把最新导出交给旧边界的接受回调。

统一清除缓存可以防止一个新边界读到另一个受影响模块的旧导出。遍历成本与本次实际触及的模块和引用关系成正比，即 `O(V + E)`。

### 确认与恢复

应用完成后，App 发送 `{ kind: 'applied', buildId, seq }`，其中 `seq` 是已连续应用的最后一个序号。主机收到当前 App 的确认后，清除该序号及以前的补丁。确认只用于清理历史，下一次发布可以立即进行。App 内所有页面共享已安装的工厂。

## React Refresh 如何保留组件状态

组件签名、组件家族和边界兼容性仍由 `@vitejs/plugin-react` 与 React Refresh 判断。vpt 只适配它们对浏览器环境的假设：

1. 为 React Reconciler 添加 Refresh 运行时的静态导入，在渲染器注册前完成初始化；
2. 在 Refresh 运行时模块末尾调用 `injectIntoGlobalHook(globalThis)`，把 React DevTools Hook 安装到 JavaScript 全局对象；
3. 通过仅在小程序开发模式启用的 `define`，把 Refresh 的四个 `window.*` 协议属性映射到 `globalThis.*`。运行时与生成的组件边界共享同一个全局对象，不移除边界的前置检查。

前置初始化编译后为：

```js
injectIntoGlobalHook(globalThis);
globalThis.$RefreshReg$ = () => {};
globalThis.$RefreshSig$ = () => (type) => type;
```

小程序入口和开发运行时通过原生 `require()` 加载同一个 `common/vpt-global.js`。小程序文件的目录和分包归属确定后，输出层才计算相对路径。HMR 补丁直接从已经启动的运行时取得同一个全局对象。

映射仅覆盖 `$RefreshReg$`、`$RefreshSig$`、`__registerBeforePerformReactRefresh` 和 `__getReactRefreshIgnoredExports`。VPT 不会创建或整体替换 `window`；普通 `window`、`typeof window`、`window.document` 以及局部声明的 `window` 保持原有语义。生产构建和 H5 不启用这些映射。

边界兼容时，React Refresh 在原有 React 树上更新组件，所以 Hook 状态得以保留。组件类型、Hook 顺序或导出形状不兼容时，Refresh 可以重新挂载局部组件；如果边界主动使本次模块更新失效，运行时会请求完整构建。

vpt 不读取或序列化 React 内部的渲染树，不复制 Hook 状态，也不创建第二棵 React 树。

## `devtools` 如何保留微信页面

微信开发者工具把执行 Page 脚本和替换原生实例分成两步。第一步重新执行 Page 入口，读取 `hmr/patches.js` 并注册页面配置。React Refresh 在原有树上应用更新，Taro 仍持有挂载时的原生 Page。

在基础库 3.18.2 中，开发者工具随后会调用 App Service 的私有方法 `hotUpdatePage(route, webviewId)` 替换 glass-easel 根节点。此时页面栈指向新实例，而屏幕仍显示原来的树，输入事件无法送达 React。

微信 `devtools` 会话启动时，`retainWxPages` 在提供该方法的引擎上接管这一步。它按 `webviewId` 找到具体实例，通过 `groupUpdates` 确认 glass-easel，再用 `$taroPath` 中的路由和 `$vptPage` 标识确认该实例由 VPT 挂载。仅当两者都匹配时保留原生根节点，其余请求交给微信引擎处理。同一路由多次入栈时，每个实例独立判断。

共享的 `injectPageHmr` 对已挂载的 glass-easel 页面直接复用静态配置。热注册保留当前实例及其事件绑定；真实导航仍按正常顺序执行卸载、创建和加载，`prerender: true` 的数据工厂在创建新实例时运行。使用 exparser 的页面则通过生命周期和原生数据快照交接状态。

## 样式如何更新

WXSS 内容不通过 JavaScript 模块的更新边界交付。完整构建和增量补丁共用一个 WX 样式插件和同一种样式事务：

1. Tailwind 扫描器把已有候选文件和编译依赖登记到 Rolldown；相关文件变化时，Rolldown 重新转换对应 Tailwind 入口；
2. 入口复用自己的增量生成器，得到新的浏览器 CSS 和同一代原始类名集合；编译依赖变化时才重建生成器；
3. Vite 继续执行 PostCSS、CSS Modules 和预处理器转换，vpt 在内置 `vite:css-post` 序列化浏览器 HMR 模块前记录最终模块 CSS；
4. 主机从 Rolldown 的 `registerGraph` 读取本次交付的依赖行，按会话模块编号比较静态和动态导入的顺序。当依赖关系、CSS 内容或 Tailwind 候选集合变化时，按 `build.cssCodeSplit` 投影 Rolldown 当前模块图：开启时分别选择 App 和每个页面仍然可达的 CSS，页面排除 App 已拥有的样式；关闭时按 App、配置页面顺序合并所有可达样式并去重，页面样式保持为空；
5. 分别转换、压缩 App 与页面 WXSS，仅在 App 样式中加入 HTML 显示默认值；
6. 用所有存活入口的 Tailwind 类名并集转换同一事务中的最终 JavaScript；
7. 逐个原子替换转换成功且内容发生变化的 `assets/global.wxss` 和页面 WXSS，写入全部成功后再发布 JavaScript 补丁。

Tailwind 生成器只负责编译入口，不拥有补丁发布。它在入口存活期间保留增量扫描缓存；候选文件变化由 Rolldown 触发入口转换，新增和删除类名都会更新同一个权威集合。vpt 不在发布事务中重新扫描项目，不重复执行 Vite CSS 预处理，不绕过 Vite 读取物理样式文件，也不从 WXSS 反向解析类名。

仅修改 JavaScript 逻辑时，主机复用已发布样式的类名集合，直接转换本次补丁，跳过样式图遍历和样式写入。

增量更新不会改写根目录的 `app.wxss`。它始终导入 `assets/global.wxss`；开启 `build.cssCodeSplit` 时，App 样式更新只替换后者，页面样式更新则写入对应的页面 WXSS；关闭时，所有应用样式更新都写入全局文件。vpt 先写入转换成功的 WXSS，再发布已经用当前类名集合转换过的 JavaScript 补丁。发布前仅把补丁中的 Vite 浏览器 CSS 字符串置空；模块工厂、CSS Modules 导出、`changedIds` 和补丁序号保持不变。每个文件分别比较最终字节，未变化的文件不会重写；删除页面样式导入会写入空内容，清除旧规则。若后续文件写入失败，JavaScript 不会交付；重试跳过已成功写入的文件。

HMR 的原生 CSS 转换或压缩失败时，vpt 只报告输出文件名和错误，不抛出该 CSS 错误，也不发布失败或部分处理的 CSS；对应文件继续使用上次成功的样式，有效 JavaScript 和其他正常样式继续交付。若尚无成功结果，则跳过该文件。失败的源 CSS 不会被缓存为成功结果，下次更新仍会重试；修复后恢复正常转换和发布。JavaScript 仍使用当前 Tailwind 类名集合，因此修复前可能暂时出现样式缺失或不匹配，但不会因丢弃已分配序号的补丁而触发序号缺口和状态重置。此策略不吞掉 Vite / Tailwind 编译错误、JavaScript 转换错误或文件写入错误。

生产构建和 `rebuild` 模式在最终输出阶段严格检查样式转换和压缩结果。原生自定义组件的样式独立输出。

## 什么时候执行完整构建

以下情况会建立新的磁盘基线：

- Rolldown 要求完整刷新，或运行时找不到可接受的边界；
- 补丁有序号缺口、工厂安装或执行失败、补丁发布失败；
- 已经发布过补丁后，新 App 通过 `startup` 报告启动。例如在开发者工具中点击「编译」时，新 App 内存中没有上一个 App 已安装的工厂。

主机串行处理构建、交付和运行时报告。同一次重建期间的重复请求只触发一次构建。完整代码、分包、样式和项目文件就绪后，主机通知旧运行时关闭连接，重置补丁文件，写入新的 `hmr/info.js`，最后更新带构建标记的 `app.wxss`。这个文件的变化让微信开发者工具重新启动 App。新会话从序号 0 开始。

`rebuild` 使用 Rolldown 的 `rebuildStrategy: 'always'`。每次有效变化都写出完整项目，最后更新 App 样式标记。它使用常规分块输出，应用状态随 App 重启而重置。
