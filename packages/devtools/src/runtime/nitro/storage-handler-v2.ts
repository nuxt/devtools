import { defineEventHandler, readBody } from 'h3'
import { useStorage } from 'nitropack/runtime'
import { handleStorageBridgeRequest } from './storage-bridge'

export default defineEventHandler(async (event) => {
  return handleStorageBridgeRequest(useStorage(), await readBody(event))
})
