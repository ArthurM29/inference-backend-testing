// Expected cost of usage, written from R5.3, not from billing's code.
export const PRICE_PER_THOUSAND_TOKENS_MICRO_USD = { 'fb-small': 200, 'fb-large': 1500 };

// total tokens × price per 1,000 tokens ÷ 1,000, rounded up to a whole micro-USD (R5.3)
export function expectedCostMicroUsd(model: keyof typeof PRICE_PER_THOUSAND_TOKENS_MICRO_USD, totalTokens: number): number {
  return Math.ceil((totalTokens * PRICE_PER_THOUSAND_TOKENS_MICRO_USD[model]) / 1000);
}

export function sum(numbers: number[]): number {
  return numbers.reduce((total, number) => total + number, 0);
}
