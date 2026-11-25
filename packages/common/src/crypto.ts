import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

// New API key: "sk-lab-" + 32 random hex chars.
export function generateApiKey(): string {
  return 'sk-lab-' + randomBytes(16).toString('hex');
}

export const API_KEY_PREFIX_LENGTH = 12;
