import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../../framework/data/DataFactory.js';
import { StubInferenceEngine } from '../../../../framework/stubs/StubInferenceEngine.js';
import { InProcessGateway } from '../../../../framework/helpers/InProcessGateway.js';
import { AdminService, type Customer } from '../../../../framework/services/AdminService.js';

// The gateway runs in this test's process, with the inference-engine stubbed by Nock, so the model's
// failures can be chosen per test instead of configuring the real engine (FAIL_RATE, HANG_RATE).
describe('gateway: POST /v1/chat/completions when the model fails', () => {
  const inferenceEngine = new StubInferenceEngine();
  let gateway: InProcessGateway;
  let customer: Customer;

  beforeAll(async () => {
    customer = await new AdminService().createCustomer();
    gateway = await InProcessGateway.start({ inferenceEngineUrl: inferenceEngine.url });
  });

  afterEach(() => {
    inferenceEngine.reset();
  });

  afterAll(async () => {
    await gateway.stop();
  });

  it('returns 502 in the OpenAI error format when the model returns an error (R8.1, R3.8)', async () => {
    inferenceEngine.failsWithStatus(500);

    const response = await new GatewayClient(customer.apiKey, gateway.url).createChatCompletion(DataFactory.chatCompletion());

    expect(response.status).toBe(502);
    expect(response.data).toEqual({
      error: { type: 'api_error', code: 'upstream_error', param: null, message: 'The model backend returned an error' },
    });
  });

  it('returns 504 in the OpenAI error format when the model does not answer within 10 seconds (R8.2, R3.8)', { timeout: 20_000 }, async () => {
    inferenceEngine.answers({ delayMs: 11_000 });

    const response = await new GatewayClient(customer.apiKey, gateway.url).createChatCompletion(DataFactory.chatCompletion());

    expect(response.status).toBe(504);
    expect(response.data).toEqual({
      error: { type: 'api_error', code: 'upstream_timeout', param: null, message: 'The model backend did not respond in time' },
    });
  });
});
