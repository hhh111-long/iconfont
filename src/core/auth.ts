import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AuthData } from '../types.js'

/**
 * 授权信息存在用户目录而非项目里，跨项目复用且不会误提交进 git。
 * ICONFONT_SYNC_HOME 可改写位置，便于 CI 和自动化测试隔离。
 */
export const AUTH_DIR = process.env.ICONFONT_SYNC_HOME ?? join(homedir(), '.iconfont-sync')
export const AUTH_FILE = join(AUTH_DIR, 'auth.json')

/** 浏览器配置目录。复用它，iconfont 的「记住我」才能跨次 login 生效 */
export const BROWSER_PROFILE_DIR = join(AUTH_DIR, 'browser-profile')

export async function loadAuth(): Promise<AuthData | null> {
  let text: string
  try {
    text = await readFile(AUTH_FILE, 'utf8')
  } catch {
    return null
  }

  try {
    const data = JSON.parse(text) as Partial<AuthData>
    // ctoken 可能为空 —— 它不是 cookie，拿不到也不影响 GET 接口
    if (!data.cookie) return null
    return { cookie: data.cookie, ctoken: data.ctoken ?? '', savedAt: data.savedAt ?? '' }
  } catch {
    // 文件损坏等同于未授权，重新 login 即可覆盖
    return null
  }
}

export async function saveAuth(data: Omit<AuthData, 'savedAt'>): Promise<AuthData> {
  await mkdir(AUTH_DIR, { recursive: true })
  const full: AuthData = { ...data, savedAt: new Date().toISOString() }
  await writeFile(AUTH_FILE, `${JSON.stringify(full, null, 2)}\n`, {
    encoding: 'utf8',
    // 含登录凭据，尽量只给当前用户读写（Windows 上无效但无害）
    mode: 0o600,
  })
  return full
}

export async function clearAuth(): Promise<void> {
  await rm(AUTH_FILE, { force: true })
}

/** 授权保存至今的天数，用于提示；拿不到时返回 null */
export function authAgeInDays(auth: AuthData): number | null {
  if (!auth.savedAt) return null
  const saved = Date.parse(auth.savedAt)
  if (Number.isNaN(saved)) return null
  return Math.floor((Date.now() - saved) / 86_400_000)
}
