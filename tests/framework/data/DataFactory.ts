import { randomUUID } from 'node:crypto';
import type { CreateOrgPayload } from '../clients/AdminClient.js';
import type { ChatCompletionPayload } from '../clients/GatewayClient.js';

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

  static chatCompletion(overrides: Partial<ChatCompletionPayload> = {}): ChatCompletionPayload {
    return {
      model: 'fb-small',
      messages: [{ role: 'user', content: 'What is the capital of France?' }],
      ...overrides,
    };
  }

  private static unique(): string {
    return randomUUID().slice(0, 8);
  }
}
