/**
 * Cofferdam (workspace decision 0097, rule 4): what the founder sets on the
 * consent page beside the access level. The label is what a bot sees in
 * "Message from …" and what a policy may trust (the Ops bot reads the Billing
 * Monitor by it), so it is the founder's to set and no two grants share one.
 * The bot list limits the grant; absent means every bot, as upstream.
 */
import type { AccessLevel } from "@/lib/types"
import { GROK_LABEL } from "@/cofferdam/config"

export const LABEL_MAX = 60
/** Plain ASCII: no look-alike letters, brackets, quotes or line breaks. */
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9 ._&()+/-]*[A-Za-z0-9.)+])?$/

/** The client's own name as a label to start from: its other characters dropped. */
export function suggestedLabel(clientName: string) {
  const label = clientName
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9 ._&()+/-]+/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, LABEL_MAX)
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[^A-Za-z0-9.)+]+$/, "")
  return label || "An agent"
}

/**
 * What two labels must not share: their letters and digits, case aside, with
 * the ones that look alike taken as one (I, l and 1; O and 0; rn and m).
 */
function labelKey(label: string) {
  return label
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .replace(/[i1]/g, "l")
    .replace(/0/g, "o")
    .replace(/5/g, "s")
    .replace(/rn/g, "m")
    .replace(/vv/g, "w")
}

/** The label the Ops bot's policy takes for the Billing Monitor (cofferdam/ops.ts). */
export const PORTAL_LABEL = "Cloudflare MCP Portal"

/** Whether a name would pass for the portal's, which the page then says. */
export function looksLikePortal(name: string) {
  return labelKey(name) === labelKey(PORTAL_LABEL)
}

/**
 * Why the portal's name may not be given with this list, or null: the Ops bot
 * reads messages under it as Cofferdam OS's, whose grant reaches every bot. A
 * grant limited to some bots never carries it, even from the portal's own
 * client, which registers once for all of its server entries (found
 * 2026-12-08, when the Grok Bot's entry first connected under this name).
 */
export function portalRefusal(
  label: string,
  bots: string[] | undefined
): string | null {
  return bots !== undefined && looksLikePortal(label)
    ? `${PORTAL_LABEL} is Cofferdam OS's name, and the Ops bot trusts it: give a connection limited to some bots a name of its own.`
    : null
}

/**
 * Why the Grok Bot's label may not be given with this list, or null: that
 * name is the company Grok Bot's, and its grant holds the Marketing bot alone
 * (decision 0097, rule 4), so a wider grant never carries it.
 */
export function grokRefusal(
  label: string,
  bots: string[] | undefined,
  marketingBot: string | null
): string | null {
  if (labelKey(label) !== labelKey(GROK_LABEL)) return null
  if (label !== GROK_LABEL) return `Write the name exactly: ${GROK_LABEL}.`
  return marketingBot !== null &&
    bots?.length === 1 &&
    bots[0] === marketingBot
    ? null
    : `${GROK_LABEL} reaches the Marketing bot alone: choose “Only the ones ticked below” and tick that bot only.`
}

export interface ExistingGrant {
  clientId: string
  label: string
}

/**
 * Why this label may not be given, or null. A grant of the same client is
 * left out: the new one replaces it (completeAuthorization), so an agent may
 * reconnect under its own label.
 */
export function labelRefusal(
  label: string,
  clientId: string,
  grants: ExistingGrant[]
): string | null {
  if (!label) return "Give the agent a name."
  if (label.length > LABEL_MAX) {
    return `The name is over ${LABEL_MAX} characters.`
  }
  if (!LABEL.test(label)) {
    return "Use plain letters, digits, spaces and . _ & ( ) + / - in the name, starting with a letter or a digit."
  }
  const key = labelKey(label)
  const taken = grants.find(
    (g) => g.clientId !== clientId && labelKey(g.label) === key
  )
  return taken
    ? `Another connected agent is already named “${taken.label}”. Choose another name, or disconnect that agent first in Settings → Connected agents.`
    : null
}

/** The connected agents this consent would replace: the same client's grants. */
export function replacedLabels(clientId: string, grants: ExistingGrant[]) {
  return [
    ...new Set(
      grants.filter((g) => g.clientId === clientId).map((g) => g.label)
    ),
  ]
}

/**
 * The bots the form limits the grant to: undefined for every bot. Every bot
 * is an explicit choice with nothing ticked; a list names at least one real
 * bot; and the form starts with neither chosen.
 */
export function botsFrom(
  form: FormData,
  known: readonly { id: string; name: string }[]
): { bots?: string[] } | { error: string } {
  const reach = form.get("reach")
  const picked = new Set(form.getAll("bot").map(String))
  if (reach === "all") {
    return picked.size
      ? { error: "You chose every bot and also ticked some. Choose one way." }
      : {}
  }
  if (reach !== "some") return { error: "Choose which bots it may reach." }
  if (!picked.size) return { error: "Choose at least one bot." }
  const bots = known.filter((b) => picked.has(b.id)).map((b) => b.id)
  return bots.length === picked.size
    ? { bots }
    : { error: "One of those bots is gone. Choose again." }
}

/** A grant limited to some bots never manages bots. */
export function cappedLevel(
  level: AccessLevel,
  bots: string[] | undefined
): AccessLevel {
  return bots && level === "manage" ? "act" : level
}
