import { defineConfig } from 'vitest/config';

// 仅扫描 src 下的源码测试文件，避免 tsc 构建写入 dist/ 后误扫编译产物
export default defineConfig({
  test: {
    include: ['src/**/*.{test,spec}.ts'],
  },
});
