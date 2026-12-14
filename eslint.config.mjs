// Lint config for the Drama Studio app (renderer + Electron main + scripts + tests).
// extensions/companion has its own config. Style is not enforced here: match the file you edit.
import js from '@eslint/js'
import globals from 'globals'
import react from 'eslint-plugin-react'
import reactHooks from 'eslint-plugin-react-hooks'

const relaxed = {
  'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_', caughtErrors: 'none' }],
  'no-empty': ['warn', { allowEmptyCatch: true }],
  'no-useless-escape': 'warn',
  'no-control-regex': 'off',
  'no-prototype-builtins': 'off',
}

export default [
  {
    ignores: [
      'dist/**', 'build/**', 'release/**', 'node_modules/**', 'public/**',
      'extensions/**', 'infra/**', 'docs/**', 'electron/comfyui-injected/**',
      '.claude/**',
    ],
  },
  js.configs.recommended,
  {
    // Renderer: ESM + JSX, browser globals.
    files: ['src/**/*.{js,jsx,mjs}'],
    plugins: { react, 'react-hooks': reactHooks },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser },
    },
    settings: { react: { version: 'detect' } },
    rules: {
      ...relaxed,
      'react/jsx-uses-vars': 'error',
      'react/jsx-uses-react': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    // Electron main, scripts, root config: CommonJS for .js/.cjs (no "type" in package.json).
    files: ['electron/**/*.{js,cjs}', 'scripts/**/*.{js,cjs}', 'tests/**/*.cjs', 'src/**/*.cjs', '*.cjs', '.claude/**/*.cjs'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs', globals: { ...globals.node } },
    rules: relaxed,
  },
  {
    files: ['electron/**/*.mjs', 'scripts/**/*.mjs', 'tests/**/*.{mjs,js}', 'src/**/*.test.{js,mjs}', '*.{js,mjs}'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.node } },
    rules: relaxed,
  },
  {
    // Browser-driven check scripts and fixtures evaluate code inside the renderer page.
    files: ['scripts/check-*.{js,cjs,mjs}', 'tests/fixtures/**'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
  {
    // Preload runs with browser + node globals.
    files: ['electron/preload.js'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
]
