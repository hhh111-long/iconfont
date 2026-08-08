/**
 * 端到端测试：起一个本地服务冒充 iconfont 接口，用真实构建产物跑完整流程。
 * 不接触真实账号，也不碰用户的 ~/.iconfont-sync。
 *
 *   node test/e2e.mjs
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import AdmZip from 'adm-zip'

const execFileAsync = promisify(execFile)
const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const cliPath = join(rootDir, 'dist', 'cli.js')

const ICONS_V1 = [
  { icon_id: '1', name: '首页', font_class: 'home', unicode: 'e600', unicode_decimal: 58880 },
  { icon_id: '2', name: '用户', font_class: 'user', unicode: 'e601', unicode_decimal: 58881 },
  { icon_id: '3', name: '设置', font_class: 'setting', unicode: 'e602', unicode_decimal: 58882 },
]

// 相对 V1：新增 search、删除 setting、把「用户」改名成「账号」
const ICONS_V2 = [
  { icon_id: '1', name: '首页', font_class: 'home', unicode: 'e600', unicode_decimal: 58880 },
  { icon_id: '2', name: '账号', font_class: 'user', unicode: 'e601', unicode_decimal: 58881 },
  { icon_id: '4', name: '搜索', font_class: 'search', unicode: 'e603', unicode_decimal: 58883 },
]

function buildZip(glyphs, fontStub) {
  const zip = new AdmZip()
  const root = 'font_1234567_abcdefg'
  const manifest = {
    id: '1234567',
    name: '测试图标库',
    font_family: 'iconfont',
    css_prefix_text: 'icon-',
    glyphs,
  }
  const css = glyphs
    .map((glyph) => `.icon-${glyph.font_class}:before { content: "\\${glyph.unicode}"; }`)
    .join('\n')
  zip.addFile(`${root}/iconfont.json`, Buffer.from(JSON.stringify(manifest, null, 2)))
  zip.addFile(`${root}/iconfont.css`, Buffer.from(css))
  zip.addFile(
    `${root}/iconfont.js`,
    Buffer.from(`window._iconfont=${JSON.stringify(glyphs.map((g) => g.font_class))}`),
  )
  zip.addFile(`${root}/iconfont.ttf`, Buffer.from(fontStub))
  zip.addFile(`${root}/iconfont.woff2`, Buffer.from(fontStub))
  zip.addFile(`${root}/demo_index.html`, Buffer.from('<html>demo</html>'))
  zip.addFile(`${root}/demo.css`, Buffer.from('/* demo */'))
  return zip.toBuffer()
}

let currentZip = buildZip(ICONS_V1, [1, 2, 3, 4])

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')

  if (url.pathname === '/api/project/detail.json') {
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.end(
      JSON.stringify({
        code: 200,
        data: {
          project: { id: '1234567', name: '测试图标库', font_family: 'iconfont' },
          icons: [],
        },
      }),
    )
    return
  }

  if (url.pathname === '/api/project/download.zip') {
    res.setHeader('content-type', 'application/zip')
    res.end(currentZip)
    return
  }

  res.statusCode = 404
  res.end('not found')
})

async function listen() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return `http://127.0.0.1:${address.port}`
}

let passed = 0
let total = 0
const failures = []

/** 立即执行断言 —— 延后执行会读到最终的文件状态，而不是当下这一步的状态 */
async function check(name, fn) {
  total += 1
  try {
    await fn()
    passed += 1
    console.log(`  ✔ ${name}`)
  } catch (err) {
    failures.push({ name, err })
    console.log(`  ✖ ${name}`)
  }
}

async function main() {
  if (!existsSync(cliPath)) {
    throw new Error(`找不到构建产物 ${cliPath}，请先运行 npm run build`)
  }

  const baseUrl = await listen()
  const workspace = await mkdtemp(join(tmpdir(), 'iconfont-sync-e2e-'))
  const projectDir = join(workspace, 'project')
  const authHome = join(workspace, 'auth-home')
  const iconDir = join(projectDir, 'src', 'assets', 'iconfont')

  await mkdir(iconDir, { recursive: true })
  await mkdir(authHome, { recursive: true })

  await writeFile(
    join(authHome, 'auth.json'),
    JSON.stringify({ cookie: 'EGG_SESS_ICONFONT=x; ctoken=y', ctoken: 'y', savedAt: new Date().toISOString() }),
  )
  await writeFile(
    join(projectDir, 'iconfont.config.json'),
    JSON.stringify({ projectId: '1234567', output: 'src/assets/iconfont' }, null, 2),
  )

  // 用户自己在图标目录里放的文件，同步后必须原样保留
  const customFile = join(iconDir, 'index.ts')
  const customContent = "export { default as Icon } from './Icon.vue'\n"
  await writeFile(customFile, customContent)

  const env = {
    ...process.env,
    ICONFONT_SYNC_BASE_URL: baseUrl,
    ICONFONT_SYNC_HOME: authHome,
    FORCE_COLOR: '0',
  }
  const runCli = async (args = []) => {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cliPath, ...args], {
      cwd: projectDir,
      env,
    })
    return `${stdout}${stderr}`
  }

  // ---- 首次同步 ----
  const firstRun = await runCli()

  await check('首次同步提示图标总数', () => assert.match(firstRun, /首次同步.*3/s))
  await check('写入 iconfont.css', () => assert.ok(existsSync(join(iconDir, 'iconfont.css'))))
  await check('写入 iconfont.json', () => assert.ok(existsSync(join(iconDir, 'iconfont.json'))))
  await check('写入 iconfont.ttf', () => assert.ok(existsSync(join(iconDir, 'iconfont.ttf'))))
  await check('写入 iconfont.woff2', () => assert.ok(existsSync(join(iconDir, 'iconfont.woff2'))))
  await check('demo_index.html 被 exclude 挡住', () =>
    assert.ok(!existsSync(join(iconDir, 'demo_index.html'))))
  await check('demo.css 被 exclude 挡住', () => assert.ok(!existsSync(join(iconDir, 'demo.css'))))

  await check('自定义文件原样保留', async () =>
    assert.equal(await readFile(customFile, 'utf8'), customContent))

  await check('生成类型文件（默认输出 font_class 原值）', async () => {
    const dts = await readFile(join(iconDir, 'iconfont.d.ts'), 'utf8')
    assert.match(dts, /export type IconType =/)
    assert.match(dts, /\| 'home'/)
    assert.match(dts, /\| 'setting'/)
    assert.match(dts, /\| 'user'/)
    assert.doesNotMatch(dts, /icon-home/)
  })

  // ---- 重复同步应识别为无变化 ----
  const secondRun = await runCli()
  await check('内容没变时不重复写入', () => assert.match(secondRun, /图标已是最新|没有改动/))

  // ---- 图标更新后再同步 ----
  currentZip = buildZip(ICONS_V2, [9, 9, 9, 9])

  const dryRun = await runCli(['--dry-run'])
  await check('dry-run 列出将更新的文件', () => assert.match(dryRun, /更新 {2}iconfont\.css/))
  await check('dry-run 标注被保留的自定义文件', () => assert.match(dryRun, /保留 {2}index\.ts/))
  await check('dry-run 不写文件', async () => {
    const dts = await readFile(join(iconDir, 'iconfont.d.ts'), 'utf8')
    assert.match(dts, /\| 'setting'/, 'dry-run 之后类型文件不应该变')
  })

  const thirdRun = await runCli()
  await check('报告新增图标', () => assert.match(thirdRun, /\+ search/))
  await check('报告删除图标', () => assert.match(thirdRun, /- setting/))
  await check('报告改名', () => assert.match(thirdRun, /用户 → 账号/))
  await check('提示删除图标会导致编译报错', () =>
    assert.match(thirdRun, /编译报错|检查代码里的引用/))

  await check('类型文件已更新', async () => {
    const dts = await readFile(join(iconDir, 'iconfont.d.ts'), 'utf8')
    assert.match(dts, /\| 'search'/)
    assert.doesNotMatch(dts, /\| 'setting'/)
  })
  await check('更新后自定义文件仍在', async () =>
    assert.equal(await readFile(customFile, 'utf8'), customContent))
  await check('字体文件内容被真的替换了', async () => {
    const ttf = await readFile(join(iconDir, 'iconfont.ttf'))
    assert.deepEqual([...ttf], [9, 9, 9, 9])
  })

  // ---- prefix 可配置 ----
  await writeFile(
    join(projectDir, 'iconfont.config.json'),
    JSON.stringify(
      { projectId: '1234567', output: 'src/assets/iconfont', prefix: 'icon-' },
      null,
      2,
    ),
  )
  await runCli()
  await check('配了 prefix 时给图标名加前缀', async () => {
    const dts = await readFile(join(iconDir, 'iconfont.d.ts'), 'utf8')
    assert.match(dts, /\| 'icon-home'/)
    assert.doesNotMatch(dts, /\| 'home'/)
  })

  // ---- 授权失效应给出明确指引 ----
  await rm(join(authHome, 'auth.json'))
  let loggedOutOutput = ''
  try {
    loggedOutOutput = await runCli()
  } catch (err) {
    loggedOutOutput = `${err.stdout ?? ''}${err.stderr ?? ''}`
  }
  await check('未授权时提示去 login', () => assert.match(loggedOutOutput, /login/))

  // ---- 汇总 ----
  await rm(workspace, { recursive: true, force: true })
  server.close()

  console.log(`\n${passed}/${total} 通过`)
  if (failures.length > 0) {
    for (const { name, err } of failures) {
      console.error(`\n✖ ${name}\n${err.message}`)
    }
    process.exitCode = 1
  }
}

main().catch((err) => {
  server.close()
  console.error(err)
  process.exitCode = 1
})
