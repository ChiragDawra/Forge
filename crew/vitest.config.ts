import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    env: { GIT_CONFIG_GLOBAL: resolve('test/fixtures/gitconfig') },
    testTimeout: 60_000,
    hookTimeout: 60_000
  }
})
