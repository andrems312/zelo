import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.ts'],
    // Os testes compartilham um único banco de teste: rodam em sequência.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
