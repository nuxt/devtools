import { Buffer } from 'node:buffer'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import c from 'ansis'
import chokidar from 'chokidar'
import { resolveModulePath } from 'exsolve'
import { transform } from 'lightningcss'
import { glob } from 'tinyglobby'
import { createGenerator } from 'unocss'
import config from '../uno.config'

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url))
const GLOBS = ['components/**/*.vue']
const USER_STYLE = join(SRC_DIR, 'style.css')
const GENERATED_CSS = join(SRC_DIR, '.generated/css.ts')
const MINIFY = true
const BASE_FONT_SIZE = 16

export function transformCSS(input: string) {
  return transform({
    code: Buffer.from(input, 'utf-8'),
    filename: 'style.css',
    targets: {
      chrome: 100,
    },
    minify: MINIFY,
    visitor: {
      // rem units resolve against the page root even inside a shadow tree.
      Length(length) {
        if (length.unit === 'rem')
          return { unit: 'px', value: length.value * BASE_FONT_SIZE }
      },
    },
  }).code
}

export async function compileCSS() {
  const reset = await fs.readFile(resolveModulePath('@unocss/reset/tailwind.css'), 'utf-8')
  const files = await glob(GLOBS, {
    cwd: SRC_DIR,
    absolute: true,
  })

  const generater = await createGenerator(config)

  // Extra tokens for UnoCSS
  const tokens = new Set<string>()
  for (const file of files) {
    const content = await fs.readFile(file, 'utf-8')
    await generater.applyExtractors(content, file, tokens)
  }

  // Read user style
  const userStyle = await fs.readFile(USER_STYLE, 'utf-8').catch(() => '')

  const unoResult = await generater.generate(tokens)
  const input = [
    reset,
    userStyle,
    unoResult.css,
  ].join('\n')

  return {
    css: transformCSS(input),
    files,
  }
}

export async function buildCSS() {
  let compiled: Awaited<ReturnType<typeof compileCSS>> | undefined
  try {
    compiled = await compileCSS()
    await fs.writeFile(GENERATED_CSS, [
      `/* eslint-disable eslint-comments/no-unlimited-disable */`,
      `/* eslint-disable */`,
      `export default ${JSON.stringify(String(compiled.css))}`,
      '',
    ].join('\n'))
    console.log(`${c.green('✓')} CSS built`)

    return compiled
  }
  catch (e: any) {
    // Keep source loading and extraction failures fatal.
    if (!compiled && !e.loc)
      throw e
    console.error(`${c.red('!')} Failed to build css`, e)
    if (e.loc) {
      console.error('Error at line', e.loc.line, 'column', e.loc.column)
      if (typeof e.source === 'string')
        console.error(e.source.split('\n')[e.loc.line - 1])
      console.error(`${' '.repeat(e.loc.column - 1)}^`)
    }
  }
}

export async function watchCSS() {
  const watcher = chokidar.watch(join(SRC_DIR, 'components'))
  watcher.on('change', async () => {
    await buildCSS()
  })

  return watcher
}
