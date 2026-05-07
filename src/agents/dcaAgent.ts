import cron from "node-cron";
import type { Bot, Context } from "grammy";
import { DcaQueries } from "../db/queries";
import { canSpend, recordSpend } from "../policies/spendTracker";
import * as zerionCli from "./zerionCli";
import { sendMessage } from "../utils/notify";
import { formatSwapSuccess, escMd } from "../utils/format";

const WALLET = process.env.ZERION_WALLET_NAME ?? "zerion-bot";

// Map of jobId → cron task (so we can cancel)
const activeTasks = new Map<string, cron.ScheduledTask>();

// ─── Execute one DCA run ──────────────────────────────────────────────────────

async function executeDcaRun(bot: Bot<any>, jobId: string): Promise<void> {
  const job = await DcaQueries.findById(jobId);
  if (!job || !job.active) return;

  try {
    // 1. Check spend limit (bot-layer policy enforcement)
    if (!(await canSpend(job.id, job.amount_usd, job.spend_limit_daily))) {
      const status =
        `⚠️ *DCA skipped* \\(daily limit reached\\)\n\n` +
        `Job: ${escMd(job.token_in)} → ${escMd(job.token_out)}\n` +
        `Limit: \\$${escMd(job.spend_limit_daily.toString())}/day`;
      await sendMessage(bot, job.user_id, status);
      return;
    }

    // 2. Execute swap via Zerion CLI
    //    Correct syntax: zerion swap <from> <to> <amount> --chain solana --wallet <name>
    const result = await zerionCli.swap(
      job.amount_usd.toString(),
      job.token_in,
      job.token_out,
      WALLET
    );

    // 3. Record spend
    await recordSpend(job.user_id, job.id, job.amount_usd, result.txHash);

    // 4. Notify user
    const msg = formatSwapSuccess(
      job.amount_usd.toString(),
      job.token_in,
      job.token_out,
      result.txHash
    );
    await sendMessage(bot, job.user_id, msg);

    // 5. Update next_run timestamp
    await DcaQueries.updateNextRun(
      job.id,
      Math.floor(Date.now() / 1000) + 86400
    );
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const time = new Date().toLocaleString();
    console.error(`[DCA] Job ${jobId} failed:`, errMsg);

    // Send a clean, readable error to Telegram
    const shortErr = escMd(errMsg.slice(0, 300));
    await sendMessage(
      bot,
      job.user_id,
      `❌ *DCA error* \\(${escMd(job.token_out)}\\)\n` +
      `⏰ \`${escMd(time)}\`\n\n` +
      `\`${shortErr}\``
    );
  }
}

// ─── Schedule a DCA job ───────────────────────────────────────────────────────

export function scheduleDcaJob(
  bot: Bot<any>,
  jobId: string,
  cronExpr: string
): void {
  // Cancel existing task for this job if any
  cancelDcaJob(jobId);

  const task = cron.schedule(cronExpr, () => {
    void executeDcaRun(bot, jobId);
  });

  activeTasks.set(jobId, task);
  console.log(`⏰ DCA job ${jobId} scheduled: ${cronExpr}`);
}

export function cancelDcaJob(jobId: string): void {
  const task = activeTasks.get(jobId);
  if (task) {
    task.stop();
    activeTasks.delete(jobId);
    console.log(`🛑 DCA job ${jobId} cancelled`);
  }
}

// ─── Restore all active DCA jobs on startup ───────────────────────────────────

export async function restoreDcaJobs(bot: Bot<any>): Promise<void> {
  const jobs = await DcaQueries.findAllActive();
  for (const job of jobs) {
    scheduleDcaJob(bot, job.id, job.cron_expr);
  }
  console.log(`♻️  Restored ${jobs.length} DCA job(s)`);
}

// ─── Cron helpers ─────────────────────────────────────────────────────────────

export const CRON_PRESETS: Record<string, { label: string; expr: string }> = {
  hourly: { label: "Every hour",       expr: "0 * * * *" },
  daily:  { label: "Daily at 9am UTC", expr: "0 9 * * *" },
  weekly: { label: "Mon 9am UTC",      expr: "0 9 * * 1" },
};
