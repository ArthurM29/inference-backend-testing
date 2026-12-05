import { ALL_SERVICES, type ServiceName } from './TestEnvironment.js';

// Which services each group of tests starts, and which test files belong to it. Component tests start only
// their own service and its storage (the gateway runs in the test's process, so it needs storage only);
// integration and end-to-end tests start everything.
export interface TestGroup {
  name: string;
  include: string[];
  services: ServiceName[];
  // Gets its own copy of the services even with TEST_ENV=local, so the normal stack is never touched.
  needsOwnCopy?: boolean;
}

export const TEST_GROUPS: TestGroup[] = [
  { name: 'component-admin-api', include: ['tests/tests/component/admin-api/**/*.test.ts'], services: ['postgres', 'redis', 'migrate', 'admin-api'] },
  { name: 'component-billing-service', include: ['tests/tests/component/billing-service/**/*.test.ts'], services: ['postgres', 'rabbitmq', 'migrate', 'billing-service'] },
  { name: 'component-gateway', include: ['tests/tests/component/gateway/**/*.test.ts'], services: ['postgres', 'redis', 'rabbitmq', 'migrate'] },
  { name: 'component-inference-engine', include: ['tests/tests/component/inference-engine/**/*.test.ts'], services: ['inference-engine'] },
  { name: 'integration', include: ['tests/tests/integration/*.test.ts'], services: ALL_SERVICES },
  { name: 'e2e', include: ['tests/tests/e2e/**/*.test.ts'], services: ALL_SERVICES },
  // Stops and starts services, which would break other tests using the same services at the same time.
  { name: 'outages', include: ['tests/tests/integration/outages/**/*.test.ts'], services: ALL_SERVICES, needsOwnCopy: true },
];
