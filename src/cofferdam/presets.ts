/**
 * The preset bots by name: what the UserHub provisions for the deployment's
 * owner and what each BotAgent applies to itself. A preset's floor and policy
 * are code; nothing a chat, a setting or a tool result says can loosen them.
 */
import type {
  ActionClass,
  AppCatalog,
  BotAvatarKind,
  ProactiveSettings,
  RulePolicy,
  Routine,
} from "@/lib/types"
import { PRESETS } from "./config"
import type { Preset } from "./config"
import {
  ENGINEERING_NAME,
  ENGINEERING_PROACTIVE,
  ENGINEERING_ROLE,
  ENGINEERING_ROUTINE,
  ENGINEERING_RULES,
  ENGINEERING_TOOL_RULES,
  engineeringPolicy,
} from "./engineering"
import {
  MARKETING_NAME,
  MARKETING_PROACTIVE,
  MARKETING_ROLE,
  MARKETING_ROUTINE,
  MARKETING_RULES,
  MARKETING_TOOL_RULES,
  MARKETING_WEEKLY_ROUTINE,
  marketingPolicy,
} from "./marketing"
import {
  OPS_NAME,
  OPS_PROACTIVE,
  OPS_ROLE,
  OPS_ROUTINE,
  OPS_RULES,
  OPS_TOOL_RULES,
  OPS_ZKPASSPORT_ROUTINE,
  opsPolicy,
} from "./ops"
import {
  SECURITY_NAME,
  SECURITY_PROACTIVE,
  SECURITY_ROLE,
  SECURITY_ROUTINE,
  SECURITY_RULES,
  SECURITY_TOOL_RULES,
  securityPolicy,
} from "./security"

export interface PresetDef {
  name: string
  role: string
  /** The strictest each class may be set to. */
  rules: Record<ActionClass, RulePolicy>
  /** Tools stricter than their class. */
  toolRules: Record<string, RulePolicy>
  proactive: Partial<ProactiveSettings>
  routine: Omit<Routine, "id">
  /** Further routines of the preset, each synced on its own. */
  extraRoutines?: Omit<Routine, "id">[]
  /** The policy section, appended last to every turn's instructions. */
  policy: () => string
  /**
   * Cut off from what the bots share: no connection but its own, no shared
   * memory, no list of the other bots (decision 0097, rule 2).
   */
  isolated?: boolean
}

export const PRESET_DEFS: Record<Preset, PresetDef> = {
  engineering: {
    name: ENGINEERING_NAME,
    role: ENGINEERING_ROLE,
    rules: ENGINEERING_RULES,
    toolRules: ENGINEERING_TOOL_RULES,
    proactive: ENGINEERING_PROACTIVE,
    routine: ENGINEERING_ROUTINE,
    policy: engineeringPolicy,
  },
  security: {
    name: SECURITY_NAME,
    role: SECURITY_ROLE,
    rules: SECURITY_RULES,
    toolRules: SECURITY_TOOL_RULES,
    proactive: SECURITY_PROACTIVE,
    routine: SECURITY_ROUTINE,
    policy: securityPolicy,
  },
  ops: {
    name: OPS_NAME,
    role: OPS_ROLE,
    rules: OPS_RULES,
    toolRules: OPS_TOOL_RULES,
    proactive: OPS_PROACTIVE,
    routine: OPS_ROUTINE,
    extraRoutines: [OPS_ZKPASSPORT_ROUTINE],
    policy: opsPolicy,
  },
  marketing: {
    name: MARKETING_NAME,
    role: MARKETING_ROLE,
    rules: MARKETING_RULES,
    toolRules: MARKETING_TOOL_RULES,
    proactive: MARKETING_PROACTIVE,
    routine: MARKETING_ROUTINE,
    extraRoutines: [MARKETING_WEEKLY_ROUTINE],
    policy: marketingPolicy,
    isolated: true,
  },
}

/** Whether this preset's bot is cut off from what the bots share. */
export function isIsolated(preset: Preset | null): boolean {
  return preset !== null && PRESET_DEFS[preset].isolated === true
}

/**
 * What a preset's routine is in code, as one string: a bot stores the key it
 * last applied, and a change in code reaches it once, on the next hub start.
 */
export function routineKey(routine: Omit<Routine, "id">) {
  return JSON.stringify([
    routine.name,
    routine.kind,
    routine.when,
    routine.onlyNew === true,
    routine.prompt,
  ])
}

/**
 * A preset's routines with the storage key each one's applied routineKey is
 * kept under: the first keeps the key it always had, so bots provisioned
 * before extra routines existed do not sync it again. An extra routine's key
 * is its name: renaming one in code leaves bots with the old routine and adds
 * the new one, so delete the old one in the bot's settings after such a rename.
 */
export function presetRoutines(def: PresetDef) {
  return [
    { routine: def.routine, storageKey: "cofferdam_routine" },
    ...(def.extraRoutines ?? []).map((routine) => ({
      routine,
      storageKey: `cofferdam_routine:${routine.name}`,
    })),
  ]
}

/** The brand's face for a preset bot (COFFERDAM_BOT_LOOKS in src/lib/types.ts). */
export function presetAvatar(preset: Preset): BotAvatarKind {
  return `cofferdam-${preset}`
}

export function isPreset(value: unknown): value is Preset {
  return (PRESETS as readonly unknown[]).includes(value)
}

/**
 * The tools an isolated bot does not have at all: those its floor blocks, so
 * no card of theirs (connect_app, request_secret) can be answered either.
 */
export function removedTools(
  preset: Preset | null,
  names: string[],
  classOf: (name: string) => ActionClass | undefined
): string[] {
  if (preset === null || !isIsolated(preset)) return []
  const { rules, toolRules } = PRESET_DEFS[preset]
  return names.filter((name) => {
    const cls = classOf(name)
    return (
      toolRules[name] === "block" || (cls !== undefined && rules[cls] === "block")
    )
  })
}

/** What a turn is told of what the bots share: nothing, when isolated. */
export function sharedContext<B>(
  preset: Preset | null,
  shared: { others: B[]; memory: string }
): { others: B[]; memory: string } {
  return isIsolated(preset) ? { others: [], memory: "" } : shared
}

/** The connections a preset's bot sees: its own alone, when isolated. */
export function presetCatalog(
  preset: Preset,
  shared: AppCatalog,
  own: AppCatalog
): AppCatalog {
  return isIsolated(preset)
    ? own
    : {
        apps: [...shared.apps, ...own.apps],
        tools: [...shared.tools, ...own.tools],
      }
}

/** Whether a bot may use a shared skill: an isolated one, only its own. */
export function skillReaches(
  preset: Preset | null,
  botId: string,
  bots: string[] | null
) {
  return bots ? bots.includes(botId) : !isIsolated(preset)
}

const ORDER: Record<RulePolicy, number> = { allow: 0, ask: 1, block: 2 }

export function stricter(a: RulePolicy, b: RulePolicy): RulePolicy {
  return ORDER[a] >= ORDER[b] ? a : b
}

/**
 * The policy for one call by a preset bot. `own` is the bot's rule for the
 * call's class; `deploymentTool` tells this fork's GitHub and Lockkeeper tools
 * apart, whose read flag is fixed in code: their reads run without a card,
 * their writes always ask. Any other connected app's tools ask at least.
 */
export function presetPolicy(input: {
  preset: Preset
  tool?: string
  cls: ActionClass | undefined
  own: RulePolicy
  deploymentTool?: { readOnly: boolean }
}): RulePolicy {
  if (input.deploymentTool) {
    if (input.own === "block") return "block"
    return input.deploymentTool.readOnly ? "allow" : "ask"
  }
  const def = PRESET_DEFS[input.preset]
  // An isolated bot calls no connected app but its own (the hub lists none).
  if (def.isolated && input.cls === "apps") return "block"
  const own =
    input.tool && def.toolRules[input.tool]
      ? stricter(input.own, def.toolRules[input.tool])
      : input.own
  if (!input.cls) return own
  return stricter(own, def.rules[input.cls])
}
