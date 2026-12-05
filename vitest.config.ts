import { defineConfig } from 'vitest/config';
import { TEST_GROUPS } from './tests/framework/environment/environments.js';

// One project per test group (environments.ts). Where its services run, the normal stack or a copy of its
// own, is decided in environment/globalSetup.ts from TEST_ENV.
// Run one group with `npx vitest run --project component-gateway`.
export default defineConfig({
  test: {
    setupFiles: ['tests/framework/setup.ts'],
    projects: TEST_GROUPS.map((group) => ({
      extends: true,
      test: {
        name: group.name,
        include: group.include,
        globalSetup: ['tests/framework/environment/globalSetup.ts'],
      },
    })),
  },
});
