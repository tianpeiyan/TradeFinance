import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['acceptance/**', 'dist/**', 'playwright-report/**', 'test-results/**'] },
  js.configs.recommended,
  { files: ['src/**/*.mjs'], languageOptions: { globals: globals.browser } },
];
