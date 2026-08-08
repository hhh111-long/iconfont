import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/cli.ts'],
  format: ['esm'],
  target: 'node18',
  clean: true,
  // bin 入口需要 shebang
  banner: { js: '#!/usr/bin/env node' },
})
