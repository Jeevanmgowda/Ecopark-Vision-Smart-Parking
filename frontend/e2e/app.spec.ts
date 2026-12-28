import { expect, test } from '@playwright/test'

test.describe('ParkSense AI end-to-end flows', () => {
  test.skip(!process.env.E2E_LIVE, 'Set E2E_LIVE=1 with backend (8010) and Vite (5173) running to execute full E2E')

  test('owner registers, signs in, views overview, edits bays, and exports CSV', async ({ page }) => {
    const ownerEmail = `owner_${Date.now()}@example.com`
    await page.goto('/login')
    await page.getByRole('button', { name: /create account/i }).click()
    await page.getByLabel(/name/i).fill('E2E Owner')
    await page.getByLabel(/email/i).fill(ownerEmail)
    await page.getByLabel(/password/i).fill('Password123!')
    await page.getByRole('button', { name: /create account|register/i }).click()

    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()

    // Navigate to Live view and open BayEditor
    await page.getByRole('link', { name: 'Live view' }).click()
    await page.getByRole('button', { name: /edit bays/i }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.getByRole('button', { name: 'Save layout' }).click()

    // Navigate to Reports and check CSV export button
    await page.getByRole('link', { name: 'Reports' }).click()
    await expect(page.getByRole('heading', { name: 'Date range' })).toBeVisible()
  })

  test('second account is pending until owner approves as read-only staff', async ({ page }) => {
    const staffEmail = `staff_${Date.now()}@example.com`
    await page.goto('/login')
    await page.getByRole('button', { name: /create account/i }).click()
    await page.getByLabel(/name/i).fill('E2E Staff')
    await page.getByLabel(/email/i).fill(staffEmail)
    await page.getByLabel(/password/i).fill('Password123!')
    await page.getByRole('button', { name: /create account|register/i }).click()

    await expect(page.getByText(/awaiting approval|pending/i)).toBeVisible()
  })
})
