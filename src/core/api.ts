import { CliError } from '../errors.js'
import type { AuthData } from '../types.js'

/** 允许改写基址，便于本地联调和自动化测试 */
export const BASE_URL = process.env.ICONFONT_SYNC_BASE_URL ?? 'https://www.iconfont.cn'

/** 部分接口会校验 UA，用一个常见的桌面 UA */
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

/** iconfont 接口统一的响应信封 */
interface ApiEnvelope<T> {
  code: number
  message?: string
  data: T
}

export interface ProjectSummary {
  id: string
  name: string
  iconCount: number
  /** 「我的项目」或「团队项目」，仅用于列表分组显示 */
  scope: string
}

export interface ProjectDetail {
  id: string
  name: string
  fontFamily: string
  iconCount: number
}

function buildHeaders(auth: AuthData, referer: string): Record<string, string> {
  return {
    cookie: auth.cookie,
    referer,
    'user-agent': USER_AGENT,
    'x-requested-with': 'XMLHttpRequest',
    accept: 'application/json, text/javascript, */*; q=0.01',
  }
}

function sessionExpired(): CliError {
  return new CliError(
    '登录状态已失效',
    '运行 npx iconfont-sync login 重新授权',
  )
}

/** 调用 JSON 接口，把「登录失效」和「接口变更」区分开报错 */
async function apiGet<T>(
  path: string,
  params: Record<string, string>,
  auth: AuthData,
  referer: string,
): Promise<T> {
  const url = new URL(path, BASE_URL)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  // ctoken 不是 cookie，而是页面 JS 里的值；拿不到时也能调通 GET 接口，所以是可选的
  if (auth.ctoken) url.searchParams.set('ctoken', auth.ctoken)
  url.searchParams.set('t', String(Date.now()))

  let res: Response
  try {
    res = await fetch(url, { headers: buildHeaders(auth, referer), redirect: 'manual' })
  } catch (err) {
    throw new CliError(`请求 iconfont 失败：${(err as Error).message}`, '检查网络或代理设置')
  }

  // 未登录时 iconfont 会 302 到登录页
  if (res.status >= 300 && res.status < 400) throw sessionExpired()
  if (res.status === 401 || res.status === 403) throw sessionExpired()
  if (!res.ok) {
    throw new CliError(`iconfont 接口返回 HTTP ${res.status}`, `接口地址：${url.pathname}`)
  }

  const text = await res.text()
  // 登录失效时常见的表现是返回登录页 HTML 而不是 JSON
  if (text.trimStart().startsWith('<')) throw sessionExpired()

  let body: ApiEnvelope<T>
  try {
    body = JSON.parse(text) as ApiEnvelope<T>
  } catch {
    throw new CliError(
      `iconfont 接口返回了非预期内容（${url.pathname}）`,
      'iconfont 可能调整了接口，请反馈这条报错',
    )
  }

  if (body.code !== 200) {
    // 常见的未登录错误码走统一提示，其余原样透出
    if (body.code === 10001 || body.code === 10101) throw sessionExpired()
    throw new CliError(
      `iconfont 接口报错：${body.message ?? `code ${body.code}`}`,
      `接口地址：${url.pathname}`,
    )
  }

  return body.data
}

function pickNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** 拉取当前账号可见的项目，供 login 时选择 */
export async function fetchProjects(auth: AuthData): Promise<ProjectSummary[]> {
  const data = await apiGet<Record<string, unknown>>(
    '/api/user/myprojects.json',
    {},
    auth,
    `${BASE_URL}/manage/index?manage_type=myprojects`,
  )

  const groups: Array<[string, string]> = [
    ['ownProjects', '我的项目'],
    ['corpProjects', '团队项目'],
  ]

  const result: ProjectSummary[] = []
  for (const [key, scope] of groups) {
    const list = data[key]
    if (!Array.isArray(list)) continue
    for (const item of list as Array<Record<string, unknown>>) {
      if (item?.id == null) continue
      result.push({
        id: String(item.id),
        name: typeof item.name === 'string' ? item.name : `项目 ${String(item.id)}`,
        iconCount: pickNumber(item.icon_count ?? item.iconCount),
        scope,
      })
    }
  }
  return result
}

/** 拉取项目详情，同时兼作「登录态是否还有效」的探测 */
export async function fetchProjectDetail(
  auth: AuthData,
  projectId: string,
): Promise<ProjectDetail> {
  const data = await apiGet<Record<string, unknown>>(
    '/api/project/detail.json',
    { pid: projectId },
    auth,
    `${BASE_URL}/manage/index?manage_type=myprojects&projectId=${projectId}`,
  )

  const project = (data.project ?? data) as Record<string, unknown>
  const icons = data.icons
  return {
    id: String(project.id ?? projectId),
    name: typeof project.name === 'string' ? project.name : `项目 ${projectId}`,
    fontFamily: typeof project.font_family === 'string' ? project.font_family : '',
    iconCount: Array.isArray(icons) ? icons.length : pickNumber(project.icon_count),
  }
}

/** 下载项目 zip，返回原始字节 */
export async function downloadProjectZip(
  auth: AuthData,
  projectId: string,
): Promise<Buffer> {
  const url = new URL('/api/project/download.zip', BASE_URL)
  url.searchParams.set('pid', projectId)
  if (auth.ctoken) url.searchParams.set('ctoken', auth.ctoken)

  const referer = `${BASE_URL}/manage/index?manage_type=myprojects&projectId=${projectId}`
  let res: Response
  try {
    res = await fetch(url, {
      headers: {
        cookie: auth.cookie,
        referer,
        'user-agent': USER_AGENT,
        accept: 'application/zip, application/octet-stream, */*',
      },
      redirect: 'manual',
    })
  } catch (err) {
    throw new CliError(`下载失败：${(err as Error).message}`, '检查网络或代理设置')
  }

  if (res.status >= 300 && res.status < 400) throw sessionExpired()
  if (!res.ok) throw new CliError(`下载失败，HTTP ${res.status}`)

  const buffer = Buffer.from(await res.arrayBuffer())

  // zip 的魔数是 PK\x03\x04；拿到别的说明多半是登录页或错误 JSON
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    const preview = buffer.subarray(0, 200).toString('utf8')
    if (preview.includes('login') || preview.trimStart().startsWith('<')) throw sessionExpired()
    throw new CliError(
      '下载到的不是 zip 文件',
      `服务端返回的开头是：${preview.slice(0, 120)}`,
    )
  }

  return buffer
}
