import { expect, test } from '@playwright/test';

for (const mode of ['worker', 'inline'] as const) {
  test(`save, load, and new seeded world work in ${mode} mode`, async ({ page }) => {
    const url = mode === 'inline' ? '/?economy=inline' : '/';
    await page.goto(url);
    await expect(page.getByRole('button', { name: 'Saves', exact: true })).toBeVisible();

    // Save current world into Slot 1.
    await page.getByRole('button', { name: 'Saves', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Saves & World/i });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Save label').fill('Checkpoint A');
    await dialog.getByRole('button', { name: 'Save to Slot 1' }).click();
    await expect(dialog.getByRole('status')).toContainText('Checkpoint A');

    // Start a new world with seed 4242.
    await dialog.getByRole('spinbutton', { name: 'Seed' }).fill('4242');
    await dialog.getByRole('button', { name: 'New world', exact: true }).click();
    await expect(dialog).toBeHidden();

    // Re-open and confirm current seed updated to 4242, then load Slot 1 back (seed 2040).
    await page.getByRole('button', { name: 'Saves', exact: true }).click();
    await expect(dialog).toContainText('Seed 4242');
    await dialog.getByRole('button', { name: 'Load Slot 1' }).click();
    await expect(dialog).toBeHidden();

    // Reload the page and confirm the localStorage save slot survived reload.
    await page.reload();
    await page.getByRole('button', { name: 'Saves', exact: true }).click();
    await expect(dialog).toContainText('Checkpoint A');
    await dialog.getByRole('button', { name: 'Load Slot 1' }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole('button', { name: 'Saves', exact: true }).click();
    await expect(dialog).toContainText('Seed 2040');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
}
