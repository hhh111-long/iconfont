import * as p from '@clack/prompts'
import pc from 'picocolors'
import puppeteer, { type Browser } from 'puppeteer-core'
import { BASE_URL } from '../core/api.js'
import { BROWSER_PROFILE_DIR, loadAuth } from '../core/auth.js'
import { detectBrowser } from '../core/browser.js'

const MANAGE_URL = `${BASE_URL}/manage/index?manage_type=myprojects`
/** 页面加载后再听一会儿，等它把接口都发出去 */
const WATCH_MS = 10_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 只保留参数名 —— ctoken 之类的值不该打到终端上 */
function paramNames(search: string): string {
  if (!search) return ''
  return [...new URLSearchParams(search).keys()].join(', ')
}

/**
 * 查清 iconfont 当前真实的 cookie 名和接口地址。
 *
 * 这个命令存在的理由：本工具依赖的是 iconfont 的内部接口，对方随时可能改。
 * 出问题时靠猜很费时间，不如直接监听页面自己发的请求 —— 那才是事实来源。
 */
export async function runDoctor(): Promise<void> {
  p.intro(pc.bgCyan(pc.black(' iconfont-sync doctor ')))

  const auth = await loadAuth()
  p.log.info(
    auth
      ? `本地授权：已保存${auth.ctoken ? '（含 ctoken）' : '（无 ctoken）'}`
      : '本地授权：没有，先跑 npx iconfont-sync login',
  )

  const browserInfo = detectBrowser()
  p.log.info(`浏览器：${browserInfo.name}  ${pc.dim(browserInfo.executablePath)}`)

  let browser: Browser | undefined
  try {
    browser = await puppeteer.launch({
      executablePath: browserInfo.executablePath,
      headless: false,
      userDataDir: BROWSER_PROFILE_DIR,
      defaultViewport: null,
      args: ['--window-size=1280,900'],
    })

    const page = (await browser.pages())[0] ?? (await browser.newPage())

    const apiCalls = new Map<string, { status: number; params: string }>()
    page.on('response', (res) => {
      const url = res.url()
      if (!url.includes('iconfont.cn') || !url.includes('/api/')) return
      const parsed = new URL(url)
      if (apiCalls.has(parsed.pathname)) return
      apiCalls.set(parsed.pathname, {
        status: res.status(),
        params: paramNames(parsed.search),
      })
    })

    const spin = p.spinner()
    spin.start('打开项目页，监听它自己发的接口…')
    await page.goto(MANAGE_URL, { waitUntil: 'domcontentloaded' })
    await sleep(WATCH_MS)
    spin.stop('抓取完成')

    const finalUrl = page.url()
    if (finalUrl.includes('/login')) {
      p.log.warn('被重定向到登录页 —— 浏览器里的登录态已失效，请在窗口里登录后重跑本命令')
    } else {
      p.log.success('处于登录态')
    }

    const cookies = (await browser.cookies()).filter((item) =>
      item.domain.includes('iconfont.cn'),
    )
    p.note(
      cookies.length
        ? cookies.map((item) => `${item.name}  ${pc.dim(`${item.value.length} 字符`)}`).join('\n')
        : '（一个都没有）',
      'iconfont.cn 的 cookie（只显示名字和长度）',
    )

    p.note(
      apiCalls.size
        ? [...apiCalls]
            .map(([path, info]) => `${info.status}  ${path}${info.params ? `\n     ${pc.dim(`参数: ${info.params}`)}` : ''}`)
            .join('\n')
        : '（没抓到 /api/ 请求）',
      '页面实际调用的接口',
    )

    // 在页面上下文里请求，天然带上 cookie 和同源身份，能区分「接口没了」和「我的请求头不对」
    const ctoken = cookies.find((item) => item.name === 'ctoken')?.value ?? ''
    const probe = await page.evaluate(async (token: string) => {
      const targets = [
        `/api/user/myprojects.json?ctoken=${token}&t=${Date.now()}`,
        `/api/project/detail.json?pid=0&ctoken=${token}&t=${Date.now()}`,
      ]
      const out: Array<{ path: string; status?: number; type?: string; preview?: string; error?: string }> = []
      for (const target of targets) {
        const path = target.split('?')[0] ?? target
        try {
          const res = await fetch(target, {
            headers: { 'x-requested-with': 'XMLHttpRequest', accept: 'application/json' },
          })
          const text = await res.text()
          out.push({
            path,
            status: res.status,
            type: res.headers.get('content-type') ?? '',
            preview: text.slice(0, 200),
          })
        } catch (err) {
          out.push({ path, error: String(err) })
        }
      }
      return out
    }, ctoken)

    p.note(
      probe
        .map((item) =>
          item.error
            ? `${item.path}\n  请求失败: ${item.error}`
            : `${item.path}\n  HTTP ${item.status}  ${item.type}\n  ${pc.dim((item.preview ?? '').replace(/\s+/g, ' ').slice(0, 160))}`,
        )
        .join('\n\n'),
      '本工具用到的接口',
    )

    p.outro('看完关掉浏览器窗口即可。若与工具预期不符，请把以上输出反馈出来')
  } finally {
    if (browser) await browser.close().catch(() => {})
  }
}
