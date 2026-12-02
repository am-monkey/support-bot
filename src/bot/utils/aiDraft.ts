import { InlineKeyboard } from "grammy";

import { buildDraft } from "../../ai/draft";
import { config } from "../../config";
import { logger } from "../../logger";
import type { MyContext } from "../../types";
import { escapeHtml, format, hcode, hlink } from "./html";
import { sendHtmlSafe } from "./telegram";
import { checkTspuOnComplaint } from "./tspuAlert";
import type { UserData } from "./userData";

/**
 * Posts an "operator needed" notice into the user's topic, plus the AI's
 * suggested reply with a one-tap "send" button (when a suggestion exists). The
 * operator can approve the suggestion or just type their own reply, which the
 * existing operator relay forwards to the user.
 */
async function escalate(
  ctx: MyContext,
  userData: UserData,
  threadOpts: { message_thread_id?: number },
  reason: string,
  relevance: string,
  question: string,
  suggestion: string,
): Promise<void> {
  const notice = format(ctx.manager.text.get("ai_escalated"), {
    operator: hlink("оператор", `tg://user?id=${config.bot.DEV_ID}`),
    reason,
    relevance,
    question: escapeHtml(question),
  });
  await ctx.api.sendMessage(config.bot.GROUP_ID, notice, threadOpts);

  if (!suggestion.trim()) {
    return;
  }

  const keyboard = new InlineKeyboard().text(
    ctx.manager.text.get("ai_btn_send_suggested"),
    "ai:approve",
  );
  const msg = await ctx.api.sendMessage(
    config.bot.GROUP_ID,
    format(ctx.manager.text.get("ai_suggested_answer"), {
      answer: escapeHtml(suggestion),
    }),
    { ...threadOpts, reply_markup: keyboard },
  );
  await ctx.redis.saveSuggestion(msg.message_id, {
    user_id: userData.id,
    text: suggestion,
  });
}

/**
 * Whether the AI is paused for this user because an operator replied recently.
 * The developer (BOT_DEV_ID) is never paused, so the AI can be tested from that
 * account while also acting as an operator. Silent mode still applies.
 */
export async function isAiPaused(ctx: MyContext, userId: number): Promise<boolean> {
  if (userId === config.bot.DEV_ID) {
    return false;
  }
  return ctx.redis.isOperatorActive(userId);
}

/** Whether an operator replied recently or silenced the user's topic. */
async function operatorTookOver(ctx: MyContext, userId: number): Promise<boolean> {
  const [paused, fresh] = await Promise.all([
    isAiPaused(ctx, userId),
    ctx.redis.getUser(userId),
  ]);
  return paused || Boolean(fresh?.message_silent_mode);
}

/**
 * Auto-answers the user directly and notifies operators in the user's topic.
 * Escalates to an operator (no auto-answer, but with a suggested reply) when the
 * user asks for one, the AI can't answer, or KB relevance or the model's
 * confidence is below its threshold.
 *
 * VPN key requests are served by fetching the key STRICTLY by userData.id (the
 * topic owner) — never from message text — so a user only ever gets their own
 * key. Best-effort: failures are logged and swallowed so operators still see
 * the forwarded message and can reply manually.
 */
export async function handleAiReply(
  ctx: MyContext,
  userData: UserData,
  question: string,
): Promise<void> {
  const outcome = await buildDraft(ctx.supabase, question);
  if (!outcome) {
    return;
  }

  // A connection complaint may mean TSPU cut the RU entry: check it in the
  // background (takes minutes) and alert infra. The user's reply doesn't wait.
  if (outcome.internetIssue) {
    void checkTspuOnComplaint(ctx, userData, question).catch((e) =>
      logger.error({ err: e }, "TSPU complaint check failed"),
    );
  }

  // The pipeline can take a while (embedding backoff + model call): re-check
  // that an operator hasn't replied or turned on silent mode in the meantime.
  if (await operatorTookOver(ctx, userData.id)) {
    return;
  }

  const threadOpts =
    userData.message_thread_id !== null
      ? { message_thread_id: userData.message_thread_id }
      : {};
  const relevance = `${Math.round(outcome.topSimilarity * 100)}%`;
  const confidence = `${Math.round(outcome.confidence * 100)}%`;

  try {
    // VPN key request → send the user their own key directly.
    if (outcome.wantsOwnKey) {
      const key = await ctx.supabase.getVpnKey(userData.id);
      if (key) {
        await sendHtmlSafe(
          ctx.api,
          userData.id,
          format(ctx.manager.text.get("vpn_key_message"), { key: hcode(key) }),
        );
        await ctx.api.sendMessage(
          config.bot.GROUP_ID,
          ctx.manager.text.get("ai_key_sent_note"),
          threadOpts,
        );
        return;
      }
      await escalate(
        ctx,
        userData,
        threadOpts,
        ctx.manager.text.get("vpn_key_not_found"),
        relevance,
        question,
        "",
      );
      return;
    }

    // Decide whether to escalate or auto-answer.
    const reasonKey = outcome.wantsOperator
      ? "ai_escalation_reason_operator"
      : outcome.needsHuman
        ? "ai_escalation_reason_no_answer"
        : outcome.topSimilarity < config.ai.ESCALATE_SIMILARITY
          ? "ai_escalation_reason_low_relevance"
          : outcome.confidence < config.ai.CONFIDENCE_THRESHOLD
            ? "ai_escalation_reason_low_confidence"
            : null;

    if (reasonKey) {
      await escalate(
        ctx,
        userData,
        threadOpts,
        ctx.manager.text.get(reasonKey),
        relevance,
        question,
        outcome.answer,
      );
      return;
    }

    // Auto-answer the user and notify operators with what was sent.
    await sendHtmlSafe(ctx.api, userData.id, outcome.answer);
    await ctx.api.sendMessage(
      config.bot.GROUP_ID,
      format(ctx.manager.text.get("ai_auto_reply_note"), {
        relevance,
        confidence,
        answer: escapeHtml(outcome.answer),
      }),
      threadOpts,
    );
  } catch (e) {
    logger.error({ err: e }, "handleAiReply failed");
  }
}
