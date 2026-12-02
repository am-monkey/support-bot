import { config } from "../../../config";
import { startFailover } from "../../../infra/tspu";
import { logger } from "../../../logger";
import type { MyContext } from "../../../types";
import { escapeHtml, format, hlink } from "../../utils/html";
import { confirmKeyboard, failoverKeyboard } from "../../utils/tspuAlert";

/** Held from the tap until tspu-watch has had time to finish; blocks a second tap. */
const FAILOVER_LOCK = "tspu:failover";
const FAILOVER_LOCK_SECONDS = 30 * 60;

/**
 * The infra topic's failover button: ask → confirm (go) or cancel (no). On go
 * it starts failover.sh on the tspu-watch host; tspu-watch posts the result.
 */
export async function tspuCallbackHandler(ctx: MyContext): Promise<void> {
  const tspu = config.tspu;
  const match = ctx.match as RegExpMatchArray;
  const action = match[1];
  const ip = match[2];
  const text = ctx.manager.text;
  if (!tspu) {
    await ctx.answerCallbackQuery();
    return;
  }

  if (action === "ask" || action === "no") {
    await ctx.answerCallbackQuery();
    const keyboard = action === "ask" ? confirmKeyboard(text, ip) : failoverKeyboard(text, ip);
    await ctx.editMessageReplyMarkup({ reply_markup: keyboard });
    return;
  }

  if (!(await ctx.redis.tryLock(FAILOVER_LOCK, FAILOVER_LOCK_SECONDS))) {
    await ctx.answerCallbackQuery({
      text: text.get("tspu_failover_busy"),
      show_alert: true,
    });
    return;
  }
  await ctx.answerCallbackQuery({ text: text.get("tspu_failover_starting") });
  try {
    await ctx.editMessageReplyMarkup();
  } catch {
    /* ignore */
  }

  const who = ctx.from
    ? hlink(ctx.from.first_name, `tg://user?id=${ctx.from.id}`)
    : "?";
  const where = {
    ...(ctx.msg?.message_thread_id ? { message_thread_id: ctx.msg.message_thread_id } : {}),
    ...(ctx.msg ? { reply_parameters: { message_id: ctx.msg.message_id } } : {}),
  };
  try {
    await startFailover(tspu, ip);
    logger.warn({ ip, by: ctx.from?.id }, "TSPU failover started from the infra button");
    await ctx.api.sendMessage(
      tspu.INFRA_CHAT_ID,
      format(text.get("tspu_failover_started"), { ip, who }),
      where,
    );
  } catch (e) {
    logger.error({ err: e, ip }, "TSPU failover did not start");
    await ctx.redis.unlock(FAILOVER_LOCK);
    await ctx.api.sendMessage(
      tspu.INFRA_CHAT_ID,
      format(text.get("tspu_failover_failed"), {
        ip,
        error: escapeHtml(e instanceof Error ? e.message : String(e)),
      }),
      where,
    );
    try {
      await ctx.editMessageReplyMarkup({ reply_markup: failoverKeyboard(text, ip) });
    } catch {
      /* ignore */
    }
  }
}
