import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import { afterEach, expect, it, vi } from 'vitest'
import { deployToVercel } from '../main/tools/vercel'

afterEach(() => vi.unstubAllEnvs())

it.skipIf(process.platform === 'win32')('gives Vercel the token, but never shows it in a failed deploy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-vercel-'))
  writeFileSync(join(dir, 'npx'), '#!/bin/sh\necho "$@" > args.txt\nexit 1\n')
  chmodSync(join(dir, 'npx'), 0o755)
  vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH}`)

  const result = await deployToVercel(dir, { token: 'secret-123' })

  expect(readFileSync(join(dir, 'args.txt'), 'utf8')).toContain('--token=secret-123')
  expect(result.success).toBe(false)
  expect(JSON.stringify(result)).not.toContain('secret-123')
})
