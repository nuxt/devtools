/**
 * Known editor identifiers accepted for `behavior.openInEditor`.
 *
 * `launch-editor` parses the editor string with `shell-quote` and spawns it
 * (via `child_process.exec` on Windows), so accepting arbitrary strings from
 * RPC `updateOptions` would let any caller with RPC access execute arbitrary
 * shell commands. Restricting the setting to known editor CLI identifiers
 * eliminates that execution sink while keeping every editor offered in the
 * DevTools settings UI working. Users needing a custom binary can still set
 * `LAUNCH_EDITOR`, `VISUAL`, or `EDITOR` in their local environment.
 */
const ALLOWED_EDITORS = new Set<string>([
  'auto',
  'vscode',
  'vscode-insider',
  'code',
  'code-insiders',
  'codium',
  'vscodium',
  'cursor',
  'windsurf',
  'trae',
  'antigravity',
  'zed',
  'zeditor',
  'webstorm',
  'wstorm',
  'idea',
  'phpstorm',
  'pycharm',
  'rubymine',
  'goland',
  'rider',
  'clion',
  'appcode',
  'charm',
  'mine',
  'subl',
  'sublime',
  'sublime_text',
  'atom',
  'vim',
  'mvim',
  'gvim',
  'nvim',
  'emacs',
  'emacsclient',
  'nano',
  'joe',
  'mate',
  'rmate',
  'notepad++',
])

function formatInvalidEditor(value: unknown): string {
  return typeof value === 'string'
    ? JSON.stringify(value)
    : typeof value
}

function isAllowedEditor(value: unknown): value is string {
  return typeof value === 'string' && ALLOWED_EDITORS.has(value)
}

/**
 * Validate and normalize an incoming `behavior.openInEditor` value for storage.
 * `undefined`, `null`, and `''` clear the override (falling back to auto-detect).
 */
export function normalizeEditorSetting(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '')
    return undefined
  if (!isAllowedEditor(value))
    throw new Error(`[Nuxt DevTools] Unsupported openInEditor value: ${formatInvalidEditor(value)}`)
  return value
}

/**
 * Validate and resolve the editor identifier passed to `launchEditor`.
 */
export function resolveAllowedEditor(value: unknown): string | undefined {
  const normalized = normalizeEditorSetting(value)
  if (!normalized || normalized === 'auto')
    return undefined
  if (normalized === 'sublime')
    return 'subl'
  return normalized
}
