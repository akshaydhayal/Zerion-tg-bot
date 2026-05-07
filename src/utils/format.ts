import type { PortfolioResult } from "../agents/zerionCli";

const SOLSCAN = "https://solscan.io/tx";

// ─── Portfolio Formatting ─────────────────────────────────────────────────────

export function formatPortfolio(portfolio: PortfolioResult): string {
  const total = portfolio.totalUsd.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  });

  if (!portfolio.positions.length) {
    return `💼 *Portfolio*\nTotal: *${escMd(total)}*\n\n\\_No positions found\\_`;
  }

  const top = portfolio.positions
    .sort((a, b) => b.valueUsd - a.valueUsd)
    .slice(0, 8);

  const rows = top.map((p) => {
    const value = p.valueUsd.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
    const pct = p.percentOfPortfolio.toFixed(1);
    return `  • *${escMd(p.symbol)}* — ${escMd(value)} \\(${escMd(pct)}%\\)`;
  });

  return [`💼 *Portfolio*`, `Total: *${escMd(total)}*`, ``, ...rows].join("\n");
}

// ─── Transaction Links ────────────────────────────────────────────────────────

export function formatTxLink(txHash: string, chain = "solana"): string {
  if (chain === "solana") return `${SOLSCAN}/${txHash}`;
  return `https://etherscan.io/tx/${txHash}`;
}

export function formatSwapSuccess(
  fromAmount: string,
  fromToken: string,
  toToken: string,
  txHash: string
): string {
  const link = formatTxLink(txHash);
  return [
    `✅ *Swap executed\\!*`,
    ``,
    `🔄 ${escMd(fromAmount)} *${escMd(fromToken)}* → *${escMd(toToken)}*`,
    `⛓ Chain: Solana`,
    ``,
    `[View on Solscan](${link})`,
  ].join("\n");
}

// ─── DCA Formatting ───────────────────────────────────────────────────────────

export function formatDcaSummary(params: {
  tokenIn: string;
  tokenOut: string;
  amountUsd: number;
  cronExpr: string;
  spendLimitDaily: number;
}): string {
  return [
    `📋 *DCA Job Summary*`,
    ``,
    `🪙 Buy: *${escMd(params.tokenOut)}*`,
    `💵 Spend per run: *$${escMd(params.amountUsd.toString())}*`,
    `📅 Schedule: \`${params.cronExpr}\``,
    `🛡 Daily limit: *$${escMd(params.spendLimitDaily.toString())}*`,
    ``,
    `Tap ✅ to confirm or ❌ to cancel\\.`,
  ].join("\n");
}

export function formatDcaStatus(jobs: Array<{ id: string; token_in: string; token_out: string; amount_usd: number; cron_expr: string; spend_limit_daily: number }>): string {
  if (!jobs.length) return "No active DCA jobs. Use /dca to set one up.";
  const lines = jobs.map((j, i) =>
    `${i + 1}\\. *${escMd(j.token_in)} → ${escMd(j.token_out)}* — \\$${escMd(j.amount_usd.toString())}/run  \\[ID: \`${j.id.slice(0, 8)}\`\\]`
  );
  return [`*Active DCA Jobs:*`, ...lines].join("\n");
}

// ─── Watchdog Formatting ─────────────────────────────────────────────────────

export function formatAllocationDiff(
  current: Record<string, number>,
  target: Record<string, number>
): string {
  const tokens = [...new Set([...Object.keys(current), ...Object.keys(target)])];
  const rows = tokens.map((t) => {
    const cur = (current[t] ?? 0).toFixed(1);
    const tgt = (target[t] ?? 0).toFixed(1);
    const diff = ((current[t] ?? 0) - (target[t] ?? 0)).toFixed(1);
    const emoji = Math.abs(Number(diff)) < 1 ? "✅" : Number(diff) > 0 ? "📈" : "📉";
    return `  ${emoji} *${t}*: ${cur}% → target ${tgt}% \\(${diff > "0" ? "+" : ""}${diff}%\\)`;
  });
  return [`📊 *Allocation Drift*`, ...rows].join("\n");
}

// ─── Proposal Formatting ──────────────────────────────────────────────────────

export function formatProposal(p: {
  id: string;
  token_in: string;
  token_out: string;
  amount: string;
  votes_for: number[];
  votes_against: number[];
  required: number;
  expires_at: Date;
}): string {
  const votesFor = p.votes_for;
  const votesAgainst = p.votes_against;
  const expiresIn = Math.max(0, Math.floor(p.expires_at.getTime() / 1000) - Math.floor(Date.now() / 1000));
  const expiresHrs = Math.floor(expiresIn / 3600);
  const expiresMins = Math.floor((expiresIn % 3600) / 60);

  return [
    `🗳 *Trade Proposal*`,
    ``,
    `🔄 Swap *${escMd(p.amount)} ${escMd(p.token_in)}* → *${escMd(p.token_out)}*`,
    ``,
    `✅ Approvals: *${votesFor.length}/${p.required}*`,
    `❌ Rejections: ${votesAgainst.length}`,
    `⏰ Expires in: ${expiresHrs}h ${expiresMins}m`,
    ``,
    `ID: \`${p.id.slice(0, 8)}\``,
  ].join("\n");
}

// ─── Utils ────────────────────────────────────────────────────────────────────

/** Escape MarkdownV2 special characters */
export function escMd(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}
