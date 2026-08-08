import * as p from '@clack/prompts'
import pc from 'picocolors'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { join } from 'node:path'
import { fetchProjects, type ProjectSummary } from '../core/api.js'
import { AUTH_DIR, BROWSER_PROFILE_DIR, saveAuth } from '../core/auth.js'
import { detectBrowser } from '../core/browser.js'
import { CONFIG_FILENAME, DEFAULTS, findConfigFile, saveConfig, updateProjectId } from '../config.js'
import { CliError } from '../errors.js'
import type { AuthData } from '../types.js'

const LOGIN_URL = 'https://www.iconfont.cn/login'
/** 登录后跳到这里，页面会自己发带 ctoken 的接口请求，正好被监听器抓到 */
const MANAGE_URL = 'https://www.iconfont.cn/manage/index?manage_type=myprojects'
const POLL_INTERVAL_MS = 1500
const DEFAULT_TIMEOUT_MS = 5 * 60_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function findFirst(page: Page, selectors: string[]) {
  for (const selector of selectors) {
    const handle = await page.$(selector)
    if (handle) return handle
  }
  return null
}

/**
 * 配了环境变量就帮忙填表，省去手打账号密码。
 * 只填不提交 —— 让用户自己点登录，遇到滑块验证码时也能自然处理。
 * 任何一步失败都静默跳过，自动化不该挡住人工操作。
 */
async function tryAutofill(page: Page): Promise<boolean> {
  const username = process.env.ICONFONT_USERNAME
  const password = process.env.ICONFONT_PASSWORD
  if (!username || !password) return false

  try {
    const userInput = await findFirst(page, [
      '#userid',
      'input[name="userid"]',
      'input[name="username"]',
      'input[type="text"]',
    ])
    const passInput = await findFirst(page, [
      '#password',
      'input[name="password"]',
      'input[type="password"]',
    ])
    if (!userInput || !passInput) return false

    await userInput.type(username, { delay: 20 })
    await passInput.type(password, { delay: 20 })
    return true
  } catch {
    return false
  }
}

/** 把浏览器里 iconfont 域下的 cookie 拼成请求头格式 */
async function readIconfontCookies(browser: Browser): Promise<string | null> {
  const all = await browser.cookies()
  const relevant = all.filter((item) => item.domain.includes('iconfont.cn'))
  if (relevant.length === 0) return null
  return relevant.map((item) => `${item.name}=${item.value}`).join('; ')
}

/**
 * 轮询等待登录完成。
 *
 * 判定标准是「拿当前 cookie 真调一次接口能不能通」，而不是某个 cookie 出现了、
 * 或某个元素渲染了 —— 那些都依赖 iconfont 的实现细节，改版就失效。
 *
 * 每次失败的原因都透传出去显示：否则「还没登录」和「接口变了」看起来一模一样，
 * 卡住时根本没法排查。
 */
async function waitForLogin(
  browser: Browser,
  page: Page,
  getCtoken: () => string,
  timeoutMs: number,
  onTick: (secondsLeft: number, status: string) => void,
): Promise<{ auth: AuthData; projects: ProjectSummary[] }> {
  const deadline = Date.now() + timeoutMs
  let lastIssue = '等待你在浏览器里完成登录'
  let visitedManage = false

  while (Date.now() < deadline) {
    if (!browser.connected) {
      throw new CliError('浏览器被关闭了，登录没有完成', '重新运行 npx iconfont-sync login')
    }

    const cookie = await readIconfontCookies(browser)
    if (!cookie) {
      lastIssue = '还没拿到 iconfont.cn 的 cookie'
    } else {
      const candidate: AuthData = { cookie, ctoken: getCtoken(), savedAt: '' }
      try {
        const projects = await fetchProjects(candidate)
        return { auth: candidate, projects }
      } catch (err) {
        lastIssue = err instanceof CliError ? err.message : String(err)

        // 接口没通，且看起来已经过了登录页：主动去项目页跑一趟。
        // 页面自己发的请求 URL 里带着 ctoken，监听器能顺手抓下来。
        if (!visitedManage && !page.url().includes('/login')) {
          visitedManage = true
          lastIssue = '已登录，正在读取页面凭据…'
          await page.goto(MANAGE_URL, { waitUntil: 'domcontentloaded' }).catch(() => {})
        }
      }
    }

    onTick(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)), lastIssue)
    await sleep(POLL_INTERVAL_MS)
  }

  throw new CliError(
    `等待登录超时（${Math.round(timeoutMs / 60_000)} 分钟）。最后一次的状况：${lastIssue}`,
    '若浏览器里确实已登录成功，运行 npx iconfont-sync doctor 可以查清 iconfont 的接口现状',
  )
}

function formatProjectLabel(project: ProjectSummary): string {
  // myprojects.json 不返回图标数量，没有就不显示，别硬凑一个「未知」出来
  if (project.iconCount <= 0) return project.name
  return `${project.name} ${pc.dim(`(${project.iconCount} 个图标)`)}`
}

/** 让用户从项目列表里选一个，并把 projectId 写进配置 */
async function chooseAndPersistProject(projects: ProjectSummary[]): Promise<void> {
  if (projects.length === 0) {
    p.log.warn('这个账号下没有找到任何图标项目，请先在 iconfont 网站创建或加入一个项目')
    return
  }

  const selected = await p.select<string>({
    message: '选择要同步的图标项目',
    options: projects.map((project) => ({
      value: project.id,
      label: formatProjectLabel(project),
      hint: project.scope,
    })),
  })
  if (p.isCancel(selected)) {
    p.log.info('已跳过项目选择，授权信息仍然保存成功')
    return
  }

  const existingConfig = findConfigFile()
  if (existingConfig) {
    await updateProjectId(existingConfig, selected)
    p.log.success(`已把 projectId 写入 ${pc.cyan(existingConfig)}`)
    return
  }

  const output = await p.text({
    message: '图标文件要放在哪个目录？',
    placeholder: DEFAULTS.output,
    defaultValue: DEFAULTS.output,
  })
  if (p.isCancel(output)) {
    p.log.info(`已跳过创建配置，稍后可运行 npx iconfont-sync init`)
    return
  }

  const configPath = join(process.cwd(), CONFIG_FILENAME)
  await saveConfig(configPath, { projectId: selected, output: output || DEFAULTS.output })
  p.log.success(`已生成 ${pc.cyan(CONFIG_FILENAME)}`)
}

export interface LoginOptions {
  timeoutMs?: number
}

export async function runLogin(options: LoginOptions = {}): Promise<void> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const browserInfo = detectBrowser()

  p.intro(pc.bgCyan(pc.black(' iconfont-sync login ')))
  p.log.info(`使用本机的 ${pc.bold(browserInfo.name)} 打开登录页`)

  let browser: Browser | undefined
  try {
    browser = await puppeteer.launch({
      executablePath: browserInfo.executablePath,
      headless: false,
      userDataDir: BROWSER_PROFILE_DIR,
      defaultViewport: null,
      args: ['--window-size=1200,860'],
    })

    const page = (await browser.pages())[0] ?? (await browser.newPage())

    // ctoken 不在 cookie 里，而在页面 JS 中。与其猜它存在哪，
    // 不如直接监听页面自己发的接口请求，从 URL 上把它读下来。
    let capturedCtoken = ''
    page.on('request', (request) => {
      const url = request.url()
      if (!url.includes('/api/')) return
      try {
        const value = new URL(url).searchParams.get('ctoken')
        if (value) capturedCtoken = value
      } catch {
        // URL 解析失败无所谓，下一个请求还有机会
      }
    })

    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' })

    const filled = await tryAutofill(page)
    if (filled) {
      p.log.info('已自动填入账号密码，请在浏览器里点击登录')
    } else {
      p.log.info('请在打开的浏览器窗口里完成登录（账号密码或扫码都行）')
    }

    const spin = p.spinner()
    spin.start('等待登录完成…')
    const { auth, projects } = await waitForLogin(
      browser,
      page,
      () => capturedCtoken,
      timeoutMs,
      (secondsLeft, status) => {
        spin.message(`${status}（剩余 ${secondsLeft}s）`)
      },
    )
    spin.stop('登录成功')

    // 列表接口通了不代表下载接口也不校验 ctoken，所以无论如何都尽量把它抓到手。
    // 抓不到也不阻塞 —— 实测 GET 接口并不强制要求。
    if (!capturedCtoken) {
      spin.start('读取页面凭据…')
      await page.goto(MANAGE_URL, { waitUntil: 'domcontentloaded' }).catch(() => {})
      for (let i = 0; i < 10 && !capturedCtoken; i += 1) await sleep(400)
      auth.ctoken = capturedCtoken
      spin.stop(capturedCtoken ? '已获取 ctoken' : '未获取到 ctoken（接口不强制要求，继续）')
    }

    await saveAuth({ cookie: auth.cookie, ctoken: auth.ctoken })
    p.log.success(`授权信息已保存到 ${pc.cyan(join(AUTH_DIR, 'auth.json'))}`)

    await browser.close()
    browser = undefined

    await chooseAndPersistProject(projects)

    p.outro(`完成，之后运行 ${pc.cyan('npx iconfont-sync')} 即可同步图标`)
  } finally {
    // 出错时也要把浏览器收干净，否则会留下孤儿进程
    if (browser) await browser.close().catch(() => {})
  }
}
