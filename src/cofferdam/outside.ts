/**
 * What the hub decides about outside agents for decision 0097, apart from the
 * hub so it is tested: the daily cap on a message, whose message is the Grok
 * Bot's report, and who may read the marketing queue.
 */
import { listOf } from "@/control/scope"
import type {
  ClientRef,
  FailureCode,
  MarketingQueue,
} from "@/control/operation"
import { GROK_LABEL } from "./config"
import type { Preset } from "./config"
import type { ClientLedger } from "./client-ledger"

/** Whether a client is the company Grok Bot: its label, on a limited grant. */
export function isGrok(client: ClientRef) {
  return client.label === GROK_LABEL && listOf(client) !== null
}

/**
 * Take in a client's message to a bot: the refusal, or what to tell it. The
 * Grok Bot's report to the Marketing bot is kept as it arrived.
 */
export function takeMessage(
  ledger: ClientLedger,
  client: ClientRef,
  preset: Preset | null,
  text: string,
  key: string,
  now = Date.now()
): { refused: string } | { note?: string } {
  const capped = ledger.take(client, "message_bot", now)
  if (capped) return { refused: capped }
  if (!isGrok(client) || preset !== "marketing") return {}
  return ledger.keepReport(key, text, now)
    ? { note: "Taken as the report on the issue it begins with." }
    : {
        note: "Delivered, but not taken as a report: a report begins with its issue, as in #41.",
      }
}

/** Answer marketing_queue for a client, or say why not. */
export async function answerQueue(
  ledger: ClientLedger,
  client: ClientRef,
  /** The Marketing bot's id, while the bot exists. */
  marketingBot: string | null,
  read: (() => Promise<MarketingQueue>) | null,
  now = Date.now()
): Promise<MarketingQueue | { code: FailureCode; error: string }> {
  const list = listOf(client)
  if (list === null || marketingBot === null || !list.includes(marketingBot)) {
    return {
      code: "denied",
      error: "This connection may not read the marketing queue.",
    }
  }
  const capped = ledger.take(client, "marketing_queue", now)
  if (capped) return { code: "rate_limited", error: capped }
  if (!read) {
    return {
      code: "unavailable",
      error: "The marketing queue is not set up yet.",
    }
  }
  try {
    return await read()
  } catch (err) {
    console.error("Reading the marketing queue failed", err)
    return {
      code: "unavailable",
      error: "The marketing queue could not be read. Try again later.",
    }
  }
}
