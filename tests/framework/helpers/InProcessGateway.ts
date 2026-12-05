import type { AddressInfo } from 'node:net';

export interface InProcessGatewayOptions {
  inferenceEngineUrl: string;
}

// Runs the gateway inside the test's own process, on a free port, so Nock can stub the services it calls.
// Its storage is real (Postgres, Redis, RabbitMQ from Docker Compose).
// The gateway reads its settings when it is first imported, and a module is imported once per test file,
// so each test file can start only one in-process gateway.
export class InProcessGateway {
  private constructor(
    readonly url: string,
    private readonly gateway: typeof import('../../../services/gateway/src/app.js'),
  ) {}

  static async start(options: InProcessGatewayOptions): Promise<InProcessGateway> {
    process.env.INFERENCE_ENGINE_URL = options.inferenceEngineUrl;
    // In the test's process the gateway's logs would mix with the test results; LOG_LEVEL=info shows them.
    process.env.LOG_LEVEL ??= 'silent';
    const gateway = await import('../../../services/gateway/src/app.js');
    // The gateway rejects requests until its Redis connection is open; in production it gets no traffic
    // before it reports ready.
    if (gateway.redis.status !== 'ready') await new Promise((resolve) => gateway.redis.once('ready', resolve));
    await gateway.app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = gateway.app.server.address() as AddressInfo;
    return new InProcessGateway(`http://127.0.0.1:${port}`, gateway);
  }

  async stop(): Promise<void> {
    await this.gateway.app.close();
    await this.gateway.publisher.close();
    await this.gateway.pool.end();
    this.gateway.redis.disconnect();
  }
}
