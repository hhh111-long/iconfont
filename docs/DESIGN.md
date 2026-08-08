# iconfont-sync 设计文档

> 本文讲的是**原理和为什么这么写**。想知道怎么用，看 [README](../README.md)。

---

## 一、问题的本质

iconfont.cn **没有开放 API**。没有 token、没有 OpenAPI、没有官方 CLI。

这一个事实决定了整个工具的形态：

| 约束 | 导致的设计 |
| --- | --- |
| 只有内部接口，靠 cookie 鉴权 | 必须用浏览器拿一次登录态，之后复用 |
| 内部接口随时可能改 | 错误要能区分「你没登录」和「接口变了」；内置 `doctor` 采集事实 |
| 登录有滑块验证码 | 登录必须有头、必须真人参与，不能全自动 |
| 产物是一个 zip，会覆盖整个目录 | 替换必须是「白名单覆盖」而非「清空重建」 |
| 图标名是运行时字符串，写错不报错 | 生成联合类型，把错误前移到编译期 |

工具的核心价值主张可以浓缩成一句：

**把「远端图标库的变化」从运行时的静默失败，变成编译期的显式报错。**

其余的（自动下载、自动解压、保留自定义文件）都是为了让这件事**足够无痛以至于你愿意天天跑它**。

---

## 二、分层架构

```
src/
├── cli.ts            入口：命令注册 + 唯一的错误出口
├── commands/         编排层：流程 + 交互 + 终端展示
│   ├── sync.ts         主流程
│   ├── login.ts        浏览器授权
│   ├── init.ts         生成配置
│   └── doctor.ts       接口现状诊断
├── core/             能力层：纯逻辑与 IO，不做任何终端输出
│   ├── api.ts          HTTP 调用与响应解析
│   ├── auth.ts         凭据存取
│   ├── browser.ts      本机浏览器探测
│   ├── archive.ts      zip 解压与校验
│   ├── replace.ts      文件替换（计划 + 事务写入）
│   ├── diff.ts         新旧图标对比
│   └── codegen.ts      TS 类型生成
├── config.ts         配置查找、解析、默认值
├── types.ts          全部数据结构
└── errors.ts         CliError
```

### 依赖方向是单向的

```
cli.ts → commands/ → core/ → { config, types, errors }
```

`core/` **从不反向依赖 `commands/`**，也**从不打印任何东西**。

这条约束是刻意的，看得见的收益有三个：

1. **core 可以被单独测试**——不需要模拟终端。
2. **core 可以被复用**——将来做 Vite 插件或 Node API，直接调 `core/`，不用剥离 UI。
3. **展示逻辑集中**——所有 `p.log` / `pc.red` 都在 `commands/`，改交互不用碰业务。

core 与外界沟通的唯一方式是**返回值**和**抛 `CliError`**。

### 命令层做什么

`commands/` 是**编排**：调用顺序、用户交互、进度展示、结果渲染。

以 `sync.ts` 为例，它自己几乎不含算法——`planReplace` / `diffGlyphs` / `generateDts` 都在 core。它负责的是「先探活、再下载、算 diff、给用户看、然后写」这个**顺序**，以及 `--dry-run` 在哪里岔开。

---

## 三、sync 主流程

这是工具 99% 的运行时间所走的路径。

```mermaid
flowchart TD
    A[loadConfig<br/>逐级向上找 iconfont.config.json] --> B{有 auth.json?}
    B -- 否 --> B1[抛错：先运行 login]
    B -- 是 --> C[fetchProjectDetail<br/>探活 + 拿项目名]
    C --> D[downloadProjectZip<br/>校验 PK 魔数]
    D --> E[extractPackage<br/>剥顶层目录 + 校验 manifest]
    E --> F[readPreviousManifest<br/>读目标目录里的旧 iconfont.json]
    F --> G[diffGlyphs<br/>以 font_class 为准]
    G --> H[renderDiff<br/>打印增删改]
    H --> I[planReplace<br/>算出写哪些、跳哪些、留哪些]
    I --> J{--dry-run?}
    J -- 是 --> J1[打印计划后退出<br/>不写任何文件]
    J -- 否 --> K{无待写文件<br/>且无 diff<br/>且非 --force?}
    K -- 是 --> K1[只按需更新 dts 后退出]
    K -- 否 --> L[applyReplace<br/>备份 → 写入 → 失败则回滚]
    L --> M[generateDts + writeIfChanged]
    M --> N[有删除则警告]
```

### 逐阶段的意图

**① 探活放在下载之前**

`fetchProjectDetail` 表面上只是取项目名，真正目的是**用一个便宜的 JSON 请求探测登录态**。如果凭据过期了，在这里就以「登录状态已失效」失败，而不是下载完几百 KB 之后才发现拿到的是一段登录页 HTML。

顺带拿到的项目名会写进生成的 `.d.ts` 注释里。

**② 下载后立刻验魔数**

```ts
if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) { ... }
```

zip 以 `PK\x03\x04` 开头。拿到别的东西，先看前 200 字节里有没有 `login` 或 `<`——有就是登录页，报「登录失效」；否则把实际内容的开头打给用户看。

**不要把「服务端返回了奇怪的东西」变成「adm-zip 抛了个看不懂的异常」。**

**③ 解压时校验，绝不返回半成品**

`extractPackage` 有一条重要的护栏：

```ts
if (glyphs.length === 0) {
  throw new CliError('下载到的图标包里一个图标都没有', ...)
}
```

这不是洁癖。如果 iconfont 因为某种原因返回了一个空包，而工具老老实实照做，结果就是**用空内容覆盖掉用户目录里所有能用的字体文件**。宁可报错也不能这么干。

同理，`iconfont.json` 缺失也直接抛错。

**④ diff 在写入之前算**

因为 diff 的依据是**目标目录里现存的旧 `iconfont.json`**。一旦开始写，旧数据就没了。

**⑤ 三条出口**

- `--dry-run`：打印计划，一个字节不写。
- 无变化：早退，但**仍然会按需更新 `.d.ts`**（见下文）。
- 正常：写文件 → 生成类型 → 报告。

---

## 四、核心设计决策

下面每一条都是「遇到了什么问题 / 怎么做的 / 为什么这么做」。

### 1. 浏览器是引导程序，不是运行时依赖

**问题**：鉴权只能靠浏览器登录，但每次同步都开浏览器要好几秒，还会抢焦点。

**做法**：浏览器只在 `login` 和 `doctor` 出现。`login` 一次性把 cookie 捞出来存到 `~/.iconfont-sync/auth.json`，之后 `sync` 全程走 `fetch`。

**理由**：把慢的、有副作用的、需要人参与的部分**压缩到一次**。日常路径（`sync`）因此只有一次 JSON 请求 + 一次下载，1-2 秒。

配套决策：依赖 **`puppeteer-core`** 而不是 `puppeteer`——前者不捆绑 Chromium，省 200MB+ 安装体积。代价是要自己找浏览器，于是有了 `core/browser.ts`：按平台列候选路径，`existsSync` 命中即用，另外留 `ICONFONT_SYNC_BROWSER` 兜底。

> Windows 一定有 Edge，macOS 开发者绝大多数装了 Chrome。这个赌注的赔率足够好。

### 2. 登录判定看「能力」，不看「特征」

**问题**：怎么知道用户登录成功了？

**常见做法**（都很脆）：
- 等某个 cookie 出现 → iconfont 改 cookie 名就废
- 等某个 DOM 元素渲染 → 改版就废
- 等 URL 跳转到某个页面 → 加个中间页就废

**本项目的做法**（`login.ts` → `waitForLogin`）：

```ts
const cookie = await readIconfontCookies(browser)
const candidate = { cookie, ctoken: getCtoken(), savedAt: '' }
try {
  const projects = await fetchProjects(candidate)   // 拿当前 cookie 真调一次接口
  return { auth: candidate, projects }              // 通了 = 登录成功
} catch { /* 记下原因，继续轮询 */ }
```

**理由**：我们要的从来不是「用户登录了」这个状态，而是「这份 cookie 能调通接口」这个**能力**。直接验证能力，就绕开了所有实现细节。iconfont 改版也不会让它失效。

而且这次调用**顺手把项目列表拿到了**——省掉一次请求，紧接着就能让用户选项目。

**附带的细节**：每次轮询失败的原因都透传到 spinner 上显示。

```ts
lastIssue = err instanceof CliError ? err.message : String(err)
onTick(secondsLeft, lastIssue)
```

如果不这么做，「用户还没点登录」和「iconfont 接口挂了」在终端上长得一模一样，卡住时完全没法排查。超时报错里也会带上最后一次的状况。

### 3. ctoken 靠监听抓取，而不是猜它藏在哪

**问题**：iconfont 部分接口要 `ctoken` 参数。它**不在 cookie 里**，是页面 JS 中的值。

**做法**：不逆向、不猜测，直接监听页面自己发的请求：

```ts
page.on('request', (request) => {
  const url = request.url()
  if (!url.includes('/api/')) return
  const value = new URL(url).searchParams.get('ctoken')
  if (value) capturedCtoken = value
})
```

**理由**：页面自己发的请求就是**事实来源**。它怎么拼参数，我们照抄就行。

这个思路在 `doctor` 里被放大成了整个命令（见下文第 11 条）。

**配套的降级**：抓不到 ctoken 不阻塞流程——实测 GET 接口不强制要求。所以 `AuthData.ctoken` 允许为空串，`apiGet` 里是「有才带上」：

```ts
if (auth.ctoken) url.searchParams.set('ctoken', auth.ctoken)
```

**能拿就拿，拿不到就降级，不要因为一个可选参数让整条路走不通。**

### 4. 自动化到人该介入的边界为止

`tryAutofill` 只做一件事：**填账号密码，但不点登录**。

```ts
await userInput.type(username, { delay: 20 })
await passInput.type(password, { delay: 20 })
return true      // 填完就返回，不 submit
```

**理由**：iconfont 会弹滑块验证码。真人过验证码是几秒钟的事，程序过是个无底洞（而且是在和风控对抗，不该做）。

所以边界划在这里：**重复劳动交给程序，需要判断力的交给人**。

同理，任何一步失败都 `return false` 静默跳过——自动化是锦上添花，绝不能挡住人工路径。

### 5. 替换是白名单覆盖，不是清空重建

**这是整个工具最重要的一条规则。**

**朴素做法**（错的）：`rm -rf outputDir && unzip`。

**为什么错**：用户会在图标目录里放自己的东西——`index.ts`、`Icon.vue`、自定义样式。清空重建会把它们全删了。

**本项目的规则**（`core/replace.ts` → `planReplace`）：

| 情况 | 处理 |
| --- | --- |
| 压缩包里**有** | 覆盖（`writes`） |
| 压缩包里**没有**、目录里有 | **原样保留**（`preserved`） |
| 命中 `exclude` | 跳过（`skipped`） |

```ts
const willWrite = new Set(writes.map((w) => w.relativePath))
const preserved = [...existing].filter((path) => !willWrite.has(path)).sort()
```

**理由**：output 目录是一个**共管目录**——一部分由工具维护，一部分由用户维护。工具只对自己产出的文件负责，不越界。

这条规则让「把 `Icon.vue` 和图标放一起」这种非常自然的组织方式成为可能，也是 `preserved` 要在终端上显式报告的原因：**让用户看到工具确实没动它们**。

### 6. 写入是事务性的

**问题**：写到一半失败（磁盘满、字体文件被编辑器占用、权限不足），会留下一个**新旧混杂**的目录——CSS 是新的、TTF 是旧的，图标全乱码。这比彻底失败更糟，因为它看起来像成功了。

**做法**（`applyReplace`）：

```ts
const backups: Backup[] = []
try {
  for (const write of pending) {
    const previous = await readFile(target).catch(() => null)  // 备份到内存
    backups.push({ path: target, previous })
    await writeFile(target, write.content)
  }
} catch (err) {
  await rollback(backups)          // 任何一步失败 → 整体回滚
  throw new CliError('写入失败，已回滚到同步前的状态：...', ...)
}
```

`previous === null` 表示这个文件是本次新建的，回滚时**删掉**而不是恢复。回滚**逆序**执行，且单个文件恢复失败也继续处理其余的——回滚本身已经是兜底手段，不能再失败一次就放弃。

**为什么敢全内存备份**：图标包总共不到 1MB。**知道数据规模，就可以放心用最简单的方案**，不需要写临时目录 + 原子 rename 那一套。

### 7. 幂等：图标没变就一个字节都不写

CLI 工具会被反复执行，如果每次都重写文件，就会制造无意义的 git diff，让人不敢把它接进 CI 或 pre-commit。

三处配合达成幂等：

**① 逐字节比对**（`planReplace`）

```ts
unchanged = (await readFile(target)).equals(content)
```

**② 生成类型时排序**（`codegen.ts`）

```ts
const names = [...new Set(glyphs.map((g) => `${prefix}${g.font_class}`))].sort()
```

iconfont 后台调整图标顺序，不应该产生 diff。**排序 = 把不稳定的输入规范化成稳定的输出。**

**③ dts 写入前比对**（`writeIfChanged`）

```ts
if ((await readFile(filePath, 'utf8')) === content) return false
```

于是「已经是最新」的那次运行，输出是：

```
图标已是最新，没有改动任何文件
```

**一个字节都没写，`git status` 干干净净。**

### 8. 无变化时仍然检查类型文件

`sync.ts` 里这段容易被忽略，但很关键：

```ts
if (pendingWrites.length === 0 && !diff.hasChanges && !options.force) {
  // 图标文件没变，但类型文件仍可能因为改了 prefix/typeName 配置而需要重写
  let dtsNote = ''
  if (config.dtsPath && dtsContent && (await writeIfChanged(config.dtsPath, dtsContent))) {
    dtsNote = `，已更新类型 ${relative(config.root, config.dtsPath)}`
  }
  p.outro(dtsNote ? `图标没有变化${dtsNote}` : '图标已是最新，没有改动任何文件')
  return
}
```

**为什么**：`.d.ts` 的内容不只取决于图标，还取决于 `prefix` 和 `typeName` **配置**。用户把 `prefix` 从 `""` 改成 `"icon-"` 后跑同步，图标一个没变，但类型必须重新生成。

如果早退分支直接 `return`，用户改了配置却发现没生效，会以为工具坏了。

**早退的条件应该是「所有产物都已是最新」，而不是「输入没变」。**

### 9. diff 以 font_class 为准

```ts
const nextMap = new Map(next.map((glyph) => [glyph.font_class, glyph]))
```

**为什么不用 `icon_id` 或 `name`**：`font_class` 才是**代码里实际写的那个标识**。

- `icon_id` 是 iconfont 内部 ID，用户从来不接触
- `name` 是中文名（「首页」），改了不影响编译

所以中文名变化被单独归为 `renamed`，只作提示、不算破坏性变更：

```ts
renamed.push({ fontClass, from: before.name, to: glyph.name })
```

而 `removed` 会被**红色高亮 + 明确警告**，因为它意味着编译会失败：

```
- setting  ← 引用处会编译报错
```

**按「对用户的影响」分级，而不是按「数据变了没有」分级。**

### 10. 首次同步的 hasChanges 语义

```ts
if (previous === null) {
  return { added: [], removed: [], renamed: [], hasChanges: true }
}
```

三个数组是空的，`hasChanges` 却是 `true`。看起来矛盾，其实 `hasChanges` 在这里的语义是**「需要继续往下走」**，不是「有增删改」。

首次同步没有「变更」可言（一切都是新的），所以不填数组；但绝不能因此走进「没有变化，退出」的分支。展示层用 `previous === null` 单独分支渲染：

```
首次同步，共 3 个图标
```

### 11. doctor：承认依赖会坏，并为此建工具

**问题**：工具依赖 iconfont 的**内部**接口。对方没有任何义务保持兼容，改了也不会通知。这是这个工具最大的结构性风险。

**常见做法**：等它坏，然后人肉抓包排查。

**本项目的做法**：把排查过程**固化成一个命令**。

`doctor` 开浏览器打开项目页，监听 10 秒，然后打印三样东西：

1. **iconfont.cn 当前的 cookie**（只显示名字和字符数，不打印值）
2. **页面实际调用的接口**（路径、状态码、参数名）
3. **本工具用到的两个接口的实测响应**——而且是**在页面上下文里 `fetch`**：

```ts
const probe = await page.evaluate(async (token) => { ... }, ctoken)
```

**为什么要在页面里发**：这样天然带上完整的 cookie 和同源身份。如果页面里能调通、工具调不通，那问题在**请求头**；如果页面里也调不通，那是**接口本身变了**。一次操作就把这两种情况区分开了。

安全细节——`paramNames` 只提取参数名：

```ts
function paramNames(search: string): string {
  return [...new URLSearchParams(search).keys()].join(', ')
}
```

**因为用户会把 doctor 的输出贴到 issue 里**，ctoken 之类的凭据值绝不能出现在终端上。

**这一条体现的思想：如果一个依赖注定会坏，就不要假装它不会，而是让它坏的时候能被快速诊断。**

### 12. 错误分两类，出口只有一个

`errors.ts` 里只有一个类：

```ts
export class CliError extends Error {
  readonly hint?: string     // 下一步该做什么
}
```

`cli.ts` 里是唯一的错误出口：

```ts
function reportError(error: unknown): void {
  process.exitCode = 1
  if (error instanceof CliError) {
    console.error(`\n✖ ${error.message}`)
    if (error.hint) console.error(`  ${error.hint}\n`)
    return
  }
  // 非预期错误保留堆栈，方便定位 bug
  console.error('\n✖ 出现未预期的错误')
  console.error(error)
}
```

**分类的依据是「这是谁的问题」**：

| 类型 | 含义 | 展示 |
| --- | --- | --- |
| `CliError` | 预期内，用户能处理 | 消息 + 提示，**不打堆栈** |
| 其他异常 | 工具的 bug | 完整堆栈 |

给用户看堆栈是没有意义的噪音；给开发者藏堆栈是在浪费排查时间。

**`hint` 的写法有讲究**——它永远是「下一步做什么」，不是「哪里错了」：

```ts
new CliError('登录状态已失效', '运行 npx iconfont-sync login 重新授权')
new CliError('没有找到 iconfont.config.json', '运行 npx iconfont-sync init 生成配置文件')
new CliError('没有找到本机安装的 Chrome 或 Edge', '装一个 Chrome，或用 ICONFONT_SYNC_BROWSER 指定路径')
```

**报错的终点应该是一条可执行的命令。**

### 13. 把「登录失效」从一堆症状里识别出来

登录态过期在 HTTP 层有**五种**不同表现，`api.ts` 全部归一：

```ts
if (res.status >= 300 && res.status < 400) throw sessionExpired()   // 302 到登录页
if (res.status === 401 || res.status === 403) throw sessionExpired()
if (text.trimStart().startsWith('<')) throw sessionExpired()        // 返回登录页 HTML
if (body.code === 10001 || body.code === 10101) throw sessionExpired()  // 业务错误码
// 下载接口里：zip 魔数不对且内容含 login
```

其中 `redirect: 'manual'` 是必需的：

```ts
res = await fetch(url, { headers: ..., redirect: 'manual' })
```

**否则 fetch 会自动跟随 302，最终拿到 200 + 登录页 HTML**，状态码这条线索就丢了。

剩下的 JSON 解析失败则报另一件事：

```ts
throw new CliError(
  `iconfont 接口返回了非预期内容（${url.pathname}）`,
  'iconfont 可能调整了接口，请反馈这条报错',
)
```

**「你该重新登录」和「这个工具需要更新了」是完全不同的两件事，必须让用户一眼分清。**

### 14. 防御性解析：外部数据一律不信

`api.ts` 对响应的每一个字段都做了退让：

```ts
name: typeof item.name === 'string' ? item.name : `项目 ${String(item.id)}`
iconCount: pickNumber(item.icon_count ?? item.iconCount)     // 两种命名都试
const project = (data.project ?? data) as Record<string, unknown>  // 两种包装都试
```

`archive.ts` 里的 `makeRootStripper` 也是同样的谨慎——只有在**所有条目共享同一顶层目录且都有嵌套**时才剥掉那一层：

```ts
const sharesRoot = firstSegments.every((segment) => segment === root)
const allNested = paths.every((path) => path.includes('/'))
if (!sharesRoot || !allNested) return (path) => path     // 拿不准就原样返回
```

**判断条件不满足时退回「什么都不做」，而不是赌一把。**

### 15. zip slip 防护

```ts
function safeJoin(outputDir: string, relativePath: string): string {
  const base = resolve(outputDir)
  const target = resolve(base, relativePath)
  if (target !== base && !target.startsWith(base + sep)) {
    throw new CliError(`压缩包里存在越界路径：${relativePath}`, '出于安全考虑已中止，没有写入任何文件')
  }
  return target
}
```

压缩包里一个 `../../.ssh/authorized_keys` 就能让下载内容写到项目外。这是 zip 处理的经典漏洞（Zip Slip）。

**内容来自 iconfont 不等于内容可信**——中间人、账号被盗、对方被攻破，任何一种都足够。而防护成本只有 5 行。

`safeJoin` 在 `planReplace` 和 `applyReplace` 里**各调用一次**。计划阶段就会拦下，根本走不到写入。

### 16. 凭据存用户目录，不存项目

```ts
export const AUTH_DIR = process.env.ICONFONT_SYNC_HOME ?? join(homedir(), '.iconfont-sync')
```

三个理由：

1. **跨项目复用**——登录一次，所有项目都能同步。
2. **不会误提交进 git**——放项目里就得记得写 `.gitignore`，总有人忘。
3. **权限可控**——`writeFile` 时带 `mode: 0o600`（Windows 上无效，但无害）。

`ICONFONT_SYNC_HOME` 这个覆盖点是**专门为测试留的**（见第七节）。

配套的还有 `BROWSER_PROFILE_DIR`：浏览器用户目录也固定在这里，这样 iconfont 的「记住我」能跨次 `login` 生效，第二次登录往往不用重新输密码。

### 17. 配置逐级向上查找

```ts
export function findConfigFile(cwd = process.cwd()): string | null {
  let dir = resolve(cwd)
  for (;;) {
    const candidate = join(dir, CONFIG_FILENAME)
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) return null      // 到根了
    dir = parent
  }
}
```

和 `tsconfig.json` / `.eslintrc` 一样的行为。**在 monorepo 的任意子目录里跑都能找到配置**，而不是必须 cd 到根目录。

所有相对路径都以**配置文件所在目录**（`root`）为基准解析，不是以 cwd——否则同一条命令在不同目录下跑会写到不同地方。

### 18. prefix：不替用户做决定

`iconfont.json` 里的 `font_class` 是**裸名**（`bianji1`），而实际 CSS 类名和 SVG symbol id 都带前缀（`.icon-bianji1`）。

生成类型时该用哪个？取决于组件怎么写：

```vue
<!-- 组件自己拼前缀 → 类型应该是裸名 -->
<i :class="['iconfont', `icon-${type}`]" />

<!-- 组件直接拿 type 当类名 → 类型应该带前缀 -->
<i :class="['iconfont', type]" />
```

**两种写法都合理**，所以不猜——默认输出裸名（更常见），留 `prefix` 配置项给另一种。

细节：终端上打印 diff 时**也带上 prefix**：

```ts
for (const name of diff.added) lines.push(pc.green(`+ ${prefix}${name}`))
```

**这样你在终端看到的名字，就是你在代码里要写的那个**，不用在脑子里做一次转换。

### 19. 生成代码要转义

```ts
function escapeStringLiteral(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}
function escapeComment(text: string): string {
  return text.replace(/\*\//g, '*\\/').replace(/[\r\n]+/g, ' ')
}
```

图标名会被放进单引号字符串字面量，项目名会被放进 `//` 注释。一个带 `'` 的图标名或带 `*/` 的项目名，就能生成语法错误的 TS 文件。

**只要在生成代码，就必须考虑注入。** 哪怕数据源看起来很老实。

---

## 五、模块速查

| 文件 | 职责 | 关键点 |
| --- | --- | --- |
| `cli.ts` | 命令注册、错误出口 | `sync` 注册为 `isDefault`，裸跑即同步 |
| `config.ts` | 查找 / 解析 / 默认值 | 向上查找；`typeName` 校验合法标识符；`updateProjectId` 保留用户其它字段 |
| `errors.ts` | `CliError` | 唯一区分「用户问题」与「工具 bug」的手段 |
| `types.ts` | 全部数据结构 | 注释解释了 `font_class`、`ctoken` 这些非显然字段的来历 |
| `core/api.ts` | HTTP + 响应解析 | `redirect: 'manual'`；五种登录失效归一；zip 魔数校验 |
| `core/auth.ts` | 凭据存取 | 用户目录、`0o600`、损坏视同未授权 |
| `core/browser.ts` | 浏览器探测 | 按平台列候选，`ICONFONT_SYNC_BROWSER` 兜底 |
| `core/archive.ts` | 解压 + 校验 | 剥顶层目录；空包直接抛错 |
| `core/replace.ts` | 计划 + 事务写入 | 保留策略、zip slip 防护、内存备份回滚 |
| `core/diff.ts` | 图标对比 | 以 `font_class` 为准；改名单列 |
| `core/codegen.ts` | 类型生成 | 去重 + 排序；字面量与注释转义 |
| `commands/sync.ts` | 主流程编排 | 三条出口；无变化仍检查 dts |
| `commands/login.ts` | 浏览器授权 | 能力判定、ctoken 监听、只填不提交 |
| `commands/init.ts` | 生成配置 | 已授权就列项目让你选，否则退回手填 |
| `commands/doctor.ts` | 接口诊断 | 监听真实请求；只打印参数名不打印值 |

---

## 六、数据结构的设计意图

`types.ts` 里几个类型值得单独说：

**`RawConfig` vs `ResolvedConfig`**

```ts
interface RawConfig  { projectId?: string | number; output?: string; ... }   // 全可选
interface ResolvedConfig { projectId: string; outputDir: string; ... }        // 全必填、全绝对路径
```

**磁盘上的形态和内存里的形态是两个类型。** 解析发生在唯一的地方（`loadConfig`），过了这道门之后，下游代码不需要再判空、不需要再拼路径、不需要再考虑 `projectId` 是数字还是字符串。

`ResolvedConfig` 还额外带了 `root` 和 `configPath`——展示相对路径和写回配置时都要用，与其到处重算不如一次算好带着走。

**`PlannedWrite` 的两个布尔**

```ts
interface PlannedWrite {
  isNew: boolean       // 目标目录里原本没有 → 展示成「新增」还是「更新」
  unchanged: boolean   // 内容完全一致 → 可以跳过写入
}
```

**计划与执行分离**：`planReplace` 只计算不落盘，`applyReplace` 只执行不判断。这个切分让 `--dry-run` 几乎是免费的——它就是「只跑 plan，不跑 apply」。

---

## 七、可测试性是设计出来的

`test/e2e.mjs` 起一个本地 HTTP 服务冒充 iconfont，用**真实的构建产物**（`dist/cli.js`）跑完整流程。

它能做到这一点，是因为代码里预留了三个覆盖点：

| 环境变量 | 作用 | 测试里的用途 |
| --- | --- | --- |
| `ICONFONT_SYNC_BASE_URL` | 接口基址 | 指向 `127.0.0.1:随机端口` |
| `ICONFONT_SYNC_HOME` | 凭据目录 | 指向临时目录，**不碰用户真实的 `~/.iconfont-sync`** |
| `ICONFONT_SYNC_BROWSER` | 浏览器路径 | e2e 不测 login，用不到 |

**这些环境变量不是「顺手加的功能」，而是为了让工具可测而设计的接缝。** 它们同时也是用户在特殊环境（代理、CI、非标准安装路径）下的逃生舱——一个设计点解决两个问题。

测试覆盖的路径也值得一看，它反映了作者认为**哪些行为是必须保证的**：

```
首次同步 → 文件写入 / exclude 生效 / 自定义文件保留 / 类型生成
重复同步 → 识别为无变化，不重复写
图标更新 → dry-run 不写文件 / 增删改都报告 / 字体内容真的被替换 / 自定义文件仍在
改 prefix → 类型跟着变
删凭据   → 提示去 login
```

其中「**字体文件内容被真的替换了**」这条很有代表性：

```js
const ttf = await readFile(join(iconDir, 'iconfont.ttf'))
assert.deepEqual([...ttf], [9, 9, 9, 9])
```

它验证的不是「文件存在」，而是**二进制内容确实换成了新版本**。文件存在但内容是旧的，正是这类工具最典型的静默失败。

---

## 八、已知边界与容易坏的地方

诚实记录，方便后来者。

### 1. `--force` 的实际语义比文档窄

README 写的是「即使内容没变也强制重写」，但 `applyReplace` 无条件过滤掉了未变文件：

```ts
const pending = plan.writes.filter((write) => !write.unchanged)   // 不看 force
```

`runSync` 调用时也没有把 `force` 传下去。所以 `--force` 的**实际效果**是：

- ✅ 跳过「无变化则早退」的分支，走完整流程（重新生成并比对 dts、打印完整摘要）
- ❌ **不会**重写字节完全相同的图标文件

如果要让它名副其实，需要给 `applyReplace` 加一个 `force` 参数，让它跳过 `unchanged` 过滤。

### 2. diff 依赖 `iconfont.json` 被写入目标目录

`readPreviousManifest` 读的是 `outputDir/iconfont.json`。如果用户把 `iconfont.json` 加进 `exclude`，它就永远读不到旧 manifest：

```ts
const previous = await readPreviousManifest(config.outputDir)   // 永远是 null
```

后果是每次同步都被当成「首次同步」，**增删改报告全部失效**（虽然文件替换和类型生成仍然正确）。

这是一个隐含耦合：`iconfont.json` 既是数据源，又是状态存储。目前没有校验拦住这种配置。

### 3. `login` 的 URL 是硬编码的

`api.ts` 和 `doctor.ts` 都走 `BASE_URL`，但 `login.ts` 里是写死的：

```ts
const LOGIN_URL = 'https://www.iconfont.cn/login'
const MANAGE_URL = 'https://www.iconfont.cn/manage/index?manage_type=myprojects'
```

实践上无所谓（登录本来就无法 mock，e2e 也不测它），但如果将来要做私有部署或完整的 login 测试，这里需要改。

### 4. Node 版本下限偏宽

`package.json` 声明 `node >= 18`，但 `listExistingFiles` 用了：

```ts
await readdir(dir, { recursive: true, withFileTypes: true })
entry.parentPath
```

`readdir` 的 `recursive` 是 Node 18.17+ 才有，`Dirent.parentPath` 更晚（18.20 / 20.12+）。在早期 18.x 上会静默走进 `catch` 返回空数组——**表现是「所有文件都被当成新增」**，而不是明确报错。

实际影响不大（Node 18 早已 EOL），但下限写成 `>=20` 更诚实。

### 5. 最脆的那一环

**iconfont 的内部接口**。具体是这三个：

```
GET /api/user/myprojects.json     ← login / init 列项目
GET /api/project/detail.json      ← sync 探活
GET /api/project/download.zip     ← sync 下载
```

以及 cookie 的名字与格式、ctoken 的传递方式、zip 内的目录结构。

任何一项变化都会让工具失效。**这是无法根除的风险**，只能靠三件事缓解：

1. 报错时区分「登录失效」和「接口变了」（第 13 条）
2. `doctor` 命令快速采集事实（第 11 条）
3. 防御性解析让小改动不至于直接崩（第 14 条）

---

## 九、如果要改，改哪里

| 想做的事 | 动哪里 |
| --- | --- |
| 加配置项 | `types.ts` 的 `RawConfig`/`ResolvedConfig` → `config.ts` 的 `loadConfig` 加默认值与校验 → 使用处 |
| 换类型产物形态（如生成常量数组、枚举） | 只改 `core/codegen.ts`，它的输入就是 `Glyph[]` + 几个配置 |
| 改替换策略（如支持删除孤儿文件） | 只改 `core/replace.ts` 的 `planReplace`，`applyReplace` 不用动 |
| 加新命令 | `commands/` 加文件 → `cli.ts` 注册 |
| 支持别的图标平台 | 新写一个 `core/api.ts` 对应物；`archive` / `replace` / `diff` / `codegen` 基本可复用 |
| 做成 Vite 插件 / Node API | 直接调 `core/`，因为它不含任何终端输出 |

**一句话概括这份架构给你的东西：想改「怎么算」去 `core/`，想改「怎么显示」去 `commands/`，两者不会互相牵扯。**

---

## 十、贯穿全局的几条原则

如果只记三条：

1. **用事实来源，不用猜测。**
   ctoken 靠监听页面请求而非逆向；登录判定靠真调接口而非看 cookie 名；接口坏了靠 `doctor` 抓真实请求而非人肉推理。

2. **失败要么彻底，要么不发生。**
   空包不写、越界路径不写、写一半就整体回滚。**新旧混杂的目录比明确的失败糟得多**，因为它伪装成了成功。

3. **报错的终点是一条可执行的命令。**
   `CliError` 的 `hint` 永远回答「接下来我该敲什么」，而不是「哪里错了」。

再补两条：

4. **只对自己产出的文件负责。** 用户放在图标目录里的东西一律不动。
5. **没变就别写。** 幂等是 CLI 工具能被接进自动化流程的前提。
