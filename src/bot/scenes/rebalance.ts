import type { Conversation, ConversationFlavor } from "@grammyjs/conversations";
import type { Context, SessionFlavor } from "grammy";
import { InlineKeyboard } from "grammy";
import { WatchdogQueries } from "../../db/queries";
import { createRebalancePolicy } from "../../policies/policyManager";
import { escMd } from "../../utils/format";

export type BaseContext = Context & SessionFlavor<any>;
export type BotContext = BaseContext & ConversationFlavor<BaseContext>;
export type BotConversation = Conversation<BotContext>;

const POPULAR_TOKENS = ["SOL", "USDC", "BONK", "JUP", "WIF", "USDT"];

export async function rebalanceSetupConversation(
  conversation: BotConversation,
  ctx: BotContext
): Promise<void> {
  const userId = ctx.from!.id;

  // ── Step 1: Solana address ──────────────────────────────────────────────
  await ctx.reply(
    "👁 *Watchdog Setup — Step 1/3*\n\nEnter the Solana wallet address to monitor:",
    { parse_mode: "MarkdownV2" }
  );

  let solanaAddress = "";
  while (!solanaAddress) {
    const addrCtx = await conversation.waitFor("message:text");
    const addr = addrCtx.message.text.trim();
    if (addr.length >= 32 && addr.length <= 44) {
      solanaAddress = addr;
    } else {
      await ctx.reply("⚠️ That doesn't look like a valid Solana address\\. Please try again\\.", {
        parse_mode: "MarkdownV2",
      });
    }
  }

  // ── Step 2: Target allocations ──────────────────────────────────────────
  await ctx.reply(
    `✅ Address: \`${escMd(solanaAddress)}\`\n\n📊 *Step 2/3 — Target Allocations*\n\nEnter your target allocations as a comma\\-separated list\\.\nExample: \`SOL:50,USDC:30,BONK:20\`\n\n_Values must add up to 100\\._`,
    { parse_mode: "MarkdownV2" }
  );

  let targetAllocations: Record<string, number> = {};
  let allocationValid = false;

  while (!allocationValid) {
    const allocCtx = await conversation.waitFor("message:text");
    const raw = allocCtx.message.text.trim();

    try {
      const parsed: Record<string, number> = {};
      for (const part of raw.split(",")) {
        const [symbol, pct] = part.trim().split(":");
        if (!symbol || !pct) throw new Error("Bad format");
        parsed[symbol.toUpperCase()] = parseFloat(pct);
      }
      const total = Object.values(parsed).reduce((s, v) => s + v, 0);
      if (Math.abs(total - 100) > 0.5) {
        await ctx.reply(`⚠️ Percentages must sum to 100 \\(got ${total}\\)\\.`, { parse_mode: "MarkdownV2" });
      } else {
        targetAllocations = parsed;
        allocationValid = true;
      }
    } catch {
      await ctx.reply("⚠️ Invalid format\\. Use `SOL:50,USDC:30,BONK:20`", { parse_mode: "MarkdownV2" });
    }
  }

  // ── Step 3: Drift threshold ─────────────────────────────────────────────
  const driftKb = new InlineKeyboard()
    .text("3%", "drift:3")
    .text("5%", "drift:5")
    .text("10%", "drift:10")
    .text("✏️ Custom", "drift:custom");

  await ctx.reply("🎯 *Step 3/3 — Rebalance Threshold*\n\nTrigger rebalance when any asset drifts by:", {
    parse_mode: "MarkdownV2",
    reply_markup: driftKb,
  });

  const driftCtx = await conversation.waitForCallbackQuery(/^drift:/);
  await driftCtx.answerCallbackQuery();
  const driftVal = driftCtx.callbackQuery.data.split(":")[1];

  let driftThreshold: number;
  if (driftVal === "custom") {
    await ctx.reply("Enter threshold % \\(e\\.g\\. 7\\):", { parse_mode: "MarkdownV2" });
    const driftNumCtx = await conversation.waitFor("message:text");
    driftThreshold = parseFloat(driftNumCtx.message.text.trim()) || 5;
  } else {
    driftThreshold = parseFloat(driftVal);
  }

  // ── Summary + Confirm ───────────────────────────────────────────────────
  const allocStr = Object.entries(targetAllocations)
    .map(([t, p]) => `${t}: ${p}%`)
    .join(", ");

  const confirmKb = new InlineKeyboard()
    .text("✅ Activate Watchdog", "watchdog:yes")
    .text("❌ Cancel", "watchdog:no");

  await ctx.reply(
    `📋 *Watchdog Summary*\n\n` +
    `🔗 Address: \`${escMd(solanaAddress)}\`\n` +
    `🎯 Targets: ${escMd(allocStr)}\n` +
    `⚠️ Drift trigger: ${driftThreshold}%\n`,
    { parse_mode: "MarkdownV2", reply_markup: confirmKb }
  );

  const confirmCtx = await conversation.waitForCallbackQuery(/^watchdog:/);
  await confirmCtx.answerCallbackQuery();

  if (confirmCtx.callbackQuery.data === "watchdog:no") {
    await ctx.reply("❌ Watchdog setup cancelled\\.", { parse_mode: "MarkdownV2" });
    return;
  }

  // ── Create policy + job ─────────────────────────────────────────────────
  await ctx.reply("⚙️ Creating Zerion policy…", { parse_mode: "MarkdownV2" });

  try {
    const policyName = await createRebalancePolicy(userId);
    await WatchdogQueries.create({
      user_id: userId,
      solana_address: solanaAddress,
      target_allocations: JSON.stringify(targetAllocations),
      drift_threshold_pct: driftThreshold,
      policy_name: policyName,
    });

    await ctx.reply(
      `✅ *Watchdog activated\\!*\n\nMonitoring your portfolio\\.\nNext check in 15 minutes\\.\n\nUse /status to view active monitors\\.`,
      { parse_mode: "MarkdownV2" }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await ctx.reply(`❌ Setup failed: ${escMd(msg.slice(0, 200))}`, { parse_mode: "MarkdownV2" });
  }
}
