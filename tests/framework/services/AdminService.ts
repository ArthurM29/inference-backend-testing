import { expect } from 'vitest';
import { AdminClient } from '../clients/AdminClient.js';
import { DataFactory } from '../data/DataFactory.js';

export interface Customer {
  orgId: string;
  apiKeyId: string; // the key's id, e.g. credential_id in usage events; not secret
  apiKey: string; // the full secret key, sent as Bearer
}

export interface CreateCustomerOptions {
  name?: string;
  requestsPerMinute?: number;
}

export class AdminService {
  constructor(private readonly admin = new AdminClient()) {}

  async createCustomer(options: CreateCustomerOptions = {}): Promise<Customer> {
    const body = DataFactory.organization();
    if (options.name) body.name = options.name;
    if (options.requestsPerMinute) body.rate_limit_per_min = options.requestsPerMinute;

    const orgResponse = await this.admin.createOrg(body);
    expect(orgResponse.status, `createOrg: ${JSON.stringify(orgResponse.data)}`).toBe(201);

    const keyResponse = await this.admin.createApiKey(orgResponse.data.id, DataFactory.apiKeyName());
    expect(keyResponse.status, `createApiKey: ${JSON.stringify(keyResponse.data)}`).toBe(201);

    return { orgId: orgResponse.data.id, apiKeyId: keyResponse.data.id, apiKey: keyResponse.data.key };
  }

  // Cancels the customer's API key, as an admin does through admin-api.
  async revokeApiKey(customer: Customer): Promise<void> {
    const response = await this.admin.revokeApiKey(customer.apiKeyId);
    expect(response.status, `revokeApiKey: ${JSON.stringify(response.data)}`).toBe(200);
  }
}
