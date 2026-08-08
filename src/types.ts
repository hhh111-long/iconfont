/** iconfont.json 里的单个图标 */
export interface Glyph {
  icon_id: string
  /** 中文名，例如「首页」 */
  name: string
  /** 类名，例如 icon-home —— 这就是生成类型时用的值 */
  font_class: string
  unicode: string
  unicode_decimal: number
}

/** 解压产物中 iconfont.json 的结构 */
export interface IconfontManifest {
  id: string
  name: string
  font_family: string
  css_prefix_text: string
  description?: string
  glyphs: Glyph[]
}

/** iconfont.config.json 的原始内容（字段都可选，加载时补默认值） */
export interface RawConfig {
  projectId?: string | number
  output?: string
  dts?: string | false
  typeName?: string
  prefix?: string
  exclude?: string[]
}

/** 补全默认值、路径转绝对后的配置 */
export interface ResolvedConfig {
  projectId: string
  /** 图标文件写入目录（绝对路径） */
  outputDir: string
  /** 类型文件路径（绝对路径），false 表示不生成 */
  dtsPath: string | false
  /** 生成的类型名，默认 IconType */
  typeName: string
  /**
   * 图标名前缀，默认空串 —— 即直接输出 iconfont.json 里的 font_class 原值。
   * 组件若不自己拼前缀、要直接拿它当 CSS 类名或 symbol id 用，配成 "icon-"。
   */
  prefix: string
  /** 不写入项目的文件名 */
  exclude: string[]
  /** 配置文件所在目录（绝对路径） */
  root: string
  /** 配置文件本身的路径 */
  configPath: string
}

/** 存在 ~/.iconfont-sync/auth.json 的授权信息 */
export interface AuthData {
  /** 完整 cookie 串，直接作为请求头发送 */
  cookie: string
  /**
   * CSRF token。注意它不是 cookie，而是页面 JS 里的值，
   * 靠监听页面请求抓取；抓不到时留空也能调通 GET 接口。
   */
  ctoken: string
  /** ISO 时间，用于提示「授权于 X 天前」 */
  savedAt: string
}

/** 新旧图标对比结果 */
export interface IconDiff {
  added: string[]
  removed: string[]
  /** 类名没变但中文名变了的，仅作提示，不影响编译 */
  renamed: Array<{ fontClass: string; from: string; to: string }>
  hasChanges: boolean
}
