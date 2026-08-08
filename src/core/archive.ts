import AdmZip from 'adm-zip'
import { CliError } from '../errors.js'
import type { Glyph, IconfontManifest } from '../types.js'

export const MANIFEST_FILENAME = 'iconfont.json'

export interface ExtractedPackage {
  manifest: IconfontManifest
  /** 相对路径（已剥掉压缩包顶层目录）→ 文件内容 */
  files: Map<string, Buffer>
}

/**
 * iconfont 的压缩包内容都装在一层 font_xxxxxx/ 目录里，
 * 这里把这层剥掉，让调用方拿到的路径就是最终要写进项目的相对路径。
 */
function makeRootStripper(paths: string[]): (path: string) => string {
  if (paths.length === 0) return (path) => path

  const firstSegments = paths.map((path) => path.split('/')[0] ?? '')
  const root = firstSegments[0]
  if (!root) return (path) => path

  const sharesRoot = firstSegments.every((segment) => segment === root)
  const allNested = paths.every((path) => path.includes('/'))
  if (!sharesRoot || !allNested) return (path) => path

  return (path) => path.slice(root.length + 1)
}

function parseManifest(raw: Buffer): IconfontManifest {
  let parsed: Partial<IconfontManifest>
  try {
    parsed = JSON.parse(raw.toString('utf8')) as Partial<IconfontManifest>
  } catch (err) {
    throw new CliError(`${MANIFEST_FILENAME} 解析失败：${(err as Error).message}`)
  }

  if (!Array.isArray(parsed.glyphs)) {
    throw new CliError(`${MANIFEST_FILENAME} 里没有 glyphs 字段`, 'iconfont 的下载格式可能变了')
  }

  const glyphs = parsed.glyphs.filter(
    (glyph): glyph is Glyph => typeof glyph?.font_class === 'string' && glyph.font_class.length > 0,
  )
  if (glyphs.length === 0) {
    throw new CliError(
      '下载到的图标包里一个图标都没有',
      '确认 iconfont 上这个项目确实有图标，避免用空包覆盖掉现有文件',
    )
  }

  return {
    id: String(parsed.id ?? ''),
    name: parsed.name ?? '',
    font_family: parsed.font_family ?? '',
    css_prefix_text: parsed.css_prefix_text ?? '',
    description: parsed.description,
    glyphs,
  }
}

/** 解压并校验图标包；任何一步不对都抛错，绝不返回半成品给替换环节 */
export function extractPackage(zipBuffer: Buffer): ExtractedPackage {
  let entries: AdmZip.IZipEntry[]
  try {
    entries = new AdmZip(zipBuffer).getEntries()
  } catch (err) {
    throw new CliError(`压缩包解析失败：${(err as Error).message}`)
  }

  const fileEntries = entries.filter((entry) => !entry.isDirectory)
  if (fileEntries.length === 0) throw new CliError('压缩包是空的')

  const strip = makeRootStripper(fileEntries.map((entry) => entry.entryName))

  const files = new Map<string, Buffer>()
  for (const entry of fileEntries) {
    const relativePath = strip(entry.entryName)
    if (!relativePath) continue
    files.set(relativePath, entry.getData())
  }

  const manifestRaw = files.get(MANIFEST_FILENAME)
  if (!manifestRaw) {
    throw new CliError(
      `压缩包里没有 ${MANIFEST_FILENAME}`,
      '下载到的可能不是完整的图标包，或 iconfont 改了打包格式',
    )
  }

  return { manifest: parseManifest(manifestRaw), files }
}
