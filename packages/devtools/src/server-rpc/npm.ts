import type { DetectResult } from 'package-manager-detector'
import type { NpmCommandOptions, NpmCommandType, NuxtDevtoolsServerContext, PackageUpdateInfo, ServerFunctions } from '../types'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import { startSubprocess } from '@nuxt/devtools-kit'
import isInstalledGlobally from 'is-installed-globally'
import { parseModule } from 'magicast'
import { addNuxtModule, getDefaultExportOptions } from 'magicast/helpers'
import { detect, resolveCommand } from 'package-manager-detector'
import { join } from 'pathe'
import { checkForUpdateOf } from '../npm'
import { magicastGuard } from '../utils/magicast'

const MAX_NPM_PACKAGE_NAME_LENGTH = 214
const VALID_NPM_PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const ALLOWED_NPM_COMMANDS = new Set<NpmCommandType>(['install', 'update', 'uninstall'])

export function isValidNpmPackageName(name: unknown): name is string {
  return typeof name === 'string'
    && name.length > 0
    && name.length <= MAX_NPM_PACKAGE_NAME_LENGTH
    && !name.includes('..')
    && VALID_NPM_PACKAGE_NAME_RE.test(name)
}

export function assertValidNpmPackageName(name: unknown): asserts name is string {
  if (!isValidNpmPackageName(name))
    throw new Error(`[Nuxt DevTools] Invalid npm package name: ${typeof name === 'string' ? JSON.stringify(name) : typeof name}`)
}

export function assertValidNpmCommand(command: unknown): asserts command is NpmCommandType {
  if (typeof command !== 'string' || !ALLOWED_NPM_COMMANDS.has(command as NpmCommandType))
    throw new Error(`[Nuxt DevTools] Invalid npm command: ${typeof command === 'string' ? JSON.stringify(command) : typeof command}`)
}

export function setupNpmRPC({ nuxt, ensureDevAuthToken }: NuxtDevtoolsServerContext) {
  let detectPromise: Promise<DetectResult | null> | undefined
  const updatesPromise = new Map<string, Promise<PackageUpdateInfo | undefined>>()

  function getPackageManager() {
    detectPromise ||= detect({ cwd: nuxt.options.rootDir }).catch(() => null)
    return detectPromise
  }

  async function startNpmSubprocess(commands: string[], tabOptions: Parameters<typeof startSubprocess>[1]) {
    const detected = await getPackageManager()
    const [command, ...args] = commands
    let env: Record<string, string> | undefined
    if (detected?.agent === 'yarn@berry' && command === 'yarn')
      env = { YARN_ENABLE_SCRIPTS: '0' }
    else if ((command === 'pnpm' || command === 'rush-pnpm') && args[0] === 'remove')
      env = { pnpm_config_ignore_scripts: 'true', npm_config_ignore_scripts: 'true' }

    return startSubprocess({
      command: command!,
      args,
      ...(env ? { env } : {}),
    }, tabOptions)
  }

  async function getNpmCommand(command: NpmCommandType, packageName: string, options: NpmCommandOptions = {}) {
    assertValidNpmCommand(command)
    assertValidNpmPackageName(packageName)

    const {
      dev = true,
      global = (packageName === '@nuxt/devtools' && isInstalledGlobally),
    } = options
    const detected = await getPackageManager()
    const agent = detected?.agent || 'npm'
    const name = agent === 'deno' ? `npm:${packageName}` : packageName
    const pnpmFlags = agent === 'pnpm'
      ? [
          ...!global && existsSync(join(nuxt.options.rootDir, 'pnpm-workspace.yaml')) ? ['--workspace-root'] : [],
          '--config.confirm-modules-purge=false',
          '--config.strict-dep-builds=false',
        ]
      : []

    // TODO: smartly detect dev/global installs as default
    const resolved = command === 'uninstall'
      ? resolveCommand(agent, global ? 'global_uninstall' : 'uninstall', [name])
      : global
        ? resolveCommand(agent, 'global', [`${name}@latest`])
        : resolveCommand(agent, 'add', [`${name}@latest`, ...dev ? ['-D'] : []])

    if (!resolved)
      return

    // Determine script-control flags from the resolved command:
    // - Deno blocks npm lifecycle scripts by default and does not accept `--ignore-scripts`.
    // - Yarn Berry removed `--ignore-scripts` (handled via `YARN_ENABLE_SCRIPTS=0` in subprocess env),
    //   whereas Yarn Berry global commands resolve to `npm`, which requires `--ignore-scripts`.
    // - `pnpm remove` rejects `--ignore-scripts` on pnpm 10+ (handled via `pnpm_config_ignore_scripts=true` / `npm_config_ignore_scripts=true` in subprocess env).
    const omitIgnoreScriptsFlag = resolved.command === 'deno'
      || (agent === 'yarn@berry' && resolved.command === 'yarn')
      || ((resolved.command === 'pnpm' || resolved.command === 'rush-pnpm') && command === 'uninstall')
    const ignoreScriptsFlags = omitIgnoreScriptsFlag ? [] : ['--ignore-scripts']

    return [
      resolved.command,
      ...resolved.args,
      ...pnpmFlags,
      ...ignoreScriptsFlags,
    ]
  }

  async function runNpmCommand(command: NpmCommandType, packageName: string, options: NpmCommandOptions = {}) {
    const args = await getNpmCommand(command, packageName, options)

    if (!args)
      return

    const processId = `npm:${command}:${packageName}`

    await startNpmSubprocess(args, {
      id: processId,
      name: `${command} ${packageName}`,
      icon: 'i-logos-npm-icon',
      restartable: false,
    })

    return {
      processId,
    }
  }

  const installSet: Set<string> = new Set()
  let latestGenerated: string | null = null

  return {
    async checkForUpdateFor(name: string) {
      assertValidNpmPackageName(name)
      if (!updatesPromise.has(name))
        updatesPromise.set(name, checkForUpdateOf(name, undefined, nuxt))
      return updatesPromise.get(name)!
    },
    getNpmCommand,
    async runNpmCommand(token, ...args) {
      await ensureDevAuthToken(token)
      return runNpmCommand(...args)
    },
    async installNuxtModule(token: string, name: string, dry = true) {
      await ensureDevAuthToken(token)

      const commands = (await getNpmCommand('install', name, { dev: true }))!

      const filepath = nuxt.options._nuxtConfigFile

      // use the latest generated config if available
      let source = latestGenerated
      source ??= await fs.readFile(filepath, 'utf-8')

      const generated = await magicastGuard(async () => {
        const mod = parseModule(source!, { sourceFileName: filepath })
        addNuxtModule(mod, name)

        return mod.generate().code
      })
      const processId = `nuxt:add-module:${name}`

      if (!dry) {
        latestGenerated = generated // cache the latest generated config
        installSet.add(name)

        const process = await startNpmSubprocess(commands, {
          id: processId,
          name: `Install ${name}`,
          icon: 'carbon:intent-request-create',
          restartable: false,
        })

        const execa = process.getProcess()
        const result = await execa

        await Promise.resolve()

        // remove module from install set
        installSet.delete(name)

        const code = result.exitCode
        if (code !== 0) {
          console.error(result.stderr)
          throw new Error(`[Nuxt DevTools] Failed to install module, process exited with ${code}`)
        }

        // If all modules have been installed, write back to the config file, and auto restart.
        if (installSet.size === 0) {
          latestGenerated = null
          await fs.writeFile(filepath, generated, 'utf-8')
        }
      }

      return {
        configOriginal: source,
        configGenerated: generated,
        commands,
        processId,
      }
    },
    async uninstallNuxtModule(token: string, name: string, dry = true) {
      await ensureDevAuthToken(token)

      const commands = (await getNpmCommand('uninstall', name))!

      const filepath = nuxt.options._nuxtConfigFile
      const source = await fs.readFile(filepath, 'utf-8')
      const generated = await magicastGuard(async () => {
        const mod = parseModule(source, { sourceFileName: filepath })

        // TODO: remove module from config
        // removeNuxtModule(mod, name)
        const config = getDefaultExportOptions(mod)
        config.modules ||= []
        if (config.modules.includes(name)) {
          Object.values(config.modules).forEach((value, index) => {
            if (value === name)
              config.modules.splice(index - 1, 1)
          })
        }

        return mod.generate().code
      })

      const processId = `nuxt:remove-module:${name}`

      if (!dry) {
        const process = await startNpmSubprocess(commands, {
          id: processId,
          name: `Uninstall ${name}`,
          icon: 'carbon:intent-request-uninstall',
          restartable: false,
        })
        const execa = process.getProcess()
        const result = await execa

        await Promise.resolve()

        const code = result.exitCode
        if (code !== 0) {
          console.error(result.stderr)
          throw new Error(`[Nuxt DevTools] Failed to uninstall module, process exited with ${code}`)
        }

        await fs.writeFile(filepath, generated, 'utf-8')
      }

      return {
        configOriginal: source,
        configGenerated: generated,
        commands,
        processId,
      }
    },
  } satisfies Partial<ServerFunctions>
}
