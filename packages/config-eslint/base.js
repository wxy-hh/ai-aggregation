const js = require('@eslint/js');
const tsPlugin = require('@typescript-eslint/eslint-plugin');
const tsParser = require('@typescript-eslint/parser');
const globals = require('globals');
const prettier = require('eslint-config-prettier');

module.exports = [
  {
    // .next-qa-build 是 QA ship 流程生成的隔离构建目录，与 .next 同为构建产物，必须一并忽略，
    // 否则全仓 lint 会把压缩后的 chunk 当成源码扫描，产生数千条与本特性无关的错误。
    ignores: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/coverage/**', '**/.turbo/**', '**/.next/**', '**/.next-qa-build/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,cjs,mjs,ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
    },
    rules: {
      'no-unused-vars': 'off',
      'no-undef': 'off',
      'no-control-regex': 'off',
      'no-empty': 'off',
      'no-empty-pattern': 'off',
      'require-yield': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
  prettier,
];
