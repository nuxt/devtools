import { describe, expect, it, vi } from 'vitest'

describe('defaultOptions.disableAuthorization', () => {
  it.each([
    { label: 'default environment', env: {} },
    {
      label: 'StackBlitz',
      env: { STACKBLITZ: '1' },
    },
    {
      label: 'CodeSandbox SSE',
      env: { CODESANDBOX_SSE: 'true' },
    },
    {
      label: 'CodeSandbox Host',
      env: { CODESANDBOX_HOST: 'example.csb.app' },
    },
  ])('defaults to false in $label', async ({ env }) => {
    const keys = ['STACKBLITZ', 'CODESANDBOX_SSE', 'CODESANDBOX_HOST'] as const
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]))

    try {
      for (const key of keys)
        delete process.env[key]
      Object.assign(process.env, env)

      vi.resetModules()
      const { defaultOptions } = await import('../src/constant')
      expect(defaultOptions.disableAuthorization).toBe(false)
      expect(defaultOptions.mcp).toBe(false)
    }
    finally {
      for (const key of keys) {
        if (previous[key] === undefined)
          delete process.env[key]
        else
          process.env[key] = previous[key]
      }
      vi.resetModules()
    }
  })
})
