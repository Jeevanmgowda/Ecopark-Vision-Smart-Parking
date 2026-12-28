import { expect, test } from '@playwright/test'
import { liveState, mockConsole } from './console.mock'

/* The operator console with Supabase and the processing server mocked. */

test('signs in, reports a wrong password, and signs out', async ({ page }) => {
  await mockConsole(page, { signedIn: false })
  await page.goto('/')
  await expect(page).toHaveURL(/login/)
  await page.getByLabel('Email').fill('operator@example.com')
  const password = page.getByLabel('Password', { exact: true })
  await password.fill('wrong')
  await page.getByRole('button', { name: 'Show characters' }).click()
  await expect(password).toHaveAttribute('type', 'text')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('alert')).toContainText('Incorrect email or password')
  await password.fill('correct-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
  await page.getByRole('button', { name: 'Your account' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/login/)
})

test('every page shows its data without errors or sideways scrolling', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(String(e)))
  await mockConsole(page)
  await page.setViewportSize({ width: 320, height: 568 })
  for (const [path, text] of [['/', 'Available bays'], ['/live', 'Video source'], ['/analytics', 'Detection accuracy'], ['/sustainability', 'Fuel saved'],
    ['/models', 'Test results'], ['/reports', 'Export stored records'], ['/settings', 'Save tariff'], ['/settings?section=team', 'New Person']]) {
    await page.goto(path)
    await expect(page.getByText(text).first()).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(0)
  }
  expect(errors).toEqual([])
})

test('sliders send one change from the keyboard, and bays can be edited', async ({ page }) => {
  const calls: string[] = []
  await mockConsole(page, { calls })
  await page.goto('/live')
  await page.getByLabel(/Threshold sensitivity/).press('ArrowRight')
  await expect.poll(() => calls.filter(c => c.includes('sensitivity'))).toHaveLength(1)
  await page.getByRole('button', { name: 'Edit bays' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit bays' })
  const picture = dialog.getByRole('application', { name: /bay outlines/ })
  await dialog.getByRole('button', { name: 'Add missing bay' }).click()
  for (const [x, y] of [[200, 60], [260, 60], [260, 140], [200, 140]]) await picture.click({ position: { x, y } })
  await expect(dialog.getByText('2 bays')).toBeVisible()
  await dialog.getByRole('button', { name: 'Save layout' }).click()
  await expect.poll(() => calls.find(c => c.startsWith('POST /api/layout')) ?? '').toContain('"S2"')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('removing a person asks first', async ({ page }) => {
  const calls: string[] = []
  await mockConsole(page, { calls })
  await page.goto('/settings?section=team')
  await page.getByRole('button', { name: 'Decline' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  expect(calls.filter(c => c.startsWith('DELETE'))).toEqual([])
  await page.getByRole('button', { name: 'Decline' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect.poll(() => calls.filter(c => c.startsWith('DELETE'))).toHaveLength(1)
})

test('phone navigation opens a drawer, returns focus, and keeps the theme', async ({ page }) => {
  await mockConsole(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const menu = page.getByRole('button', { name: 'Open the menu' })
  await menu.click()
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  await menu.click()
  await page.getByRole('dialog').getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Appearance' }).click()
  await page.getByRole('button', { name: 'Dark' }).click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})

test('says so when the engine is still starting', async ({ page }) => {
  await mockConsole(page, { state: liveState({ status: 'starting', source: null, status_msg: 'Loading models' }) })
  await page.goto('/')
  await expect(page.getByText('Starting system… Loading models')).toBeVisible()
})
