import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CliError } from '../errors.js'

export interface DetectedBrowser {
  name: string
  executablePath: string
}

/** 允许用环境变量指定浏览器，兜底给特殊环境用 */
const ENV_OVERRIDE = 'ICONFONT_SYNC_BROWSER'

function windowsCandidates(): DetectedBrowser[] {
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
  const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
  const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')

  return [
    { name: 'Chrome', executablePath: join(programFiles, 'Google\\Chrome\\Application\\chrome.exe') },
    { name: 'Chrome', executablePath: join(programFilesX86, 'Google\\Chrome\\Application\\chrome.exe') },
    { name: 'Chrome', executablePath: join(localAppData, 'Google\\Chrome\\Application\\chrome.exe') },
    { name: 'Edge', executablePath: join(programFilesX86, 'Microsoft\\Edge\\Application\\msedge.exe') },
    { name: 'Edge', executablePath: join(programFiles, 'Microsoft\\Edge\\Application\\msedge.exe') },
  ]
}

function macCandidates(): DetectedBrowser[] {
  return [
    { name: 'Chrome', executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
    { name: 'Edge', executablePath: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
    { name: 'Chromium', executablePath: '/Applications/Chromium.app/Contents/MacOS/Chromium' },
  ]
}

function linuxCandidates(): DetectedBrowser[] {
  return [
    { name: 'Chrome', executablePath: '/usr/bin/google-chrome' },
    { name: 'Chrome', executablePath: '/usr/bin/google-chrome-stable' },
    { name: 'Chromium', executablePath: '/usr/bin/chromium' },
    { name: 'Chromium', executablePath: '/usr/bin/chromium-browser' },
    { name: 'Edge', executablePath: '/usr/bin/microsoft-edge' },
  ]
}

/**
 * 找一个本机已装的 Chromium 内核浏览器。
 * 这样就不用捆绑 puppeteer 自带的 Chromium（200MB+）——
 * Windows 一定有 Edge，macOS 装 Chrome 的开发者也占绝大多数。
 */
export function detectBrowser(): DetectedBrowser {
  const override = process.env[ENV_OVERRIDE]?.trim()
  if (override) {
    if (!existsSync(override)) {
      throw new CliError(
        `${ENV_OVERRIDE} 指向的文件不存在：${override}`,
        `请填写 Chrome/Edge 可执行文件的完整路径，或取消该环境变量让工具自动探测`,
      )
    }
    return { name: '自定义浏览器', executablePath: override }
  }

  const candidates =
    process.platform === 'win32'
      ? windowsCandidates()
      : process.platform === 'darwin'
        ? macCandidates()
        : linuxCandidates()

  const found = candidates.find((item) => existsSync(item.executablePath))
  if (!found) {
    throw new CliError(
      '没有找到本机安装的 Chrome 或 Edge',
      `装一个 Chrome，或用 ${ENV_OVERRIDE} 环境变量指定浏览器可执行文件路径`,
    )
  }
  return found
}
