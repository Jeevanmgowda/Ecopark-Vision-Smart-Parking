import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { chromium, expect, test, type Browser, type Page } from '@playwright/test'

/* The parking dashboards against the real service and an empty database. */

test.describe.configure({ mode: 'serial' })
const adminPassword = () => readFileSync(join(process.env.E2E_RUNTIME!, 'local-admin.txt'), 'utf8').trim()
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }

async function signIn(page: Page, path: string) {
  await page.goto(path)
  await page.getByLabel('Email or admin username').fill('admin')
  await page.getByLabel('Password', { exact: true }).fill(adminPassword())
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}
async function reserve(browser: Browser) {
  const page = await (await browser.newContext(phone)).newPage()
  await page.goto('/driver?lot=demo')
  await page.getByRole('button', { name: /^Reserve [A-D]-/ }).click()
  await expect(page.getByRole('region', { name: /Parking pass/ })).toBeVisible()
  return page
}
/** Give the scanner a photo of a QR shown on another page. */
async function scan(page: Page, button: string, qr: Page, selector = '.qr') {
  await qr.waitForTimeout(400) // let the sheet stop moving
  const photo = await qr.locator(selector).first().screenshot()
  await page.getByRole('button', { name: button }).click()
  await page.locator('#qrfile').setInputFiles({ name: 'qr.png', mimeType: 'image/png', buffer: photo })
}

test('home leads to four places, and only shows counts from the service', async ({ page }) => {
  await page.route('**/local/state*', r => r.abort())
  await page.goto('/')
  await expect(page.getByText('Connecting to the parking service')).toBeVisible({ timeout: 10_000 })
  await page.unroute('**/local/state*')
  await expect(page.getByRole('heading', { name: 'Smarter parking. Less searching.' })).toBeVisible()
  for (const path of ['/driver', '/admin', '/staff', '/display'])
    await expect(page.locator(`main a[href^="${path}"]`).first()).toBeVisible()
})

test('a driver picks a bay on the map, reserves it, and cancels', async ({ browser }) => {
  const page = await (await browser.newContext(phone)).newPage()
  await page.goto('/driver?lot=demo')
  const free = page.getByRole('button', { name: /^[A-D]-\d+, available$/ })
  await free.last().dispatchEvent('click')
  const chosen = await page.locator('.dock .bayid').innerText()
  await expect(page.locator('.dock')).toContainText('Your selection')
  await page.waitForTimeout(2000) // two refreshes must not change the choice
  await expect(page.locator('.dock .bayid')).toHaveText(chosen)
  let sent = 0
  page.on('request', r => { if (r.url().endsWith('/local/action')) sent++ })
  await page.getByRole('button', { name: /^Reserve/ }).dblclick()
  const pass = page.getByRole('region', { name: /Parking pass/ })
  await expect(pass).toContainText(chosen)
  expect(sent).toBe(1)
  await page.getByRole('button', { name: 'Enlarge the pass QR code' }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Enlarge the pass QR code' })).toBeFocused()
  await page.getByRole('button', { name: 'Cancel reservation' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel reservation' }).click()
  await expect(pass).toBeHidden()
  await page.getByRole('navigation', { name: 'Driver', exact: true }).getByRole('link', { name: 'My passes' }).click()
  await expect(page.locator('.history')).toContainText('Cancelled')
})

test('a driver registers and signs in on the driver sign-in page', async ({ browser }) => {
  const page = await (await browser.newContext(phone)).newPage()
  await page.goto('/')
  await page.locator('main a[href^="/driver/login"]').click()
  await expect(page.getByRole('heading', { name: 'Driver sign in' })).toBeVisible()
  await page.getByRole('button', { name: 'Create a driver account' }).click()
  await page.getByLabel('Name').fill('Asha')
  await page.getByLabel('Email').fill('asha@example.com')
  await page.getByLabel(/^Password/).fill('example-pass')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page).toHaveURL(/\/driver\?lot=demo$/)
  const tabs = page.getByRole('navigation', { name: 'Driver', exact: true })
  await tabs.getByRole('link', { name: 'Account' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(tabs.getByRole('link', { name: 'Sign in' })).toBeVisible()

  await page.goto('/driver/login?lot=demo')
  await page.getByLabel('Email or admin username').fill('asha@example.com')
  const password = page.getByLabel('Password', { exact: true })
  await password.fill('wrong-password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await password.fill('example-pass')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/driver\?lot=demo$/)
  await expect(tabs.getByRole('link', { name: 'Account' })).toBeVisible()
  await page.goto('/driver/login') // already signed in
  await expect(page).toHaveURL(/\/driver\?lot=demo$/)
})

test('a failed reservation never looks like a success', async ({ page }) => {
  await page.goto('/driver?lot=demo')
  const button = page.getByRole('button', { name: /^Reserve [A-D]-/ })
  await expect(button).toBeEnabled()
  await page.route('**/local/action', r => r.abort())
  await button.click()
  await expect(page.getByRole('alert')).toContainText('did not answer')
  await expect(page.getByRole('region', { name: /Parking pass/ })).toHaveCount(0)
})

test('losing the connection hides availability until it returns', async ({ page }) => {
  await page.goto('/driver?lot=demo')
  await expect(page.getByRole('button', { name: /^Reserve [A-D]-/ })).toBeEnabled()
  await page.route('**/local/state*', r => r.abort())
  await expect(page.getByText(/Connection lost/)).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('button', { name: /^Reserve/ })).toBeDisabled()
  await page.unroute('**/local/state*')
  await expect(page.getByRole('button', { name: /^Reserve [A-D]-/ })).toBeEnabled()
})

test('signed-out visitors cannot see the dashboards or the gate code', async ({ page }) => {
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: 'Administration' })).toBeVisible()
  await expect(page.locator('.sidebar')).toHaveCount(0)
  await page.getByLabel('Email or admin username').fill('admin')
  await page.getByLabel('Password', { exact: true }).fill('not-the-password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  // The service trusts the computer it runs on, so leave out what it would leave out for anyone else.
  await page.route('**/local/state*', async r => {
    const res = await r.fetch()
    const { code: _, until: __, base: ___, ...rest } = await res.json()
    await r.fulfill({ response: res, json: rest })
  })
  await page.goto('/display?lot=demo')
  await expect(page.locator('.gate-count strong')).toHaveText(/\d+/)
  await expect(page.locator('.qr')).toHaveCount(0)
  await expect(page.getByText('Show your pass to the attendant')).toBeVisible()
})

test('passes are verified by the attendant and at the gate', async ({ browser }) => {
  const staff = await (await browser.newContext()).newPage()
  await signIn(staff, '/staff?lot=demo')
  await expect(staff.getByRole('heading', { name: 'Verify a pass' })).toBeVisible()
  const gate = await staff.context().newPage()
  await gate.goto('/display?lot=demo')
  await expect(gate.locator('.qr')).toBeVisible()

  await staff.getByLabel('Check-in code').fill('nonsense')
  await staff.getByRole('button', { name: 'Verify' }).click()
  await expect(staff.locator('.verdict.bad')).toBeVisible()
  await scan(staff, 'Scan driver pass', gate)
  await expect(staff.getByRole('alert')).toContainText('That is the entrance QR')

  const first = await reserve(browser)
  await scan(staff, 'Scan driver pass', first)
  await expect(staff.locator('.verdict.good')).toContainText('Valid. Send them to')
  await expect(first.getByText('You are checked in.')).toBeVisible()

  const second = await reserve(browser)
  await scan(second, 'Scan entrance QR', gate)
  await expect(second.getByText('You are checked in.')).toBeVisible()
})

test('admin sections open by link, and a settings draft survives refreshes', async ({ page }) => {
  await signIn(page, '/admin?lot=demo')
  for (const name of ['Simulator', 'Camera', 'Reservations', 'Reports', 'Emissions', 'Settings', 'Overview']) {
    await page.locator('.sidebar').getByRole('link', { name }).click()
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  }
  await page.goto('/admin?lot=demo#Settings')
  const name = page.getByLabel(/Parking facility name/)
  await name.fill('Test facility')
  await page.waitForTimeout(2500)
  await expect(name).toHaveValue('Test facility')
  await page.getByRole('button', { name: /^Save/ }).click()
  await expect(page.getByText('Changes saved.')).toBeVisible()
  await page.reload()
  await expect(name).toHaveValue('Test facility')
})

test('the simulator pauses for every dashboard', async ({ page }) => {
  await signIn(page, '/admin?lot=demo')
  await page.goto('/admin?lot=demo#Simulator')
  await expect(page.locator('canvas').first()).toBeVisible()
  await page.getByRole('button', { name: 'Pause traffic' }).click()
  await expect(page.getByText('Paused', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText('Paused', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Resume traffic' }).click()
  await expect(page.getByText('Running', { exact: true })).toBeVisible()
})

test('the theme is applied before the first paint and kept', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Use dark theme' }).click()
  await page.reload({ waitUntil: 'commit' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.goto('/driver?lot=demo')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})

test('no page scrolls sideways', async ({ page }) => {
  await signIn(page, '/admin?lot=demo')
  await expect(page.locator('.metrics').first()).toBeVisible()
  const sizes = [[320, 568], [768, 1024], [844, 390], [1440, 900]]
  const fits = async (path: string, width: number) => {
    await page.goto(path)
    await page.locator('main').waitFor()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} at ${width}`).toBeLessThanOrEqual(0)
  }
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    for (const path of ['/', '/driver', '/staff', '/display', '/admin#Overview', '/admin#Reservations', '/admin#Settings', '/?library=1']) await fits(path, width)
  }
  await page.context().clearCookies() // signed in, this page only redirects
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    await fits('/driver/login', width)
  }
})

test('the admin connects the webcam of this device, and it stops when disconnected', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.E2E_CHROME || undefined,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })
  try {
    const page = await (await browser.newContext({ baseURL: 'http://127.0.0.1:8141' })).newPage()
    let sent = 0
    page.on('request', r => { if (r.url().endsWith('/local/webcam')) sent++ })
    await signIn(page, '/admin?lot=live#Camera')
    await page.getByLabel('Source type').selectOption({ label: 'Webcam (this device)' })
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(page.locator('.feed img:not(.dim)')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('heading', { name: /This device/ })).toBeVisible()
    // The page reloaded to show the lot, so the camera has to have carried on by itself.
    const before = sent
    await expect.poll(() => sent, { timeout: 10_000 }).toBeGreaterThan(before + 3)
    await expect(page.getByText('This tab is not sending a picture')).toBeHidden()
    // A distant server must not set the pace: one at a time would manage 4 in this time.
    await page.route('**/local/webcam', async r => {
      await new Promise(done => setTimeout(done, 900))
      await r.continue().catch(() => undefined)
    })
    const slow = sent
    await page.waitForTimeout(4000)
    expect(sent - slow).toBeGreaterThan(7)
    await page.unroute('**/local/webcam')
    // It keeps running on the other admin pages.
    await page.goto('/admin?lot=live#Overview')
    const there = sent
    await expect.poll(() => sent, { timeout: 10_000 }).toBeGreaterThan(there + 2)
    await page.goto('/admin?lot=live#Camera')
    await page.getByRole('button', { name: 'Disconnect' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click()
    await expect(page.getByText('No camera in this lot')).toBeVisible({ timeout: 15_000 })
    const after = sent
    await page.waitForTimeout(1500)
    expect(sent).toBeLessThanOrEqual(after + 1)
  } finally {
    await browser.close()
  }
})

test('a blocked webcam says how to allow it', async ({ page }) => {
  await signIn(page, '/admin?lot=live#Camera')
  await page.getByLabel('Source type').selectOption({ label: 'Webcam (this device)' })
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('', 'NotAllowedError'))
  })
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Camera access is blocked')
})

/** What an authenticator app shows for this key. */
function appCode(secret: string, step: number) {
  const bits = [...secret].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from(bits.match(/.{8}/g)!.map(b => parseInt(b, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = createHmac('sha1', key).update(counter).digest()
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0')
}

test('a driver undoes a cancelled reservation', async ({ browser }) => {
  const page = await reserve(browser)
  const bay = await page.locator('.ticket .bayid').innerText()
  await page.getByRole('button', { name: 'Cancel reservation' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel reservation' }).click()
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.locator('.ticket .bayid')).toHaveText(bay)
  await page.getByRole('button', { name: 'Cancel reservation' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel reservation' }).click()
  await expect(page.locator('.ticket')).toHaveCount(0)
})

test('settings can be put back, and an account can ask for a code at sign-in', async ({ page }) => {
  await signIn(page, '/admin?lot=demo#Settings')
  const name = page.getByLabel('Parking facility name')
  const before = await name.inputValue()
  await name.fill('Undo test')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.route('**/local/state*', r => r.abort()) // the form must not wait for the next refresh
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText('The previous settings are back.')).toBeVisible()
  await expect(name).toHaveValue(before)
  await page.unroute('**/local/state*')

  await page.getByRole('button', { name: 'System health' }).click()
  await expect(page.getByRole('heading', { name: 'Recent errors' })).toBeVisible()

  await page.getByRole('button', { name: 'Security', exact: true }).click()
  const card = page.locator('section.card', { has: page.getByRole('heading', { name: 'Two-step sign-in' }) })
  await card.getByLabel('Confirm your password').fill(adminPassword())
  await card.getByRole('button', { name: 'Set up two-step sign-in' }).click()
  const secret = (await card.locator('code.token').innerText()).replaceAll(' ', '')
  const step = Math.floor(Date.now() / 30_000)
  await card.getByLabel('6-digit code').fill(appCode(secret, step - 1))
  await card.getByRole('button', { name: 'Turn on' }).click()
  await expect(card.getByRole('button', { name: 'Turn off two-step sign-in' })).toBeVisible()

  await page.context().clearCookies()
  await signIn(page, '/admin?lot=demo#Settings')
  await expect(page.getByText('Password accepted.')).toBeVisible()
  await page.getByLabel('6-digit code').fill(appCode(secret, step))
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('button', { name: 'Security', exact: true }).click()
  await card.getByLabel('Confirm your password').fill(adminPassword())
  await card.getByLabel('6-digit code').fill(appCode(secret, step + 1))
  await card.getByRole('button', { name: 'Turn off two-step sign-in' }).click()
  await expect(card.getByRole('button', { name: 'Set up two-step sign-in' })).toBeVisible()
})

for (const colorScheme of ['light', 'dark'] as const)
  test(`pages meet WCAG 2.1 AA in the ${colorScheme} theme`, async ({ browser }) => {
    test.setTimeout(90_000)
    const page = await (await browser.newContext({ colorScheme, reducedMotion: 'reduce' })).newPage()
    const problems: string[] = []
    const check = async (where: string) => {
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
      problems.push(...violations.map(v => `${where}: ${v.id} at ${v.nodes.slice(0, 3).map(n => n.target).join(' | ')}`))
    }
    for (const path of ['/', '/driver?lot=demo', '/driver?lot=demo#account', '/driver/login', '/display?lot=demo', '/staff']) {
      await page.goto(path)
      await expect(page.locator('h1').first()).toBeAttached()
      await check(path)
    }
    await signIn(page, '/admin?lot=demo')
    for (const section of ['Overview', 'Simulator', 'Camera', 'Reservations', 'Reports', 'Emissions', 'Settings']) {
      await page.goto('/admin?lot=demo#' + section)
      await page.waitForTimeout(700)
      await check(section)
    }
    for (const tab of ['Reservations', 'Team', 'Security', 'Database', 'System health', 'Appearance']) {
      await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: tab }).click()
      await page.waitForTimeout(300)
      await check('Settings, ' + tab)
    }
    expect(problems).toEqual([])
  })
