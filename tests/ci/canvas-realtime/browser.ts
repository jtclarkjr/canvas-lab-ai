import assert from 'node:assert/strict'
import { expect as playwrightExpect } from '@playwright/test'
import type { Browser, Page } from 'playwright'
import type { CanvasElement } from '#lib/workspace/schema.js'
import type { ChatMessage } from '#lib/chat/schema.js'
import { contextOptions, signIn } from '../canvas-shared/login.mjs'
import { seedText, type seedCanvas } from '../canvas-shared/seed.mjs'
import { watchRealtime, type Change } from './realtime.ts'

type Fixture = Awaited<ReturnType<typeof seedCanvas>> & { appUrl: string }
type Peer = Awaited<ReturnType<typeof join>>
type Drawing = CanvasElement &
  (
    | { type: 'path'; data: { points: { x: number; y: number }[] } }
    | { type: 'text'; data: { text: string } }
  )
type Step = <T>(name: string, check: () => Promise<T>) => Promise<T>
export type Gap = { drawing: boolean | null; chat: boolean | null }

const expect = playwrightExpect.configure({ timeout: 15_000 })
const surface = (page: Page) => page.locator('svg[aria-label="Drawing canvas"]')
const label = (page: Page, text: string) =>
  surface(page).getByText(text, { exact: true })
const composer = (page: Page) => page.getByPlaceholder('Message the canvas…')

async function join(
  browser: Browser,
  user: Fixture['owner'],
  url: URL,
  canvasId: string
) {
  const storageState = await signIn(browser, url, user)
  const page = await browser.newPage({
    ...contextOptions,
    storageState
  })
  page.setDefaultTimeout(20_000)
  const realtime = await watchRealtime(page, canvasId)
  let pageError = false
  page.on('pageerror', () => {
    pageError = true
  })
  await page.goto(url.href, { waitUntil: 'domcontentloaded' })
  await expect(label(page, seedText)).toBeVisible()
  return {
    page,
    id: user.id,
    realtime,
    expected: [] as Change[],
    hasError: () => pageError
  }
}

async function presence(page: Page, count: number) {
  await expect(
    page.getByRole('button', {
      name: new RegExp(`^${count} active member`)
    })
  ).toBeVisible()
}

async function selectTool(page: Page, name: string) {
  await page.getByRole('button', { name: /^Drawing tools/ }).click()
  await page.getByRole('button', { name, exact: true }).click()
}

async function draw(page: Page) {
  await selectTool(page, 'Pencil')
  await page.mouse.move(205, 370)
  await page.mouse.down()
  await page.mouse.move(345, 410, { steps: 8 })
  await page.mouse.up()
}

async function writeText(page: Page, value: string, y: number, edit = false) {
  await selectTool(page, edit ? 'Pointer' : 'Text')
  const position = { x: 260, y }
  if (edit) await surface(page).dblclick({ position })
  else await surface(page).click({ position })
  const input = page.getByLabel('Edit text', { exact: true })
  await input.fill(value)
  await input.press('Enter')
}

async function openChat(page: Page) {
  await page.getByRole('button', { name: /^Open canvas chat/ }).click()
  await expect(composer(page)).toBeEnabled()
}

async function send(page: Page, value: string) {
  await composer(page).fill(value)
  await composer(page).press('Enter')
}

async function visible(page: Page, item: Drawing | ChatMessage) {
  if ('content' in item) {
    await expect(page.getByText(item.content, { exact: true })).toBeVisible()
  } else if (item.type === 'path') {
    const path = surface(page).locator('path')
    await expect(path).toBeVisible()
    await expect(path).toHaveAttribute(
      'd',
      item.data.points
        .map(({ x, y }, index) => `${index ? 'L' : 'M'} ${x} ${y}`)
        .join(' ')
    )
  } else {
    await expect(label(page, item.data.text)).toBeVisible()
  }
}

async function verifyDatabase(
  { supabase, canvasId }: Fixture,
  elements: Drawing[],
  messages: ChatMessage[]
) {
  const { data: drawings, error } = await supabase
    .from('canvas_elements')
    .select('id,type,data,x,y,z,created_by,updated_by')
    .eq('canvas_id', canvasId)
  assert.ifError(error)
  assert.equal(drawings.length, elements.length + 1)
  assert.equal(drawings.filter((row) => row.data.text === seedText).length, 1)
  for (const item of elements) {
    assert.deepEqual(
      drawings.find((row) => row.id === item.id),
      {
        id: item.id,
        type: item.type,
        data: item.data,
        x: item.x,
        y: item.y,
        z: item.z,
        created_by: item.createdBy,
        updated_by: item.updatedBy
      }
    )
  }
  const result = await supabase
    .from('canvas_chat_messages')
    .select('id,content,created_by')
    .eq('canvas_id', canvasId)
    .order('created_at')
  assert.ifError(result.error)
  assert.deepEqual(
    result.data,
    messages.map(({ id, content, createdBy }) => ({
      id,
      content,
      created_by: createdBy
    }))
  )
}

export async function collaborate(
  fixture: Fixture,
  chromium: Browser,
  firefox: Browser,
  step: Step,
  gap: Gap
) {
  const { appUrl, canvasId, owner, editor } = fixture
  const url = new URL(`/canvas/${canvasId}`, appUrl)
  const [a, b] = await step('sign_in', async () => {
    assert.ok(editor && editor.id !== owner.id)
    return Promise.all([
      join(chromium, owner, url, canvasId),
      join(firefox, editor, url, canvasId)
    ])
  })
  const both = [a, b]
  await step('subscriptions', () =>
    Promise.all(both.map((p) => p.realtime.ready()))
  )
  await step('presence', () =>
    Promise.all(both.map((p) => presence(p.page, 2)))
  )
  await step('cursors', async () => {
    for (const [sender, peer] of [
      [a, b],
      [b, a]
    ]) {
      const cursor = peer.page.locator('[aria-label="User cursor"]')
      await sender.page.mouse.move(330, 480)
      await expect(cursor).toBeVisible()
      const start = await cursor.boundingBox()
      assert.ok(start)
      await sender.page.mouse.move(430, 480)
      await expect
        .poll(async () => (await cursor.boundingBox())?.x)
        .toBeGreaterThan(start.x)
    }
  })

  // Rejoining a Supabase channel doesn't guarantee replay of missed writes.
  const gapIds = new Set<string>()
  const requiredLive = (peer: Peer, id: string) => peer !== b || !gapIds.has(id)
  const liveChanges = (peer: Peer) =>
    peer.realtime.changes.filter((change) => requiredLive(peer, change.id))

  const messages: ChatMessage[] = []
  const elements = new Map<string, Drawing>()
  async function commit(
    sender: Peer,
    action: () => Promise<void>,
    {
      message,
      text,
      update,
      offline
    }: {
      message?: string
      text?: string
      update?: Drawing
      offline?: boolean
    } = {}
  ) {
    const chat = Boolean(message)
    const endpoint = `/api/canvases/${canvasId}/${chat ? 'chat' : 'elements'}`
    const [response] = await Promise.all([
      sender.page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname === endpoint
      ),
      action()
    ])
    assert.equal(response.status(), chat ? 200 : 201)
    const { item }: { item: Drawing | ChatMessage } = await response.json()
    assert.ok(item.id && item.id === response.request().postDataJSON().id)
    assert.equal(item.canvasId, canvasId)
    assert.equal(item.createdBy, update ? update.createdBy : sender.id)
    if ('content' in item) {
      assert.equal(item.content, message)
      messages.push(item)
    } else {
      assert.equal(item.updatedBy, sender.id)
      if (text) assert.ok(item.type === 'text' && item.data.text === text)
      else assert.ok(item.type === 'path' && item.data.points.length > 1)
      if (update) assert.equal(item.id, update.id)
      else assert.ok(!elements.has(item.id))
      elements.set(item.id, item)
    }
    if (offline) gapIds.add(item.id)
    for (const peer of offline ? [a] : both) {
      peer.expected.push({
        type: update ? 'UPDATE' : 'INSERT',
        table: chat ? 'canvas_chat_messages' : 'canvas_elements',
        id: item.id,
        actor: sender.id
      })
      await expect.poll(() => liveChanges(peer)).toEqual(peer.expected)
      await visible(peer.page, item)
    }
    return item
  }

  const post = (sender: Peer, message: string, offline = false) =>
    commit(sender, () => send(sender.page, message), { message, offline })
  const addText = (sender: Peer, text: string, y: number, offline = false) =>
    commit(sender, () => writeText(sender.page, text, y), { text, offline })

  await step('drawing', () => commit(a, () => draw(a.page)))
  const first = await step('text_create', () => addText(b, 'Editor label', 495))
  assert.ok('type' in first && first.type === 'text')
  await step('text_update', async () => {
    const text = 'Updated label'
    await commit(a, () => writeText(a.page, text, 505, true), {
      text,
      update: first
    })
    for (const { page } of both)
      await expect(label(page, first.data.text)).toHaveCount(0)
  })
  await step('member_chat', async () => {
    await Promise.all(both.map(({ page }) => openChat(page)))
    await post(a, 'Owner message')
    await post(b, 'Editor message')
  })

  await step('disconnect', async () => {
    await b.realtime.disconnect()
    await presence(a.page, 1)
    await addText(a, 'Gap label', 580, true)
    await post(a, 'Gap message', true)
    assert.deepEqual(b.realtime.changes, b.expected)
  })
  await step('reconnect', async () => {
    await b.realtime.ready()
    await Promise.all(both.map(({ page }) => presence(page, 2)))
    await addText(a, 'Rejoined label', 665)
    await post(a, 'Rejoined message')
  })
  const saved = [...elements.values(), ...messages]
  await step('live_state', async () => {
    for (const peer of both) {
      for (const item of saved) {
        if (requiredLive(peer, item.id)) await visible(peer.page, item)
      }
    }
    gap.drawing = await label(b.page, 'Gap label').isVisible()
    gap.chat = await b.page
      .getByText('Gap message', { exact: true })
      .isVisible()
  })

  await step('reload', async () => {
    for (const peer of both) {
      await peer.page.reload({ waitUntil: 'domcontentloaded' })
      await openChat(peer.page)
      for (const item of saved) await visible(peer.page, item)
      assert.deepEqual(liveChanges(peer), peer.expected)
      for (const id of gapIds) {
        assert.ok(
          peer.realtime.changes.filter((change) => change.id === id).length <= 1
        )
      }
      assert.ok(!peer.hasError())
    }
  })
  await step('database', () =>
    verifyDatabase(fixture, [...elements.values()], messages)
  )
}
