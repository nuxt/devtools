import { defineEventHandler, readBody } from 'nitro/h3'
import { useStorage } from 'nitro/storage'
import { handleStorageBridgeRequest } from './storage-bridge'

export default defineEventHandler(async (event) => {
  return handleStorageBridgeRequest(useStorage(), await readBody(event))
})
