# ch10 Vite 插件机制（预计 70 分钟）

## 本章目标

1. 说清 Vite 插件与 Rollup/Rolldown 插件的关系。
2. 掌握常用钩子的执行时机与顺序。
3. 亲手写四种插件：虚拟模块、HTML 注入、dev 中间件、构建期代码改写。
4. 会用 `vite-plugin-inspect` 观察插件管线。
5. 知道 `enforce` / `apply` 什么时候用。

## 前置

完成 ch09。

## 一、插件是什么

Vite 插件就是一个带 `name` 和若干钩子函数的对象：

```ts
export function myPlugin(): Plugin {
  return {
    name: 'my-plugin',      // 必填，用于日志与去重
    enforce: 'pre',         // 可选：排序
    apply: 'build',         // 可选：只在 build / serve 生效
    transform(code, id) {   // 钩子
      return code
    },
  }
}
```

Vite 的插件接口**兼容 Rollup 的钩子**（Vite 8 下是 Rolldown），所以：

- 纯构建相关的 Rollup 插件大多能直接用。
- Vite 额外提供 dev 专用钩子（`configureServer`、`transformIndexHtml`、`handleHotUpdate` 等）。

## 二、钩子执行顺序与用法

| 顺序 | 钩子 | 作用 | 触发频率 |
| --- | --- | --- | --- |
| 1 | `config` | 修改配置（可返回新配置） | 启动时 1 次 |
| 2 | `configResolved` | 配置定稿，只读 | 启动时 1 次 |
| 3 | `configureServer` | 仅 dev：挂中间件 | 仅 dev 启动时 1 次 |
| 4 | `options` | 调整打包器输入选项 | 构建开始前 |
| 5 | `buildStart` | 构建开始，初始化状态 | dev 启动 / 每次 build 1 次 |
| 6 | `resolveId` | 模块解析（谁是虚拟模块、往哪找） | 每个模块 |
| 7 | `load` | 读取模块内容（虚拟模块在这里返回源码） | 每个模块 |
| 8 | `transform` | 转译（TS、Vue、你的改写） | 每个模块 |
| 9 | `transformIndexHtml` | 处理 index.html | 每个 HTML 入口 |
| 10 | `renderChunk` | 每个 chunk 生成后（构建期） | 仅 build，每个 chunk |
| 11 | `generateBundle` | 产物写盘前（构建期） | 仅 build，每次构建 1 次 |
| 12 | `closeBundle` | 收尾 | 构建结束 / dev 服务器关闭时 |

排序规则：

1. `enforce: 'pre'` 的插件排最前
2. 普通插件按数组顺序
3. `enforce: 'post'` 排最后
4. Vite 内置插件穿插其中（`@vitejs/plugin-vue` 属于普通插件）

单个钩子还可以写成 `{ order: 'pre' | 'post', handler }`，只调整这一个钩子的位置，不影响同一插件的其他钩子。下面按调用顺序逐个说明每个钩子的时机、最小示例，以及插件专栏里的完整案例。

### 1. `config`

```ts
config(config, env) {
  // env.command: 'serve' | 'build'；env.mode: 当前 mode
  if (env.command === 'build') {
    return {
      build: { sourcemap: true }, // 返回配置片段，Vite 会与已有配置深合并
    }
  }
}
```

读取 `vite.config` 之后、配置最终定稿之前，按插件顺序依次调用，返回的片段会合并进配置。dev 和 build 都会执行。

::: details 插件示例（2）

- [07 多租户 / 多品牌差异化构建](../plugins/code-transform/03-tenant-build.md)：按 `TENANT` 读取租户配置并注入 `define` 常量
- [12 MPA 按入口注入不同标签](../plugins/html-injection/03-mpa-entry.md)：构建时注册 `index` / `admin` 多入口

:::

### 2. `configResolved`

```ts
configResolved(config) {
  // 只在这里拿最终值：root、mode、command、plugins 都已确定
  root = config.root
}
```

所有插件的 `config` 合并、Vite 补齐默认值后调用一次。参数是只读的最终配置，不能返回新配置；后续钩子需要 `root` / `mode` 等值时就先保存在这里。

::: details 插件示例（5）

- [02 编译期版本、Git 与环境常量](../plugins/code-generation/02-build-constants.md)：读取最终 `mode` 与 `root`，为虚拟模块收集构建信息
- [01 自动生成客户端、路由数据与 i18n](../plugins/code-generation/01-generated-modules.md)：保存 `root`，定位项目内的 JSON 输入
- [03 组件自动注册与约定式路由](../plugins/code-generation/03-auto-discovery.md)：保存 `root`，扫描目录生成约定式模块
- [04 大体积静态数据按需导出](../plugins/code-generation/04-on-demand-data.md)：保存 `root`，按需读取数据集文件
- [9 API 自动导入与组件按需引入](../plugins/auto-import/01-auto-import.md)：保存 `root`，为 d.ts 生成确定输出路径

:::

### 3. `configureServer`

```ts
apply: 'serve',
configureServer(server) {
  server.middlewares.use('/api/health', (_req, res) => {
    res.end('ok')
  })
  // 返回一个函数，则在内置中间件安装之后再执行，适合兜底 SPA fallback
}
```

仅 dev，服务器启动时调用一次，且在 Vite 内置中间件安装之前（早于 `buildStart`）。直接注册的中间件排在 Vite 内置中间件之前；返回的函数会在内置中间件之后执行。`vite preview` 不会触发此钩子，需要用 `configurePreviewServer`。

::: details 插件示例（5）

- [14 Mock API](../plugins/dev-server/01-mock-api.md)：同源挂载 `/api/mock/users` 接口
- [15 代理转发兜底](../plugins/dev-server/02-proxy-fallback.md)：模拟主接口失败并返回本地兜底数据
- [16 运行时配置与清缓存](../plugins/dev-server/03-debug-endpoints.md)：提供 `/config` 与 `/clear-cache` 调试接口
- [17 模拟 SSO 与内存上传](../plugins/dev-server/04-auth-upload.md)：模拟登录回调与文件上传接口
- [01 自动生成客户端、路由数据与 i18n](../plugins/code-generation/01-generated-modules.md)：监听输入文件变化，让虚拟模块失效

:::

### 4. `options`

```ts
options(inputOptions) {
  // 修改 Rollup / Rolldown 的输入选项，返回的新对象会作为后续插件的输入
  return { ...inputOptions, treeshake: true }
}
```

`configResolved` 之后、`buildStart` 之前调用，作用是调整打包器的输入选项。日常改 `input`、`treeshake` 等优先写在 `vite.config.ts` 的 `build.rolldownOptions` 里，很少单独写这个钩子。

::: details 插件示例

本仓库暂无插件使用。

:::

### 5. `buildStart`

```ts
buildStart() {
  // dev 启动或 build 开始各执行一次，watch 重建时再次执行：适合重置状态
  replaced = 0
}
```

dev 下服务器启动之后、首次解析模块之前执行一次；build 下在 `options` 之后、`resolveId` 之前执行一次。适合初始化全局状态、在构建期用 `this.emitFile({ type: 'chunk', ... })` 注册额外 chunk。

::: details 插件示例（3）

- [23 复用 Rollup 兼容逻辑](../plugins/migration/01-legacy-rollup.md)：用 `this.emitFile` 注册额外 chunk
- [9 API 自动导入与组件按需引入](../plugins/auto-import/01-auto-import.md)：生成编辑器所需的 d.ts 声明文件
- [21 替换产物占位域名](../plugins/build-output/04-replace-built-assets.md)：每次构建开始时重置替换计数器

:::

### 6. `resolveId`

```ts
resolveId(source, importer) {
  // source 是 import 语句里的字符串，importer 是引用方文件
  if (source === 'virtual:env') return '\0virtual:env'
  // 返回 null / undefined 表示交给后续插件和默认解析
}
```

每次解析模块导入时最先调用的模块钩子，在 `load` 之前。返回字符串（或 `{ id, external }`）表示认领该模块；返回 `null` / `undefined` 交给后续插件。需要基于真实路径解析时，用 `this.resolve(source, importer, { skipSelf: true })` 避免递归调用自己。

::: details 插件示例（5）

- [02 编译期版本、Git 与环境常量](../plugins/code-generation/02-build-constants.md)：把 `virtual:app-info` 映射为 `\0` 内部 ID
- [01 自动生成客户端、路由数据与 i18n](../plugins/code-generation/01-generated-modules.md)：认领生成的 `virtual:*` 虚拟模块
- [03 组件自动注册与约定式路由](../plugins/code-generation/03-auto-discovery.md)：认领约定式组件与路由模块
- [04 大体积静态数据按需导出](../plugins/code-generation/04-on-demand-data.md)：认领按需数据虚拟模块并加上 `\0` 标记
- [22 自定义文件类型：Markdown / GraphQL / CSV](../plugins/custom-files/01-custom-file-types.md)：把受控 `.md` 导入改写成合成的 `.md.vue` 模块

:::

### 7. `load`

```ts
load(id) {
  if (id !== '\0virtual:env') return
  // 虚拟模块没有磁盘文件，模块源码就在这里返回
  return 'export default { mode: "production" }'
}
```

`resolveId` 得到最终 ID 之后调用，按插件顺序取第一个返回值；都没返回则交给 Vite 默认读取磁盘文件。可以返回源码字符串或 `{ code, map }`；如果用真实文件生成虚拟模块，记得 `this.addWatchFile(file)` 声明依赖。

::: details 插件示例（5）

- [02 编译期版本、Git 与环境常量](../plugins/code-generation/02-build-constants.md)：返回 `virtual:app-info` 的模块源码
- [01 自动生成客户端、路由数据与 i18n](../plugins/code-generation/01-generated-modules.md)：读取 JSON 并生成 api / routes / i18n 源码
- [03 组件自动注册与约定式路由](../plugins/code-generation/03-auto-discovery.md)：扫描目录并生成组件注册与路由源码
- [04 大体积静态数据按需导出](../plugins/code-generation/04-on-demand-data.md)：按 key 读取静态数据并生成导出源码
- [22 自定义文件类型：Markdown / GraphQL / CSV](../plugins/custom-files/01-custom-file-types.md)：读取 `.md` 并返回包装后的 Vue SFC 源码

:::

### 8. `transform`

```ts
transform(code, id) {
  // id 是模块 ID，dev 下可能带 ?vue、?raw 等查询串，先过滤掉不需要处理的
  if (!id.includes('/src/') || id.includes('?')) return
  if (!code.includes('console.debug')) return
  // 返回 undefined 表示不修改；返回 { code, map } 会继续传给下一个插件
  return { code: code.replace(/^\s*console\.debug\(.*\)\s*$/gm, ''), map: null }
}
```

模块加载完成后执行，dev 和 build 都会走；同一个模块按插件顺序依次经过所有 `transform`，上一个插件的输出是下一个插件的输入。`enforce` / `order` 决定你在框架插件转译之前还是之后执行。

::: details 插件示例（6）

- [05 移除 console / debugger / 测试代码](../plugins/code-transform/01-strip-debug.md)：删除 `console`、`debugger` 与 test-only 块
- [06 组件挂载点埋点自动注入](../plugins/code-transform/02-inject-tracking.md)：在 `enforce: 'pre'` 阶段向 `<script setup>` 注入 `onMounted` 埋点
- [08 生产配置替换与条件编译](../plugins/code-transform/04-conditional-build.md)：裁剪 `DEV_ONLY` 块并替换环境占位符
- [9 API 自动导入与组件按需引入](../plugins/auto-import/01-auto-import.md)：向缺失导入的 SFC 插入 `import`
- [22 自定义文件类型：Markdown / GraphQL / CSV](../plugins/custom-files/01-custom-file-types.md)：把 `.graphql` / `.csv` 转成 ESM 模块
- [23 复用 Rollup 兼容逻辑](../plugins/migration/01-legacy-rollup.md)：替换 fixture 中的占位字符串

:::

### 9. `transformIndexHtml`

```ts
transformIndexHtml(html, context) {
  // context.filename 是当前 HTML 文件路径，可用来区分多入口
  return {
    html,
    tags: [
      {
        tag: 'meta',
        attrs: { name: 'build-stamp', content: stamp }, // stamp 在插件创建时生成
        injectTo: 'head',
      },
    ],
  }
}
```

只处理 HTML 入口。dev 下每次请求 HTML 时执行，build 下生成 HTML 产物时执行；按 `pre` → 普通 → `post` 的顺序调用。可以返回整段 HTML、`tags` 数组或 `{ html, tags }`，返回 `tags` 时由 Vite 负责插入位置。

::: details 插件示例（5）

- [10 注入 CDN、监控与统计脚本](../plugins/html-injection/01-inject-scripts.md)：向 `<head>` 注入外部脚本标签
- [11 注入 CSP、主题与首屏骨架](../plugins/html-injection/02-head-assets.md)：注入 CSP meta、主题样式并替换挂载点骨架
- [12 MPA 按入口注入不同标签](../plugins/html-injection/03-mpa-entry.md)：用 `context.filename` 区分 `index` / `admin` 并注入标题与 meta
- [13 注入 preconnect 性能提示](../plugins/html-injection/04-preconnect.md)：按 origin 生成 `preconnect` 与 `dns-prefetch`
- 本章 `plugins/append-build-stamp.ts`：向 `head` 注入构建时间戳 meta

:::

### 10. `renderChunk`

```ts
renderChunk(code) {
  // 仅构建期；返回 null 表示不修改
  if (!code.includes('__PUBLIC_ORIGIN__')) return null
  // 替换结果会参与最终文件名的 hash 计算
  return { code: code.replaceAll('__PUBLIC_ORIGIN__', 'https://cdn.example.com'), map: null }
}
```

仅构建期，每个 chunk 渲染完成后调用，在 `generateBundle` 之前、文件名 hash 定稿之前。适合改写 JS/CSS chunk 内容；返回 `null` 表示不修改。

::: details 插件示例（1）

- [21 替换产物占位域名](../plugins/build-output/04-replace-built-assets.md)：在 hash 定稿前替换 JS chunk 中的占位域名

:::

### 11. `generateBundle`

```ts
generateBundle(_options, bundle) {
  // 仅构建期；bundle 的键是输出目录内的相对路径，值是 chunk 或 asset
  for (const [fileName, output] of Object.entries(bundle)) {
    if (output.type === 'asset' && fileName.endsWith('.html')) {
      // 直接修改内存中的产物，写盘前生效
    }
  }
  // 也可以新增产物：
  // this.emitFile({ type: 'asset', fileName: 'version.json', source: '{}' })
}
```

仅构建期，在 `renderChunk` 之后、产物写盘之前调用，拿到完整 `bundle`（chunk + asset），可以新增、修改或删除产物。Vite 内置插件生成的 HTML 等产物较晚才进入 `bundle`，需要等它们定稿时用 `generateBundle: { order: 'post', handler() {} }`。写盘之后是 `writeBundle`，收尾是 `closeBundle`。

::: details 插件示例（5）

- [18 SSR / 资源映射 manifest](../plugins/build-output/01-ssr-manifest.md)：读取入口 chunk，生成 `lab-manifest.json`
- [19 版本文件与 CDN 清单](../plugins/build-output/02-deployment-artifacts.md)：在 `post` 阶段计算最终哈希，生成 `version.json` 与 `cdn-manifest.json`
- [20 SRI 与静态托管文件](../plugins/build-output/03-static-deployment.md)：在 `post` 阶段为 HTML 资源补 SRI，生成 `robots.txt` 与 `_headers`
- [21 替换产物占位域名](../plugins/build-output/04-replace-built-assets.md)：补齐 CSS、HTML 等文本 asset 中的占位域名
- [23 复用 Rollup 兼容逻辑](../plugins/migration/01-legacy-rollup.md)：产物定稿后记录最终文件名并发射验收 JSON

:::

### 12. `closeBundle`

```ts
closeBundle() {
  // 构建结束或 dev 服务器关闭时调用：清理定时器、连接、子进程等
  clearInterval(timer)
}
```

构建产物写完之后、整次构建收尾时调用；dev 下在开发服务器关闭时调用。适合释放插件自己创建的外部资源。

::: details 插件示例

本仓库暂无插件使用。

:::

> 开发期文件变化时还有 `handleHotUpdate` 钩子，可调整 HMR 的影响范围，见 [22 自定义文件类型：Markdown / GraphQL / CSV](../plugins/custom-files/01-custom-file-types.md)。`vite preview` 对应的服务器扩展开口是 `configurePreviewServer`。

## 三、四个插件逐个拆解

### 1. `plugins/virtual-app-info.ts` — 虚拟模块

```ts
resolveId(id) {
  if (id === VIRTUAL_ID) return RESOLVED_ID   // '\0virtual:app-info'
},
load(id) {
  if (id !== RESOLVED_ID) return
  return `export default ${JSON.stringify(info)}`
},
```

- `\0` 前缀是社区约定：表示「这不是真实文件路径」，防止被后续插件再解析。
- 虚拟模块适合：版本信息、自动生成的配置、编译期常量、代码生成。

要让它有类型，需要 `declare module 'virtual:app-info'`（见 `src/types/plugins.d.ts`）。

### 2. `plugins/append-build-stamp.ts` — HTML 注入

```ts
transformIndexHtml() {
  return {
    tags: [{ tag: 'meta', attrs: { name: 'build-stamp', content: stamp }, injectTo: 'head' }],
  }
}
```

比起自己拼字符串，返回 `tags` 能保证插入位置正确、与 Vite 的其他 HTML 处理不打架。

### 3. `plugins/mock-api.ts` — dev 中间件

```ts
apply: 'serve',
configureServer(server) {
  server.middlewares.use('/api/mock/users', (req, res) => { ... })
},
```

- `apply: 'serve'` 保证构建时完全不执行。
- 适合本地 mock、代理兜底、预览服务扩展。
- 生产环境的 mock 应该由后端或 MSW 承担，不要指望插件。

### 4. `plugins/strip-debug.ts` — 构建期代码改写

```ts
apply: 'build',
enforce: 'pre',
transform(code, id) {
  if (!id.includes('/src/') || !code.includes('console.debug')) return
  const cleaned = code.split('\n').filter((l) => !/^\s*console\.debug\(/.test(l)).join('\n')
  return { code: cleaned, map: null }
}
```

要点：

- `enforce: 'pre'` 在 Vue/TS 转译前执行，拿到的更接近源码。
- 匹配 `id` 时注意它是绝对路径，应该用 `includes` 而不是 `===`。
- 返回 `map: null` 表示不提供 sourcemap；真实插件应生成 sourcemap，否则调试体验会退化。
- **不要用正则做复杂的代码改写**，生产级插件应使用 AST（如 `oxc-parser` / `@babel/parser`）。

> 真实项目里的六类高频自研场景与选型判断，见 [附录：插件的高频使用场景](../plugins/appendix-plugin-scenarios.md)。

## 四、用 inspect 看管线

`vite-plugin-inspect` 会把每个模块经过的插件与耗时可视化：

```text
http://localhost:5173/__inspect/
```

### 先解决一个坑：关闭客户端鉴权

Vite 8 内置了 devtools 鉴权机制。独立打开 `__inspect/` 页面时，浏览器没有经过主页面的鉴权握手，会拿到 `401` 响应，导致页面黑屏、什么都不显示。

在 `vite.config.ts` 里加一行：

```ts
devtools: {
  clientAuth: false,  // 允许直接访问 /__inspect/、/__vite-inspect/ 等独立页面
},
```

不加这行的话，你从主页面点进去可能没事，但直接在地址栏敲 `http://localhost:5173/__inspect/` 大概率是白/黑屏。

**但注意**：插件只在对应钩子被触发时才出现在某个模块的管线里，不会全部出现在每个模块上。

### 在 Home.vue 上能看到谁

左侧选 `/src/views/Home.vue` → 右侧 TRANSFORM STACK：

- `__load__` — Vite 内部 loader，读取 .vue 文件原始内容
- `vite:vue` — `@vitejs/plugin-vue` 编译 SFC
- `vite:import-analysis` — Vite 内置的 import 重写（把裸路径改成 `/@id/xxx`）

这三个是 dev 下 Home.vue 必经的 transform 链。**你的自定义插件一个都不会出现在这里**，原因见下。

### 自定义插件在哪看

| 插件 | 钩子 | 在 inspect 哪里看 |
|------|------|------------------|
| `lab:virtual-app-info` | `resolveId` + `load` | 左侧找 `virtual:app-info`（或 `\0virtual:app-info`），右侧 LOAD 区能看到它返回的 JSON |
| `lab:strip-debug` | `transform` + `apply: 'build'` | **dev 下不运行！** `pnpm build` 后构建期的 pipeline 里才会出现 |
| `lab:append-build-stamp` | `transformIndexHtml` | 左侧选 `/index.html`，或在 devtools Network 里看 HTML 响应的 `<meta name="build-stamp">` |
| `lab:mock-api` | `configureServer` | 这个挂的是中间件，不参与模块处理，inspect 里看不到。用浏览器 Network 或 `curl http://localhost:5173/api/mock/users` 验证 |

### 关键认识

**`vite-plugin-inspect` 展示的是「某一个模块」经过的插件管线**，不是「所有插件」的列表。

一个插件要出现在 inspect 里，必须满足：
1. 有 `transform` / `load` / `resolveId` 这类模块处理钩子（光有 `configureServer` / `transformIndexHtml` 不算）
2. 这个钩子**确实被该模块触发了**（比如 `strip-debug` 只在 build 期、只处理 src/ 下含 `console.debug` 的文件）
3. `apply` 没有把它排除在当前模式之外

## 五、动手步骤

1. 启动 dev：

   ```bash
   pnpm dev
   ```

2. 首页「自定义插件」面板应显示 `vite-learning@0.1.0 · vite ^8.3.8` 与一个时间戳——这是虚拟模块的内容，磁盘上不存在这个文件。

3. 点「请求 mock 接口」，应出现三个用户。

   用命令行验证：

   ```bash
   curl http://localhost:5173/api/mock/users
   ```

4. 打开 <http://localhost:5173/__inspect/>：
   - 左侧选 `/src/views/Home.vue`，确认 transform 链是 `__load__` → `vite:vue` → `vite:import-analysis`
   - 左侧搜索 `virtual:app-info`（或滚动到 `\0virtual:app-info`），右侧能看到 `lab:virtual-app-info` 插件的 load 结果
   - `lab:strip-debug` dev 下不运行，构建后才会参与管线

5. 生产构建：

   ```bash
   pnpm build
   grep -o '<meta name="build-stamp"[^>]*>' dist/index.html
   grep -c "console.debug" dist/assets/*.js   # 应该是 0
   ```

6. 把 `stripDebugPlugin()` 从 `plugins` 数组里注释掉，重新构建，再检查 `console.debug`——它又出现了。这证明插件确实参与了构建。

## 观察点

- 虚拟模块在 DevTools 的 Network 里请求路径是 `/@id/__x00__virtual:app-info`（`\0` 被编码）。
- `strip-debug` 只影响 `src/` 下的模块，`node_modules` 与插件自身不受影响。
- `mock-api` 在 `pnpm build` 时不会报错也不会执行（`apply: 'serve'`）。

## 检查点

- [ ] 页面显示虚拟模块内容
- [ ] `curl /api/mock/users` 返回 JSON
- [ ] `/__inspect/` 能看到插件链
- [ ] 产物 HTML 含 `build-stamp`
- [ ] 产物 JS 中 `console.debug` 数量为 0

## 常见坑

- **虚拟模块忘了 `\0` 前缀** → 可能被其他插件当成真实文件，报「文件不存在」。
- **`transform` 里对 `id` 用 `===` 比较** → id 是绝对路径（dev 下还带 query），永远匹配不上。
- **`apply` 写错** → `'serve'` / `'build'` 只接受这两个值。
- **插件里用了浏览器 API** → 插件运行在 Node 环境。
- **在 `transform` 里做异步重活** → 每个模块都会经过，很容易拖慢启动；能缓存就缓存。
- **忘记给虚拟模块加类型声明** → TS 报「找不到模块」。

## 进阶（可跳过）

- `handleHotUpdate`：自定义哪些文件变化触发 HMR。
- `configurePreviewServer`：给 `vite preview` 也挂中间件。
- 发布插件的最小结构：`package.json` 的 `exports` + `peerDependencies: { vite: '^8.0.0' }` + `name` 带前缀。
- 常用插件怎么选：见 [附录：开发必备插件清单](../plugins/appendix-plugins.md)。
- 阅读：<https://vite.dev/guide/api-plugin>

## 对照答案

```bash
git diff ch09 ch10
```
