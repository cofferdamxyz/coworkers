import { describe, expect, it, vi } from "vitest"
import { ClientLedger, reportedIssue } from "./client-ledger"
import { CLIENT_CALLS_PER_DAY, GROK_REPORT_MAX } from "./config"
import { fakeSql } from "./fake-sql"
import { answerQueue, isGrok, takeMessage } from "./outside"

function newLedger() {
  const ledger = new ClientLedger(fakeSql())
  ledger.init()
  return ledger
}

const grok = { clientId: "c1", label: "Grok Bot" }
const day = Date.UTC(2026, 11, 1, 12)

describe("the per-client daily cap", () => {
  it.each(["marketing_queue", "message_bot"] as const)(
    "refuses %s past its cap until the next UTC day",
    (call) => {
      const ledger = newLedger()
      for (let i = 0; i < CLIENT_CALLS_PER_DAY[call]; i++) {
        expect(ledger.take(grok, call, day)).toBeNull()
      }
      expect(ledger.take(grok, call, day)).toMatch(/capped at/)
      expect(ledger.take(grok, call, day + 86_400_000)).toBeNull()
    }
  )

  it("counts each call and each connection by itself", () => {
    const ledger = newLedger()
    for (let i = 0; i < CLIENT_CALLS_PER_DAY.message_bot; i++) {
      ledger.take(grok, "message_bot", day)
    }
    expect(ledger.take(grok, "message_bot", day)).not.toBeNull()
    expect(ledger.take(grok, "marketing_queue", day)).toBeNull()
    // One registered client may hold two grants (the portal's two entries).
    expect(
      ledger.take(
        { clientId: "c1", label: "Cloudflare MCP Portal" },
        "message_bot",
        day
      )
    ).toBeNull()
  })
})

describe("the Grok Bot's reports", () => {
  it("reads the issue a report begins with, and only there", () => {
    for (const text of [
      "#41 drafts ready",
      "Issue 41, drafts",
      "**#41** drafts",
      "Brief #41: drafts",
      "[#41] drafts",
      "  Report #41",
    ]) {
      expect(reportedIssue(text), text).toBe(41)
    }
    for (const text of [
      "Drafts for #41",
      "#0 nothing",
      "#12345678 posts",
      "2026-12-01 digest",
      "3 new mentions",
      "41: drafts",
      "# 41",
    ]) {
      expect(reportedIssue(text), text).toBeNull()
    }
  })

  it("finds one by its words, on its issue, until it is filed, once", () => {
    const ledger = newLedger()
    expect(ledger.keepReport("k1", "#41 Two posts.\n\n1. One", day)).toBe(true)
    const report = ledger.findReport(41, "#41 Two posts. 1. One", day)!
    expect(report.id).toBe("k1")
    expect(ledger.findReport(41, "#41 Two posts. 1. Changed", day)).toBeNull()
    expect(ledger.findReport(42, "#41 Two posts. 1. One", day)).toBeNull()
    expect(ledger.takeToFile(report, day)).toBe(true)
    // Being filed: a second approval waits for nothing and files nothing.
    expect(ledger.takeToFile(report, day)).toBe(false)
    // It failed: the report was open all along.
    ledger.release(report)
    expect(ledger.openReports(41, day)).toHaveLength(1)
    expect(ledger.takeToFile(report, day)).toBe(true)
    ledger.filed(report, day)
    expect(ledger.openReports(undefined, day)).toEqual([])
    expect(ledger.takeToFile(report, day)).toBe(false)
  })

  it("files one report of several on an issue, with its repeats alone", () => {
    const ledger = newLedger()
    ledger.keepReport("a", "#41 part 1", day)
    ledger.keepReport("b", "#41 part 2", day + 1)
    ledger.keepReport("c", "#41  part 2", day + 2)
    const second = ledger.findReport(41, "#41 part 2", day + 3)!
    ledger.takeToFile(second, day + 3)
    ledger.filed(second, day + 3)
    expect(ledger.openReports(41, day + 3).map((r) => r.id)).toEqual(["a"])
  })

  it("finds an old one behind many newer, and forgets after two weeks", () => {
    const ledger = newLedger()
    ledger.keepReport("old", "#41 the one", day)
    for (let i = 1; i <= 60; i++) {
      ledger.keepReport(`n${i}`, `#${i + 100} digest`, day + i)
    }
    expect(ledger.findReport(41, "#41 the one", day + 100)?.id).toBe("old")
    expect(
      ledger.findReport(41, "#41 the one", day + 15 * 86_400_000)
    ).toBeNull()
    expect(ledger.lastReport(41)).toBe(day)
    expect(ledger.lastReport(7)).toBeNull()
  })

  it("keeps a retry once, and nothing without an issue or too long", () => {
    const ledger = newLedger()
    ledger.keepReport("k1", "#41 a", day)
    ledger.keepReport("k1", "#41 a", day)
    expect(ledger.openReports(undefined, day)).toHaveLength(1)
    expect(ledger.keepReport("k2", "hello", day)).toBe(false)
    expect(
      ledger.keepReport("k3", `#41 ${"x".repeat(GROK_REPORT_MAX)}`, day)
    ).toBe(false)
  })

  it("keeps an issue's newest brief", () => {
    const ledger = newLedger()
    expect(ledger.brief(41)).toBeNull()
    ledger.keepBrief(41, { commentId: 1, body: "a" })
    ledger.keepBrief(41, { commentId: 2, body: "b" })
    expect(ledger.brief(41)).toEqual({ commentId: 2, body: "b" })
  })
})

describe("what the hub decides about an outside agent", () => {
  const grokBot = { ...grok, bots: ["m1"] }
  const portal = { clientId: "os", label: "Cloudflare MCP Portal" }

  it("knows the Grok Bot by its label on a limited grant alone", () => {
    expect(isGrok(grokBot)).toBe(true)
    expect(isGrok(grok)).toBe(false)
    expect(isGrok({ ...grokBot, label: "grok bot" })).toBe(false)
  })

  it("keeps a report only from the Grok Bot, to the Marketing bot", () => {
    const ledger = newLedger()
    const send = (client: typeof grokBot | typeof portal, preset: "marketing" | "ops" | null, text: string, key: string) =>
      takeMessage(ledger, client, preset, text, key, day)
    expect(send(portal, "marketing", "#41 forged", "a")).toEqual({})
    expect(send({ ...grokBot, label: "Other" }, "marketing", "#41 forged", "b")).toEqual({})
    expect(send(grokBot, "ops", "#41 elsewhere", "c")).toEqual({})
    expect(send(grokBot, null, "#41 elsewhere", "d")).toEqual({})
    expect(ledger.openReports(undefined, day)).toEqual([])
    expect(send(grokBot, "marketing", "hello", "e")).toMatchObject({
      note: expect.stringContaining("not taken as a report"),
    })
    expect(send(grokBot, "marketing", "#41 drafts", "f")).toMatchObject({
      note: expect.stringContaining("Taken as the report"),
    })
    expect(ledger.openReports(undefined, day)).toHaveLength(1)
  })

  it("caps messages for every connection, and keeps nothing past the cap", () => {
    const ledger = newLedger()
    for (let i = 0; i < CLIENT_CALLS_PER_DAY.message_bot; i++) {
      takeMessage(ledger, grokBot, "ops", "x", `k${i}`, day)
    }
    expect(
      takeMessage(ledger, grokBot, "marketing", "#41 late", "z", day)
    ).toMatchObject({ refused: expect.stringContaining("capped") })
    expect(ledger.openReports(undefined, day)).toEqual([])
    expect(takeMessage(ledger, portal, "ops", "Billing review", "p", day)).toEqual({})
  })

  it("answers the queue to a list that holds the Marketing bot alone", async () => {
    const queue = { briefs: [], note: "n" }
    const read = async () => queue
    const ask = (client: { clientId: string; label: string; bots?: unknown }, marketing: string | null = "m1") =>
      answerQueue(newLedger(), client as typeof grokBot, marketing, read, day)
    expect(await ask(grokBot)).toBe(queue)
    for (const client of [grok, portal, { ...grokBot, bots: [] }, { ...grokBot, bots: ["o1"] }, { ...grokBot, bots: null }]) {
      expect(await ask(client)).toMatchObject({ code: "denied" })
    }
    expect(await ask(grokBot, null)).toMatchObject({ code: "denied" })
  })

  it("caps the queue, and hides why a read failed", async () => {
    const ledger = newLedger()
    const ask = (read: Parameters<typeof answerQueue>[3]) =>
      answerQueue(ledger, grokBot, "m1", read, day)
    expect(await ask(null)).toMatchObject({ code: "unavailable" })
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const failed = await ask(async () => {
      throw new Error("GitHub said secret things")
    })
    error.mockRestore()
    expect(failed).toMatchObject({ code: "unavailable" })
    expect(JSON.stringify(failed)).not.toMatch(/secret/)
    const read = async () => ({ briefs: [], note: "" })
    for (let i = 2; i < CLIENT_CALLS_PER_DAY.marketing_queue; i++) await ask(read)
    expect(await ask(read)).toMatchObject({ code: "rate_limited" })
  })
})
