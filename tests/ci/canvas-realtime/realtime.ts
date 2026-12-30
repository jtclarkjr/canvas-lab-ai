import assert from 'node:assert/strict'
import { expect, type Page } from '@playwright/test'

export type Change = { type: string; table: string; id: string; actor: string }

// Track only change identifiers. Join frames and socket URLs can carry tokens.
export async function watchRealtime(page: Page, canvasId: string) {
  const channels = new Map([
    [`realtime:canvas:${canvasId}:drawings`, 'canvas_elements'],
    [`realtime:canvas:${canvasId}:chat`, 'canvas_chat_messages']
  ])
  const subscribed = new Set()
  const changes: Change[] = []
  let offline = false
  let disconnect: (() => Promise<void>) | undefined

  await page.routeWebSocket(
    (url) => url.pathname === '/realtime/v1/websocket',
    (socket) => {
      if (offline) return socket.close({ code: 4000 })
      subscribed.clear()
      const server = socket.connectToServer()
      disconnect = async () => {
        offline = true
        subscribed.clear()
        await Promise.all([socket.close({ code: 4000 }), server.close()])
      }
      server.onMessage((frame) => {
        socket.send(frame)
        // Supabase v2 sends binary cursor broadcasts and JSON channel events.
        if (typeof frame !== 'string') return
        const [, , topic, event, payload] = JSON.parse(frame)
        const table = channels.get(topic)
        if (!table) return
        if (
          event === 'system' &&
          payload.status === 'ok' &&
          payload.extension === 'postgres_changes'
        ) {
          subscribed.add(table)
        }
        if (event === 'postgres_changes') {
          const { type, record, table: source } = payload.data
          if (source === table && record?.canvas_id === canvasId) {
            changes.push({
              type,
              table,
              id: record.id,
              actor: record.updated_by ?? record.created_by
            })
          }
        }
      })
    }
  )

  return {
    changes,
    async ready() {
      offline = false
      await expect
        .poll(() => subscribed.size, { timeout: 25_000 })
        .toBe(channels.size)
    },
    async disconnect() {
      assert.ok(disconnect)
      await disconnect()
    }
  }
}
