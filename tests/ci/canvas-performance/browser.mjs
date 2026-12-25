import { chromium } from 'playwright'

/** @typedef {import('playwright').Browser} Browser */
/** @typedef {import('playwright').BrowserContext} BrowserContext */
/** @typedef {Awaited<ReturnType<BrowserContext['storageState']>>} StorageState */
/** @typedef {{ email: string, password: string }} Credentials */
/** @typedef {{ fcpMs: number, lcpMs: number, canvasReadyMs: number }} TimingSample */
/** @typedef {Record<keyof TimingSample | 'lcpObservedAt', number | null>} PerformanceProbe */
/** @typedef {Window & { __canvasPerformanceProbe?: PerformanceProbe }} ProbeWindow */

/** @type {import('playwright').BrowserContextOptions} */
const contextOptions = {
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  colorScheme: 'light',
  locale: 'en-US',
  timezoneId: 'UTC'
}

const waitOptions = { timeout: 25_000 }
const workspaceSelector = '[role="region"][aria-label="Drawing workspace"]'
const surfaceSelector = 'svg[aria-label="Drawing canvas"]'
const zoomSelector = 'button[aria-label="Zoom in"]'
const resetSelector = 'button[aria-label^="Reset zoom (currently "]'

/**
 * @param {Browser} browser
 * @param {URL} canvasUrl
 * @param {Credentials} credentials
 */
async function signIn(browser, canvasUrl, { email, password }) {
  let context
  try {
    context = await browser.newContext(contextOptions)
    const page = await context.newPage()
    let pageError = false
    page.on('pageerror', () => {
      pageError = true
    })

    const response = await page.goto(canvasUrl.href, {
      waitUntil: 'domcontentloaded',
      ...waitOptions
    })
    const loginUrl = new URL(page.url())
    if (
      response?.status() !== 200 ||
      loginUrl.origin !== canvasUrl.origin ||
      loginUrl.pathname !== '/login' ||
      loginUrl.searchParams.get('redirect') !== canvasUrl.pathname
    ) {
      throw new Error('sign_in')
    }

    const form = page
      .locator('form')
      .filter({ has: page.getByLabel('Password') })
    await form.getByLabel('Email', { exact: true }).fill(email, waitOptions)
    await form
      .getByLabel('Password', { exact: true })
      .fill(password, waitOptions)
    await form
      .getByRole('button', { name: 'Sign In', exact: true })
      .click(waitOptions)
    await page.waitForURL(canvasUrl.href, {
      waitUntil: 'domcontentloaded',
      ...waitOptions
    })
    await page
      .getByRole('region', { name: 'Drawing workspace' })
      .waitFor(waitOptions)
    if (pageError) {
      throw new Error('sign_in')
    }

    return await context.storageState()
  } catch {
    throw new Error('sign_in')
  } finally {
    await context?.close().catch(() => {})
  }
}

/**
 * @param {Browser} browser
 * @param {URL} canvasUrl
 * @param {StorageState} storageState
 * @param {string} seedText
 * @returns {Promise<TimingSample>}
 */
async function measureNavigation(browser, canvasUrl, storageState, seedText) {
  let context
  let failureStage = 'canvas_ready'
  try {
    context = await browser.newContext({ ...contextOptions, storageState })
    const page = await context.newPage()
    let pageError = false
    page.on('pageerror', () => {
      pageError = true
    })

    await page.addInitScript(
      ({ seedText, workspaceSelector, surfaceSelector, zoomSelector }) => {
        /** @type {PerformanceProbe} */
        const probe = {
          fcpMs: null,
          lcpMs: null,
          lcpObservedAt: null,
          canvasReadyMs: null
        }
        const probeWindow = /** @type {ProbeWindow} */ (window)
        probeWindow.__canvasPerformanceProbe = probe

        const paints = new PerformanceObserver((list) => {
          const fcp = list.getEntriesByName('first-contentful-paint')[0]
          if (fcp) probe.fcpMs = fcp.startTime
        })
        paints.observe({ type: 'paint', buffered: true })

        const largestPaints = new PerformanceObserver((list) => {
          const candidates = list.getEntries()
          const latest = candidates.at(-1)
          if (latest) {
            probe.lcpMs = latest.startTime
            probe.lcpObservedAt = performance.now()
          }
        })
        largestPaints.observe({
          type: 'largest-contentful-paint',
          buffered: true
        })

        // Hit-test the button so the entry transition cannot count as ready.
        const checkCanvasReady = () => {
          const workspace = document.querySelector(workspaceSelector)
          const surface = workspace?.querySelector(surfaceSelector)
          const label = Array.from(
            surface?.querySelectorAll('tspan') ?? []
          ).find((node) => node.textContent?.trim() === seedText)
          const zoom = workspace?.querySelector(zoomSelector)
          if (label && zoom instanceof HTMLButtonElement && !zoom.disabled) {
            const labelRect = label.getBoundingClientRect()
            const buttonRect = zoom.getBoundingClientRect()
            if (
              getComputedStyle(label).visibility === 'visible' &&
              labelRect.width > 0 &&
              labelRect.height > 0 &&
              labelRect.left < innerWidth &&
              labelRect.right > 0 &&
              labelRect.top < innerHeight &&
              labelRect.bottom > 0 &&
              zoom.contains(
                document.elementFromPoint(
                  buttonRect.left + buttonRect.width / 2,
                  buttonRect.top + buttonRect.height / 2
                )
              )
            ) {
              probe.canvasReadyMs = performance.now()
              return
            }
          }
          requestAnimationFrame(checkCanvasReady)
        }
        requestAnimationFrame(checkCanvasReady)
      },
      { seedText, workspaceSelector, surfaceSelector, zoomSelector }
    )

    const response = await page.goto(canvasUrl.href, {
      waitUntil: 'domcontentloaded',
      ...waitOptions
    })
    if (response?.status() !== 200 || page.url() !== canvasUrl.href) {
      throw new Error('canvas_ready')
    }
    await page.waitForFunction(
      () => {
        const probeWindow = /** @type {ProbeWindow} */ (window)
        return Number.isFinite(
          probeWindow.__canvasPerformanceProbe?.canvasReadyMs
        )
      },
      undefined,
      waitOptions
    )

    failureStage = 'metrics'
    // Collect the latest LCP candidate before the zoom check triggers input.
    const handle = await page.waitForFunction(
      () => {
        const probeWindow = /** @type {ProbeWindow} */ (window)
        const probe = probeWindow.__canvasPerformanceProbe
        if (
          !probe ||
          probe.fcpMs === null ||
          probe.lcpMs === null ||
          probe.canvasReadyMs === null ||
          probe.lcpObservedAt === null ||
          !Number.isFinite(probe.fcpMs) ||
          !Number.isFinite(probe.lcpMs) ||
          document.readyState !== 'complete' ||
          performance.now() -
            Math.max(probe.canvasReadyMs, probe.lcpObservedAt) <
            500
        ) {
          return false
        }
        const { fcpMs, lcpMs, canvasReadyMs } = probe
        return { fcpMs, lcpMs, canvasReadyMs }
      },
      undefined,
      waitOptions
    )
    const sample = await handle.jsonValue()
    if (!sample) throw new Error('metrics')

    failureStage = 'editor_interaction'
    const workspace = page.locator(workspaceSelector)
    const previousZoom = Number.parseInt(
      (await workspace.locator(resetSelector).textContent(waitOptions)) ?? '',
      10
    )
    if (!Number.isFinite(previousZoom)) throw new Error('editor_interaction')
    await workspace
      .getByRole('button', { name: 'Zoom in', exact: true })
      .click(waitOptions)
    await page.waitForFunction(
      ({ resetSelector, previousZoom }) =>
        Number.parseInt(
          document.querySelector(resetSelector)?.textContent ?? '',
          10
        ) > previousZoom,
      { resetSelector, previousZoom },
      waitOptions
    )
    if (pageError) throw new Error('editor_interaction')

    return sample
  } catch {
    throw new Error(failureStage)
  } finally {
    await context?.close().catch(() => {})
  }
}

/**
 * @param {Credentials & { appUrl: string | URL, canvasId: string, seedText: string }} options
 * @returns {Promise<TimingSample[]>}
 */
export async function measureCanvas({
  appUrl,
  canvasId,
  seedText,
  email,
  password
}) {
  let browser
  let canvasUrl
  try {
    canvasUrl = new URL(`/canvas/${encodeURIComponent(canvasId)}`, appUrl)
    browser = await chromium.launch()
  } catch {
    throw new Error('browser')
  }

  try {
    const storageState = await signIn(browser, canvasUrl, { email, password })
    const samples = []
    for (let run = 0; run < 3; run += 1) {
      samples.push(
        await measureNavigation(browser, canvasUrl, storageState, seedText)
      )
    }
    return samples
  } finally {
    await browser.close().catch(() => {})
  }
}
