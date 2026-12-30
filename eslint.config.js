const baseConfig = require('./packages/config-eslint/base');
const nextConfig = require('./packages/config-eslint/nextjs');

module.exports = [
  {
    // 安卓工程是 Gradle 工程，不参与 ESLint（方案 §11.1）。
    // 目前里面没有 js/ts 文件，但先排除掉，免得将来加脚本时被扫到。
    ignores: ['apps/android/**'],
  },
  ...baseConfig,
  ...nextConfig,
];
