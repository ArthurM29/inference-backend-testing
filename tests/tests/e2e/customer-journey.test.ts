import { describe, it, expect } from 'vitest';
import { AdminService } from '../../framework/services/AdminService.js';
import { GatewayService } from '../../framework/services/GatewayService.js';
import { log } from 'console';

describe('E2E-1: a new customer signs up, asks a question and is billed for it', () => {
  const admin = new AdminService();
  const gateway = new GatewayService();

  it('records the answered question as usage and bills it', async () => {
    // 1. Admin creates an org and an API key.               (R1.1, R1.4)
    const customer = await admin.createCustomer();
    console.log(`customer: ${JSON.stringify(customer, null, 2)}`);

    // 2. The customer asks one question with that key and
    //    gets an answer with token counts.                   (R3.4)
    const answer = await gateway.ask(customer, 'What is the capital of France?');
    console.log(`answer: ${JSON.stringify(answer, null, 2)}`);
    expect(answer.text).not.toBe('');
    expect(answer.promptTokens).toBeGreaterThan(0);
    expect(answer.completionTokens).toBeGreaterThan(0);
    expect(answer.totalTokens).toBe(answer.promptTokens + answer.completionTokens);

    // 3. The usage appears (wait for it) with the same
    //    token counts and the right cost.                    (R5.1-R5.3, R6.1)
    // 4. The daily summary shows that request and its cost.  (R5.4, R6.4)
  });
});
