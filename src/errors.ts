/**
 * 面向用户的错误：cli.ts 捕获后只打印 message 和 hint，不打印堆栈。
 * 其它异常会连堆栈一起打印，便于排查 bug。
 */
export class CliError extends Error {
  /** 可选的下一步操作提示，例如「请先运行 iconfont-sync login」 */
  readonly hint?: string

  constructor(message: string, hint?: string) {
    super(message)
    this.name = 'CliError'
    this.hint = hint
  }
}
