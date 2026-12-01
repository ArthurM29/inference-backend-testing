import { beforeAll, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { ModelRepository } from '../../../framework/repositories/ModelRepository.js';
import { ErrorResponseSchema } from '../../../framework/schemas/ErrorResponseSchema.js';
import { expectToMatchSchema } from '../../../framework/schemas/expectToMatchSchema.js';
import { ModelListSchema } from '../../../framework/schemas/ModelListSchema.js';
import { AdminService, type Customer } from '../../../framework/services/AdminService.js';

describe('gateway: GET /v1/models', () => {
  const modelsInDb = new ModelRepository();
  let customer: Customer;

  beforeAll(async () => {
    customer = await new AdminService().createCustomer();
  });

  // Known bug: the gateway omits `created` on each model, which the OpenAI format requires.
  // Remove `.fails` once the gateway returns it; Vitest reports this test as failing as soon as it passes.
  it.fails('returns the models in the OpenAI list format (R3.1)', async () => {
    const response = await new GatewayClient(customer.apiKey).listModels();

    expect(response.status).toBe(200);
    expectToMatchSchema(ModelListSchema, response.data);
  });

  it('lists exactly the models in the catalog', async () => {
    const idsInDb = await modelsInDb.listModelIds();

    const response = await new GatewayClient(customer.apiKey).listModels();
    const idsInApi = response.data.data.map((m) => m.id);

    expect(response.status).toBe(200);
    expect(idsInApi.sort()).toEqual(idsInDb.sort()); // same set; order doesn't matter
  });

  it('lists exactly fb-small and fb-large (R3.1)', async () => {
    const response = await new GatewayClient(customer.apiKey).listModels();

    expect(response.status).toBe(200);
    expect(response.data.data.map((m) => m.id).sort()).toEqual(['fb-large', 'fb-small']);
  });

  it.each([
    { condition: 'the Authorization header is missing', authorization: null },
    { condition: 'the header uses Basic instead of Bearer', authorization: 'Basic abc' },
    { condition: 'Bearer has no credential', authorization: 'Bearer' },
    { condition: 'the API key is unknown', authorization: `Bearer ${DataFactory.unknownApiKey()}` },
  ])('returns 401 in the OpenAI error format when $condition (R2.2, R3.8)', async ({ authorization }) => {
    const response = await new GatewayClient(customer.apiKey).listModels({ headers: { Authorization: authorization } });

    expect(response.status).toBe(401);
    expectToMatchSchema(ErrorResponseSchema, response.data);
  });
});
