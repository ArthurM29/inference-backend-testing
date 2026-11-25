// cost_micro_usd = ceil(total_tokens * price_per_1k_tokens_micro_usd / 1000), integer arithmetic only.
export function costMicroUsd(totalTokens: number | bigint, pricePer1kMicroUsd: number | bigint | string): bigint {
  const t = BigInt(totalTokens);
  const p = BigInt(pricePer1kMicroUsd);
  if (t < 0n || p < 0n) throw new Error('tokens and price must be non-negative');
  return (t * p + 999n) / 1000n;
}
