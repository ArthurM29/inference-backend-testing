import { expect } from 'vitest';
import { UsageClient, type UsageRecord, type UsageSummary } from '../clients/UsageClient.js';
import type { Customer } from './AdminService.js';

export interface Usage {
  requestId: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costMicroUsd: number;
  streamed: boolean;
  requestedAt: string;
}

export interface DailySummary {
  day: string;
  models: { model: string; requests: number; totalTokens: number; costMicroUsd: number }[];
  totalCostMicroUsd: number;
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

  // The request IDs of everything billed to the customer so far (up to 100 records), in the API's order.
  // Billing records usage shortly after the answer (R5.7), so this polls until at least `expectedCount`
  // records exist or the time is up, then returns what is there.
  async waitForBilledRequestIds(customer: Customer, expectedCount: number, options: WaitOptions = {}): Promise<string[]> {
    const client = new UsageClient(customer.apiKey);
    const deadline = Date.now() + (options.timeoutMs ?? 10_000);
    let requestIds: string[] = [];

    while (Date.now() < deadline) {
      const response = await client.listUsage({ limit: 100 });
      expect(response.status, `listUsage: ${JSON.stringify(response.data)}`).toBe(200);
      requestIds = response.data.data.map((record) => record.request_id);
      if (requestIds.length >= expectedCount) return requestIds;

      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return requestIds;
  }

  // The customer's totals for one UTC day (YYYY-MM-DD), per model.
  async getDailySummary(customer: Customer, day: string): Promise<DailySummary> {
    const response = await new UsageClient(customer.apiKey).getSummary(day);
    expect(response.status, `getSummary: ${JSON.stringify(response.data)}`).toBe(200);
    return toDailySummary(response.data);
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
    requestedAt: r.created_at,
  };
}

function toDailySummary(s: UsageSummary): DailySummary {
  return {
    day: s.day,
    models: s.models.map((m) => ({
      model: m.model,
      requests: m.request_count,
      totalTokens: m.total_tokens,
      costMicroUsd: m.cost_micro_usd,
    })),
    totalCostMicroUsd: s.total_cost_micro_usd,
  };
}
