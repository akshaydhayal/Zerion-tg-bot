import type { Bot, Context } from "grammy";
import { WatchdogQueries } from "../db/queries";
import * as zerionCli from "./zerionCli";
import { sendMessage } from "../utils/notify";
import { formatAllocationDiff, formatSwapSuccess, escMd } from "../utils/format";

const POLL_INTERVAL = parseInt(process.env.POLL_INTERVAL_MS ?? "900000", 10); // 15 min
const WALLET = process.env.ZERION_WALLET_NAME ?? "zerion-bot";

let pollTimer: NodeJS.Timeout | null = null;

// ─── Allocation helpers ───────────────────────────────────────────────────────

function computeCurrentAllocations(
  positions: zerionCli.PortfolioPosition[]
): Record<string, number> {
  const total = positions.reduce((s, p) => s + p.valueUsd, 0);
  if (total === 0) return {};
  return Object.fromEntries(
    positions.map((p) => [p.symbol, (p.valueUsd / total) * 100])
  );
}

function computeDrift(
  current: Record<string, number>,
  target: Record<string, number>
): { maxDrift: number; drifted: string[] } {
  const tokens = [...new Set([...Object.keys(current), ...Object.keys(target)])];
  let maxDrift = 0;
  const drifted: string[] = [];
  for (const t of tokens) {
    const drift = Math.abs((current[t] ?? 0) - (target[t] ?? 0));
    if (drift > maxDrift) maxDrift = drift;
    if (drift > 0.5) drifted.push(t);
  }
  return { maxDrift, drifted };
}

/**
 * Calculate the minimum set of swaps needed to bring allocations back to target.
 * Strategy: sell overweight tokens to buy underweight tokens (in USD terms).
 */
function computeRebalanceSwaps(
  current: Record<string, number>,
  target: Record<string, number>,
  totalUsd: number
): Array<{ from: string; to: string; amountUsd: number }> {
  const tokens = [...new Set([...Object.keys(current), ...Object.keys(target)])];

  const over: Array<{ token: string; excessUsd: number }> = [];
  const under: Array<{ token: string; deficitUsd: number }> = [];

  for (const t of tokens) {
    const curPct = current[t] ?? 0;
    const tgtPct = target[t] ?? 0;
    const diff = (curPct - tgtPct) * totalUsd / 100;
    if (diff > 1) over.push({ token: t, excessUsd: diff });
    else if (diff < -1) under.push({ token: t, deficitUsd: -diff });
  }

  const swaps: Array<{ from: string; to: string; amountUsd: number }> = [];

  // Greedy pairing: match each overweight token with underweight tokens
  for (const src of over) {
    let remaining = src.excessUsd;
    for (const dst of under) {
      if (remaining <= 0 || dst.deficitUsd <= 0) continue;
      const swapAmt = Math.min(remaining, dst.deficitUsd);
      if (swapAmt > 0.5) {
        swaps.push({ from: src.token, to: dst.token, amountUsd: parseFloat(swapAmt.toFixed(2)) });
      }
      remaining -= swapAmt;
      dst.deficitUsd -= swapAmt;
    }
  }

  return swaps;
}

// ─── Check and rebalance one watchdog job ────────────────────────────────────

async function checkAndRebalance(bot: Bot<any>, jobId: string): Promise<void> {
  const job = await WatchdogQueries.findById(jobId);
  if (!job || !job.active) return;

  try {
    const portfolio = await zerionCli.getPortfolio(job.solana_address);
    await WatchdogQueries.updateLastChecked(job.id);

    if (!portfolio.positions.length) return;

    const target: Record<string, number> = JSON.parse(job.target_allocations);
    const current = computeCurrentAllocations(portfolio.positions);
    const { maxDrift } = computeDrift(current, target);

    if (maxDrift < job.drift_threshold_pct) return; // Within tolerance

    // Notify before rebalancing
    const diffMsg = formatAllocationDiff(current, target);
    await sendMessage(bot, job.user_id, `🔄 *Rebalancing triggered* \\(drift: ${maxDrift.toFixed(1)}%\\)\n\n${diffMsg}`);

    // Execute rebalance swaps
    const swaps = computeRebalanceSwaps(current, target, portfolio.totalUsd);

    for (const swap of swaps) {
      try {
        const result = await zerionCli.swap(
          swap.amountUsd.toString(),
          swap.from,
          swap.to,
          WALLET
        );
        const msg = formatSwapSuccess(swap.amountUsd.toString(), swap.from, swap.to, result.txHash);
        await sendMessage(bot, job.user_id, msg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await sendMessage(bot, job.user_id, `❌ Rebalance swap failed \\(${escMd(swap.from)} → ${escMd(swap.to)}\\): ${escMd(msg.slice(0, 150))}`);
      }
    }

    if (!swaps.length) {
      await sendMessage(bot, job.user_id, `ℹ️ Drift detected but no actionable swaps computed\\.`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Watchdog check failed for job ${jobId}:`, msg);
  }
}

// ─── Global polling loop ──────────────────────────────────────────────────────

export function startWatchdogPoller(bot: Bot<any>): void {
  if (pollTimer) clearInterval(pollTimer);

  const poll = async () => {
    const jobs = await WatchdogQueries.findAllActive();
    for (const job of jobs) {
      await checkAndRebalance(bot, job.id);
    }
  };

  // Run immediately, then on interval
  void poll();
  pollTimer = setInterval(() => void poll(), POLL_INTERVAL);
  console.log(`👁 Watchdog poller started (every ${POLL_INTERVAL / 60000} min)`);
}

export function stopWatchdogPoller(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}
