import { test, expect } from '@playwright/test'

test('map a new schema, resolve a price conflict, and recheck a manual edit', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/imports')
  await page.getByRole('button', { name: 'Import CSV' }).click()
  const csv =
    'location,town,state,postal_code,list_price,source,notes\n' +
    '990 Ocean RD,BOSTON,ma,02110,260000,county_records,local\n' +
    '990 Ocean Road,Boston,MA,02110,340000,Partner Feed,changed\n'
  await page.locator('input[type=file]').setInputFiles({
    name: 'two-prices.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  })
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Address').selectOption('location')
  await dialog.getByRole('button', { name: 'Confirm import' }).click()
  await dialog.getByRole('button', { name: 'View overview' }).click()
  await expect(page.getByText('two-prices.csv').first()).toBeVisible()
  await page.goto('/duplicates?q=990%20Ocean')
  await page.getByRole('button', { name: 'Compare', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Merge records' })).toBeDisabled()
  await page.screenshot({ path: 'test-results/compare.png' })
  await dialog.getByRole('button', { name: /Use Price from record B/ }).click()
  await dialog.getByRole('button', { name: 'Merge records' }).click()
  await dialog.getByRole('button', { name: 'Confirm merge' }).click()
  await expect(dialog).toBeHidden()
  await page.goto('/properties?status=clean&q=990%20Ocean')
  await page.getByRole('link', { name: '990 Ocean Road' }).click()
  await expect(page.getByText('$340,000', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Compare with source').locator('option')).toHaveCount(2)
  await page.getByRole('button', { name: 'Edit record' }).click()
  await dialog.locator('input[name=price]').fill('355000')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(dialog).toBeHidden()
  await page.reload()
  await expect(page.getByText('$355,000', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'test-results/record.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  for (const path of [
    '/properties',
    '/audit',
    '/settings',
    '/quality',
    '/reviews',
    '/duplicates',
    '/imports',
  ]) {
    await page.goto(path)
    await expect(page.getByRole('main').locator('h1')).toBeVisible()
    await page.waitForLoadState('networkidle')
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(
      390,
    )
  }
  expect(errors).toEqual([])
})

test('reject an ambiguous date under a named reviewer, then correct it from the source', async ({
  page,
}) => {
  await page.goto('/settings')
  await page.getByLabel('Reviewer name').fill('Morgan')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.goto('/imports')
  await page.getByRole('button', { name: 'Import CSV' }).click()
  const dialog = page.getByRole('dialog')
  const csv =
    'street,city,state,zip,price,listed_date,source\n77 Birch St,Boston,MA,02110,260000,04/05/2025,constructor\n'
  await page.locator('input[type=file]').setInputFiles({
    name: 'date-check.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  })
  await dialog.getByRole('button', { name: 'Confirm import' }).click()
  await dialog.getByRole('button', { name: 'View overview' }).click()
  await expect(page.getByText('constructor', { exact: false }).first()).toBeVisible()
  await page.getByRole('link', { name: /Open review queue/ }).click()
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await dialog.getByRole('button', { name: 'Reject suggestion' }).click()
  await dialog.getByRole('button', { name: 'Confirm rejection' }).click()
  await expect(dialog).toBeHidden()
  await page.goto('/properties?status=rejected&q=77%20Birch')
  await page.getByRole('link', { name: '77 Birch Street' }).click()
  await expect(page.getByText('04/05/2025', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Edit record' }).click()
  await dialog.locator('input[name=listing_date]').fill('2025-05-04')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Clean', { exact: true })).toBeVisible()
  await page.goto('/audit?actor=Morgan')
  await page.getByRole('button', { name: /Rejected correction/ }).click()
  await expect(dialog).toContainText('Morgan')
  await expect(dialog).toContainText('04/05/2025')
})
