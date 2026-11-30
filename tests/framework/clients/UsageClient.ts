import type { AxiosRequestConfig } from 'axios';
import { BaseClient } from './BaseClient.js';

export interface UsageRecord {
  id: number;
  event_id: string;
  request_id: string;
  org_id: string;
  credential_type: 'api_key' | 'oauth';
  credential_id: string;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_micro_usd: number;
  stream: boolean;
  created_at: string;
  recorded_at: string;
}

export interface UsagePage {
  data: UsageRecord[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface UsageQuery {
  from?: string;
  to?: string;
  limit?: number;
  cursor?: string;
}

export interface UsageSummary {
  day: string;
  models: { model: string; request_count: number; total_tokens: number; cost_micro_usd: number }[];
  total_cost_micro_usd: number;
}

// Client for the usage endpoints on admin-api, acting as one customer (API key or access token).
export class UsageClient extends BaseClient {
  constructor(credential: string) {
    super(process.env.ADMIN_URL ?? 'http://localhost:8084', { Authorization: `Bearer ${credential}` });
  }

  listUsage(query: UsageQuery = {}, config?: AxiosRequestConfig) {
    return this.http.get<UsagePage>('/v1/usage', { ...config, params: { ...query, ...config?.params } });
  }

  getSummary(day: string, config?: AxiosRequestConfig) {
    return this.http.get<UsageSummary>('/v1/usage/summary', { ...config, params: { day, ...config?.params } });
  }
}
