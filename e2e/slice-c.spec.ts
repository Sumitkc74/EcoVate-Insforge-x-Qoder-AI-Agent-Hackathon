import { test, expect } from '@playwright/test';

// Slice C e2e: landing copy/score/nav, login modes, keyboard
// tabs, mocked results, barcode failure, basic a11y checks.
// Everything is mocked or static — no AI, no real account.

test('landing has no literal unicode escapes and uses percent score', async ({ page }) => {
  await page.goto('/');
  const text = await page.locator('main').innerText();
  expect(text).not.toContain('\\u2014');
  expect(text).not.toContain('\\u00b7');
  await expect(page.getByText('Sample — no AI was run')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Recyclability score: 80%/ })).toBeVisible();
  await expect(page.getByText(/\/ 10/)).toHaveCount(0);
});

test('guest and Google buttons go to distinct login modes', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: /Try it as a guest/ }))
    .toHaveAttribute('href', '/login?mode=guest');
  await expect(page.getByRole('link', { name: /Sign in with Google/ }))
    .toHaveAttribute('href', '/login?mode=google');
  await page.goto('/login?mode=guest');
  await expect(page.getByText(/Continuing as a guest/)).toBeVisible();
  await page.goto('/login?mode=google');
  await expect(page.getByText(/Signing in with Google/)).toBeVisible();
});

test('sample tabs work with arrow keys', async ({ page }) => {
  await page.goto('/');
  const bottle = page.getByRole('tab', { name: 'Bottle' });
  await bottle.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Cardboard box' })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Cardboard box' }))
    .toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: 'Aluminium can' })).toBeFocused();
});

const MOCK_SCAN = {
  product_name: 'Mock bottle',
  detected_materials: ['PET plastic', 'paper'],
  label_text: '',
  packaging_type: 'bottle',
  carbon_footprint_kg: 0.1,
  recyclability_score: 80,
  estimated_weight_kg: 0.03,
  material_breakdown: [
    { material: 'PET plastic', percentage: 90 },
    { material: 'paper', percentage: 10 },
  ],
  diy_ideas: [{
    title: 'Cut planter',
    difficulty: 'easy',
    materials_needed: ['scissors'],
    steps: ['Cut the bottle in half with scissors.', 'Smooth the sharp edge.'],
    estimated_co2_saved_kg: 0.01,
    estimated_time_minutes: 15,
    tools_needed: ['scissors'],
    photo_tips: [],
  }],
};

test('results render from mocked scan data with safety + contamination guidance', async ({ page }) => {
  const params = new URLSearchParams({
    scanId: 'temp_e2e',
    data: JSON.stringify(MOCK_SCAN),
  });
  await page.goto(`/results?${params.toString()}`);
  await expect(page.getByRole('heading', { name: 'Mock bottle' })).toBeVisible();

  // Keyboard across result tabs.
  await page.getByRole('tab', { name: 'Details' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Impact' })).toBeFocused();
  await expect(page.getByRole('meter', { name: 'Recyclability score' }))
    .toHaveAttribute('aria-valuenow', '80');

  await page.getByRole('tab', { name: 'DIY Ideas' }).click();
  await page.getByText('Cut planter').first().click();
  await expect(page.getByRole('heading', { name: 'Safety warnings' })).toBeVisible();
  await expect(page.getByText(/Cutting warning/)).toBeVisible();

  await page.getByRole('tab', { name: 'Recycle' }).click();
  await expect(page.getByRole('heading', { name: 'Contamination and mixed materials' }))
    .toBeVisible();
  await page.getByLabel(/Your city or ZIP code/).fill('Portland');
  await expect(page.getByRole('heading', { name: 'Portland rules' })).toBeVisible();
  await expect(page.getByText(/checked 2026-12-24/)).toBeVisible();
});

test('barcode lookup failure keeps manual entry available', async ({ page }) => {
  await page.route('**/api/barcode**', (route) => route.fulfill({
    status: 404,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'That barcode was not found. You can still enter the details yourself.' }),
  }));
  await page.goto('/scan');
  // The barcode form is on the initial scan page — do NOT upload a
  // photo first: that switches to the preview branch, unmounts this
  // form, and the fill below then waits on a detached input forever.
  const barcode = page.getByLabel('Barcode numbers');
  await expect(barcode).toBeVisible();
  await expect(barcode).toBeEditable();
  // Hydration can re-render and detach the input mid-fill; poll so a
  // detached node is retried against the fresh one instead of timing out.
  await expect.poll(async () => {
    await barcode.fill('3017624010701');
    return barcode.inputValue();
  }).toBe('3017624010701');
  const lookup = page.getByRole('button', { name: 'Look up' });
  await expect(lookup).toBeEnabled();
  await lookup.click();
  await expect(page.getByRole('status')).toContainText('not found');
  await expect(barcode).toBeEditable();
});

for (const path of ['/', '/login', '/privacy', '/terms', '/cookie']) {
  test(`a11y basics on ${path}: one main, one h1, named controls, alt text`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.locator('h1')).toHaveCount(1);
    const unnamed = await page.evaluate(() => {
      const bad: string[] = [];
      document.querySelectorAll('button, a[href]').forEach((el) => {
        const name = (el.getAttribute('aria-label') || el.textContent || '').trim();
        if (!name) bad.push(el.tagName);
      });
      document.querySelectorAll('img').forEach((img) => {
        if (!img.hasAttribute('alt')) bad.push('IMG without alt');
      });
      document.querySelectorAll('input, select, textarea').forEach((el) => {
        const id = el.getAttribute('id');
        const labelled = el.getAttribute('aria-label')
          || (id && document.querySelector(`label[for="${id}"]`))
          || el.closest('label');
        if (!labelled) bad.push(`${el.tagName} without label`);
      });
      return bad;
    });
    expect(unnamed).toEqual([]);
  });
}

test('saved scan results URL data param does not render for another user', async ({ page }) => {
  await page.route('**/api/diy-ideas**', (route) => route.fulfill({
    status: 403,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'Not your scan' }),
  }));
  const params = new URLSearchParams({
    scanId: '1365f479-42e6-40cc-9901-34691d6f3abe',
    data: JSON.stringify(MOCK_SCAN),
  });
  await page.goto(`/results?${params.toString()}`);
  await expect(page.getByText('This scan is not available on your account.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Mock bottle' })).toHaveCount(0);
  expect(page.url()).not.toContain('data=');
});
