import { defineConfig, mergeConfig } from 'vitest/config';
import baseConfig from './vitest.config.ts';

export default mergeConfig(baseConfig, defineConfig({
  test: {
    include: [
      'tests/catalog/catalog_resolution_pipeline.test.ts',
      'tests/hardening/**/*.test.{ts,tsx}',
    ],
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 10000,
  },
}));
