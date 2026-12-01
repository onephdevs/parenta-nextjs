import { expect, test, type Page } from '@playwright/test';
import { adminCredentials } from '../training-recordings/helpers';

test.use({ video: 'off' });

async function signIn(page: Page) {
  const { email, password } = adminCredentials();
  await page.goto('/auth/signin');
  await page.getByRole('textbox', { name: 'Email or username' }).fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/auth/'), { timeout: 60_000 });
}

test('Mark paid buttons show for the whole row on hover', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await page.goto('/admin/reports/apartment-records');
  await expect(page.getByText('Period summary')).toBeVisible({ timeout: 90_000 });
  const rows = page.locator('[class*="apt-row-"]');
  const row = rows.filter({ has: page.locator('button[aria-label="Mark paid"]') }).first();
  await row.scrollIntoViewIfNeeded();
  const buttons = row.locator('button[aria-label="Mark paid"]');
  const count = await buttons.count();
  expect(count).toBeGreaterThan(0);
  // Hover the unit name, away from any amount: every button on the row must appear.
  await row.locator('span').first().hover();
  for (let i = 0; i < count; i++) await expect(buttons.nth(i)).toBeVisible();
  await row.screenshot({ path: 'recordings/qa/row-markpaid.png' });
  // Moving off the row hides them again.
  await page.getByText('Period summary').hover();
  for (let i = 0; i < count; i++) await expect(buttons.nth(i)).toBeHidden();
  console.log('MARKPAID_COUNT', count);
});
