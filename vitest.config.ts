import { fileURLToPath } from 'node:url'
import { mergeConfig, defineConfig, configDefaults } from 'vitest/config'
import viteConfig from './vite.config.ts'

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      setupFiles: ['src/lib/__tests__/setup.ts'],
      exclude: [...configDefaults.exclude, 'e2e/**'],
      coverage: { include: ['src/**/*.{ts,vue}'], exclude: ['src/**/__tests__/**'] },
      // A busy PC can need more than the usual 5 seconds. A test that hangs still fails.
      testTimeout: 30_000,
      root: fileURLToPath(new URL('./', import.meta.url)),
    },
  }),
)
