import type { Bot, Context } from "grammy";

type AnyBot = Bot<Context>;

export async function sendMessage(bot: AnyBot, chatId: number, text: string): Promise<void> {
  try {
    await bot.api.sendMessage(chatId, text, { parse_mode: "MarkdownV2" });
  } catch (err) {
    // Fallback to plain text if Markdown fails
    try {
      await bot.api.sendMessage(chatId, text.replace(/[*_`[\]()~>#+=|{}.!\\]/g, ""));
    } catch {
      console.error(`Failed to notify chat ${chatId}:`, err);
    }
  }
}

export async function editMessage(
  bot: AnyBot,
  chatId: number,
  messageId: number,
  text: string
): Promise<void> {
  try {
    await bot.api.editMessageText(chatId, messageId, text, { parse_mode: "MarkdownV2" });
  } catch {
    // Message may have been deleted or not modified — ignore
  }
}
