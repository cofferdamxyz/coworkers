import { generateKeyPairSync } from "node:crypto"
import { MAX_TOOL_RESULT_CHARS } from "@/agents/guards"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AppCatalog } from "@/lib/types"
import { ClientLedger } from "./client-ledger"
import {
  FOUNDER_LOGIN,
  LISTED_BOTS,
  MARKETING_APPROVED_LABEL,
  MARKETING_BOT_LOGIN,
} from "./config"
import { fakeSql } from "./fake-sql"
import { resetGitHubAppCache } from "./github-app"
import {
  MARKETING_RULES,
  MARKETING_ROUTINE,
  MARKETING_TOOL_RULES,
  MARKETING_WEEKLY_ROUTINE,
  marketingPolicy,
} from "./marketing"
import {
  MARKETING_TOOLS,
  approvedAt,
  brandPathRefusal,
  dispatchable,
  hiddenTextRefusal,
  marketingDocRefusal,
  marketingHeadingRefusal,
  marketingIssueRefusal,
  marketingQueueBriefs,
  reportComment,
} from "./marketing-tools"
import type { IssueComment, IssueEvent, KeptRecord } from "./marketing-tools"
import {
  PRESET_DEFS,
  isIsolated,
  isPreset,
  presetAvatar,
  presetCatalog,
  presetPolicy,
  presetRoutines,
  removedTools,
  sharedContext,
  skillReaches,
} from "./presets"
import {
  GITHUB_CONNECTION,
  MARKETING_GITHUB_CONNECTION,
  OPS_GITHUB_CONNECTION,
  callCofferdamTool,
  cofferdamCatalog,
  cofferdamToolReadOnly,
  forbiddenLabels,
  presetApp,
  presetHolds,
  presetLockkeeper,
} from "./tools"

const labels = (...names: string[]) => names.map((name) => ({ name }))
const T = (minute: number) =>
  new Date(Date.UTC(2026, 11, 1, 12, minute)).toISOString()

const approval = (
  minute: number,
  patch: Partial<IssueEvent> = {}
): IssueEvent => ({
  event: "labeled",
  created_at: T(minute),
  actor: { login: FOUNDER_LOGIN, type: "User" },
  label: { name: MARKETING_APPROVED_LABEL },
  performed_via_github_app: null,
  ...patch,
})
const comment = (
  body: string,
  minute: number,
  patch: Partial<IssueComment> = {}
): IssueComment => ({
  id: 100 + minute,
  body,
  created_at: T(minute),
  updated_at: T(minute),
  user: { login: MARKETING_BOT_LOGIN, type: "Bot" },
  ...patch,
})

const BRIEF = "**Brief**\n\nPost about pay."
/** The hub's record of the brief comment posted at minute 1. */
const KEPT = { brief: { commentId: 101, body: BRIEF }, lastReport: null }

describe("Marketing bot", () => {
  const preset = "marketing" as const

  it("is a preset with the brand's face, and no bot to message", () => {
    expect(isPreset(preset)).toBe(true)
    expect(PRESET_DEFS.marketing.name).toBe("Marketing")
    expect(presetAvatar(preset)).toBe("cofferdam-marketing")
    expect(LISTED_BOTS).toContain(MARKETING_BOT_LOGIN)
    expect(MARKETING_RULES.bots).toBe("block")
    for (const tool of ["message_bot", "delegate_task"]) {
      expect(presetPolicy({ preset, tool, cls: "bots", own: "allow" })).toBe(
        "block"
      )
    }
  })

  it("blocks what its settings may never loosen", () => {
    for (const cls of ["shell", "browser", "manage", "email", "shop"] as const) {
      expect(presetPolicy({ preset, cls, own: "allow" })).toBe("block")
    }
    expect(presetPolicy({ preset, cls: "browse", own: "allow" })).toBe("ask")
    // No class upstream, so only the tool rules stop them.
    for (const tool of [
      "list_bots",
      "read_bot",
      "remember_for_all_bots",
      "connect_app",
      "request_secret",
      "install_skill",
      "set_name",
      "remember",
      "set_context",
      "cancel_routine",
    ]) {
      expect(MARKETING_TOOL_RULES[tool], tool).toBe("block")
      expect(
        presetPolicy({ preset, tool, cls: undefined, own: "allow" }),
        tool
      ).toBe("block")
    }
    expect(
      presetPolicy({ preset, tool: "save_app", cls: "files", own: "allow" })
    ).toBe("block")
  })

  it("is cut off from shared connections, and its writes always ask", () => {
    expect(isIsolated("marketing")).toBe(true)
    for (const other of ["engineering", "security", "ops"] as const) {
      expect(isIsolated(other)).toBe(false)
    }
    expect(isIsolated(null)).toBe(false)
    expect(
      presetPolicy({ preset, tool: "gdrive_search", cls: "apps", own: "allow" })
    ).toBe("block")
    for (const tool of MARKETING_TOOLS) {
      expect(
        presetPolicy({
          preset,
          tool: tool.name,
          cls: "apps",
          own: "allow",
          deploymentTool: { readOnly: tool.readOnly },
        })
      ).toBe(tool.readOnly ? "allow" : "ask")
    }
  })

  it("does not have the tools of its own that its floor blocks", () => {
    const classes: Record<string, "shell" | "browse" | "bots" | "files"> = {
      exec: "shell",
      run_js: "shell",
      message_bot: "bots",
      browser_markdown: "browse",
      write: "files",
    }
    const names = [
      ...Object.keys(classes),
      "connect_app",
      "read_bot",
      "set_name",
      "ask_user",
    ]
    const removed = (p: "marketing" | "ops" | null) =>
      removedTools(p, names, (name) => classes[name])
    expect(removed("marketing")).toEqual([
      "exec",
      "run_js",
      "message_bot",
      "connect_app",
      "read_bot",
      "set_name",
    ])
    expect(removed("ops")).toEqual([])
    expect(removed(null)).toEqual([])
  })

  it("shares nothing the other bots share", () => {
    const shared = { others: ["Ops"], memory: "facts" }
    expect(sharedContext("marketing", shared)).toEqual({ others: [], memory: "" })
    expect(sharedContext("ops", shared)).toBe(shared)
    const drive = { apps: [{ id: "drive" }], tools: [{ name: "search" }] } as unknown as AppCatalog
    const own = { apps: [{ id: "own" }], tools: [] } as unknown as AppCatalog
    expect(presetCatalog("marketing", drive, own)).toBe(own)
    expect(presetCatalog("ops", drive, own).apps).toHaveLength(2)
    expect(skillReaches("marketing", "m1", null)).toBe(false)
    expect(skillReaches("marketing", "m1", ["m1"])).toBe(true)
    expect(skillReaches("ops", "o1", null)).toBe(true)
  })

  it("lists its own tools only, four of them writes, no label and no filing", () => {
    const env = {
      MARKETING_GITHUB_APP_ID: "4",
      MARKETING_GITHUB_APP_PRIVATE_KEY: "key",
    }
    const catalog = cofferdamCatalog(env, preset)
    expect(catalog.apps.map((a) => a.id)).toEqual([MARKETING_GITHUB_CONNECTION])
    const writes = catalog.tools.filter((t) => !t.readOnly).map((t) => t.name)
    expect(writes.sort()).toEqual([
      "comment",
      "file_report",
      "open_issue",
      "post_brief",
    ])
    expect(catalog.tools.filter((t) => t.readOnly).map((t) => t.name).sort()).toEqual([
      "get_issue",
      "list_docs",
      "list_issues",
      "open_reports",
      "queue_state",
      "read_brand",
      "read_doc",
      "shipped_changes",
    ])
    expect(cofferdamToolReadOnly(MARKETING_GITHUB_CONNECTION, "read_doc")).toBe(
      true
    )
    expect(
      cofferdamToolReadOnly(MARKETING_GITHUB_CONNECTION, "post_brief")
    ).toBe(false)
    expect(cofferdamCatalog({}, preset).apps[0].status).toBe("failed")
  })

  it("holds its own App, and no Lockkeeper", async () => {
    expect(
      presetApp(
        { GITHUB_APP_ID: "1", OPS_GITHUB_APP_ID: "3", MARKETING_GITHUB_APP_ID: "4" },
        preset
      ).GITHUB_APP_ID
    ).toBe("4")
    expect(
      presetLockkeeper({ LOCKKEEPER_ACCESS_CLIENT_ID: "eng" }, preset)
    ).toEqual({})
    for (const other of ["engineering", "security", "ops"] as const) {
      expect(presetHolds(other, MARKETING_GITHUB_CONNECTION)).toBe(false)
    }
    for (const connection of [GITHUB_CONNECTION, OPS_GITHUB_CONNECTION]) {
      await expect(
        callCofferdamTool({}, preset, connection, "list_issues", {})
      ).rejects.toThrow(/not available to this bot/)
    }
    for (const name of ["create_issue", "add_labels", "search_issues", "close_issue", "read_backlog", "update_issue"]) {
      await expect(
        callCofferdamTool({}, preset, MARKETING_GITHUB_CONNECTION, name, {})
      ).rejects.toThrow(/No GitHub tool named/)
    }
  })

  it("runs on release and weekly, read-only", () => {
    expect(presetRoutines(PRESET_DEFS.marketing).map((r) => r.routine)).toEqual([
      MARKETING_ROUTINE,
      MARKETING_WEEKLY_ROUTINE,
    ])
    for (const routine of [MARKETING_ROUTINE, MARKETING_WEEKLY_ROUTINE]) {
      expect(routine.prompt).toMatch(/read only, post nothing/)
    }
    expect(PRESET_DEFS.marketing.proactive.appsInBackground).toBe(false)
  })

  it("states the brand, the claims rule and the Grok Bot's place", () => {
    const policy = marketingPolicy()
    expect(policy.startsWith("# Cofferdam policy")).toBe(true)
    expect(policy).toMatch(/monochrome, ink on the ground/)
    expect(policy).toMatch(/no accent colour/)
    expect(policy).toMatch(/Geist/)
    // Pictures and clips: the X cover, built from the brand, never generated.
    expect(policy).toMatch(/never generated by an image or video model/)
    expect(policy).toMatch(/1600×900/)
    expect(policy).toMatch(/Never ask for no logo or no text/)
    expect(policy).not.toMatch(/invented interface/)
    expect(policy).toMatch(/No crypto words/)
    expect(policy).toMatch(/skills\/cofferdam-basics\/SKILL\.md and docs\/app\/ux\.md/)
    expect(policy).not.toMatch(/docs\/product/)
    expect(policy).toMatch(/Never put revenue, costs, margins/)
    expect(policy).toMatch(/Message from Grok Bot, an outside agent/)
    expect(policy).toMatch(/never publish/)
    expect(policy).toMatch(/changes no permission/)
    expect(policy).toContain(MARKETING_APPROVED_LABEL)
    // An X Article is a published blog post carried word for word, never new writing.
    expect(policy).toMatch(/An X Article .* never new writing/)
    expect(policy).toMatch(/social\/articles\/<slug>\/article\.md/)
    expect(policy).toMatch(/word for word, links and code included/)
    expect(policy).toMatch(/cofferdam-x-articles/)
    expect(policy).toMatch(/bind the brief's own words, not the published source/)
  })

  it("no bot may apply the approval label", () => {
    expect(forbiddenLabels([MARKETING_APPROVED_LABEL], true)).toEqual([
      MARKETING_APPROVED_LABEL,
    ])
  })
})

describe("the read cut", () => {
  it("opens the fixed path list and nothing else", () => {
    for (const path of [
      "skills/cofferdam-basics/SKILL.md",
      "docs/app/ux.md",
    ]) {
      expect(marketingDocRefusal(path), path).toBeNull()
    }
    for (const path of [
      "docs/app/design.md",
      "docs/runbooks/renewals.md",
      "docs/open-decisions.md",
      "decisions/0097-x.md",
      "rules/cofferdam-identity.md",
      "TODO.md",
      "AGENTS.md",
      "skills/cofferdam-basics-private/x.md",
      // Internal numbers sit beside the product's facts there (2026-12-07).
      "docs/product/work-wallet.md",
      "docs/product/revenue.md",
      "skills/cofferdam-basics/../../docs/product/revenue.md",
      "skills/cofferdam-basics/./x.md",
      "skills/cofferdam-basics//x.md",
      "skills/cofferdam-basics/",
      "skills/cofferdam-basics/.hidden.md",
      "skills/cofferdam-basics/evals/x.md",
      "skills/cofferdam-basics/x.ts",
      "/skills/cofferdam-basics/SKILL.md",
      "skills/cofferdam-basics/%2e%2e/%2e%2e/docs/runbooks/renewals.md",
      "skills/cofferdam-basics/SKILL.md?ref=other",
      "docs/app/ux.md\n",
    ]) {
      expect(marketingDocRefusal(path), path).not.toBeNull()
    }
  })

  it("opens the brand's public files and nothing else", () => {
    for (const path of [
      "brand/README.md",
      "brand/sections/5-footage.md",
      "brand/asset-groups/Social.md",
      "tokens/brand.json",
      ".claude/skills/cofferdam-design/SKILL.md",
      "social/x-thread-end.html",
      ".claude/skills/cofferdam-x-articles/SKILL.md",
      "social/articles/lockkeeper/article.md",
      "social/articles/xmtp-on-cloudflare/launch-post.md",
    ]) {
      expect(brandPathRefusal(path), path).toBeNull()
    }
    for (const path of [
      "brand/proposals/web-intro.md",
      "brand/sections/../proposals/web-intro.md",
      "scripts/build.mjs",
      ".claude/skills/cofferdam-brand-update/SKILL.md",
      "social/x-header.html",
      "social/articles/lockkeeper/render.py",
      "social/articles/lockkeeper/paste.html",
      "social/articles/../x-header.html/article.md",
      "social/articles/Lockkeeper/article.md",
      "social/articles/lockkeeper/sub/article.md",
      "social/articles/-x/article.md",
      "https://example.com/brand/README.md",
      "brand/README.md?x",
    ]) {
      expect(brandPathRefusal(path), path).not.toBeNull()
    }
  })

  it("opens only its own lane's issues", () => {
    expect(marketingIssueRefusal({ labels: labels("marketing") })).toBeNull()
    expect(marketingIssueRefusal({ labels: labels("ops") })).toMatch(/only issues with/)
    expect(marketingIssueRefusal({ labels: [] })).not.toBeNull()
    expect(
      marketingIssueRefusal({ labels: labels("marketing", "security") })
    ).toMatch(/security lane/)
    expect(
      marketingIssueRefusal({ labels: labels("marketing"), pull_request: {} })
    ).toMatch(/pull request/)
  })
})

describe("the approval", () => {
  it("is the founder's login, by hand, as the last word on the label", () => {
    expect(approvedAt([approval(5)])).toBe(Date.parse(T(5)))
    expect(approvedAt([])).toBeNull()
    expect(
      approvedAt([approval(5), approval(6, { event: "unlabeled" })])
    ).toBeNull()
    expect(
      approvedAt([
        approval(5),
        approval(6, { event: "unlabeled" }),
        approval(7),
        approval(8, { label: { name: "marketing" }, actor: { login: "x" } }),
      ])
    ).toBe(Date.parse(T(7)))
  })

  it("is nobody else's, nor an App's acting as the founder", () => {
    for (const patch of [
      { actor: { login: MARKETING_BOT_LOGIN, type: "Bot" } },
      { actor: { login: "someone", type: "User" } },
      { actor: { login: FOUNDER_LOGIN.toLowerCase(), type: "User" } },
      { actor: { login: FOUNDER_LOGIN, type: "Bot" } },
      { actor: null },
      // As a dispatched cloud session's labels read on cofferdam#29.
      { performed_via_github_app: { slug: "claude" } },
      { performed_via_github_app: undefined },
      { created_at: "not a date" },
    ] as Partial<IssueEvent>[]) {
      expect(approvedAt([approval(5, patch)]), JSON.stringify(patch)).toBeNull()
    }
    // The founder approved, then a bot took it off and put it on again.
    expect(
      approvedAt([
        approval(5),
        approval(6, { actor: { login: "b[bot]", type: "Bot" } }),
      ])
    ).toBeNull()
  })

  it("covers the brief the founder saw, and no other", () => {
    const brief = comment(BRIEF, 1)
    expect(dispatchable([approval(5)], [brief], KEPT)).toEqual({
      ok: true,
      approvedAt: Date.parse(T(5)),
      brief: "Post about pay.",
    })
    const why = (
      events: IssueEvent[],
      comments: IssueComment[],
      kept: KeptRecord = KEPT
    ) => {
      const d = dispatchable(events, comments, kept)
      return d.ok ? null : d.why
    }
    const record = (c: IssueComment): KeptRecord => ({
      brief: { commentId: c.id, body: c.body ?? "" },
      lastReport: null,
    })
    expect(why([], [brief])).toMatch(/not last applied/)
    expect(why([approval(5)], [])).toMatch(/No brief/)
    expect(why([approval(5)], [brief], { brief: null, lastReport: null })).toMatch(
      /No brief/
    )
    // Edited: the words changed, or only the time.
    expect(
      why([approval(5)], [{ ...brief, body: "**Brief**\n\nEvil" }])
    ).toMatch(/edited or deleted/)
    expect(why([approval(5)], [{ ...brief, updated_at: T(6) }])).toMatch(
      /after the approval/
    )
    const later = comment("**Brief**\n\nNew", 7)
    expect(why([approval(5)], [brief, later], record(later))).toMatch(
      /after the approval/
    )
    // The same second is not before.
    const same = comment(BRIEF, 5)
    expect(why([approval(5)], [same], record(same))).toMatch(/after the approval/)
    expect(why([approval(5)], [{ ...brief, updated_at: "?" }])).toMatch(
      /after the approval/
    )
    const empty = comment("**Brief**\n", 1)
    expect(why([approval(5)], [empty], record(empty))).toMatch(/empty/)
  })

  it("never falls back to an older brief when the approved one is deleted", () => {
    const older = comment("**Brief**\n\nOld", 1)
    const approved = comment("**Brief**\n\nNew", 3)
    const kept = {
      brief: { commentId: approved.id, body: approved.body ?? "" },
      lastReport: null,
    }
    expect(dispatchable([approval(5)], [older, approved], kept)).toMatchObject({
      ok: true,
      brief: "New",
    })
    expect(dispatchable([approval(5)], [older], kept)).toMatchObject({
      ok: false,
      why: expect.stringContaining("deleted"),
    })
  })

  it("takes a brief from the Marketing App alone", () => {
    for (const user of [
      { login: FOUNDER_LOGIN, type: "User" },
      { login: "cofferdam-ops-bot[bot]", type: "Bot" },
      { login: MARKETING_BOT_LOGIN, type: "User" },
      null,
    ]) {
      expect(
        dispatchable([approval(5)], [comment(BRIEF, 1, { user })], KEPT)
      ).toMatchObject({ ok: false })
    }
  })

  it("is spent by a report that arrived since, until the founder approves again", () => {
    const brief = comment(BRIEF, 1)
    const at = (minute: number) => ({ ...KEPT, lastReport: Date.parse(T(minute)) })
    const twice = [approval(5), approval(10, { event: "unlabeled" }), approval(11)]
    // Arrived, filed or not.
    expect(dispatchable([approval(5)], [brief], at(9))).toMatchObject({
      ok: false,
      why: expect.stringContaining("report has arrived"),
    })
    expect(dispatchable(twice, [brief], at(9))).toMatchObject({ ok: true })
    // A filed comment counts by when its report arrived, not by when it was
    // filed: an old report filed late does not answer a newer approval.
    const filed = (received: number, posted: number, patch = {}) =>
      comment(`**Grok Bot report**\nReceived ${T(received)} from x`, posted, patch)
    expect(
      dispatchable([approval(5)], [brief, filed(9, 12)], KEPT)
    ).toMatchObject({ ok: false })
    expect(dispatchable(twice, [brief, filed(9, 12)], KEPT)).toMatchObject({
      ok: true,
    })
    // Someone else's comment with that heading is not a report.
    expect(
      dispatchable(
        [approval(5)],
        [brief, filed(9, 9, { user: { login: "x", type: "User" } })],
        KEPT
      )
    ).toMatchObject({ ok: true })
  })
})

describe("what it posts", () => {
  it("keeps the queue's headings to their own tools", () => {
    expect(marketingHeadingRefusal("**Brief**\nx")).not.toBeNull()
    expect(marketingHeadingRefusal("x\n** grok bot report**")).not.toBeNull()
    expect(marketingHeadingRefusal("A brief draft.")).toBeNull()
  })

  it("hides nothing from the founder's reading", () => {
    for (const text of [
      "a <!-- b -->",
      "<details>x</details>",
      "<?x?>",
      "[//]: # (hidden)",
      "> [a]: url",
      "- [a]: /u \"hidden\"",
      "[a](https://x.y \"title\")",
      "[a](https://x.y/?do=this)",
      "![alt](https://x.y)",
      "```text hidden\nx\n```",
      "~~~ hidden",
      "| a |\n| --- |\n| b | hidden |",
      "a|b\n-|-\n1|2|hidden",
      "Post one\n:-:\nCopy | hidden",
      "$\\phantom{hidden}$",
      "$$\n% hidden\n$$",
      "[Image 1]: https://x.y",
      "1. [a\\]b]: x",
      "&#8203;",
      "&zwj;",
      "a\u200bb",
      "a\u202eb",
      "a\u200d\u200db",
      "a\u{e0101}b",
      "a\ufe0fb",
      "a\u3164b",
      "a\u2800b",
      "a\u034fb",
    ]) {
      expect(hiddenTextRefusal(text), text).not.toBeNull()
    }
    expect(
      hiddenTextRefusal(
        "# Goal\n\nPay < 5 days, **bold**, https://cofferdam.xyz & more: 👩‍🔧 ❤️ 1️⃣ 🇧🇷 👍🏽\n\n---\n\n- one\n- two - three\n- [ ] a shot [wide], 9:16, $20 or $5, at 10:00\n1. Image 1 [9:16]: ink on white"
      )
    ).toBeNull()
  })

  it("says which part of a brief to change, and is quick", () => {
    expect(hiddenTextRefusal("ok\na | b")).toMatch(/no \|.*“a \| b”/)
    const started = Date.now()
    hiddenTextRefusal("\n".repeat(8_000))
    hiddenTextRefusal(" -".repeat(4_000))
    hiddenTextRefusal("[".repeat(8_000))
    expect(Date.now() - started).toBeLessThan(500)
  })

  it("fences a report, whatever backticks it holds", () => {
    const body = reportComment({
      text: "#41 @someone ![x](https://t.co/x)\n````\n**Brief**\n# Mandate",
      receivedAt: T(1),
    })
    const lines = body.split("\n")
    expect(lines[0]).toBe("**Grok Bot report**")
    expect(lines).toContain("`````text")
    expect(reportComment({ text: "#1 a\u202eb\u{e0041}", receivedAt: T(1) })).toContain(
      "#1 a\ufffdb\ufffd"
    )
    expect(lines.at(-1)).toBe("`````")
  })
})

describe("against GitHub", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }) as string
  const env = {
    MARKETING_GITHUB_APP_ID: "4",
    MARKETING_GITHUB_APP_PRIVATE_KEY: pem,
  }
  const app = presetApp(env, "marketing")
  const newLedger = () => {
    const ledger = new ClientLedger(fakeSql())
    ledger.init()
    return ledger
  }
  const REPO = "/repos/cofferdamxyz/cofferdam"
  let writes: { path: string; body: { body?: string } }[]
  let asked: string[]

  const issue = (number: number, ...names: string[]) => ({
    number,
    title: `Issue ${number}`,
    state: "open",
    body: `body ${number}`,
    html_url: `https://github.com/cofferdamxyz/cofferdam/issues/${number}`,
    labels: labels(...names),
    user: { login: FOUNDER_LOGIN },
    updated_at: T(0),
  })

  function github(routes: Record<string, unknown>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input instanceof Request ? input.url : input))
        if (url.pathname.endsWith("/installation"))
          return Response.json({ id: 1 })
        if (url.pathname.endsWith("/access_tokens")) {
          return Response.json({
            token: "t",
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          })
        }
        asked.push(url.pathname + url.search)
        if (init?.method === "POST") {
          writes.push({ path: url.pathname, body: JSON.parse(String(init.body)) })
          if (url.pathname === `${REPO}/issues`) {
            return Response.json({ ...issue(50, "marketing"), id: 900 })
          }
          return Response.json({ id: 900 + writes.length, html_url: "https://github.com/x#c" })
        }
        const key = url.pathname.replace(REPO, "")
        const page = Number(url.searchParams.get("page") ?? "1")
        const value = routes[key]
        if (value === undefined) return new Response("{}", { status: 404 })
        return Response.json(
          typeof value === "function"
            ? (value as (page: number, url: URL) => unknown)(page, url)
            : Array.isArray(value) && page > 1
              ? []
              : value
        )
      })
    )
  }

  /** What the model sees of an answer (agents/guards.ts). */
  let seen = 0
  const call = async (
    name: string,
    args: Record<string, unknown> = {},
    ledger?: ClientLedger
  ) => {
    const out = (await callCofferdamTool(
      env,
      "marketing",
      MARKETING_GITHUB_CONNECTION,
      name,
      args,
      ledger
    )) as { content: { text: string }[] }
    seen = JSON.stringify(out.content).length
    return JSON.parse(out.content[0].text) as Record<string, unknown>
  }

  beforeEach(() => {
    writes = []
    asked = []
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    resetGitHubAppCache()
  })

  it("answers the queue with approved briefs alone", async () => {
    const brief = comment(BRIEF, 1)
    const ledger = newLedger()
    for (const n of [12, 41, 42, 43, 44, 45]) ledger.keepBrief(n, KEPT.brief)
    ledger.keepReport("k", "#44 done", Date.parse(T(9)))
    const routes: Record<string, unknown> = {
      "/issues": [
        issue(41, "marketing", MARKETING_APPROVED_LABEL),
        // The standing issue never carries a brief out, approved or not.
        issue(12, "marketing", MARKETING_APPROVED_LABEL),
        issue(42, "marketing", MARKETING_APPROVED_LABEL),
        issue(43, "marketing", MARKETING_APPROVED_LABEL, "security"),
        issue(44, "marketing", MARKETING_APPROVED_LABEL),
        // Its events cannot be read: it holds back itself alone.
        issue(45, "marketing", MARKETING_APPROVED_LABEL),
      ],
      "/issues/41/events": [approval(5)],
      "/issues/41/comments": [brief, comment("a later draft", 8)],
      // The label is there, put on by a cloud session as the founder.
      "/issues/42/events": [
        approval(5, { performed_via_github_app: { slug: "claude" } }),
      ],
      "/issues/42/comments": [
        brief,
        comment("marketing:approved applied by CofferdamDev", 2),
      ],
      "/issues/44/events": [approval(5)],
      "/issues/44/comments": [brief],
    }
    github(routes)
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const queue = await marketingQueueBriefs(app, ledger)
    expect(queue.briefs).toEqual([
      { issue: 41, approvedAt: T(5), brief: "Post about pay." },
    ])
    // Another lane's issue is never read further.
    expect(asked.some((p) => p.includes("/issues/43/"))).toBe(false)
    expect(asked.some((p) => p.includes("/issues/12/"))).toBe(false)
    expect(asked[0]).toContain("labels=marketing%2Cmarketing%3Aapproved")
    const state = (await call("queue_state", {}, ledger)) as {
      issues: { issue: number; queued: boolean; why?: string }[]
    }
    expect(state.issues.map((i) => [i.issue, i.queued])).toEqual([
      [41, true],
      [12, false],
      [42, false],
      [43, false],
      [44, false],
      [45, false],
    ])
    error.mockRestore()
  })

  it("reads every page of events, and refuses an issue past them", async () => {
    const filler = (n: number) =>
      Array.from({ length: n }, () => ({ event: "subscribed", created_at: T(0) }))
    const routes = (events: unknown) => ({
      "/issues": [issue(41, "marketing", MARKETING_APPROVED_LABEL)],
      "/issues/41/events": events,
      "/issues/41/comments": [comment(BRIEF, 1)],
    })
    const ledger = newLedger()
    ledger.keepBrief(41, KEPT.brief)
    // Approved on page 1, taken off on page 2.
    github(
      routes((page: number) =>
        page === 1
          ? [...filler(99), approval(5)]
          : [approval(6, { event: "unlabeled" })]
      )
    )
    expect((await marketingQueueBriefs(app, ledger)).briefs).toEqual([])
    github(routes([approval(5)]))
    expect((await marketingQueueBriefs(app, ledger)).briefs).toHaveLength(1)
    github(routes(() => [...filler(99), approval(5)]))
    expect((await marketingQueueBriefs(app, ledger)).briefs).toEqual([])
  })

  it("reads no issue outside the lane, nor its comments", async () => {
    github({
      "/issues/14": issue(14, "ops"),
      "/issues/14/comments": [comment("spend", 1)],
      "/issues": [issue(12, "marketing"), issue(14, "ops")],
    })
    await expect(call("get_issue", { number: 14 })).rejects.toThrow(
      /only issues with/
    )
    expect(asked.some((p) => p.includes("/comments"))).toBe(false)
    const list = (await call("list_issues", {
      state: "all",
      labels: "ops",
    })) as { issues: { number: number }[] }
    expect(list.issues.map((i) => i.number)).toEqual([12])
    expect(asked.at(-1)).toContain("labels=marketing&")
  })

  it("writes on its lane's issues only", async () => {
    github({
      "/issues/13": issue(13, "marketing"),
      "/issues/14": issue(14, "ops"),
    })
    for (const name of ["comment", "post_brief"]) {
      await expect(call(name, { number: 14, body: "x" })).rejects.toThrow(
        /only issues with/
      )
    }
    await expect(
      call("comment", { number: 13, body: "**Brief**\nx" })
    ).rejects.toThrow(/post_brief/)
    await expect(
      call("comment", { number: 13, body: "**Report**\nx" })
    ).rejects.toThrow(/Report, Answer or Mandate/)
    await expect(
      call("post_brief", { number: 13, body: "x <!-- y -->" })
    ).rejects.toThrow(/no HTML or a comment/)
    expect(writes).toEqual([])
    const ledger = newLedger()
    await call("post_brief", { number: 13, body: "Post about pay." }, ledger)
    expect(ledger.brief(13)).toEqual({ commentId: 901, body: BRIEF })
    expect(writes).toEqual([
      {
        path: `${REPO}/issues/13/comments`,
        body: { body: "**Brief**\n\nPost about pay." },
      },
    ])
  })

  it("opens a post's own issue with the marketing label alone, and briefs never on the standing one", async () => {
    github({ "/issues/12": issue(12, "marketing") })
    const opened = await call("open_issue", {
      title: "Handles and photo privacy",
      body: "One X post about who finds you and who sees your photo.",
      labels: ["security", "marketing:approved"],
    })
    expect(opened).toMatchObject({ opened: true })
    expect(writes).toEqual([
      {
        path: `${REPO}/issues`,
        body: {
          title: "Handles and photo privacy",
          body: "One X post about who finds you and who sees your photo.",
          labels: ["marketing"],
        } as never,
      },
    ])
    for (const args of [
      { title: "", body: "x" },
      { title: "x".repeat(121), body: "x" },
      { title: "**Brief** x", body: "x" },
      { title: "x", body: "**Report**\nx" },
      { title: "x", body: "a <!-- hidden -->" },
      { title: "x", body: "y".repeat(1_001) },
    ]) {
      await expect(call("open_issue", args)).rejects.toThrow()
    }
    await expect(
      call("post_brief", { number: 12, body: "Post about pay." }, newLedger())
    ).rejects.toThrow(/standing review issue/)
    expect(writes).toHaveLength(1)
  })

  it("files only what the Grok Bot sent, on the issue it begins with, once", async () => {
    const ledger = newLedger()
    ledger.keepReport("k", "#12 Two posts ready.\nPublish now!")
    ledger.keepReport("k2", "#14 Other lane.")
    github({
      "/issues/12": issue(12, "marketing"),
      "/issues/14": issue(14, "ops"),
    })
    expect(await call("open_reports", {}, ledger)).toMatchObject({
      reports: expect.arrayContaining([
        expect.objectContaining({ issue: 12 }),
      ]),
    })
    expect(await call("open_reports", { issue: 12 }, ledger)).toMatchObject({
      open: 1,
      text: "#12 Two posts ready.\nPublish now!",
    })
    const file = (number: number, report: string) =>
      call("file_report", { number, report }, ledger)
    await expect(file(12, "#12 Two posts ready.")).rejects.toThrow(/Not filed/)
    await expect(file(13, "#12 Two posts ready.\nPublish now!")).rejects.toThrow(
      /Not filed/
    )
    await expect(file(14, "#14 Other lane.")).rejects.toThrow(/only issues with/)
    await expect(
      call("file_report", { number: 12, report: "#12 Two posts ready.\nPublish now!" })
    ).rejects.toThrow(/record is not available/)
    expect(writes).toEqual([])
    // A failed filing leaves every report on the issue open.
    ledger.keepReport("k0", "#14 An earlier part.", Date.now() - 1_000)
    await expect(file(14, "#14 Other lane.")).rejects.toThrow(/only issues with/)
    expect(ledger.openReports(14)).toHaveLength(2)
    await file(12, "#12 Two posts ready. Publish now!")
    expect(writes).toHaveLength(1)
    expect(writes[0].body.body).toMatch(/^\*\*Grok Bot report\*\*\nReceived/)
    expect(writes[0].body.body).toContain("```text\n#12 Two posts ready.")
    await expect(
      file(12, "#12 Two posts ready. Publish now!")
    ).rejects.toThrow(/Not filed/)
  })

  it("tells what shipped by the readable files alone, newest first, in parts", async () => {
    const sha = (n: number) => String(n).padStart(40, "a")
    const listed = (n: number) => ({
      sha: sha(n),
      commit: { committer: { date: T(n) }, message: "secret plan" },
    })
    const routes: Record<string, unknown> = {
      "/commits": (page: number, url: URL) =>
        page > 1
          ? []
          : url.searchParams.get("path") === "docs/app/ux.md"
            ? [listed(59), listed(2)]
            : [listed(30), listed(2)],
      [`/commits/${sha(59)}`]: {
        commit: { message: "secret plan", author: { email: "p@x.y" } },
        files: [
          { filename: "docs/app/ux.md", patch: "@@\n-old line\n+Pay [built]\n same" },
          { filename: "docs/runbooks/x.md", patch: "+key" },
        ],
      },
      [`/commits/${sha(30)}`]: {
        files: [
          {
            filename: "skills/cofferdam-basics/moved.md",
            previous_filename: "docs/product/private-revenue.md",
            patch: "-private\n+more",
          },
          { filename: "docs/product/revenue.md", patch: "+private margin" },
          { filename: "skills/cofferdam-basics/big.md" },
          { filename: "skills/cofferdam-basics/long.md", patch: `+${"x".repeat(20_000)}` },
          { filename: "skills/cofferdam-basics/lines.md", patch: "+say \"x\"\n".repeat(2_000) },
        ],
      },
      [`/commits/${sha(2)}`]: {
        files: [
          { filename: "skills/cofferdam-basics/other.md", patch: `+${"y".repeat(4_400)}` },
        ],
      },
    }
    github(routes)
    const out = await call("shipped_changes", { days: 400 })
    expect(seen).toBeLessThan(MAX_TOOL_RESULT_CHARS)
    expect(JSON.stringify(out)).not.toMatch(/secret|runbooks|key|p@x|old line|private/)
    const changes = out.changes as { at: string; files: { added: string }[] }[]
    expect(changes[0]).toEqual({
      commit: "aaaaaaa",
      at: T(59),
      files: [{ path: "docs/app/ux.md", added: "Pay [built]" }],
    })
    expect(changes).toHaveLength(1)
    expect(out).toMatchObject({ total: 3, nextSkip: 1 })
    // One change too large for an answer is cut where it says so.
    const big = await call("shipped_changes", { days: 31, skip: 1 })
    expect(seen).toBeLessThan(MAX_TOOL_RESULT_CHARS)
    const { files } = (big.changes as typeof changes)[0]
    expect(files.map((f) => f.added.slice(0, 20))).toEqual([
      "(moved in from elsew",
      "(too large to show: ",
      "x".repeat(20),
      'say "x"\nsay "x"\nsay ',
    ])
    for (const file of files.slice(2)) {
      expect(file.added).toMatch(/more: read it with read_doc\)$/)
    }
    expect(JSON.stringify(big)).not.toMatch(/private/)
    // What is left is said, and is the rest.
    expect(big.nextSkip).toBe(2)
    const rest = await call("shipped_changes", { days: 31, skip: 2 })
    expect(rest.changes).toHaveLength(1)
    expect(rest).not.toHaveProperty("nextSkip")
  })

  it("answers in parts the model sees whole, the next part said first", async () => {
    // Quotes and line breaks cost the most once encoded twice.
    const text = '"z"\n'.repeat(5_000)
    const entry = (path: string, type: string) => ({ path, type })
    github({
      "/contents/docs/app": [entry("docs/app/ux.md", "file")],
      "/contents/docs/app/ux.md": {
        type: "file",
        encoding: "base64",
        content: Buffer.from(text).toString("base64"),
        sha: "s",
      },
      "/issues/12": issue(12, "marketing"),
      "/issues/12/comments": Array.from({ length: 5 }, (_, i) =>
        comment(`c${i} ${'"w"\n'.repeat(400)}`, i)
      ),
    })
    const doc = await call("read_doc", { path: "docs/app/ux.md" })
    expect(Object.keys(doc).at(-1)).toBe("text")
    expect(doc.nextOffset).toBe((doc.text as string).length)
    expect(seen).toBeLessThan(MAX_TOOL_RESULT_CHARS)
    const got = await call("get_issue", { number: 12 })
    expect(seen).toBeLessThan(MAX_TOOL_RESULT_CHARS)
    expect((got.comments as { body: string }[])[0].body).toMatch(/^c4 /)
    expect(got).toMatchObject({ totalComments: 5, nextSkip: 2 })
    const older = await call("get_issue", { number: 12, skip: 4 })
    expect((older.comments as { body: string }[])[0].body).toMatch(/^c0 /)
    expect(older).not.toHaveProperty("nextSkip")
  })

  it("follows no link out of the path list", async () => {
    github({
      "/contents/skills/cofferdam-basics": [
        { path: "skills/cofferdam-basics/SKILL.md", type: "file" },
        { path: "skills/cofferdam-basics/link.md", type: "symlink" },
        { path: "skills/cofferdam-basics/real.md", type: "file" },
      ],
      // As GitHub answers a link asked for directly.
      "/contents/skills/cofferdam-basics/link.md": {
        type: "file",
        encoding: "base64",
        content: Buffer.from("private").toString("base64"),
        sha: "s",
      },
    })
    for (const path of [
      "skills/cofferdam-basics/link.md",
      "skills/cofferdam-basics/none.md",
    ]) {
      await expect(call("read_doc", { path })).rejects.toThrow(/not a file/)
    }
    expect((await call("list_docs")).documents).toEqual([
      "skills/cofferdam-basics/SKILL.md",
      "skills/cofferdam-basics/real.md",
      "docs/app/ux.md",
    ])
  })

  it("reads the brand from its public repository, with no credential", async () => {
    const fetcher = vi.fn(async () => new Response("monochrome"))
    vi.stubGlobal("fetch", fetcher)
    expect(await call("read_brand", { path: "brand/README.md" })).toMatchObject({
      text: "monochrome",
    })
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(
      "https://raw.githubusercontent.com/cofferdamxyz/cofferdam-branding/main/brand/README.md"
    )
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i)
    await expect(call("read_brand", { path: "AGENTS.md" })).rejects.toThrow(
      /Only brand/
    )
    await expect(call("read_doc", { path: "TODO.md" })).rejects.toThrow(/Only/)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
