export interface ResolveWelcomeTelemetryOptions {
  serverTelemetryEnabled: boolean | null | undefined
  localTelemetryEnabled: boolean | null | undefined
  hasUserToggled?: boolean
  currentValue?: boolean
}

/**
 * Resolve the checked state for the welcome screen telemetry checkbox.
 *
 * Keep it unchecked whenever `@nuxt/telemetry` or `devtools.telemetry` is
 * disabled on the server, while still respecting any explicit local choice
 * when global telemetry is active.
 */
export function resolveWelcomeTelemetry({
  serverTelemetryEnabled,
  localTelemetryEnabled,
  hasUserToggled = false,
  currentValue = false,
}: ResolveWelcomeTelemetryOptions): boolean {
  if (serverTelemetryEnabled === false)
    return false

  if (hasUserToggled)
    return currentValue

  if (typeof localTelemetryEnabled === 'boolean')
    return localTelemetryEnabled

  return serverTelemetryEnabled === true
}
