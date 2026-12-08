// Testes de ponta a ponta contra um "wrangler dev" de verdade (processo separado, Durable Object
// local gravando em disco). Rode com:  npm run test:dev
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test-dev/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false
  }
});
