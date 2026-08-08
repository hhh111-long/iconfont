import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { CliError } from './errors.js'
import type { RawConfig, ResolvedConfig } from './types.js'

export const CONFIG_FILENAME = 'iconfont.config.json'

export const DEFAULTS = {
  output: 'src/assets/iconfont',
  typeName: 'IconType',
  /** iconfont 的演示页对项目没用，默认不写入 */
  exclude: ['demo_index.html', 'demo.css'],
} as const

/** 默认的类型文件名，放在 output 目录内 */
const DEFAULT_DTS_NAME = 'iconfont.d.ts'

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/

/** 从 cwd 逐级向上找配置文件，找不到返回 null */
export function findConfigFile(cwd: string = process.cwd()): string | null {
  let dir = resolve(cwd)
  for (;;) {
    const candidate = join(dir, CONFIG_FILENAME)
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/** 把可能是相对路径的值转成绝对路径 */
function toAbsolute(value: string, root: string): string {
  return isAbsolute(value) ? value : resolve(root, value)
}

export async function loadConfig(cwd: string = process.cwd()): Promise<ResolvedConfig> {
  const configPath = findConfigFile(cwd)
  if (!configPath) {
    throw new CliError(
      `没有找到 ${CONFIG_FILENAME}`,
      '运行 npx icon init 或 icon init 生成配置文件',
    )
  }

  const root = dirname(configPath)
  const text = await readFile(configPath, 'utf8')

  let raw: RawConfig
  try {
    raw = JSON.parse(text) as RawConfig
  } catch (err) {
    throw new CliError(
      `${CONFIG_FILENAME} 不是合法的 JSON：${(err as Error).message}`,
      `检查 ${configPath}`,
    )
  }

  const projectId = raw.projectId == null ? '' : String(raw.projectId).trim()
  if (!projectId) {
    throw new CliError(
      `${CONFIG_FILENAME} 缺少 projectId`,
      '运行 npx iconfont-sync login 可以从你的项目列表里选一个并自动写入',
    )
  }

  const outputDir = toAbsolute(raw.output?.trim() || DEFAULTS.output, root)

  let dtsPath: string | false
  if (raw.dts === false) {
    dtsPath = false
  } else if (typeof raw.dts === 'string' && raw.dts.trim()) {
    dtsPath = toAbsolute(raw.dts.trim(), root)
  } else {
    dtsPath = join(outputDir, DEFAULT_DTS_NAME)
  }

  const typeName = raw.typeName?.trim() || DEFAULTS.typeName
  if (!IDENTIFIER_RE.test(typeName)) {
    throw new CliError(`typeName「${typeName}」不是合法的 TypeScript 标识符`)
  }

  const exclude = Array.isArray(raw.exclude) ? raw.exclude : [...DEFAULTS.exclude]
  if (exclude.some((item) => typeof item !== 'string')) {
    throw new CliError('exclude 必须是字符串数组')
  }

  // 默认输出 font_class 原值；组件一般会自己拼 icon- 前缀
  const prefix = typeof raw.prefix === 'string' ? raw.prefix : ''

  return { projectId, outputDir, dtsPath, typeName, prefix, exclude, root, configPath }
}

/** init 命令写配置；字段顺序固定，方便 review diff */
export async function saveConfig(
  filePath: string,
  config: Required<Pick<RawConfig, 'projectId' | 'output'>> & Partial<RawConfig>,
): Promise<void> {
  const body: RawConfig = {
    projectId: String(config.projectId),
    output: config.output,
    typeName: config.typeName ?? DEFAULTS.typeName,
    exclude: config.exclude ?? [...DEFAULTS.exclude],
  }
  if (config.dts !== undefined) body.dts = config.dts
  await writeFile(filePath, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
}

/**
 * 只更新配置里的 projectId，保留用户其它字段和格式之外的内容。
 * login 命令选完项目后调用。
 */
export async function updateProjectId(filePath: string, projectId: string): Promise<void> {
  let raw: RawConfig = {}
  if (existsSync(filePath)) {
    try {
      raw = JSON.parse(await readFile(filePath, 'utf8')) as RawConfig
    } catch {
      // 文件损坏时不要静默覆盖用户内容
      throw new CliError(
        `${CONFIG_FILENAME} 不是合法的 JSON，无法写入 projectId`,
        `请先修复 ${filePath}`,
      )
    }
  }
  raw.projectId = projectId
  await writeFile(filePath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8')
}
