import { randomBytes, randomUUID } from 'node:crypto';
import type { CreateOrgPayload } from '../clients/AdminClient.js';
import type { ChatCompletionPayload } from '../clients/GatewayClient.js';
import type { GenerationPayload } from '../clients/InferenceEngineClient.js';
import type { UsageEvent } from '../helpers/UsageEventListener.js';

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
  // A new API key in admin-api's format (R1.4): sk-lab- followed by 32 hex characters.
  static apiKey(): string {
    return `sk-lab-${randomBytes(16).toString('hex')}`;
  }

  static unknownApiKey(): string {
    return DataFactory.apiKey();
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

  // A request to the inference-engine, as the gateway would send it.
  static generation(overrides: Partial<GenerationPayload> = {}): GenerationPayload {
    return {
      model: 'fb-small',
      messages: [{ role: 'user', content: 'What is the capital of France?' }],
      max_tokens: 20,
      stream: false,
      ...overrides,
    };
  }

  // A valid usage event, as the gateway would publish it. The organization and API key must exist
  // (billing's tables reference them), so they are always passed in.
  static usageEvent(overrides: Partial<UsageEvent> & Pick<UsageEvent, 'org_id' | 'credential_id'>): UsageEvent {
    return {
      event_id: randomUUID(),
      request_id: DataFactory.requestId(),
      credential_type: 'api_key',
      model: 'fb-small',
      prompt_tokens: 3,
      completion_tokens: 4,
      total_tokens: 7,
      stream: false,
      created_at: new Date().toISOString(),
      ...overrides,
    };
  }

  private static unique(): string {
    return randomUUID().slice(0, 8);
  }
}
