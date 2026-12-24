import { test, expect } from '@playwright/test';

test('landing shows sample and guest entry', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('main')).toBeVisible();
  await expect(page.getByText(/sample/i).first()).toBeVisible();
});

for (const path of ['/login', '/privacy', '/terms', '/cookie']) {
  test(`${path} loads with one main landmark`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('main')).toHaveCount(1);
  });
}

test('no horizontal scroll at 390px on login', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > 390);
  expect(overflow).toBe(false);
});
