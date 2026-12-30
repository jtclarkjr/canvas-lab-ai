/** @typedef {import('playwright').Browser} Browser */
/** @typedef {{ email: string, password: string }} Credentials */

/** @type {import('playwright').BrowserContextOptions} */
export const contextOptions = {
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  colorScheme: 'light',
  locale: 'en-US',
  timezoneId: 'UTC'
}

export const waitOptions = { timeout: 25_000 }

/**
 * @param {Browser} browser
 * @param {URL} canvasUrl
 * @param {Credentials} credentials
 */
export async function signIn(browser, canvasUrl, { email, password }) {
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
    // The form and session listener can trigger competing redirects in Firefox.
    await page
      .getByRole('region', { name: 'Drawing workspace' })
      .waitFor(waitOptions)
    if (pageError || page.url() !== canvasUrl.href) {
      throw new Error('sign_in')
    }

    return await context.storageState()
  } catch {
    throw new Error('sign_in')
  } finally {
    await context?.close().catch(() => {})
  }
}
