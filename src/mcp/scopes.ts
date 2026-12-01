import type { AccessLevel } from "@/lib/types"
// Cofferdam: callerOf, below.
import { LEVEL_RANK } from "@/control/operation"
import type { Caller } from "@/control/operation"

/** One scope per access level; a grant's level is its highest. */
export const LEVEL_SCOPES: Record<AccessLevel, string> = {
  read: "coworkers.read",
  act: "coworkers.act",
  manage: "coworkers.manage",
}

/** What `completeAuthorization()` stores and every `/mcp` request gets back. */
export interface McpProps {
  userId: string
  level: AccessLevel
  /** The client's name as the user approved it, for "Message from …". */
  label: string
  /**
   * Cofferdam: the ids of the only bots this grant may reach, set by the
   * founder on the consent page (decision 0097). Absent: every bot.
   */
  bots?: string[]
}

/** The access level a token's scopes add up to. */
export function levelOfScopes(scope: readonly string[]): AccessLevel | null {
  if (scope.includes(LEVEL_SCOPES.manage)) return "manage"
  if (scope.includes(LEVEL_SCOPES.act)) return "act"
  if (scope.includes(LEVEL_SCOPES.read)) return "read"
  return null
}

/**
 * Cofferdam: the caller a request is, from its grant and its token. The bot
 * list is the grant's own; absent is every bot, and anything else is kept as
 * it is for control/scope.ts to read (malformed reaches nothing).
 */
export function callerOf(
  props: McpProps,
  auth: { clientId?: string; scope: readonly string[] }
): Caller {
  // The token can carry less than the grant (a client may narrow scopes).
  const tokenLevel = levelOfScopes(auth.scope) ?? "read"
  return {
    kind: "client",
    clientId: auth.clientId ?? "unknown",
    label: props.label,
    level:
      LEVEL_RANK[tokenLevel] < LEVEL_RANK[props.level]
        ? tokenLevel
        : props.level,
    ...(props.bots !== undefined ? { bots: props.bots } : {}),
  }
}
