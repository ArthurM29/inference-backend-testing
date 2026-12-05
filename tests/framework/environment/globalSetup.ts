import type { TestProject } from 'vitest/node';
import { OUTAGE_TEST_GROUP, TEST_GROUPS } from './environments.js';
import { TestEnvironment } from './TestEnvironment.js';

declare module 'vitest' {
  export interface ProvidedContext {
    testEnvironment: Record<string, string>;
  }
}

// Runs once per test group before its tests: starts the group's own copy of its services and hands their
// addresses to the group's test files (applied in setup.ts). With TEST_ENVIRONMENT=running, uses the stack
// already started with `docker compose up` instead (fixed ports), which is quicker when working locally.
export default function setup(project: TestProject): (() => void) | void {
  if (process.env.TEST_ENVIRONMENT === 'running') {
    project.provide('testEnvironment', {});
    return;
  }
  const group = [...TEST_GROUPS, OUTAGE_TEST_GROUP].find((candidate) => candidate.name === project.name);
  if (!group) throw new Error(`no services listed for the test group ${project.name} (environments.ts)`);

  const composeProjectName = `lab-test-${group.name}`;
  const addresses = TestEnvironment.start(composeProjectName, group.services);
  project.provide('testEnvironment', { ...addresses, COMPOSE_PROJECT_NAME: composeProjectName });
  return () => TestEnvironment.stop(composeProjectName);
}
