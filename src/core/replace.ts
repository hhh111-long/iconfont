import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { CliError } from '../errors.js'

export interface PlannedWrite {
  relativePath: string
  content: Buffer
  /** 目标目录里原本没有这个文件 */
  isNew: boolean
  /** 内容与现有文件完全一致，可以跳过写入 */
  unchanged: boolean
}

export interface ReplacePlan {
  writes: PlannedWrite[]
  /** 被 exclude 命中、不写进项目的文件 */
  skipped: string[]
  /** 目标目录里有、压缩包里没有的文件 —— 原样保留，这是「保留自定义文件」的关键 */
  preserved: string[]
}

interface Backup {
  path: string
  /** null 表示这个文件是本次新建的，回滚时应该删掉 */
  previous: Buffer | null
}

/**
 * 压缩包里的路径不可信，必须确认拼出来的目标仍在 output 目录内，
 * 否则一个 ../../ 就能让下载内容写到项目外（zip slip）。
 */
function safeJoin(outputDir: string, relativePath: string): string {
  const base = resolve(outputDir)
  const target = resolve(base, relativePath)
  if (target !== base && !target.startsWith(base + sep)) {
    throw new CliError(
      `压缩包里存在越界路径：${relativePath}`,
      '出于安全考虑已中止，没有写入任何文件',
    )
  }
  return target
}

/** 列出目录下所有文件，返回以 / 分隔的相对路径；目录不存在时返回空数组 */
async function listExistingFiles(dir: string): Promise<string[]> {
  let entries
  try {
    entries = await readdir(dir, { recursive: true, withFileTypes: true })
  } catch {
    return []
  }

  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const parentRelative = relative(dir, entry.parentPath)
      const full = parentRelative ? join(parentRelative, entry.name) : entry.name
      return full.split(sep).join('/')
    })
}

/**
 * 算出要写哪些文件。
 * 规则：压缩包里有的才覆盖；目标目录里多出来的一律保留。
 */
export async function planReplace(
  files: Map<string, Buffer>,
  outputDir: string,
  exclude: string[],
): Promise<ReplacePlan> {
  const excludeSet = new Set(exclude)
  const existing = new Set(await listExistingFiles(outputDir))

  const writes: PlannedWrite[] = []
  const skipped: string[] = []

  for (const [relativePath, content] of files) {
    if (excludeSet.has(relativePath)) {
      skipped.push(relativePath)
      continue
    }

    const target = safeJoin(outputDir, relativePath)
    const isNew = !existing.has(relativePath)

    let unchanged = false
    if (!isNew) {
      try {
        unchanged = (await readFile(target)).equals(content)
      } catch {
        unchanged = false
      }
    }

    writes.push({ relativePath, content, isNew, unchanged })
  }

  const willWrite = new Set(writes.map((write) => write.relativePath))
  const preserved = [...existing].filter((path) => !willWrite.has(path)).sort()

  return { writes, skipped, preserved }
}

async function rollback(backups: Backup[]): Promise<void> {
  for (const backup of [...backups].reverse()) {
    try {
      if (backup.previous === null) {
        await rm(backup.path, { force: true })
      } else {
        await writeFile(backup.path, backup.previous)
      }
    } catch {
      // 回滚本身已是兜底手段，单个文件失败也要继续恢复其余文件
    }
  }
}

/**
 * 执行写入。先把要覆盖的原内容读进内存做备份（图标包总共不到 1MB），
 * 任何一个文件写失败就整体回滚，不留下写了一半的目录。
 * 返回实际写入的文件数。
 */
export async function applyReplace(plan: ReplacePlan, outputDir: string): Promise<number> {
  const pending = plan.writes.filter((write) => !write.unchanged)
  if (pending.length === 0) return 0

  await mkdir(outputDir, { recursive: true })

  const backups: Backup[] = []
  try {
    for (const write of pending) {
      const target = safeJoin(outputDir, write.relativePath)

      let previous: Buffer | null = null
      try {
        previous = await readFile(target)
      } catch {
        previous = null
      }
      backups.push({ path: target, previous })

      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, write.content)
    }
  } catch (err) {
    await rollback(backups)
    throw new CliError(
      `写入失败，已回滚到同步前的状态：${(err as Error).message}`,
      `检查 ${outputDir} 的写入权限，或是否有编辑器/进程正占用字体文件`,
    )
  }

  return pending.length
}
