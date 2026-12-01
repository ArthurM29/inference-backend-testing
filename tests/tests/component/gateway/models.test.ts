import { beforeAll, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { ModelRepository } from '../../../framework/repositories/ModelRepository.js';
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
});
