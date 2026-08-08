import * as p from '@clack/prompts'
import pc from 'picocolors'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fetchProjects, type ProjectSummary } from '../core/api.js'
import { loadAuth } from '../core/auth.js'
import { CONFIG_FILENAME, DEFAULTS, saveConfig } from '../config.js'

/** 已授权时直接列出项目让用户选，省得自己去 URL 里抠 projectId */
async function pickProjectId(): Promise<string | null> {
  const auth = await loadAuth()
  if (!auth) return null

  let projects: ProjectSummary[]
  try {
    projects = await fetchProjects(auth)
  } catch {
    // 授权过期不该让 init 走不下去，退回手填
    return null
  }
  if (projects.length === 0) return null

  const selected = await p.select<string>({
    message: '选择要同步的图标项目',
    options: projects.map((project) => ({
      value: project.id,
      label:
        project.iconCount > 0
          ? `${project.name} ${pc.dim(`(${project.iconCount} 个图标)`)}`
          : project.name,
      hint: project.scope,
    })),
  })
  return p.isCancel(selected) ? null : selected
}

export async function runInit(): Promise<void> {
  p.intro(pc.bgCyan(pc.black(' iconfont-sync init ')))

  const configPath = join(process.cwd(), CONFIG_FILENAME)
  if (existsSync(configPath)) {
    const overwrite = await p.confirm({
      message: `${CONFIG_FILENAME} 已存在，要覆盖吗？`,
      initialValue: false,
    })
    if (p.isCancel(overwrite) || !overwrite) {
      p.outro('已取消')
      return
    }
  }

  let projectId = await pickProjectId()

  if (!projectId) {
    p.log.info('还没授权，或者拉不到项目列表 —— 可以先手填 projectId')
    const input = await p.text({
      message: 'iconfont 项目 ID',
      placeholder: '从项目页 URL 的 projectId= 后面复制',
      validate: (value) =>
        /^\d+$/.test((value ?? '').trim()) ? undefined : 'projectId 应该是一串数字',
    })
    if (p.isCancel(input)) {
      p.outro('已取消')
      return
    }
    projectId = input.trim()
  }

  const output = await p.text({
    message: '图标文件放在哪个目录？',
    placeholder: DEFAULTS.output,
    defaultValue: DEFAULTS.output,
  })
  if (p.isCancel(output)) {
    p.outro('已取消')
    return
  }

  await saveConfig(configPath, { projectId, output: output || DEFAULTS.output })
  p.log.success(`已生成 ${pc.cyan(CONFIG_FILENAME)}`)

  const auth = await loadAuth()
  p.outro(
    auth
      ? `运行 ${pc.cyan('npx iconfont-sync')} 开始同步`
      : `先运行 ${pc.cyan('npx iconfont-sync login')} 完成授权`,
  )
}
