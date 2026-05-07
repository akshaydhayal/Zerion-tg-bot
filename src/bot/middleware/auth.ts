import type { Context, NextFunction } from "grammy";
import { UserQueries } from "../../db/queries";

/**
 * Middleware: register user on first interaction and attach user record to ctx.
 */
export async function authMiddleware(ctx: Context, next: NextFunction): Promise<void> {
  if (ctx.from) {
    await UserQueries.upsert({
      telegram_id: ctx.from.id,
      username: ctx.from.username,
      first_name: ctx.from.first_name,
    });
  }
  await next();
}
