import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores(['dist', 'node_modules', 'coverage', 'build', '.mygo', 'src/mygo.ts']),

  // Config files
  {
    files: ['*.config.js'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.node,
    },
  },

  // Node-side TypeScript files are outside the browser project.
  {
    files: ['*.config.ts', 'tests/**/*.{test,spec}.mts'],
    extends: [tseslint.configs.recommended],
    languageOptions: { globals: globals.node },
  },

  // Source files
  {
    files: ['src/**/*.{ts,tsx}', 'packages/plugin-sdk/{src,ui}/**/*.{ts,tsx}', '**/*.{test,spec}.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      ecmaVersion: 2020,
      globals: {
        ...globals.browser,
        ...globals.es2021,
      },
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],

      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/strict-boolean-expressions': 'off',
      '@typescript-eslint/no-explicit-any': 'off',

      '@typescript-eslint/no-unnecessary-condition': 'warn',

      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],

      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'no-debugger': 'error',
    },
  },
  {
    // Plugin bundles load as standalone scripts in an iframe. The host
    // replaces that frame after a successful build instead of using HMR.
    files: ['packages/plugin-sdk/ui/**/*.tsx'],
    rules: { 'react-refresh/only-export-components': 'off' },
  },
]);
