import * as p from '@clack/prompts'
import pc from 'picocolors'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { downloadProjectZip, fetchProjectDetail } from '../core/api.js'
import { MANIFEST_FILENAME, extractPackage } from '../core/archive.js'
import { authAgeInDays, loadAuth } from '../core/auth.js'
import { generateDts } from '../core/codegen.js'
import { diffGlyphs } from '../core/diff.js'
import { applyReplace, planReplace, type ReplacePlan } from '../core/replace.js'
import { loadConfig } from '../config.js'
import { CliError } from '../errors.js'
import type { IconDiff, IconfontManifest, ResolvedConfig } from '../types.js'

export interface SyncOptions {
  /** 只展示会发生什么，不写任何文件 */
  dryRun?: boolean
  /** 即使内容没变也强制重写 */
  force?: boolean
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 读目标目录里现有的 iconfont.json，用来和新包做对比；没有就是首次同步 */
async function readPreviousManifest(outputDir: string): Promise<IconfontManifest | null> {
  try {
    const raw = await readFile(join(outputDir, MANIFEST_FILENAME), 'utf8')
    const parsed = JSON.parse(raw) as Partial<IconfontManifest>
    if (!Array.isArray(parsed.glyphs)) return null
    return parsed as IconfontManifest
  } catch {
    return null
  }
}

function renderDiff(
  diff: IconDiff,
  isFirstSync: boolean,
  totalIcons: number,
  prefix: string,
): void {
  if (isFirstSync) {
    p.log.info(`首次同步，共 ${pc.bold(String(totalIcons))} 个图标`)
    return
  }

  if (!diff.hasChanges) {
    p.log.info('图标列表没有变化')
    return
  }

  const parts: string[] = []
  if (diff.added.length) parts.push(pc.green(`+${diff.added.length} 新增`))
  if (diff.removed.length) parts.push(pc.red(`-${diff.removed.length} 删除`))
  if (diff.renamed.length) parts.push(pc.yellow(`${diff.renamed.length} 改名`))

  // 带上前缀显示，这样看到的名字就是代码里实际写的那个
  const lines: string[] = []
  for (const name of diff.added) lines.push(pc.green(`+ ${prefix}${name}`))
  for (const name of diff.removed) {
    lines.push(`${pc.red(`- ${prefix}${name}`)}  ${pc.dim('← 引用处会编译报错')}`)
  }
  for (const item of diff.renamed) {
    lines.push(
      pc.yellow(`~ ${prefix}${item.fontClass}  ${pc.dim(`${item.from} → ${item.to}`)}`),
    )
  }

  p.note(lines.join('\n'), `图标变更  ${parts.join('  ')}`)
}

/** dts 若在 output 目录内，它属于我们自己管理的文件，不该混进「保留的自定义文件」里展示 */
function preservedForDisplay(plan: ReplacePlan, config: ResolvedConfig): string[] {
  if (!config.dtsPath) return plan.preserved
  const rel = relative(config.outputDir, config.dtsPath)
  if (rel.startsWith('..')) return plan.preserved
  const normalized = rel.split(sep).join('/')
  return plan.preserved.filter((path) => path !== normalized)
}

/** 内容没变就不写，避免制造无意义的 git diff */
async function writeIfChanged(filePath: string, content: string): Promise<boolean> {
  try {
    if ((await readFile(filePath, 'utf8')) === content) return false
  } catch {
    // 文件不存在，照常写
  }
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, content, 'utf8')
  return true
}

export async function runSync(options: SyncOptions = {}): Promise<void> {
  const config = await loadConfig()

  const auth = await loadAuth()
  if (!auth) {
    throw new CliError('还没有授权', '先运行 npx iconfont-sync login')
  }

  p.intro(pc.bgCyan(pc.black(' iconfont-sync ')))

  const age = authAgeInDays(auth)
  if (age !== null && age > 60) {
    p.log.warn(`授权已保存 ${age} 天，若同步失败请重新运行 login`)
  }

  const spin = p.spinner()

  spin.start('校验登录状态…')
  const detail = await fetchProjectDetail(auth, config.projectId)
  spin.stop(`已登录 · ${pc.bold(detail.name)}`)

  spin.start('下载图标包…')
  const zipBuffer = await downloadProjectZip(auth, config.projectId)
  spin.stop(`下载完成 ${formatBytes(zipBuffer.byteLength)}`)

  const { manifest, files } = extractPackage(zipBuffer)

  const prefix = config.prefix

  const previous = await readPreviousManifest(config.outputDir)
  const diff = diffGlyphs(previous?.glyphs ?? null, manifest.glyphs)
  renderDiff(diff, previous === null, manifest.glyphs.length, prefix)

  const plan = await planReplace(files, config.outputDir, config.exclude)
  const pendingWrites = plan.writes.filter((write) => !write.unchanged)
  const dtsContent = config.dtsPath
    ? generateDts(manifest.glyphs, config.typeName, manifest.name || detail.name, prefix)
    : null

  if (options.dryRun) {
    const lines = [
      ...pendingWrites.map((write) =>
        write.isNew ? pc.green(`新增  ${write.relativePath}`) : `更新  ${write.relativePath}`,
      ),
      ...plan.skipped.map((path) => pc.dim(`跳过  ${path}（exclude）`)),
      ...preservedForDisplay(plan, config).map((path) => pc.dim(`保留  ${path}`)),
    ]
    if (config.dtsPath) lines.push(`类型  ${relative(config.root, config.dtsPath)}`)
    p.note(
      lines.length ? lines.join('\n') : '没有任何文件需要改动',
      `预演 · ${relative(config.root, config.outputDir) || '.'}`,
    )
    p.outro(pc.dim('这是 --dry-run，没有写入任何文件'))
    return
  }

  if (pendingWrites.length === 0 && !diff.hasChanges && !options.force) {
    // 图标文件没变，但类型文件仍可能因为改了 prefix/typeName 配置而需要重写
    let dtsNote = ''
    if (config.dtsPath && dtsContent && (await writeIfChanged(config.dtsPath, dtsContent))) {
      dtsNote = `，已更新类型 ${relative(config.root, config.dtsPath)}`
    }
    p.outro(dtsNote ? `图标没有变化${dtsNote}` : '图标已是最新，没有改动任何文件')
    return
  }

  spin.start('写入图标文件…')
  const written = await applyReplace(plan, config.outputDir)
  const preserved = preservedForDisplay(plan, config)
  spin.stop(
    `写入 ${written} 个文件到 ${pc.cyan(relative(config.root, config.outputDir) || '.')}` +
      (preserved.length ? pc.dim(`，保留 ${preserved.length} 个自定义文件`) : ''),
  )

  if (config.dtsPath && dtsContent) {
    const changed = await writeIfChanged(config.dtsPath, dtsContent)
    const dtsRelative = relative(config.root, config.dtsPath)
    p.log.success(
      changed
        ? `生成类型 ${pc.cyan(dtsRelative)}（${manifest.glyphs.length} 个图标）`
        : pc.dim(`类型无变化 ${dtsRelative}`),
    )
  }

  if (diff.removed.length > 0) {
    p.log.warn(`有 ${diff.removed.length} 个图标被删除，记得检查代码里的引用`)
  }

  p.outro('同步完成')
}
