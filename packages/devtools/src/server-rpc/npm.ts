import type { DetectResult } from 'package-manager-detector'
import type { NpmCommandOptions, NpmCommandType, NuxtDevtoolsServerContext, PackageUpdateInfo, ServerFunctions } from '../types'
import fs from 'node:fs/promises'
import { parseModule } from 'magicast'
import { addNuxtModule } from 'magicast/helpers'
import { detect } from 'package-manager-detector/detect'
import { checkForUpdateOf } from '../npm'
import { magicastGuard } from '../utils/magicast'
import { removeNuxtModuleFromCode } from '../utils/nuxt-config'
import { createUniqueSessionId } from '../utils/session-id'
import { broadcastTerminalExit } from './terminals'

const NPM_PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const ALLOWED_NPM_COMMANDS = new Set<NpmCommandType>(['install', 'update', 'uninstall'])

function formatInvalidInput(value: unknown) {
  return typeof value === 'string'
    ? JSON.stringify(value)
    : typeof value
}

export function isValidNpmPackageName(name: unknown): name is string {
  return typeof name === 'string'
    && name.length >= 1
    && name.length <= 214
    && !name.includes('..')
    && NPM_PACKAGE_NAME_RE.test(name)
}

export function assertValidNpmPackageName(name: unknown): asserts name is string {
  if (!isValidNpmPackageName(name))
    throw new Error(`[Nuxt DevTools] Invalid npm package name: ${formatInvalidInput(name)}`)
}

export function assertValidNpmCommand(command: unknown): asserts command is NpmCommandType {
  if (typeof command !== 'string' || !ALLOWED_NPM_COMMANDS.has(command as NpmCommandType))
    throw new Error(`[Nuxt DevTools] Invalid npm command: ${formatInvalidInput(command)}`)
}

function isYarnBerry(agent: DetectResult | null) {
  return agent?.name === 'yarn' && !agent.version?.startsWith('1.')
}

function supportsIgnoreScriptsFlag(agent: DetectResult | null, command: NpmCommandType) {
  const name = agent?.name || 'npm'
  if (name === 'npm' || name === 'bun')
    return true
  if (name === 'yarn')
    return !isYarnBerry(agent)
  if (name === 'pnpm')
    return command !== 'uninstall'
  return false
}

function getNpmProcessEnv(agent: DetectResult | null): Record<string, string> | undefined {
  if (isYarnBerry(agent))
    return { YARN_ENABLE_SCRIPTS: '0' }
  if (agent?.name === 'pnpm') {
    return {
      // pnpm <=10 reads `npm_config_*`, pnpm 11+ reads `PNPM_CONFIG_*`.
      npm_config_ignore_scripts: 'true',
      PNPM_CONFIG_IGNORE_SCRIPTS: 'true',
    }
  }
}

export function setupNpmRPC(ctx: NuxtDevtoolsServerContext) {
  const { nuxt } = ctx

  function getTerminals() {
    const kit = ctx.devtoolsKit
    if (!kit)
      throw new Error('[Nuxt DevTools] Vite DevTools kit is not connected yet.')
    return kit.terminals
  }
  let detectPromise: Promise<DetectResult | null> | undefined
  const updatesPromise = new Map<string, Promise<PackageUpdateInfo | undefined>>()

  function getPackageManager() {
    detectPromise ||= detect({ cwd: nuxt.options.rootDir })
    return detectPromise
  }

  async function startNpmProcess(
    commands: string[],
    terminal: { id: string, title: string, icon: string },
  ) {
    const agent = await getPackageManager()
    const env = getNpmProcessEnv(agent)
    // `startChildProcess` merges `process.env` via `tinyexec`.
    return getTerminals().startChildProcess({
      command: commands[0]!,
      args: commands.slice(1),
      ...(env && { env }),
    }, terminal)
  }

  async function getNpmCommand(command: NpmCommandType, packageName: string, options: NpmCommandOptions = {}) {
    assertValidNpmCommand(command)
    assertValidNpmPackageName(packageName)

    const {
      dev = true,
    } = options
    const agent = await getPackageManager()

    const name = agent?.name || 'npm'
    const ignoreScriptsFlag = supportsIgnoreScriptsFlag(agent, command)
      ? '--ignore-scripts'
      : ''

    if (command === 'install' || command === 'update') {
      return [
        name,
        name === 'npm'
          ? 'install'
          : 'add',
        `${packageName}@latest`,
        dev ? '-D' : '',
        ignoreScriptsFlag,
      ].filter(Boolean)
    }

    if (command === 'uninstall') {
      return [
        name,
        name === 'npm'
          ? 'uninstall'
          : 'remove',
        packageName,
        ignoreScriptsFlag,
      ].filter(Boolean)
    }
  }

  async function runNpmCommand(command: NpmCommandType, packageName: string, options: NpmCommandOptions = {}) {
    const args = await getNpmCommand(command, packageName, options)

    if (!args)
      return

    // A fresh id per run — completed sessions linger in the dock, so a fixed id
    // would collide (`DF8200`) on the next update.
    const processId = createUniqueSessionId(`npm:${command}:${packageName}`)

    const session = await startNpmProcess(args, {
      id: processId,
      title: `${command} ${packageName}`,
      icon: 'i-logos-npm-icon',
    })

    // The run RPC returns immediately (before the process exits); a detached
    // completion task emits the minimal `onTerminalExit` event so the generic
    // package-update UI (`usePackageUpdate` + the restart prompt) can settle.
    // The client already knows this `processId` from our return value.
    void Promise.resolve(session.getResult()).then((result) => {
      broadcastTerminalExit(ctx, processId, result.exitCode)
    }).catch(() => {})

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
    async runNpmCommand(...args) {
      return runNpmCommand(...args)
    },
    async installNuxtModule(name: string, dry = true, sessionId?: string) {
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
      // Dry-run mints the unique id and hands it back to the client; the client
      // threads that same id into the execution call so the session it tracks
      // and the one we register are identical (no `onTerminalExit` needed).
      const processId = sessionId ?? createUniqueSessionId(`nuxt:add-module:${name}`)

      if (!dry) {
        latestGenerated = generated // cache the latest generated config
        installSet.add(name)

        const session = await startNpmProcess(commands, {
          id: processId,
          title: `Install ${name}`,
          icon: 'carbon:intent-request-create',
        })

        const result = await session.getResult()

        await Promise.resolve()

        // remove module from install set
        installSet.delete(name)

        const code = result.exitCode
        if (code !== 0) {
          console.error(result.stderr)
          ctx.notify({
            message: `Failed to install ${name}`,
            level: 'error',
            description: `Process exited with code ${code}. Check the Install ${name} terminal for details.`,
            category: 'module',
            notify: true,
          })
          throw new Error(`[Nuxt DevTools] Failed to install module, process exited with ${code}`)
        }

        ctx.notify({
          message: `Installed ${name}`,
          level: 'success',
          category: 'module',
          notify: true,
        })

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
    async uninstallNuxtModule(name: string, dry = true, sessionId?: string) {
      const commands = (await getNpmCommand('uninstall', name))!

      const filepath = nuxt.options._nuxtConfigFile
      const source = await fs.readFile(filepath, 'utf-8')
      const generated = await magicastGuard(async () => {
        return removeNuxtModuleFromCode(source, name, filepath)
      })

      // Dry-run mints the unique id; the client threads it back on execution.
      const processId = sessionId ?? createUniqueSessionId(`nuxt:remove-module:${name}`)

      if (!dry) {
        const session = await startNpmProcess(commands, {
          id: processId,
          title: `Uninstall ${name}`,
          icon: 'carbon:intent-request-uninstall',
        })
        const result = await session.getResult()

        await Promise.resolve()

        const code = result.exitCode
        if (code !== 0) {
          console.error(result.stderr)
          ctx.notify({
            message: `Failed to uninstall ${name}`,
            level: 'error',
            description: `Process exited with code ${code}. Check the Uninstall ${name} terminal for details.`,
            category: 'module',
            notify: true,
          })
          throw new Error(`[Nuxt DevTools] Failed to uninstall module, process exited with ${code}`)
        }

        ctx.notify({
          message: `Uninstalled ${name}`,
          level: 'success',
          category: 'module',
          notify: true,
        })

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
