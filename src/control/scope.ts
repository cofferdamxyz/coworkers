/**
 * Cofferdam (workspace decision 0097): a grant limited to some bots. The bot
 * list is set by the founder on the consent page and carried in the grant's
 * props; absent means every bot, as upstream. With a list, an operation runs
 * only if it declares how it keeps to it (`scope` in operation.ts): one that
 * declares nothing is refused, so a new operation starts closed.
 */
import { botIdFromLink } from "@/lib/bot-links"
import type { BotSummary } from "@/lib/types"
import { fail } from "./operation"
import type {
  AnyOperation,
  Caller,
  ClientRef,
  Failure,
  FailureCode,
  HubPort,
} from "./operation"

/** Longest message an agent limited to some bots may send one. */
export const SCOPED_MESSAGE_MAX = 8_000

type ClientCaller = Extract<Caller, { kind: "client" }>

/** The bots a caller is limited to, or null when it may reach every bot. */
export function botList(caller: Caller): readonly string[] | null {
  return caller.kind === "client" ? listOf(caller) : null
}

/** A client's list. Present but malformed counts as empty, never as absent. */
export function listOf(
  client: Pick<ClientRef, "bots">
): readonly string[] | null {
  if (client.bots === undefined) return null
  return Array.isArray(client.bots)
    ? client.bots.filter((id) => typeof id === "string" && id !== "")
    : []
}

/** Whether a client may reach this bot. */
export function reaches(client: Pick<ClientRef, "bots">, botId: string) {
  const list = listOf(client)
  return list === null || list.includes(botId)
}

/**
 * The bot `to` names by link, id or name, among these. An id wins over a
 * name, and a name two bots share names neither: a bot renamed to another's
 * name never takes its mail.
 */
export function findBot(bots: readonly BotSummary[], to: string) {
  const needle = (botIdFromLink(to) ?? to.trim().replace(/^@/, ""))
    .trim()
    .toLowerCase()
  const byId = bots.find((b) => b.id.toLowerCase() === needle)
  if (byId) return byId
  const named = bots.filter((b) => b.name.toLowerCase() === needle)
  return named.length === 1 ? named[0] : undefined
}

/** The bot `to` names, among those a client may reach, and ready for work. */
export function resolveTarget(
  all: readonly BotSummary[],
  to: string,
  exceptId?: string,
  client: Pick<ClientRef, "bots"> = {}
): { target: BotSummary } | { code: FailureCode; error: string } {
  const bots = all.filter((b) => reaches(client, b.id))
  const target = findBot(bots, to)
  if (!target) {
    const names = bots
      .filter((b) => b.id !== exceptId)
      .map((b) => `${b.name} (${b.id})`)
    return {
      code: "not_found",
      error: `No bot named "${to}", or more than one. Available: ${names.join(", ") || "none"}`,
    }
  }
  if (target.paused) {
    return {
      code: "paused",
      error: `${target.name} is paused. Do the work yourself, or ask the user to resume it.`,
    }
  }
  return { target }
}

/**
 * Why a limited client may not make this call, or null. The same refusal for
 * a bot outside the list and one that does not exist, so it names nobody.
 */
export async function scopeRefusal(
  op: Pick<AnyOperation, "name" | "scope">,
  caller: ClientCaller,
  hub: HubPort,
  input: unknown
): Promise<Failure | null> {
  if (!op.scope) {
    return fail(
      "denied",
      `${op.name} is not available to a connection limited to some bots.`
    )
  }
  if (op.scope === "self") return null
  const reachable = (await hub.listBots()).filter((b) => reaches(caller, b.id))
  return findBot(reachable, op.scope.to(input))
    ? null
    : fail("denied", "This connection may not reach that bot.")
}
