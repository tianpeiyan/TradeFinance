import { test as base, expect } from '@playwright/test';

export { expect };
export const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', () => errors.push('page error'));
    await page.goto(process.env.TF_ORIGIN);
    await page.locator('input[name="login"]').fill('director');
    await page.locator('input[name="password"]').fill(process.env.TF_TEST_PASSWORD);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page.getByRole('heading', { name: '人员管理' })).toBeVisible();
    await use(page);
    expect(errors).toEqual([]);
  },
});
