import type { Glyph } from '../types.js'

const HEADER = '// 此文件由 iconfont-sync 自动生成，请勿手动修改。'

function escapeComment(text: string): string {
  return text.replace(/\*\//g, '*\\/').replace(/[\r\n]+/g, ' ')
}

/** 图标名要放进单引号字符串字面量，反斜杠和单引号必须转义，否则生成的是语法错误的 TS */
function escapeStringLiteral(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

/**
 * 生成图标名的联合类型。
 * 排序后输出，保证图标顺序变化不会产生无意义的 git diff。
 *
 * prefix 会拼在 font_class 前面 —— iconfont.json 里的 font_class 是裸名，
 * 而 CSS 类名和 SVG symbol id 实际都带 css_prefix_text 前缀。
 */
export function generateDts(
  glyphs: Glyph[],
  typeName: string,
  projectName: string,
  prefix: string,
): string {
  const names = [...new Set(glyphs.map((glyph) => `${prefix}${glyph.font_class}`))].sort()

  const lines = [
    HEADER,
    `// 项目：${escapeComment(projectName) || '未命名'}    图标数：${names.length}`,
    '',
    `export type ${typeName} =`,
    ...names.map((name) => `  | '${escapeStringLiteral(name)}'`),
    '',
  ]

  return `${lines.join('\n')}`
}
