import { expect } from 'vitest';
import { UsageClient, type UsageRecord } from '../clients/UsageClient.js';
import type { Customer } from './AdminService.js';

export interface Usage {
  requestId: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costMicroUsd: number;
  streamed: boolean;
}

export interface WaitOptions {
  timeoutMs?: number;
}

export class UsageService {
  // Billing records usage shortly after the answer (R5.7), so poll until it appears.
  async waitForUsage(customer: Customer, requestId: string, options: WaitOptions = {}): Promise<Usage> {
    const client = new UsageClient(customer.apiKey);
    const deadline = Date.now() + (options.timeoutMs ?? 10_000);

    while (Date.now() < deadline) {
      const response = await client.listUsage({ limit: 100 });
      expect(response.status, `listUsage: ${JSON.stringify(response.data)}`).toBe(200);

      const record = response.data.data.find((r) => r.request_id === requestId);
      if (record) return toUsage(record);

      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`No usage recorded for request ${requestId} within ${options.timeoutMs ?? 10_000} ms`);
  }
}

function toUsage(r: UsageRecord): Usage {
  return {
    requestId: r.request_id,
    model: r.model,
    promptTokens: r.prompt_tokens,
    completionTokens: r.completion_tokens,
    totalTokens: r.total_tokens,
    costMicroUsd: r.cost_micro_usd,
    streamed: r.stream,
  };
}
