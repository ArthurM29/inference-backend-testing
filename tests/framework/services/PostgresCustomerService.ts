import { randomUUID } from 'node:crypto';
import { DataFactory } from '../data/DataFactory.js';
import { PostgresApiKeyRepository } from '../repositories/PostgresApiKeyRepository.js';
import { PostgresOrganizationRepository } from '../repositories/PostgresOrganizationRepository.js';
import type { CreateCustomerOptions, Customer } from './AdminService.js';

// Creates a customer (organization and API key) straight in Postgres, without admin-api. For component
// tests of other services (gateway, billing-service), so a broken admin-api doesn't fail them too.
export class PostgresCustomerService {
  constructor(
    private readonly organizations = new PostgresOrganizationRepository(),
    private readonly apiKeys = new PostgresApiKeyRepository(),
  ) {}

  async createCustomer(options: CreateCustomerOptions = {}): Promise<Customer> {
    const customer: Customer = { orgId: randomUUID(), apiKeyId: randomUUID(), apiKey: DataFactory.apiKey() };
    await this.organizations.insertOrganization(customer.orgId, options.name ?? DataFactory.organization().name, options.requestsPerMinute);
    await this.apiKeys.insertApiKey(customer.apiKeyId, customer.orgId, DataFactory.apiKeyName(), customer.apiKey);
    return customer;
  }
}
