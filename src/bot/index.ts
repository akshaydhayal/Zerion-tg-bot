import "dotenv/config";
import { Bot, session, InlineKeyboard } from "grammy";
import { conversations, createConversation } from "@grammyjs/conversations";

import { initDb } from "../db/schema";
import { UserQueries, DcaQueries, WatchdogQueries, GroupQueries } from "../db/queries";
import { authMiddleware } from "./middleware/auth";
import { dcaSetupConversation, type BotContext } from "./scenes/dca";
import { rebalanceSetupConversation } from "./scenes/rebalance";
import { groupSetupConversation, parseProposal } from "./scenes/consensus";
import { restoreDcaJobs, cancelDcaJob, CRON_PRESETS } from "../agents/dcaAgent";
import { startWatchdogPoller } from "../agents/watchdogAgent";
import { castVote, createProposal, startExpiryChecker } from "../agents/consensusAgent";
import { formatPortfolio, formatDcaStatus, escMd } from "../utils/format";
import * as zerionCli from "../agents/zerionCli";

// ─── Validate required env vars ───────────────────────────────────────────────
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!TOKEN) throw new Error("TELEGRAM_BOT_TOKEN is not set in .env");
if (!process.env.ZERION_API_KEY) console.warn("⚠️  ZERION_API_KEY is not set — trading commands will fail");

// ─── Bot setup ────────────────────────────────────────────────────────────────
const bot = new Bot<BotContext>(TOKEN);

// Session (in-memory; only used by conversations wizard)
bot.use(session({ initial: () => ({}) }));

// Conversations plugin
bot.use(conversations());

// Auth middleware — auto-register users
bot.use(authMiddleware);

// Register conversation wizards
// @ts-ignore
bot.use(createConversation(dcaSetupConversation, "dcaSetup"));
// @ts-ignore
bot.use(createConversation(rebalanceSetupConversation, "rebalanceSetup"));
// @ts-ignore
bot.use(createConversation(groupSetupConversation, "groupSetup"));

// ─── Commands ─────────────────────────────────────────────────────────────────

bot.command("start", async (ctx) => {
  const name = ctx.from?.first_name ?? "there";
  await ctx.reply(
    `👋 *Hey ${escMd(name)}\\! Welcome to ZerionBot*\n\n` +
    `🤖 Autonomous onchain trading on Solana, powered by Zerion CLI\\.\n\n` +
    `*What I can do:*\n` +
    `💰 /dca — Schedule recurring buys \\(DCA\\)\n` +
    `👁 /watchdog — Auto\\-rebalance your portfolio\n` +
    `💼 /portfolio — View current portfolio\n` +
    `📊 /status — View your active jobs\n` +
    `👥 /setup\\_group — \\(in a group\\) Set up consensus trading\n` +
    `❓ /help — Full command reference\n\n` +
    `_All swaps are executed onchain via Zerion API\\._`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.command("help", async (ctx) => {
  await ctx.reply(
    `*ZerionBot Commands*\n\n` +
    `/dca — Set up a DCA strategy with spend\\-limit policy\n` +
    `/stopdca \\<id\\> — Pause a DCA job\n` +
    `/watchdog — Monitor portfolio \\& auto\\-rebalance\n` +
    `/stopwatchdog \\<id\\> — Stop a watchdog job\n` +
    `/portfolio \\[address\\] — View Solana portfolio\n` +
    `/status — List all active jobs\n` +
    `/setup\\_group — Link this group to a shared wallet\n` +
    `\\/propose swap \\<amt\\> \\<from\\> \\<to\\> — Propose a group trade\n\n` +
    `*Policies enforced per feature:*\n` +
    `• DCA: chain\\=solana, 30d expiry, no transfers, daily spend cap\n` +
    `• Watchdog: chain\\=solana, 7d expiry, no transfers, no approvals\n` +
    `• Consensus: chain\\=solana, 90d expiry, no transfers\n`,
    { parse_mode: "MarkdownV2" }
  );
});

// ─── DCA Commands ─────────────────────────────────────────────────────────────

bot.command("dca", async (ctx) => {
  await ctx.conversation.enter("dcaSetup");
});

bot.command("stopdca", async (ctx) => {
  const jobId = ctx.match?.trim();
  if (!jobId) {
    await ctx.reply("Usage: /stopdca \\<job\\-id\\>", { parse_mode: "MarkdownV2" });
    return;
  }

  // Support short IDs (first 8 chars)
  const jobs = await DcaQueries.findActiveByUser(ctx.from!.id);
  const job = jobs.find((j) => j.id.startsWith(jobId));

  if (!job) {
    await ctx.reply("⚠️ Job not found\\. Use /status to see your active jobs\\.", { parse_mode: "MarkdownV2" });
    return;
  }

  await DcaQueries.setActive(job.id, false);
  cancelDcaJob(job.id);
  await ctx.reply(`✅ DCA job \`${job.id.slice(0, 8)}\` stopped\\.`, { parse_mode: "MarkdownV2" });
});

// ─── Watchdog Commands ────────────────────────────────────────────────────────

bot.command("watchdog", async (ctx) => {
  await ctx.conversation.enter("rebalanceSetup");
});

bot.command("stopwatchdog", async (ctx) => {
  const jobId = ctx.match?.trim();
  const jobs = await WatchdogQueries.findActiveByUser(ctx.from!.id);
  const job = jobId
    ? jobs.find((j) => j.id.startsWith(jobId))
    : jobs[0];

  if (!job) {
    await ctx.reply("⚠️ No active watchdog found\\.", { parse_mode: "MarkdownV2" });
    return;
  }

  await WatchdogQueries.setActive(job.id, false);
  await ctx.reply(`✅ Watchdog \`${job.id.slice(0, 8)}\` stopped\\.`, { parse_mode: "MarkdownV2" });
});

// ─── Portfolio Command ────────────────────────────────────────────────────────

bot.command("portfolio", async (ctx) => {
  const addressArg = ctx.match?.trim();
  const user = await UserQueries.findById(ctx.from!.id);
  const address = addressArg || user?.solana_address;

  if (!address) {
    await ctx.reply(
      "⚠️ No Solana address on record\\.\nUsage: /portfolio \\<solana\\-address\\>",
      { parse_mode: "MarkdownV2" }
    );
    return;
  }

  const loadingMsg = await ctx.reply("⏳ Fetching portfolio…");

  try {
    const portfolio = await zerionCli.getPortfolio(address);
    const formatted = formatPortfolio(portfolio);
    await ctx.api.editMessageText(ctx.chat!.id, loadingMsg.message_id, formatted, {
      parse_mode: "MarkdownV2",
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await ctx.api.editMessageText(
      ctx.chat!.id,
      loadingMsg.message_id,
      `❌ Failed to fetch portfolio: ${escMd(msg.slice(0, 200))}`,
      { parse_mode: "MarkdownV2" }
    );
  }
});

// ─── Status Command ───────────────────────────────────────────────────────────

bot.command("status", async (ctx) => {
  const userId = ctx.from!.id;
  const dcaJobs = await DcaQueries.findActiveByUser(userId);
  const watchdogJobs = await WatchdogQueries.findActiveByUser(userId);

  let msg = `📊 *Your Active Jobs*\n\n`;

  msg += `*DCA Jobs \\(${dcaJobs.length}\\):*\n`;
  msg += dcaJobs.length
    ? dcaJobs.map((j) =>
        `  • ${escMd(j.token_in)} → ${escMd(j.token_out)} \\| \\$${escMd(j.amount_usd.toString())}/run \\| ID: \`${j.id.slice(0, 8)}\``
      ).join("\n")
    : "  _None_";

  msg += `\n\n*Watchdog Jobs \\(${watchdogJobs.length}\\):*\n`;
  msg += watchdogJobs.length
    ? watchdogJobs.map((j) =>
        `  • \`${escMd(j.solana_address.slice(0, 8))}…\` \\| drift≥${escMd(j.drift_threshold_pct.toString())}% \\| ID: \`${j.id.slice(0, 8)}\``
      ).join("\n")
    : "  _None_";

  await ctx.reply(msg, { parse_mode: "MarkdownV2" });
});

// ─── Group Commands ───────────────────────────────────────────────────────────

bot.command("setup_group", async (ctx) => {
  await ctx.conversation.enter("groupSetup");
});

bot.command("propose", async (ctx) => {
  if (!ctx.message?.text) return;
  const parsed = parseProposal(ctx.message.text);

  if (!parsed) {
    await ctx.reply(
      "Usage: `/propose swap <amount> <tokenIn> <tokenOut>`\nExample: `/propose swap 5 USDC SOL`",
      { parse_mode: "MarkdownV2" }
    );
    return;
  }

  const groupId = ctx.chat!.id;
  const group = await GroupQueries.findById(groupId);

  if (!group) {
    await ctx.reply("⚠️ This group isn't set up yet\\. Run /setup\\_group first\\.", {
      parse_mode: "MarkdownV2",
    });
    return;
  }

  try {
    // Add proposer to members if not already
    await GroupQueries.addMember(groupId, ctx.from!.id);

    await createProposal(bot, groupId, ctx.from!.id, parsed.tokenIn, parsed.tokenOut, parsed.amount);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await ctx.reply(`❌ ${escMd(msg.slice(0, 200))}`, { parse_mode: "MarkdownV2" });
  }
});

// ─── Voting Callback Queries ──────────────────────────────────────────────────

bot.callbackQuery(/^vote:(yes|no):(.+)$/, async (ctx) => {
  const vote = ctx.match[1] === "yes" ? "for" : "against";
  const proposalId = ctx.match[2];
  const userId = ctx.from.id;

  // Register voter as group member
  const groupId = ctx.chat?.id;
  if (groupId) await GroupQueries.addMember(groupId, userId);

  await castVote(bot, proposalId, userId, vote);
  await ctx.answerCallbackQuery(`${vote === "for" ? "✅" : "❌"} Vote recorded!`);
});

// ─── Error Handler ────────────────────────────────────────────────────────────

bot.catch((err) => {
  console.error("Bot error:", err.message);
});

// ─── Start ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log("🚀 ZerionBot starting…");

  // Init DB
  await initDb();

  // Restore DCA cron jobs from DB
  await restoreDcaJobs(bot);

  // Start portfolio watchdog poller
  startWatchdogPoller(bot);

  // Start proposal expiry checker
  startExpiryChecker(bot);

  // Set bot commands list
  await bot.api.setMyCommands([
    { command: "start",         description: "Start / welcome message" },
    { command: "dca",           description: "Set up a DCA strategy" },
    { command: "stopdca",       description: "Stop a DCA job (provide ID)" },
    { command: "watchdog",      description: "Set up portfolio rebalancing" },
    { command: "stopwatchdog",  description: "Stop watchdog monitoring" },
    { command: "portfolio",     description: "View Solana portfolio" },
    { command: "status",        description: "View all active jobs" },
    { command: "setup_group",   description: "Set up consensus trading in a group" },
    { command: "propose",       description: "Propose a trade (in groups)" },
    { command: "help",          description: "Command reference" },
  ]);

  await bot.start({ onStart: () => console.log("✅ ZerionBot is running!") });
}

main().catch(console.error);
