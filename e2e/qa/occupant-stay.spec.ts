import { expect, test } from '@playwright/test';
import { adminCredentials } from '../training-recordings/helpers';

test.use({ video: 'off', screenshot: 'off', trace: 'off' });

test('admin opens a unit, then a stay, without changing any record', async ({ page }) => {
  test.setTimeout(90_000);
  const { email, password } = adminCredentials();

  await page.goto('/auth/signin');
  await page.getByRole('textbox', { name: 'Email or username' }).fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/auth/'), { timeout: 30_000 });

  await page.goto('/admin/reports/apartment-records');
  await expect(page.getByRole('heading', { name: 'Apartment records' })).toBeVisible();

  const dialog = page.getByRole('dialog');

  const balibago = page.getByRole('heading', { name: 'Balibago', level: 2 });
  await balibago.locator('xpath=following::*[@role="button"]').filter({ hasText: 'Moved out 01-Dec' }).first().click();
  await expect(dialog.getByRole('heading', { name: 'Occupants' })).toBeVisible();
  const former = dialog.getByRole('button', { name: /Terminated/ });
  await expect(former).toBeVisible();
  const formerStay = page.waitForResponse(
    (response) =>
      /\/api\/reports\/apartment-records\/occupants\/[0-9a-f-]{36}/i.test(response.url()) &&
      response.request().method() === 'GET'
  );
  await former.click();
  expect((await formerStay).status()).toBe(200);
  await expect(dialog.getByRole('heading', { name: 'Period summary' })).toBeVisible();
  await expect(dialog.getByText('Collection', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Less expenses', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Deposit collected', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Billing cycles' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Payments' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Invoices' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Credits' })).toBeVisible();
  const exportLink = dialog.getByRole('link', { name: 'Export' });
  const extractLink = dialog.getByRole('link', { name: 'Extract' });
  await expect(exportLink).toBeVisible();
  await expect(extractLink).toBeVisible();
  const pdf = await page.request.get((await exportLink.getAttribute('href')) || '');
  expect(pdf.status()).toBe(200);
  expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');
  const excel = await page.request.get((await extractLink.getAttribute('href')) || '');
  expect(excel.status()).toBe(200);
  expect((await excel.body()).subarray(0, 2).toString()).toBe('PK');

  await dialog.getByRole('button', { name: 'Unit 1' }).click();
  await expect(dialog.getByRole('heading', { name: 'Occupants' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();

  await balibago.locator('xpath=following::*[@role="button"]').filter({ hasText: 'Unit 2' }).first().click();
  await expect(dialog.getByRole('heading', { name: 'Occupants' })).toBeVisible();
  const current = dialog.getByRole('button', { name: /Active|Current/ });
  await expect(current).toBeVisible();
  const currentStay = page.waitForResponse(
    (response) =>
      /\/api\/reports\/apartment-records\/occupants\/[0-9a-f-]{36}/i.test(response.url()) &&
      response.request().method() === 'GET'
  );
  await current.click();
  expect((await currentStay).status()).toBe(200);
  await expect(dialog.getByRole('heading', { name: 'Period summary' })).toBeVisible();
  await expect(dialog.getByText('Due date', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Electric', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Water', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Rent', { exact: true })).toBeVisible();
});
