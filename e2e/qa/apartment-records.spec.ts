import { expect, test } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs/promises';
import { adminCredentials } from '../training-recordings/helpers';

// Run at real human/network speed (no training-video slowMo) so timings reflect actual app performance.
test.use({
  video: 'off',
});

test.describe('Apartment records — production UX & API speed', () => {
  test.setTimeout(90_000);

  test('loads fast, switches apartments in 0ms, opens bulk inputs immediately, and saves deltas fast', async ({
    page,
  }) => {
    const screenshotDir = path.join(process.cwd(), 'recordings', 'qa', 'apartment-records-perf');
    await fs.mkdir(screenshotDir, { recursive: true });

    const { email, password } = adminCredentials();

    // 1. Sign in
    await page.goto('/auth/signin');
    await page.getByRole('textbox', { name: 'Email or username' }).fill(email);
    await page.locator('#password').fill(password);
    await page.getByRole('button', { name: 'Login' }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/auth/'), { timeout: 30_000 });

    // 2. Navigate to Apartment records and measure load time
    const navStart = Date.now();
    await page.goto('/admin/reports/apartment-records');
    await expect(page.getByRole('heading', { name: 'Apartment records' })).toBeVisible();
    await expect(page.getByText('Period summary')).toBeVisible();
    const initialLoadMs = Date.now() - navStart;

    // Warm reload timing (warm DB pool + metadata cache)
    const warmStart = Date.now();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Apartment records' })).toBeVisible();
    await expect(page.getByText('Period summary')).toBeVisible();
    const warmLoadMs = Date.now() - warmStart;

    // Clean up any leftover Perf check row if an earlier interrupted run left one
    const staleBtns = page.locator('button[aria-label^="Delete Perf check "]');
    const initialStaleCount = await staleBtns.count();
    for (let s = 0; s < initialStaleCount; s += 1) {
      await staleBtns.first().click();
      const staleDelPromise = page.waitForResponse(
        (res) => res.url().includes('/api/expenses/') && res.request().method() === 'DELETE'
      );
      await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
      const staleDelResp = await staleDelPromise;
      expect(staleDelResp.ok()).toBe(true);
    }
    await page.screenshot({
      path: path.join(screenshotDir, '01-apartment-records-loaded.png'),
      fullPage: false,
    });

    // 3. Verify 0ms client-side apartment switching (zero server requests)
    const serverRequestsDuringTabSwitch: string[] = [];
    const onReq = (req: { url: () => string }) => {
      const u = req.url();
      if (u.includes('/admin/reports/apartment-records') || u.includes('/api/reports/')) {
        serverRequestsDuringTabSwitch.push(u);
      }
    };
    page.on('request', onReq);

    const switchGroup = page.getByRole('group', { name: 'Choose apartment' });
    const chipButtons = switchGroup.getByRole('button');
    const chipCount = await chipButtons.count();
    expect(chipCount).toBeGreaterThanOrEqual(2);

    const switchStart = Date.now();
    if (chipCount >= 2) {
      await chipButtons.nth(1).click();
      await expect(chipButtons.nth(1)).toHaveAttribute('aria-pressed', 'true');
    }
    if (chipCount >= 3) {
      await chipButtons.nth(2).click();
      await expect(chipButtons.nth(2)).toHaveAttribute('aria-pressed', 'true');
    }
    await switchGroup.getByRole('button', { name: 'All apartments' }).click();
    await expect(
      switchGroup.getByRole('button', { name: 'All apartments' })
    ).toHaveAttribute('aria-pressed', 'true');
    const tabSwitchMs = Date.now() - switchStart;
    page.off('request', onReq);

    expect(serverRequestsDuringTabSwitch).toEqual([]);

    // 4. Click "Edit bulk" -> inputs must be immediately visible and editable without ticking checkboxes
    const editBulkStart = Date.now();
    await page.getByRole('button', { name: 'Edit bulk' }).click();
    const waterInputs = page.locator('input[aria-label^="Water for "]');
    await expect(waterInputs.first()).toBeVisible();
    await expect(waterInputs.first()).toBeEditable();
    const bulkOpenMs = Date.now() - editBulkStart;

    const inputCount = await waterInputs.count();
    expect(inputCount).toBeGreaterThan(0);

    await page.screenshot({
      path: path.join(screenshotDir, '02-edit-bulk-immediate-inputs.png'),
      fullPage: false,
    });

    // Find a unit whose Water input is currently empty so we can save a delta and clear it cleanly with 0
    let emptyIdx = -1;
    for (let i = 0; i < inputCount; i += 1) {
      const val = await waterInputs.nth(i).inputValue();
      if (val.trim() === '') {
        emptyIdx = i;
        break;
      }
    }

    let utilitySaveApiMs = -1;
    let utilityRestoreApiMs = -1;

    if (emptyIdx >= 0) {
      const targetInput = waterInputs.nth(emptyIdx);
      const targetLabel = await targetInput.getAttribute('aria-label');
      await targetInput.fill('111');

      // Save button reflects exact dirty count (1 unit)
      const saveBtn = page.getByRole('button', { name: 'Save 1 unit' });
      await expect(saveBtn).toBeEnabled();

      let postedUpdatesCount = 0;
      const saveRespPromise = page.waitForResponse((res) => {
        if (
          res.url().includes('/api/reports/apartment-records/utilities') &&
          res.request().method() === 'POST'
        ) {
          try {
            const body = JSON.parse(res.request().postData() || '{}');
            postedUpdatesCount = Array.isArray(body.updates) ? body.updates.length : 0;
          } catch {
            postedUpdatesCount = -1;
          }
          return true;
        }
        return false;
      });

      const apiT0 = Date.now();
      await saveBtn.click();
      // Optimistic exit from bulk mode happens immediately before network finishes
      await expect(page.getByRole('button', { name: 'Edit bulk' })).toBeVisible();
      const saveResp = await saveRespPromise;
      utilitySaveApiMs = Date.now() - apiT0;
      expect(saveResp.ok()).toBe(true);
      // Delta payload: only the 1 edited unit was sent!
      expect(postedUpdatesCount).toBe(1);

      // Right-side Expenses panel shows the unit utility rollup ("Water — all units")
      await expect(page.getByText('Water — all units').first()).toBeVisible();

      // Immediately restore by setting that unit's water back to 0 (deletes the temporary bill)
      await page.getByRole('button', { name: 'Edit bulk' }).click();
      const restoreInput = targetLabel
        ? page.locator(`input[aria-label="${targetLabel}"]`).first()
        : waterInputs.nth(emptyIdx);
      await expect(restoreInput).toBeEditable();
      await restoreInput.fill('0');

      const restoreRespPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/reports/apartment-records/utilities') &&
          res.request().method() === 'POST'
      );
      const restoreT0 = Date.now();
      await page.getByRole('button', { name: 'Save 1 unit' }).click();
      const restoreResp = await restoreRespPromise;
      utilityRestoreApiMs = Date.now() - restoreT0;
      expect(restoreResp.ok()).toBe(true);
    } else {
      // All units already have water readings — exit cleanly without modifying real bills
      await page.getByRole('button', { name: 'Done' }).click();
    }

    // 5. Add expense + Delete expense fast optimistic round-trip (cleaned up immediately)
    const uniqueDesc = `Perf check ${Date.now().toString().slice(-5)}`;
    await page.getByRole('button', { name: 'Add expense' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('#apartment-expense-amount').fill('99');
    await dialog.locator('#apartment-expense-description').fill(uniqueDesc);
    const bldgSelect = dialog.locator('#apartment-expense-building');
    if (await bldgSelect.isVisible().catch(() => false)) {
      await bldgSelect.selectOption({ index: 1 });
    }

    const createExpPromise = page.waitForResponse(
      (res) => res.url().endsWith('/api/expenses') && res.request().method() === 'POST'
    );
    const expCreateT0 = Date.now();
    await dialog.getByRole('button', { name: 'Save expense' }).click();
    // Optimistic: row appears immediately
    await expect(page.getByText(uniqueDesc, { exact: true })).toBeVisible();
    const createExpResp = await createExpPromise;
    const expenseCreateApiMs = Date.now() - expCreateT0;
    expect(createExpResp.ok()).toBe(true);

    // Wait for real ID swap before clicking Delete (so DELETE hits /api/expenses/<uuid>, not tempId)
    const realExpenseLink = page
      .locator('a[href^="/admin/financial/expenses/"]:not([href*="optimistic-exp-"])')
      .filter({ hasText: uniqueDesc });
    await expect(realExpenseLink).toBeVisible();

    const deleteBtn = page.getByRole('button', { name: `Delete ${uniqueDesc}` });
    await expect(deleteBtn).toBeVisible();
    await deleteBtn.click();

    const confirmDialog = page.getByRole('dialog');
    await expect(confirmDialog).toBeVisible();
    const deleteExpPromise = page.waitForResponse(
      (res) => res.url().includes('/api/expenses/') && res.request().method() === 'DELETE'
    );
    const expDeleteT0 = Date.now();
    await confirmDialog.getByRole('button', { name: 'Delete', exact: true }).click();
    // Optimistic: row disappears immediately
    await expect(page.getByText(uniqueDesc, { exact: true })).toBeHidden();
    const deleteExpResp = await deleteExpPromise;
    const expenseDeleteApiMs = Date.now() - expDeleteT0;
    expect(deleteExpResp.ok()).toBe(true);

    await page.screenshot({
      path: path.join(screenshotDir, '03-after-clean-roundtrip.png'),
      fullPage: false,
    });

    console.log(
      JSON.stringify(
        {
          initialLoadMs,
          warmLoadMs,
          tabSwitchMs,
          serverRequestsDuringTabSwitch: serverRequestsDuringTabSwitch.length,
          bulkOpenMs,
          editableUnitsCount: inputCount,
          utilitySaveApiMs,
          utilityRestoreApiMs,
          expenseCreateApiMs,
          expenseDeleteApiMs,
        },
        null,
        2
      )
    );
  });
});
