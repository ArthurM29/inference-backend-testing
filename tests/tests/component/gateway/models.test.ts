import { beforeAll, describe, expect, it } from 'vitest';
import { GatewayClient } from '../../../framework/clients/GatewayClient.js';
import { ModelRepository } from '../../../framework/repositories/ModelRepository.js';
import { AdminService, type Customer } from '../../../framework/services/AdminService.js';

describe('gateway: GET /v1/models', () => {
  const models = new ModelRepository();
  let customer: Customer;

  beforeAll(async () => {
    customer = await new AdminService().createCustomer();
  });

  it('returns the models in the OpenAI list format (R3.1)', async () => {
    const response = await new GatewayClient(customer.apiKey).listModels();

    expect(response.status).toBe(200);
    expect(response.data.object).toBe('list');
    for (const model of response.data.data) {
      expect(model).toMatchObject({ id: expect.any(String), object: 'model', owned_by: expect.any(String) });
    }
  });

  it('lists exactly the models in the catalog', async () => {
    const catalog = await models.listModelIds();

    const response = await new GatewayClient(customer.apiKey).listModels();

    expect(response.status).toBe(200);
    expect(response.data.data.map((m) => m.id).sort()).toEqual(catalog);
  });

  it('includes fb-small and fb-large (R3.1)', async () => {
    const response = await new GatewayClient(customer.apiKey).listModels();

    expect(response.status).toBe(200);
    expect(response.data.data.map((m) => m.id)).toEqual(expect.arrayContaining(['fb-small', 'fb-large']));
  });
});
