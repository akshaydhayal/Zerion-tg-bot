import type { Conversation, ConversationFlavor } from "@grammyjs/conversations";
import type { Context, SessionFlavor } from "grammy";
import { InlineKeyboard } from "grammy";
import { DcaQueries } from "../../db/queries";
import { createDcaPolicy } from "../../policies/policyManager";
import { scheduleDcaJob, CRON_PRESETS } from "../../agents/dcaAgent";
import { formatDcaSummary, escMd } from "../../utils/format";

export type BaseContext = Context & SessionFlavor<any>;
export type BotContext = BaseContext & ConversationFlavor<BaseContext>;
export type BotConversation = Conversation<BotContext>;

const QUICK_TOKENS = ["SOL", "BONK", "JUP", "WIF", "USDC"];
const SPEND_TOKENS = ["USDC", "SOL"];

export async function dcaSetupConversation(conversation: BotConversation, ctx: BotContext): Promise<void> {
  const userId = ctx.from!.id;

  // ── Step 1: Token to buy ────────────────────────────────────────────────
  const buyKb = new InlineKeyboard();
  QUICK_TOKENS.forEach((t, i) => {
    buyKb.text(t, `pick_buy:${t}`);
    if ((i + 1) % 3 === 0) buyKb.row();
  });
  buyKb.row().text("✏️ Custom", "pick_buy:custom");

  await ctx.reply("🪙 *Step 1/5 — Token to buy:*\nWhich token do you want to DCA into?", {
    parse_mode: "MarkdownV2",
    reply_markup: buyKb,
  });

  let tokenOut: string;
  const buyCtx = await conversation.waitForCallbackQuery(/^pick_buy:/);
  await buyCtx.answerCallbackQuery();
  const buyVal = buyCtx.callbackQuery.data.split(":")[1];

  if (buyVal === "custom") {
    await ctx.reply("Enter the token symbol \\(e\\.g\\. PYTH\\):", { parse_mode: "MarkdownV2" });
    const customCtx = await conversation.waitFor("message:text");
    tokenOut = customCtx.message.text.trim().toUpperCase();
  } else {
    tokenOut = buyVal;
  }

  // ── Step 2: Token to spend ──────────────────────────────────────────────
  const spendKb = new InlineKeyboard();
  SPEND_TOKENS.forEach((t) => spendKb.text(t, `pick_spend:${t}`));

  await ctx.reply(`✅ Buying: *${escMd(tokenOut)}*\n\n💵 *Step 2/5 — Spend with:*`, {
    parse_mode: "MarkdownV2",
    reply_markup: spendKb,
  });

  const spendCtx = await conversation.waitForCallbackQuery(/^pick_spend:/);
  await spendCtx.answerCallbackQuery();
  const tokenIn = spendCtx.callbackQuery.data.split(":")[1];

  // ── Step 3: Amount per run ──────────────────────────────────────────────
  await ctx.reply(`💰 *Step 3/5 — Amount per run \\(USD\\):*\nHow much to spend each time\\? \\(e\\.g\\. 5\\)`, {
    parse_mode: "MarkdownV2",
  });

  let amountUsd = 0;
  while (amountUsd <= 0) {
    const amtCtx = await conversation.waitFor("message:text");
    amountUsd = parseFloat(amtCtx.message.text.trim());
    if (isNaN(amountUsd) || amountUsd <= 0) {
      await ctx.reply("⚠️ Please enter a positive number \\(e\\.g\\. 5\\)\\.", { parse_mode: "MarkdownV2" });
      amountUsd = 0;
    }
  }

  // ── Step 4: Schedule ────────────────────────────────────────────────────
  const schedKb = new InlineKeyboard()
    .text("⏰ Hourly", "sched:hourly")
    .text("📅 Daily 9am", "sched:daily")
    .row()
    .text("📆 Weekly Mon", "sched:weekly")
    .text("✏️ Custom cron", "sched:custom");

  await ctx.reply("📅 *Step 4/5 — Schedule:*", { parse_mode: "MarkdownV2", reply_markup: schedKb });

  const schedCtx = await conversation.waitForCallbackQuery(/^sched:/);
  await schedCtx.answerCallbackQuery();
  const schedVal = schedCtx.callbackQuery.data.split(":")[1];

  let cronExpr: string;
  if (schedVal === "custom") {
    await ctx.reply(
      "Enter a cron expression \\(e\\.g\\. `0 9 * * *` for daily 9am UTC\\):",
      { parse_mode: "MarkdownV2" }
    );
    const cronCtx = await conversation.waitFor("message:text");
    cronExpr = cronCtx.message.text.trim();
  } else {
    cronExpr = CRON_PRESETS[schedVal]?.expr ?? "0 9 * * *";
  }

  // ── Step 5: Daily spend limit ───────────────────────────────────────────
  await ctx.reply("🛡 *Step 5/5 — Daily spend limit \\(USD\\):*\nMax total spend per 24h \\(e\\.g\\. 25\\):", {
    parse_mode: "MarkdownV2",
  });

  let spendLimit = 0;
  while (spendLimit < amountUsd) {
    const limitCtx = await conversation.waitFor("message:text");
    spendLimit = parseFloat(limitCtx.message.text.trim());
    if (isNaN(spendLimit) || spendLimit < amountUsd) {
      await ctx.reply(`⚠️ Must be ≥ amount per run \\(\\$${escMd(amountUsd.toString())}\\)\\.`, { parse_mode: "MarkdownV2" });
      spendLimit = 0;
    }
  }

  // ── Confirm ─────────────────────────────────────────────────────────────
  const summary = formatDcaSummary({ tokenIn, tokenOut, amountUsd, cronExpr, spendLimitDaily: spendLimit });
  const confirmKb = new InlineKeyboard().text("✅ Start DCA", "confirm:yes").text("❌ Cancel", "confirm:no");

  await ctx.reply(summary, { parse_mode: "MarkdownV2", reply_markup: confirmKb });

  const confirmCtx = await conversation.waitForCallbackQuery(/^confirm:/);
  await confirmCtx.answerCallbackQuery();

  if (confirmCtx.callbackQuery.data === "confirm:no") {
    await ctx.reply("❌ DCA setup cancelled\\.", { parse_mode: "MarkdownV2" });
    return;
  }

  // ── Create policy + job ─────────────────────────────────────────────────
  await ctx.reply("⚙️ Creating Zerion policy and scheduling…", { parse_mode: "MarkdownV2" });

  try {
    const policyName = await createDcaPolicy(userId, tokenOut);
    const job = await DcaQueries.create({
      user_id: userId,
      token_in: tokenIn,
      token_out: tokenOut,
      amount_usd: amountUsd,
      cron_expr: cronExpr,
      spend_limit_daily: spendLimit,
      policy_name: policyName,
    });

    // We need the bot instance to schedule — it's attached to ctx
    const bot = (ctx as unknown as { bot: Parameters<typeof scheduleDcaJob>[0] }).bot;
    if (bot) scheduleDcaJob(bot, job.id, cronExpr);

    await ctx.reply(
      `✅ *DCA job started\\!*\n\nBuying *${escMd(tokenOut)}* every schedule\nID: \`${job.id.slice(0, 8)}\`\n\nUse /status to view all active jobs\\.`,
      { parse_mode: "MarkdownV2" }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await ctx.reply(`❌ Setup failed: ${escMd(msg.slice(0, 200))}`, { parse_mode: "MarkdownV2" });
  }
}
