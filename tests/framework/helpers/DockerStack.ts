import { execFileSync } from 'node:child_process';
import amqp from 'amqplib';
import { TestEnvironment, type ServiceName } from '../environment/TestEnvironment.js';
import { sleep } from './clock.js';

// Stops and starts services of this test group's copy of the stack, for resilience tests.
// Runs `docker compose` in the repository root, where docker-compose.yml is; Compose finds the copy through
// COMPOSE_PROJECT_NAME (set by the test environment), or uses the normal stack without it.

export function stopService(service: ServiceName): void {
  execFileSync('docker', ['compose', 'stop', service], { stdio: 'pipe' });
}

// A restarted container can get a new random port, so its address is read again.
export function startService(service: ServiceName): void {
  execFileSync('docker', ['compose', 'start', service], { stdio: 'pipe' });
  const composeProjectName = process.env.COMPOSE_PROJECT_NAME;
  if (composeProjectName) Object.assign(process.env, TestEnvironment.addressesOf(composeProjectName, [service]));
}

// RabbitMQ takes several seconds to start; polls until it accepts a connection.
export async function waitUntilRabbitMqAcceptsConnections(timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const connection = await amqp.connect(process.env.RABBIT_URL ?? 'amqp://lab:lab@localhost:5672');
      await connection.close();
      return;
    } catch {
      await sleep(500);
    }
  }
  throw new Error(`RabbitMQ did not accept connections within ${timeoutMs} ms`);
}
