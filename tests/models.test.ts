import { describe, it, expect } from 'vitest';

const GATEWAY = process.env.GATEWAY_URL ?? 'http://localhost:8080';
const ACME_KEY = 'sk-lab-acme-0000000000000000000001';

describe('GET /v1/models', () => {
  it('lists fb-small for a valid API key', async () => {
    const res = await fetch(`${GATEWAY}/v1/models`, {
      headers: { authorization: `Bearer ${ACME_KEY}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toContainEqual(expect.objectContaining({ id: 'fb-small' }));
  });
});
