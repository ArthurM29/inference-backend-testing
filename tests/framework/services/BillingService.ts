import { expect } from 'vitest';
import { BillingClient } from '../clients/BillingClient.js';
import { waitUntilFound } from '../helpers/clock.js';

export class BillingService {
  constructor(private readonly billing = new BillingClient()) {}

  // How many duplicate events billing has skipped since it started.
  async countDuplicatesSkipped(): Promise<number> {
    const response = await this.billing.getStats();
    expect(response.status, `getStats: ${JSON.stringify(response.data)}`).toBe(200);
    return response.data.duplicates_skipped;
  }

  // Waits until billing has skipped more duplicates than `count`. A skipped duplicate leaves nothing in
  // Postgres, so this counter is the only sign that billing has handled one.
  async waitUntilDuplicatesSkippedExceed(count: number): Promise<void> {
    await waitUntilFound(`billing skipping a duplicate (more than ${count} skipped)`, async () => {
      const skipped = await this.countDuplicatesSkipped();
      return skipped > count ? skipped : null;
    });
  }
}
