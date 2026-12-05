import type { AxiosRequestConfig } from 'axios';
import { BaseClient } from './BaseClient.js';

export interface Org {
  id: string;
  name: string;
  rate_limit_per_min: number;
  created_at: string;
}

export interface CreateOrgPayload {
  name: string;
  rate_limit_per_min?: number;
}

// Returned once, on creation. `key` is the full secret (R1.4).
export interface CreatedApiKey {
  id: string;
  name: string;
  prefix: string;
  key: string;
  created_at: string;
}

// An API key as listed or revoked: never includes the secret.
export interface ApiKey {
  id: string;
  org_id: string;
  name: string;
  prefix: string;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
}

export class AdminClient extends BaseClient {
  constructor(token = process.env.ADMIN_TOKEN ?? 'admin-lab-token') {
    super(process.env.ADMIN_URL ?? 'http://localhost:8084', { 'X-Admin-Token': token });
  }

  createOrg(payload: CreateOrgPayload, config?: AxiosRequestConfig) {
    return this.http.post<Org>('/admin/orgs', payload, config);
  }

  getOrg(orgId: string, config?: AxiosRequestConfig) {
    return this.http.get<Org>(`/admin/orgs/${orgId}`, config);
  }

  createApiKey(orgId: string, name: string, config?: AxiosRequestConfig) {
    return this.http.post<CreatedApiKey>(`/admin/orgs/${orgId}/api-keys`, { name }, config);
  }

  // The endpoint takes no body. An empty JSON object is sent because, with no body at all, axios labels the
  // request as a form (application/x-www-form-urlencoded), which admin-api rejects with 415.
  revokeApiKey(keyId: string, config?: AxiosRequestConfig) {
    return this.http.post<ApiKey>(`/admin/api-keys/${keyId}/revoke`, {}, config);
  }
}
