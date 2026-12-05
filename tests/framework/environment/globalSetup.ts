import type { TestProject } from 'vitest/node';
import { TEST_GROUPS } from './environments.js';
import { TestEnvironment } from './TestEnvironment.js';

declare module 'vitest' {
  export interface ProvidedContext {
    testEnvironment: Record<string, string>;
  }
}

// Runs once per test group before its tests. TEST_ENV says where the tests run:
// - local (the default): the normal stack (docker-compose.yml, fixed ports). Started if needed, rebuilt where
//   code changed, and left running afterwards, for quick runs and for looking into its data and logs.
//   Groups that need their own copy (needsOwnCopy, e.g. the outage tests) still get one, as with ci.
// - ci: the group's own fresh copy of only the services it needs (random ports), removed afterwards.
// The addresses are handed to the group's test files, which apply them in setup.ts.
export default function setup(project: TestProject): (() => void) | void {
  const testEnv = process.env.TEST_ENV ?? 'local';
  if (testEnv !== 'local' && testEnv !== 'ci') throw new Error(`TEST_ENV must be local or ci, got ${testEnv}`);
  const group = TEST_GROUPS.find((candidate) => candidate.name === project.name);
  if (!group) throw new Error(`no services listed for the test group ${project.name} (environments.ts)`);

  if (testEnv === 'local' && !group.needsOwnCopy) {
    TestEnvironment.startLocalStack();
    project.provide('testEnvironment', {});
    return;
  }

  const composeProjectName = `lab-test-${group.name}`;
  const addresses = TestEnvironment.start(composeProjectName, group.services);
  project.provide('testEnvironment', { ...addresses, COMPOSE_PROJECT_NAME: composeProjectName });
  return () => TestEnvironment.stop(composeProjectName);
}
