import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.{test,spec}.ts'],
    // 批量扫查类用例会连续跑上千张盘（八字断语库 1000 组、紫微 20 组真实盘等），
    // 默认 5s 超时不够；与 apps/web 的 vitest 配置保持同一口径
    testTimeout: 60000,
  },
});
