import { randomUUID } from 'node:crypto';
import type { CreateOrgPayload } from '../clients/AdminClient.js';

// Builds valid, unique test data. Pass overrides for the fields a test cares about.
export class DataFactory {
  static organization(overrides: Partial<CreateOrgPayload> = {}): CreateOrgPayload {
    return {
      name: `test-org-${DataFactory.unique()}`,
      ...overrides,
    };
  }

  static apiKeyName(): string {
    return `test-key-${DataFactory.unique()}`;
  }

  private static unique(): string {
    return randomUUID().slice(0, 8);
  }
}
