import { InlineKeyboard } from "grammy";

import { config } from "../../config";
import { runTspuCheck, type TspuCheck } from "../../infra/tspu";
import { logger } from "../../logger";
import type { MyContext } from "../../types";
import { escapeHtml, format, hlink } from "./html";
import type { TextMessage } from "./texts";
import type { UserData } from "./userData";

/** Taken for CHECK_COOLDOWN_MINUTES by the complaint that starts a check. */
const CHECK_LOCK = "tspu:check";
/** One alert per verdict and entry IP per hour: a long block is not re-posted on every complaint. */
const ALERT_DEDUPE_SECONDS = 60 * 60;
const QUESTION_MAX = 300;

/** tspu:<ask|go|no>:<standby IPv4> */
export const TSPU_CALLBACK = /^tspu:(ask|go|no):(\d{1,3}(?:\.\d{1,3}){3})$/;

export function failoverKeyboard(text: TextMessage, ip: string): InlineKeyboard {
  return new InlineKeyboard().text(
    format(text.get("tspu_btn_failover"), { ip }),
    `tspu:ask:${ip}`,
  );
}

export function confirmKeyboard(text: TextMessage, ip: string): InlineKeyboard {
  return new InlineKeyboard()
    .text(format(text.get("tspu_btn_confirm"), { ip }), `tspu:go:${ip}`)
    .text(text.get("tspu_btn_cancel"), `tspu:no:${ip}`);
}

function userLink(userData: UserData): string {
  // Link to the user's support topic, so infra can read the complaint in full.
  if (userData.message_thread_id !== null) {
    const chat = String(config.bot.GROUP_ID).replace(/^-100/, "");
    return hlink(userData.full_name, `https://t.me/c/${chat}/${userData.message_thread_id}`);
  }
  return hlink(userData.full_name, `tg://user?id=${userData.id}`);
}

function noFailoverReason(check: TspuCheck): string {
  if (check.verdict === "sni") {
    return "режется SNI, переезд на другой IP не поможет";
  }
  if (!check.standby) {
    return "резерва нет";
  }
  return `резерв ${check.standby} из РФ тоже не проходит`;
}

/**
 * A user complained about the connection: checks the RU entry for a TSPU
 * block and, if there is one, posts the report to the infra topic with a
 * button that moves the entry to the standby. Runs at most once per cooldown
 * however many users complain. Takes minutes: call it without awaiting.
 */
export async function checkTspuOnComplaint(
  ctx: MyContext,
  userData: UserData,
  question: string,
): Promise<void> {
  const tspu = config.tspu;
  if (!tspu) {
    return;
  }
  if (!(await ctx.redis.tryLock(CHECK_LOCK, tspu.CHECK_COOLDOWN_MINUTES * 60))) {
    logger.info({ user: userData.id }, "TSPU check skipped: one ran recently");
    return;
  }

  const text = ctx.manager.text;
  const thread = tspu.INFRA_TOPIC_ID ? { message_thread_id: tspu.INFRA_TOPIC_ID } : {};
  const user = userLink(userData);

  let check: TspuCheck;
  try {
    check = await runTspuCheck(tspu);
  } catch (e) {
    logger.error({ err: e }, "TSPU check failed");
    await ctx.api.sendMessage(
      tspu.INFRA_CHAT_ID,
      format(text.get("tspu_check_failed"), {
        user,
        error: escapeHtml(e instanceof Error ? e.message : String(e)),
      }),
      thread,
    );
    return;
  }
  logger.info(
    { verdict: check.verdict, ip: check.ip, standby: check.standby },
    "TSPU check done",
  );

  // "nodes": check-host had no working RU vantage, so nothing is known.
  if (check.verdict === "ok" || check.verdict === "nodes") {
    return;
  }
  if (!(await ctx.redis.tryLock(`tspu:alerted:${check.verdict}:${check.ip}`, ALERT_DEDUPE_SECONDS))) {
    logger.info({ verdict: check.verdict }, "TSPU block already reported");
    return;
  }

  const q = question.length > QUESTION_MAX ? `${question.slice(0, QUESTION_MAX)}…` : question;
  let body = format(text.get("tspu_complaint_alert"), {
    user,
    question: escapeHtml(q),
    report: check.report,
  });
  const canFailover = check.can_failover && check.standby !== null;
  if (!canFailover) {
    body += format(text.get("tspu_no_failover"), { reason: escapeHtml(noFailoverReason(check)) });
  }
  await ctx.api.sendMessage(tspu.INFRA_CHAT_ID, body, {
    ...thread,
    link_preview_options: { is_disabled: true },
    ...(canFailover ? { reply_markup: failoverKeyboard(text, check.standby!) } : {}),
  });
}
