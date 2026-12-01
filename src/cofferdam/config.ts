/**
 * Cofferdam's layer over upstream Coworkers (workspace
 * docs/runbooks/agentic-loop-completion.md §3, §4, §9). Everything here is
 * fixed in code on purpose: a chat, an issue or a web page can change what a
 * bot reads, never what it may do. Change these values only in a reviewed
 * commit on this fork.
 */

/** The deployment's host, behind one Cloudflare Access application. */
export const HOST = "bots.cofferdam.xyz"

/** The only repository a bot writes to: the private workspace repository. */
export const WORKSPACE_REPO = {
  owner: "cofferdamxyz",
  repo: "cofferdam",
} as const

/** The four lanes of decision 0053; a dispatched issue carries one. */
export const LANE_LABELS = [
  "engineering",
  "marketing",
  "security",
  "ops",
] as const

/**
 * Labels as states (§6). Only `dispatch` may be applied by a bot, and only
 * the Engineering bot, after a listed person approved it on the card. The
 * other three belong to the dispatch routine.
 */
export const DISPATCH_LABEL = "dispatch"
export const ROUTINE_LABELS = ["dispatched", "blocked", "waiting"] as const

/** Trial limits of §6: in flight across all repositories, and per repository. */
export const MAX_IN_FLIGHT = 2
export const MAX_IN_FLIGHT_PER_REPO = 1

/**
 * Resumes per issue (§6, the resume path): a `blocked` or `waiting` issue may
 * be sent back to the routine with the founder's answer this many times, so
 * one issue runs at most three sessions; past that it is a new issue, or a
 * `dispatch` a person applies by hand.
 */
export const MAX_RESUMES = 2

/** The Security bot's lane label: every issue it files carries it. */
export const SECURITY_LABEL = "security"

/** The Ops bot's lane label: it comments only on issues that carry it. */
export const OPS_LABEL = "ops"
/** The standing ops issue the Ops bot writes its daily note on ("Ops daily review - DO NOT CLOSE"). */
export const OPS_ISSUE = 14

/**
 * The bots' Claude budgets on the `cofferdam-coworkers` gateway, as the
 * founder set them on 2026-11-03 (coworkers DEPLOYMENT.md, step 1): the Ops
 * bot reads spend against these, it never sets them.
 */
export const BOT_BUDGET_PER_DAY_USD = 8
export const GATEWAY_BUDGET_PER_MONTH_USD = 250

/** The Marketing bot's lane label: it reads and comments only on issues that carry it. */
export const MARKETING_LABEL = "marketing"
/** The standing marketing issue ("Marketing daily review - DO NOT CLOSE"). */
export const MARKETING_ISSUE = 12
/**
 * Decision 0097, rule 5: a brief goes to the company Grok Bot only while its
 * issue carries this label, last applied by the founder's login and not through a GitHub App,
 * which is read from the issue's events. No bot applies it.
 */
export const MARKETING_APPROVED_LABEL = "marketing:approved"
export const FOUNDER_LOGIN = "CofferdamDev"
/** The Marketing bot's App, as GitHub signs its comments. */
export const MARKETING_BOT_LOGIN = "cofferdam-marketing-bot[bot]"

/** The label the founder gives the company Grok Bot's grant at consent. */
export const GROK_LABEL = "Grok Bot"
/** Longest report kept and filed. */
export const GROK_REPORT_MAX = 8_000
/** An outside agent's calls per UTC day, per connection: a backstop. */
export const CLIENT_CALLS_PER_DAY = {
  marketing_queue: 100,
  message_bot: 50,
} as const

/** People whose request is `explicit` in the admission table (§4). */
export const LISTED_PEOPLE = ["CofferdamDev"] as const

/** Bots and services whose trigger is `inferred` at most (§4). */
export const LISTED_BOTS = [
  "dependabot[bot]",
  "github-actions[bot]",
  "claude[bot]",
  "cofferdam-lockkeeper[bot]",
  "cofferdam-engineering-bot[bot]",
  "cofferdam-security-bot[bot]",
  "cofferdam-ops-bot[bot]",
  "cofferdam-marketing-bot[bot]",
] as const

/** Lockkeeper's MCP tools a preset bot may call: reads only. */
export const LOCKKEEPER_TOOLS = [
  "brief",
  "in_flight",
  "check",
  "landing_order",
] as const

/**
 * How a dispatched branch names its issue: the routine pushes
 * `claude/<issue>-<slug>` (docs/runbooks/dispatch-routine.md), and Lockkeeper
 * binds a pull request to its issue by that name alone.
 */
export const DISPATCH_BRANCH = /^claude\/(\d+)-/

/**
 * The repositories Lockkeeper watches, for the bots' `repo` arguments, and the
 * only ones the Security bot reads alerts from. Ruled future additions
 * (DEPLOYMENT.md step 10): self, cofferdam-footage. Add one here before
 * installing the Security App on it.
 */
export const REPOSITORIES = [
  "cofferdam",
  "cofferdam-app",
  "cofferdam-sdk",
  "cofferdam-api",
  "cofferdam-attester",
  "base-contracts",
  "cofferdam-pages",
  "cofferdam-branding",
  "cofferdam-os",
  "lockkeeper",
  "coworkers",
] as const

/** The bots defined by this fork rather than by a person in the UI. */
export const PRESETS = ["engineering", "security", "ops", "marketing"] as const
export type Preset = (typeof PRESETS)[number]
