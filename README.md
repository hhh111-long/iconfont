<div align="center">

<img src="./docs/assets/banner.jpg" width="900">

# iconfont-sync

### ✨ 让 iconfont 同步变成一次魔法操作

<p>
一个轻量、可靠的 iconfont 自动同步 CLI 工具。
</p>

<p>
不用登录网页 · 不用下载压缩包 · 不用手动替换文件
</p>

<br>

```bash
npx icon
```

<br>

<img src="https://img.shields.io/npm/v/iconfont-sync">
<img src="https://img.shields.io/npm/dm/iconfont-sync">
<img src="https://img.shields.io/github/license/your-name/iconfont-sync">

</div>

---

<div align="center">

<img src="./docs/assets/icon-chan.gif" width="180">

</div>

## 🌸 Meet Icon酱

> 你的 iconfont 自动化小助手。

每一次设计稿更新，Icon酱都会帮你：

* 🎨 获取最新图标资源
* 📦 自动同步本地文件
* 🧩 生成 TypeScript 类型
* 🛡️ 保护你的自定义代码
* 🔍 告诉你发生了哪些变化

你只需要：

```bash
npx icon
```

剩下的交给她。

---

# ✨ Features

<div align="center">

|                      |                          |
| -------------------- | ------------------------ |
| ⚡ **极速同步**           | 调用 iconfont 接口，1～2 秒完成更新 |
| 🛡️ **安全覆盖**         | 只覆盖官方文件，不影响业务代码          |
| 🧩 **TypeScript 支持** | 自动生成 IconType 类型         |
| 🔍 **变化追踪**          | 清晰展示新增、修改、删除             |
| 🌱 **无效 Diff 消除**    | 内容未变化不会产生 Git 修改         |
| 🔄 **失败回滚**          | 更新失败自动恢复原状态              |

</div>

---

# 🚀 Quick Start

## 安装

```bash
npm install -D iconfont-sync
```

## 第一次使用

授权并选择项目：

```bash
npx icon login
```

同步图标：

```bash
npx icon fetch
```

以后：

```bash
npx icon
```

即可完成同步。

---

# 🎬 Demo

<div align="center">

<img src="./docs/assets/demo.gif" width="850">

</div>

---

# 📦 Commands

| 命令                     | 作用         |
| ---------------------- | ---------- |
| `icon`                 | 同步图标       |
| `icon fetch`           | 同步图标       |
| `icon fetch --dry-run` | 查看变化，不修改文件 |
| `icon fetch --force`   | 强制写入       |
| `icon login`           | 登录授权       |
| `icon init`            | 创建配置       |
| `icon logout`          | 清除授权       |
| `icon doctor`          | 检查接口状态     |

---

# ⚙️ Configuration

生成配置：

```bash
npx icon init
```

`iconfont.config.json`

```json
{
  "projectId": "1234567",
  "output": "src/assets/iconfont",
  "typeName": "IconType",
  "exclude": [
    "demo_index.html",
    "demo.css"
  ]
}
```

## 配置说明

| 字段        | 说明             |
| --------- | -------------- |
| projectId | iconfont 项目 ID |
| output    | 图标输出目录         |
| dts       | 类型文件位置         |
| typeName  | 类型名称           |
| prefix    | 图标名前缀          |
| exclude   | 忽略文件           |

---

# 🧩 Type Safe Icon

自动生成：

```ts
export type IconType =
  | "bianji1"
  | "chehui"
  | "daochu"
```

组件：

```vue
<script setup lang="ts">

import type { IconType }
from "@/assets/iconfont/iconfont"

defineProps<{
  type: IconType
}>()

</script>


<template>

<i :class="['iconfont', `icon-${type}`]" />

</template>
```

删除图标？

TypeScript 会直接提醒你。

---

# 🔄 Smart Replace

同步规则：

| 情况         | 操作 |
| ---------- | -- |
| 官方包存在      | 更新 |
| 本地额外文件     | 保留 |
| exclude 文件 | 跳过 |

你可以放心维护：

```
iconfont/

├── iconfont.css
├── iconfont.js
├── Icon.vue       ✅
├── index.ts       ✅
└── iconfont.d.ts
```

---

# 🔐 Authentication

登录后：

```
~/.iconfont-sync/auth.json
```

保存：

* Cookie
* 授权信息

不会：

* 上传到项目
* 提交 Git
* 保存账号密码

过期后重新：

```bash
npx icon login
```

---

# 🌙 Why iconfont-sync?

传统方式：

```
打开网页
 ↓
登录
 ↓
找到项目
 ↓
下载 zip
 ↓
解压
 ↓
删除旧文件
 ↓
复制新文件
 ↓
检查变化
```

现在：

```
npx icon
        ✨
        ↓
    自动完成
```

---

# 🛠 Development

```bash
npm run build

npm run typecheck

npm test
```

测试：

* 使用本地模拟接口
* 不访问真实账号
* 不影响真实项目

---

# 📚 Design

详细设计：

```
docs/DESIGN.md
```

---

<div align="center">

<img src="./docs/assets/footer.png" width="160">

### 🌸 Keep your icons beautiful.

Made with ❤️ by iconfont-sync

</div>

