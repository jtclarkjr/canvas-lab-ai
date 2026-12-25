import { expect, test } from '@playwright/test'
import {
  ownerCanvas,
  sharedCanvas
} from '../../src/lib/components/canvas/home/stories/fixtures'

test('the application hydrates and responds to button clicks', async ({
  page
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))

  await page.goto('/home')
  await expect(
    page.locator('script[data-sdkn="@vercel/analytics/sveltekit"]')
  ).toBeAttached()
  await page.getByRole('button', { name: 'Create new canvas' }).click()
  await expect(page).toHaveURL(/\/login\?redirect=%2Fhome$/)
  await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible()
  expect(errors).toEqual([])
})

test.describe('Canvas navigation on touchscreens', () => {
  test.use({ hasTouch: true })

  test('loads a workspace on tap but not on a cancelled touch', async ({
    page
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'sb-playwright-auth-token',
        JSON.stringify({
          access_token: 'test-only',
          refresh_token: 'test-only',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: 'story-user', user_metadata: {} }
        })
      )
    })
    await page.route('**/api/canvases', (route) =>
      route.fulfill({ json: { items: [ownerCanvas, sharedCanvas] } })
    )
    const loads: string[] = []
    await page.route('**/canvas/*/__data.json*', (route) => {
      const path = new URL(route.request().url()).pathname
      loads.push(path)
      // A missing canvas exercises the real router without opening a live workspace.
      return route.fulfill({
        body:
          JSON.stringify({
            type: 'data',
            nodes: [
              null,
              {
                type: 'data',
                data: [
                  { canvasId: 1, access: 2 },
                  path.split('/')[2],
                  { state: 3 },
                  'not-found'
                ],
                uses: {}
              }
            ]
          }) + '\n'
      })
    })

    await page.goto('/home')
    for (const canvas of [ownerCanvas, sharedCanvas]) {
      const tile = page.getByRole('link', { name: canvas.title })
      await tile.dispatchEvent('touchstart')
      await tile.dispatchEvent('touchcancel')
    }
    await page.reload()
    const tile = page.getByRole('link', { name: ownerCanvas.title })
    await expect(tile).toBeVisible()
    expect(loads).toEqual([])

    await tile.tap()
    await expect(page).toHaveURL(`/canvas/${ownerCanvas.id}`)
    await expect(
      page.getByRole('heading', { name: 'Canvas not found' })
    ).toBeVisible()
    expect(loads).toEqual([`/canvas/${ownerCanvas.id}/__data.json`])
  })
})
