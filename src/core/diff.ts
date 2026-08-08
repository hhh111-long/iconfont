import type { Glyph, IconDiff } from '../types.js'

/**
 * 对比新旧图标。
 * 以 font_class 为准 —— 它才是代码里实际引用的标识，
 * 中文名变了不影响编译，只作提示。
 */
export function diffGlyphs(previous: Glyph[] | null, next: Glyph[]): IconDiff {
  const nextMap = new Map(next.map((glyph) => [glyph.font_class, glyph]))

  if (previous === null) {
    // 首次同步：没有「变更」可言，交给调用方按「初始化」来展示
    return { added: [], removed: [], renamed: [], hasChanges: true }
  }

  const previousMap = new Map(previous.map((glyph) => [glyph.font_class, glyph]))

  const added: string[] = []
  const renamed: IconDiff['renamed'] = []
  for (const [fontClass, glyph] of nextMap) {
    const before = previousMap.get(fontClass)
    if (!before) {
      added.push(fontClass)
    } else if (before.name !== glyph.name) {
      renamed.push({ fontClass, from: before.name, to: glyph.name })
    }
  }

  const removed: string[] = []
  for (const fontClass of previousMap.keys()) {
    if (!nextMap.has(fontClass)) removed.push(fontClass)
  }

  added.sort()
  removed.sort()
  renamed.sort((a, b) => a.fontClass.localeCompare(b.fontClass))

  return {
    added,
    removed,
    renamed,
    hasChanges: added.length > 0 || removed.length > 0 || renamed.length > 0,
  }
}
