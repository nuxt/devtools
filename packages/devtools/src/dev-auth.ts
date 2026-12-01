import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { randomStr } from '@antfu/utils'
import { getOptionsDir, resolveOptionsFile } from './utils/local-options'

let token: string | undefined

export async function getDevAuthToken() {
  if (token)
    return token

  const dir = getOptionsDir()
  const filepath = join(dir, 'dev-auth-token.txt')
  const readPath = resolveOptionsFile('dev-auth-token.txt')

  if (existsSync(readPath))
    token = (await fs.readFile(readPath, 'utf-8')).trim()

  if (!token)
    token = randomStr(16)

  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(filepath, token, 'utf-8')

  return token
}
