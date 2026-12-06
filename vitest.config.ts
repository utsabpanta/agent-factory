import { defineConfig } from 'vitest/config';

// Only the factory's own tests. `examples/` holds code the agents wrote, with its own node:test suites.
export default defineConfig({ test: { include: ['test/**/*.test.ts'] } });
