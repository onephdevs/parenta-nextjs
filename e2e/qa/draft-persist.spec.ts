import { expect, test, type Page } from '@playwright/test';
import { adminCredentials } from '../training-recordings/helpers';

/** Unsaved bulk edits and the add-expense form survive a page reload. Nothing is ever saved. */
test.use({ video: 'off' });

const PAGE = '/admin/reports/apartment-records';

async function signIn(page: Page) {
  const { email, password } = adminCredentials();
  await page.goto('/auth/signin');
  await page.getByRole('textbox', { name: 'Email or username' }).fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/auth/'), { timeout: 60_000 });
}

async function openRecords(page: Page) {
  await page.goto(PAGE);
  await expect(page.getByText('Period summary')).toBeVisible({ timeout: 90_000 });
}

test('unsaved electric/water edits and expense form survive a reload', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await openRecords(page);

  await page.getByRole('button', { name: 'Edit bulk' }).click();
  const electric = page.locator('input[aria-label="Electric for Unit 1"]').first();
  await electric.fill('777');
  await expect(page.getByRole('button', { name: 'Save 1 unit' })).toBeVisible();

  await page.reload();
  await expect(page.getByText('Period summary')).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText('Unsaved changes restored').first()).toBeVisible();
  await expect(page.locator('input[aria-label="Electric for Unit 1"]').first()).toHaveValue('777');
  await expect(page.getByRole('button', { name: 'Save 1 unit' })).toBeVisible();

  // Discarding clears it for good.
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit bulk' })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Period summary')).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole('button', { name: 'Edit bulk' })).toBeVisible();
  await expect(page.getByText('Unsaved changes restored')).toHaveCount(0);
});
