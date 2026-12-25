import { test, expect } from '@playwright/test';

/**
 * 冒烟测试：命理档案库路由守卫与登录页品牌。
 */
test.describe('命理档案库路由守卫 · 冒烟', () => {
  test('未登录访问 /history 与 /destiny 重定向到登录页且不携带非命理入口', async ({ page }) => {
    await page.goto('/history');
    await expect(page).toHaveURL(/\/login\?redirect=%2Fhistory/);
    await expect(page.getByText('欢迎回到命理工作台')).toBeVisible({ timeout: 15_000 });

    await page.goto('/destiny');
    await expect(page).toHaveURL(/\/login\?redirect=%2Fdestiny/);
  });
});
