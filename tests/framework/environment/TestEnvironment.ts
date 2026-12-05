import { execFileSync } from 'node:child_process';

// Starts a separate copy of the services a test level needs, from docker-compose.yml (the one description
// of every service) with docker-compose.test.yml on top (random host ports). Each copy has its own Compose
// project name, so it runs beside the normal stack and beside other copies, with its own fresh data.
// The tests find the services through environment variables (DATABASE_URL, GATEWAY_URL, …), which
// start() returns with this copy's random ports.

export type ServiceName =
  | 'postgres'
  | 'redis'
  | 'rabbitmq'
  | 'migrate'
  | 'auth-service'
  | 'inference-engine'
  | 'gateway'
  | 'billing-service'
  | 'admin-api';

export const ALL_SERVICES: ServiceName[] = [
  'postgres', 'redis', 'rabbitmq', 'migrate', 'auth-service', 'inference-engine', 'gateway', 'billing-service', 'admin-api',
];

// For each service the tests talk to: its port inside the container, and the variable that holds its address.
const ADDRESSES: Partial<Record<ServiceName, { containerPort: number; variable: string; url: (hostPort: string) => string }>> = {
  postgres: { containerPort: 5432, variable: 'DATABASE_URL', url: (port) => `postgres://lab:lab@127.0.0.1:${port}/inference` },
  redis: { containerPort: 6379, variable: 'REDIS_URL', url: (port) => `redis://127.0.0.1:${port}` },
  rabbitmq: { containerPort: 5672, variable: 'RABBIT_URL', url: (port) => `amqp://lab:lab@127.0.0.1:${port}` },
  'auth-service': { containerPort: 8081, variable: 'AUTH_URL', url: (port) => `http://127.0.0.1:${port}` },
  'inference-engine': { containerPort: 8082, variable: 'INFERENCE_ENGINE_URL', url: (port) => `http://127.0.0.1:${port}` },
  gateway: { containerPort: 8080, variable: 'GATEWAY_URL', url: (port) => `http://127.0.0.1:${port}` },
  'billing-service': { containerPort: 8083, variable: 'BILLING_URL', url: (port) => `http://127.0.0.1:${port}` },
  'admin-api': { containerPort: 8084, variable: 'ADMIN_URL', url: (port) => `http://127.0.0.1:${port}` },
};

export class TestEnvironment {
  // Builds what changed, starts the services (and those they depend on) and waits until they are healthy.
  // Removes any copy left over under the same name first, e.g. from a run that crashed.
  // 'migrate' is a one-time job (it creates the tables and reference data, then exits), so it runs on its own:
  // `up --wait` treats a container that has exited as a failure.
  static start(projectName: string, services: ServiceName[]): Record<string, string> {
    TestEnvironment.stop(projectName);
    const longRunning = services.filter((service) => service !== 'migrate');
    compose(projectName, ['up', '--build', '--detach', '--wait', ...longRunning]);
    if (services.includes('migrate')) compose(projectName, ['run', '--rm', '--build', 'migrate']);
    return TestEnvironment.addressesOf(projectName, services);
  }

  // Starts the normal stack (docker-compose.yml alone, fixed ports), or rebuilds and restarts only what changed
  // if it is already running, and leaves it running. Every test group calls it, so it does the work once per
  // run: the calls run one after another, since this waits for Compose to finish.
  static startLocalStack(): void {
    const state = globalThis as { localStackStarted?: boolean };
    if (state.localStackStarted) return;
    execFileSync('docker', ['compose', 'up', '--build', '--detach', '--wait'], { stdio: ['ignore', 'pipe', 'pipe'] });
    state.localStackStarted = true;
  }

  // Removes the copy's containers and data.
  static stop(projectName: string): void {
    compose(projectName, ['down', '--volumes', '--remove-orphans']);
  }

  // The current addresses of the services, as environment variables. A restarted container can get a
  // new random port, so tests that restart one read its address again.
  static addressesOf(projectName: string, services: ServiceName[]): Record<string, string> {
    const variables: Record<string, string> = {};
    for (const service of services) {
      const address = ADDRESSES[service];
      if (!address) continue;
      const published = compose(projectName, ['port', service, String(address.containerPort)]).trim(); // e.g. 0.0.0.0:55123
      variables[address.variable] = address.url(published.split(':').at(-1)!);
    }
    return variables;
  }
}

function compose(projectName: string, args: string[]): string {
  return execFileSync('docker', ['compose', '-p', projectName, '-f', 'docker-compose.yml', '-f', 'docker-compose.test.yml', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
