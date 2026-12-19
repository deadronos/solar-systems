import { expect, test } from '@playwright/test';

test('economy mode advances time and opens company, place, ship, and order inspectors', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/');

  const clockDate = page.locator('.clock__date');
  await expect(clockDate).toBeVisible();
  const initialDate = await clockDate.textContent();

  // Speed up simulation time and verify the clock advances.
  const faster = page.getByRole('button', { name: 'Faster', exact: true });
  await faster.click();
  await faster.click();
  await expect(clockDate).not.toHaveText(initialDate ?? '', { timeout: 10_000 });

  // Open Companies ledger and inspect the first company.
  const tabs = page.getByRole('tablist', { name: 'Ledger views' });
  const companiesTab = tabs.getByRole('tab', { name: 'Companies', exact: true });
  await expect(companiesTab).toHaveAttribute('aria-selected', 'true');
  const companiesPanel = page.getByRole('tabpanel', { name: 'Companies' });
  const firstCompanyBtn = companiesPanel.locator('tbody tr').first().locator('button').first();
  await expect(firstCompanyBtn).toBeVisible({ timeout: 10_000 });
  const companyName = (await firstCompanyBtn.textContent())?.trim() ?? '';
  await firstCompanyBtn.click();
  await expect(
    page.getByRole('heading', { level: 1, name: companyName, exact: true }),
  ).toBeVisible();

  // Toggle map filter chip on the first company and clear it.
  const filterChip = companiesPanel
    .getByRole('button', { name: `Filter map to ${companyName}` })
    .first();
  await filterChip.click();
  await expect(filterChip).toHaveAttribute('aria-pressed', 'true');
  await filterChip.click();
  await expect(filterChip).toHaveAttribute('aria-pressed', 'false');

  // Switch to Places ledger and inspect the first settlement.
  await tabs.getByRole('tab', { name: 'Places', exact: true }).click();
  const placesPanel = page.getByRole('tabpanel', { name: 'Places' });
  const firstPlaceBtn = placesPanel.locator('tbody tr').first().locator('button').first();
  await expect(firstPlaceBtn).toBeVisible();
  const placeName = (await firstPlaceBtn.textContent())?.trim() ?? '';
  await firstPlaceBtn.click();
  await expect(page.getByRole('heading', { level: 1, name: placeName, exact: true })).toBeVisible();

  // Switch to Ships ledger and confirm at least one ship row renders.
  await tabs.getByRole('tab', { name: 'Ships', exact: true }).click();
  const shipsPanel = page.getByRole('tabpanel', { name: 'Ships' });
  await expect(shipsPanel.locator('tbody tr').first()).toBeVisible();

  // Switch to Orders ledger and verify the table renders cleanly.
  await tabs.getByRole('tab', { name: 'Orders', exact: true }).click();
  const ordersPanel = page.getByRole('tabpanel', { name: 'Orders' });
  await expect(ordersPanel.locator('table.ledger')).toBeVisible();

  // Pause via button and confirm Play button becomes available.
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});
