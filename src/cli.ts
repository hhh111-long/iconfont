import { Command } from 'commander'
import pc from 'picocolors'
import { createRequire } from 'node:module'
import { AUTH_FILE, clearAuth } from './core/auth.js'
import { CliError } from './errors.js'
import { runInit } from './commands/init.js'
import { runDoctor } from './commands/doctor.js'
import { runLogin } from './commands/login.js'
import { runSync } from './commands/sync.js'

const require = createRequire(import.meta.url)
const pkg = require('../package.json') as { version: string }

function reportError(error: unknown): void {
  process.exitCode = 1

  if (error instanceof CliError) {
    console.error(`\n${pc.red('✖')} ${error.message}`)
    if (error.hint) console.error(`  ${pc.dim(error.hint)}\n`)
    else console.error('')
    return
  }

  // 非预期错误保留堆栈，方便定位 bug
  console.error(`\n${pc.red('✖ 出现未预期的错误')}`)
  console.error(error)
}

const program = new Command()

program
  .name('icon')
  .description('把 iconfont.cn 的图标库同步到本地项目，自动替换文件并生成 TS 类型')
  .version(pkg.version)

program
  .command('login')
  .description('打开浏览器完成 iconfont 授权，并保存登录状态')
  .option('--timeout <minutes>', '等待登录的超时分钟数', '5')
  .action(async (options: { timeout: string }) => {
    const minutes = Number.parseFloat(options.timeout)
    await runLogin({
      timeoutMs: Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : undefined,
    })
  })

program
  .command('init')
  .description(`生成 iconfont.config.json`)
  .action(async () => {
    await runInit()
  })

program
  .command('logout')
  .description('清除本地保存的授权信息')
  .action(async () => {
    await clearAuth()
    console.log(`${pc.green('✔')} 已清除 ${AUTH_FILE}`)
  })

program
  .command('doctor')
  .description('排查 iconfont 接口变动：打印真实的 cookie 名和接口地址')
  .action(async () => {
    await runDoctor()
  })

program
  .command('fetch', { isDefault: true })
  .description('同步图标（默认命令，直接跑 icon 即可）')
  .option('--dry-run', '只展示会改动什么，不写入任何文件')
  .option('--force', '即使内容没变也强制重写')
  .action(async (options: { dryRun?: boolean; force?: boolean }) => {
    await runSync({ dryRun: options.dryRun, force: options.force })
  })

try {
  await program.parseAsync(process.argv)
} catch (error) {
  reportError(error)
}
