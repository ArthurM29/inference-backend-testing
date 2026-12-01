import { randomBytes, randomUUID } from 'node:crypto';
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

  // Well-formed (sk-lab- + 32 hex) but never issued, so the gateway must reject it.
  static unknownApiKey(): string {
    return `sk-lab-${randomBytes(16).toString('hex')}`;
  }

  // A unique value to send as x-request-id, recognisable as coming from a test.
  static requestId(): string {
    return `test-req-${randomUUID()}`;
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
