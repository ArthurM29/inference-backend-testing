import { defineConfig } from 'vitest/config';
import { OUTAGE_TEST_GROUP, TEST_GROUPS } from './tests/framework/environment/environments.js';

// One project per test group, each with its own copy of the services it needs (environment/globalSetup.ts).
// Run one group with `npx vitest run --project component-gateway`.
const groups = process.env.DISRUPTIVE_TESTS ? [OUTAGE_TEST_GROUP] : TEST_GROUPS;

export default defineConfig({
  test: {
    setupFiles: ['tests/framework/setup.ts'],
    projects: groups.map((group) => ({
      extends: true,
      test: {
        name: group.name,
        include: group.include,
        globalSetup: ['tests/framework/environment/globalSetup.ts'],
      },
    })),
  },
});
