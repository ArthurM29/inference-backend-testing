import { execFileSync } from 'node:child_process';
import amqp from 'amqplib';
import { sleep } from './clock.js';

// Stops and starts services of the local Docker Compose stack, for resilience tests.
// Runs `docker compose` in the repository root, where docker-compose.yml is.

export function stopService(service: string): void {
  execFileSync('docker', ['compose', 'stop', service], { stdio: 'pipe' });
}

export function startService(service: string): void {
  execFileSync('docker', ['compose', 'start', service], { stdio: 'pipe' });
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
