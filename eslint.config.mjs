// npm run lint (eslint .), run by npm run check after the typecheck. eslint-config-next 15 ships eslintrc-style
// configs, so FlatCompat carries them into the flat config: Next's core web vitals rules and its TypeScript rules.
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FlatCompat } from '@eslint/eslintrc'

const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) })

const config = [
  {
    ignores: [
      // Build output (.next, .next-check, .next-e2e), dependencies and Playwright's own reports
      '.next*/**',
      'node_modules/**',
      'test-results/**',
      'playwright-report/**',
      // Written by Next on every build, never by hand
      'next-env.d.ts',
    ],
  },
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
  {
    // CommonJS on purpose: a webpack loader next.config.ts requires, and the smallest reproduction it runs
    files: ['scripts/reactPingBackport.cjs', 'scripts/reactPingMinimal.cjs'],
    languageOptions: { sourceType: 'commonjs' },
    rules: {
      // A CommonJS file loads its modules with require()
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
]

export default config
