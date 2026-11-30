import axios from 'axios';
import { describe, it, expect } from 'vitest';

const ACME_KEY = 'sk-lab-acme-0000000000000000000001';

const gateway = axios.create({
  baseURL: process.env.GATEWAY_URL ?? 'http://localhost:8080',
  validateStatus: () => true, // don't throw on 4xx/5xx; tests assert the status
});

describe('GET /v1/models', () => {
  it('lists fb-small for a valid API key', async () => {
    const res = await gateway.get('/v1/models', {
      headers: { Authorization: `Bearer ${ACME_KEY}` },
    });

    expect(res.status).toBe(200);
    expect(res.data.data).toContainEqual(expect.objectContaining({ id: 'fb-small' }));
  });
});
