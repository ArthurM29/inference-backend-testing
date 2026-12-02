import { describe, it, expect } from 'vitest';
import { AdminService } from '../../framework/services/AdminService.js';
import { GatewayService } from '../../framework/services/GatewayService.js';
import { UsageService } from '../../framework/services/UsageService.js';

// R5.3: micro-USD per 1,000 tokens, rounded up to a whole micro-USD.
const PRICE_PER_1K_TOKENS: Record<string, number> = { 'fb-small': 200, 'fb-large': 1500 };
const expectedCost = (totalTokens: number, model: string) =>
  Math.ceil((totalTokens * PRICE_PER_1K_TOKENS[model]) / 1000);

describe('E2E-1: a new customer signs up, asks a question and is billed for it', () => {
  const admin = new AdminService();
  const gateway = new GatewayService();
  const billing = new UsageService();

  it('records the answered question as usage and bills it', async () => {
    // 1. Admin creates an org and an API key.               (R1.1, R1.4)
    const customer = await admin.createCustomer();
    console.log(`customer: ${JSON.stringify(customer, null, 2)}`);

    // 2. The customer asks one question with that key and
    //    gets an answer with token counts.                   (R3.4)
    const answer = await gateway.askQuestion(customer, 'What is the capital of France?');
    console.log(`answer: ${JSON.stringify(answer, null, 2)}`);
    expect(answer.text).not.toBe('');

    // 3. The usage appears (wait for it) with the same
    //    token counts and the right cost.                    (R5.1-R5.3, R6.1)
    const usage = await billing.waitForUsage(customer, answer.requestId);
    expect(usage).toMatchObject({
      model: answer.model,
      promptTokens: answer.promptTokens,
      completionTokens: answer.completionTokens,
      totalTokens: answer.totalTokens,
      costMicroUsd: expectedCost(answer.totalTokens, answer.model),
    });

    // 4. The daily summary shows that request and its cost.  (R5.4, R6.4)
    const day = usage.requestedAt.slice(0, 10); // UTC day of the request
    const summary = await billing.getDailySummary(customer, day);
    expect(summary).toMatchObject({
      day,
      models: [{ model: usage.model, requests: 1, totalTokens: usage.totalTokens, costMicroUsd: usage.costMicroUsd }],
      totalCostMicroUsd: usage.costMicroUsd,
    });
  });
});
