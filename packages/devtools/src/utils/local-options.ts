import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import { homedir, platform } from 'node:os'
import { dirname } from 'node:path'
import { hash } from 'devframe/utils/hash'
import { join } from 'pathe'

interface LocalOptionSearchOptions {
  root: string
  key?: string | boolean
}

export function getOptionsDir() {
  const osPlatform = platform()

  // From research, there three are not trying to be XDG compliant. Leave it as before
  if (osPlatform === 'win32' || osPlatform === 'darwin' || osPlatform === 'haiku') {
    return join(homedir(), '.nuxt/devtools')
  }

  // https://specifications.freedesktop.org/basedir/latest/#variables
  // Check if env var is set, otherwise fallback to $HOME/.config
  const xdgBase = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(xdgBase, 'nuxt/devtools')
}

/**
 * The folder used before proper XDG support. Only read as a fallback,
 * so existing users keep their settings after upgrading.
 */
export function getLegacyOptionsDir() {
  return join(process.env.XDG_CONFIG_HOME || homedir(), '.nuxt/devtools')
}

/**
 * Path of a file in the options folder. Falls back to the legacy folder
 * when only the legacy file exists. New writes always go to `getOptionsDir()`.
 */
export function resolveOptionsFile(name: string) {
  const filePath = join(getOptionsDir(), name)
  if (existsSync(filePath))
    return filePath
  const legacyPath = join(getLegacyOptionsDir(), name)
  return existsSync(legacyPath)
    ? legacyPath
    : filePath
}

export async function readLocalOptions<T>(defaults: T, options: LocalOptionSearchOptions): Promise<T> {
  const filePath = resolveOptionsFile(getOptionsFilepath(options).fileName)

  if (existsSync(filePath)) {
    try {
      const options = {
        ...defaults,
        ...JSON.parse(await fs.readFile(filePath, 'utf-8')).settings || {},
      }
      return options
    }
    catch (e) {
      console.error(`[DevTools] failed to parse local options file: ${filePath}, fallback to defaults`)
      console.error(e)
      return { ...defaults }
    }
  }
  else {
    return { ...defaults }
  }
}

function getOptionsFilepath(options: LocalOptionSearchOptions) {
  let hashedKey

  if (options.key)
    hashedKey = hash(`${options.root}:${options.key}`)
  else
    hashedKey = hash(options.root)

  const fileName = `${hashedKey}.json`

  return {
    filePath: join(getOptionsDir(), fileName),
    fileName,
    hashedKey,
  }
}

export async function clearLocalOptions(options: LocalOptionSearchOptions) {
  const { filePath, fileName } = getOptionsFilepath(options)
  // Also remove the legacy file, otherwise reading would fall back to it
  for (const path of [
    filePath,
    join(getLegacyOptionsDir(), fileName),
  ]) {
    if (existsSync(path))
      await fs.unlink(path)
  }
}

export async function writeLocalOptions<T>(settings: T, options: LocalOptionSearchOptions) {
  const { filePath, hashedKey } = getOptionsFilepath(options)

  await fs.mkdir(dirname(filePath), { recursive: true })
  await fs.writeFile(
    filePath,
    JSON.stringify(
      {
        root: options.root,
        hash: hashedKey,
        settings,
      },
      null,
      2,
    ),
    'utf-8',
  )
}
