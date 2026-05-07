import type { Conversation, ConversationFlavor } from "@grammyjs/conversations";
import type { Context, SessionFlavor } from "grammy";
import { InlineKeyboard } from "grammy";
import { GroupQueries } from "../../db/queries";
import { createConsensusPolicy } from "../../policies/policyManager";
import { createProposal } from "../../agents/consensusAgent";
import { escMd } from "../../utils/format";
import * as zerionCli from "../../agents/zerionCli";

export type BaseContext = Context & SessionFlavor<any>;
export type BotContext = BaseContext & ConversationFlavor<BaseContext>;
export type BotConversation = Conversation<BotContext>;

const WALLET = process.env.ZERION_WALLET_NAME ?? "zerion-bot";

// ─── /setup_group conversation ────────────────────────────────────────────────

export async function groupSetupConversation(
  conversation: BotConversation,
  ctx: BotContext
): Promise<void> {
  const groupId = ctx.chat!.id;

  if (ctx.chat?.type === "private") {
    await ctx.reply("⚠️ Run this command in a group chat\\.", { parse_mode: "MarkdownV2" });
    return;
  }

  await ctx.reply(
    "👥 *Group Consensus Setup*\n\n" +
    "This will link a shared Solana wallet to this group\\.\n" +
    "How many approvals are needed to execute a trade?",
    { parse_mode: "MarkdownV2",
      reply_markup: new InlineKeyboard()
        .text("1 of N", "req:1")
        .text("2 of N", "req:2")
        .text("3 of N", "req:3")
    }
  );

  const reqCtx = await conversation.waitForCallbackQuery(/^req:/);
  await reqCtx.answerCallbackQuery();
  const requiredApprovals = parseInt(reqCtx.callbackQuery.data.split(":")[1]);

  await ctx.reply("⚙️ Creating group wallet and policy…", { parse_mode: "MarkdownV2" });

  try {
    const walletName = `group-${Math.abs(groupId)}`;
    const policyName = await createConsensusPolicy(groupId);

    // Get the Solana address of the bot wallet for now
    // (in production, create a dedicated group wallet)
    let solanaAddress: string;
    try {
      solanaAddress = await zerionCli.getSolanaAddress(WALLET);
    } catch {
      solanaAddress = "";
    }

    await GroupQueries.create({
      group_chat_id: groupId,
      group_title: ctx.chat?.title ?? null,
      wallet_name: walletName,
      solana_address: solanaAddress,
      policy_name: policyName,
      required_approvals: requiredApprovals,
      member_ids: [ctx.from!.id],
    });

    await ctx.reply(
      `✅ *Group trading set up\\!*\n\n` +
      `👥 Required approvals: *${requiredApprovals}*\n` +
      `⛓ Chain: Solana\n\n` +
      `Use /propose to submit a trade\\.\n` +
      `Members can vote with ✅/❌ buttons\\.`,
      { parse_mode: "MarkdownV2" }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await ctx.reply(`❌ Setup failed: ${escMd(msg.slice(0, 200))}`, { parse_mode: "MarkdownV2" });
  }
}

// ─── /propose conversation (inline, not a wizard) ────────────────────────────

/**
 * Parse `/propose swap 5 USDC SOL` from a message.
 */
export function parseProposal(text: string): { tokenIn: string; tokenOut: string; amount: string } | null {
  // Expected: /propose swap <amount> <tokenIn> <tokenOut>
  const match = text.match(/\/propose\s+swap\s+([\d.]+)\s+(\w+)\s+(\w+)/i);
  if (!match) return null;
  return { amount: match[1], tokenIn: match[2].toUpperCase(), tokenOut: match[3].toUpperCase() };
}
