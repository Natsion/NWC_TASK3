import { expect, test, type Download, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'

type Review = {
  id: number
  review_type: string
  original_value: string
  suggested_value: string
  property: { id: number; score: number; status: string }
}

async function captureOverview(page: Page, size: 'desktop' | 'mobile') {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  })
  await page.screenshot({ path: `test-results/overview-${size}.png`, animations: 'disabled' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => window.innerWidth),
  )
}

async function readCsv(download: Download): Promise<Record<string, string>[]> {
  // Use the standard CSV reader so quoted fields and embedded newlines are preserved.
  const python = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'
  const script = `import csv, json, sys
with open(sys.argv[1], encoding='utf-8-sig', newline='') as f:
    print(json.dumps(list(csv.DictReader(f))))`
  return JSON.parse(execFileSync(python, ['-c', script, await download.path()], { encoding: 'utf8' }))
}

test('import, review, verify history and download approved properties', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await page
    .getByRole('button', { name: /^Import CSV$/i })
    .first()
    .click()
  const dialog = page.getByRole('dialog')
  await page.locator('input[type="file"]').first().setInputFiles('data/messy-properties.csv')
  await dialog.getByRole('button', { name: /^Confirm import/i }).click()
  await dialog.getByRole('button', { name: /^View overview/i }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('main')).toContainText('187')
  const initial = await (await page.request.get('/api/dashboard')).json()
  expect(initial.ai).toBe(false)
  expect(initial.metrics.total).toBe(187)
  expect(initial.metrics.score).toBeGreaterThan(initial.metrics.before)
  expect(initial.metrics.groups).toBeGreaterThan(0)
  await captureOverview(page, 'desktop')
  await page.getByRole('link', { name: /Fields auto-corrected/ }).click()
  await expect(dialog).toContainText('516 fields corrected across 187 records')
  await dialog.getByRole('button', { name: 'Price 12' }).click()
  await expect(dialog).toContainText('$144,000.0')
  await expect(dialog).toContainText('144000')
  await dialog.getByRole('button', { name: 'Next corrections' }).click()
  await expect(dialog).toContainText('9–12 of 12')
  await dialog.getByRole('button', { name: 'Address 177' }).click()
  await dialog.getByLabel('Search corrections').fill('R0001')
  await expect(dialog).toContainText('2765 Walnut Drive')
  await dialog.getByRole('button', { name: 'Close dialog' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await captureOverview(page, 'mobile')
  await page.setViewportSize({ width: 1440, height: 960 })

  // Pick a property with only an ambiguous date outstanding so approval
  // should move this exact record into the clean export.
  const reviews: Review[] = await (await page.request.get('/api/reviews')).json()
  const date = reviews.find(
    (r) =>
      r.review_type === 'Ambiguous date' && r.property.status === 'review' && r.property.score === 90,
  )
  if (!date) throw new Error('Expected a date review without other outstanding issues')
  const propertyId = 'PROP-' + String(date.property.id).padStart(4, '0')
  await page.goto('/reviews?type=Ambiguous%20date')
  await page.getByRole('searchbox', { name: 'Search reviews' }).fill(propertyId)
  const row = page.getByRole('row').filter({ hasText: propertyId })
  await row.getByRole('button', { name: /^Review$/i }).click()
  await expect(dialog).toContainText(date.original_value)
  await expect(dialog).toContainText(date.suggested_value)
  await dialog.getByRole('button', { name: /Approve suggestion/i }).click()
  await expect(dialog).toBeHidden()
  await page.reload()
  await expect(page.getByText('No records match these filters')).toBeVisible()
  const saved = await (await page.request.get('/api/reviews/' + date.id)).json()
  expect(saved).toMatchObject({
    resolution: 'approve',
    status: 'resolved',
    property: { status: 'clean', data: { listing_date: date.suggested_value } },
  })
  await page.goto('/audit?q=' + propertyId)
  await page.getByRole('button', { name: /Approved suggestion/i }).click()
  await expect(dialog).toContainText(propertyId)
  await expect(dialog).toContainText(date.original_value)
  await expect(dialog).toContainText(date.suggested_value)

  await page.goto('/')
  await page
    .getByRole('button', { name: /^Export$/i })
    .first()
    .click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('link', { name: /Download CSV/i }).click(),
  ])
  expect(download.suggestedFilename()).toBe('verity-clean.csv')
  const rows = await readCsv(download)
  expect(rows).toHaveLength(initial.metrics.clean + 1)
  for (const record of rows) {
    expect(record.record_status).toBe('clean')
    expect(record.zip_code).toMatch(/^\d{5}$/)
    expect(Number(record.price)).toBeGreaterThan(0)
  }
  expect(rows.find((r) => r.property_id === propertyId)?.listing_date).toBe(date.suggested_value)
  expect(errors).toEqual([])
})
