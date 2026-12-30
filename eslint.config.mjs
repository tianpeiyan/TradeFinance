import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['acceptance/e2e/**', 'acceptance/integration/**', 'acceptance/fixtures/**',
    'acceptance/playwright.config.cjs', 'dist/**', 'playwright-report/**', 'test-results/**'] },
  js.configs.recommended,
  { files: ['src/**/*.{js,mjs}'], languageOptions: { globals: globals.browser } },
  { files: ['{server,scripts,acceptance/regressions}/**/*.{js,mjs}'], languageOptions: { globals: globals.nodeBuiltin } },
  { files: ['{server,scripts}/**/*.cjs'], languageOptions: { globals: globals.node } },
];
