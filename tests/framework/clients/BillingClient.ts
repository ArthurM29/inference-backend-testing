import type { AxiosRequestConfig } from 'axios';
import { BaseClient } from './BaseClient.js';

// billing-service's counters since it started (BUILD_SPEC.md, section 6).
export interface BillingStats {
  processed: number;
  duplicates_skipped: number;
  dead_lettered: number;
  retries: number;
}

// billing-service's operational endpoints. Its real work comes from the RabbitMQ queue, not from HTTP.
export class BillingClient extends BaseClient {
  constructor() {
    super(process.env.BILLING_URL ?? 'http://localhost:8083');
  }

  getStats(config?: AxiosRequestConfig) {
    return this.http.get<BillingStats>('/stats', config);
  }
}
