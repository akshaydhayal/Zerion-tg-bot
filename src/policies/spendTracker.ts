import { SpendQueries } from "../db/queries";

/**
 * Returns true if the user can spend `amountUsd` on this job within their daily limit.
 */
export async function canSpend(jobId: string, amountUsd: number, limitUsd: number): Promise<boolean> {
  const used = await SpendQueries.getDailyTotal(jobId);
  return used + amountUsd <= limitUsd;
}

/**
 * Record a completed spend against the rolling 24h window.
 */
export async function recordSpend(userId: number, jobId: string, amountUsd: number, txHash: string): Promise<void> {
  await SpendQueries.record(userId, jobId, amountUsd, txHash);
}

/**
 * Return how much of the daily limit has been used (and what remains).
 */
export async function getSpendStatus(jobId: string, limitUsd: number): Promise<{ used: number; remaining: number }> {
  const used = await SpendQueries.getDailyTotal(jobId);
  return { used, remaining: Math.max(0, limitUsd - used) };
}
