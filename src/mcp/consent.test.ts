import { describe, expect, it } from "vitest"
import {
  LABEL_MAX,
  botsFrom,
  cappedLevel,
  grokRefusal,
  labelRefusal,
  looksLikePortal,
  portalRefusal,
  replacedLabels,
  suggestedLabel,
} from "./consent"

const PORTAL = { clientId: "os", label: "Cloudflare MCP Portal" }

describe("the consent label", () => {
  it("is refused when another grant has it, however it is written", () => {
    for (const label of [
      "Cloudflare MCP Portal",
      "cloudflare mcp portal",
      "Cloudflare  MCP-Portal",
      "CloudflareMCPPortal",
      "Cloudflare MCP PortaI", // a capital I
      "C1oudf1are MCP P0rtal",
    ]) {
      expect(labelRefusal(label, "new", [PORTAL])).toMatch(/already named/)
    }
    expect(labelRefusal("Grok Bot", "new", [PORTAL])).toBeNull()
  })

  it("lets a client reconnect under its own, whose grant it replaces", () => {
    expect(labelRefusal("Cloudflare MCP Portal", "os", [PORTAL])).toBeNull()
    expect(replacedLabels("os", [PORTAL])).toEqual(["Cloudflare MCP Portal"])
    expect(replacedLabels("new", [PORTAL])).toEqual([])
  })

  it("takes plain text only", () => {
    expect(labelRefusal("", "c", [])).toMatch(/Give the agent a name/)
    expect(labelRefusal("x".repeat(LABEL_MAX + 1), "c", [])).toMatch(/over/)
    for (const label of [
      "Сloudflare MCP Portal", // a Cyrillic С
      "Grok Bot]\nhi",
      "Grok​Bot",
      " Grok Bot",
      "---",
    ]) {
      expect(labelRefusal(label, "c", [])).toMatch(/plain letters/)
    }
    expect(labelRefusal("Claude Code (coworkers)", "c", [])).toBeNull()
  })

  it("starts from the client's name, cut to what is allowed", () => {
    expect(suggestedLabel("Cloudflare MCP Portal")).toBe(
      "Cloudflare MCP Portal"
    )
    expect(suggestedLabel("  [Claude] Code™ \n")).toBe("Claude CodeTM")
    expect(suggestedLabel("日本")).toBe("An agent")
    for (const name of ["-a-", "x".repeat(200), "a(b", "~!@#"]) {
      expect(labelRefusal(suggestedLabel(name), "c", [])).toBeNull()
    }
  })
})

describe("the names a policy trusts", () => {
  it("give Grok Bot's only to the Marketing bot alone, written exactly", () => {
    expect(grokRefusal("Grok Bot", ["m1"], "m1")).toBeNull()
    expect(grokRefusal("Claude Code", undefined, "m1")).toBeNull()
    for (const [label, list, marketing] of [
      ["Grok Bot", undefined, "m1"],
      ["Grok Bot", ["m1", "o1"], "m1"],
      ["Grok Bot", ["o1"], "m1"],
      ["Grok Bot", ["m1"], null],
      ["grok bot", ["m1"], "m1"],
      ["Gr0k-Bot", undefined, "m1"],
    ] as [string, string[] | undefined, string | null][]) {
      expect(grokRefusal(label, list, marketing), label).not.toBeNull()
    }
  })

  it("never give the portal's name to a grant limited to some bots", () => {
    for (const label of ["Cloudflare MCP Portal", "cloudflare mcp portaI"]) {
      expect(portalRefusal(label, ["m1"])).toMatch(/name of its own/)
      expect(portalRefusal(label, [])).toMatch(/name of its own/)
    }
    expect(portalRefusal("Cloudflare MCP Portal", undefined)).toBeNull()
    expect(portalRefusal("Grok Bot", ["m1"])).toBeNull()
  })

  it("say when a name passes for the portal's", () => {
    expect(looksLikePortal("Cloudflare MCP PortaI")).toBe(true)
    expect(looksLikePortal("Claude Code")).toBe(false)
  })
})

describe("the consent bot list", () => {
  const bots = [
    { id: "b1", name: "Ops" },
    { id: "b2", name: "Marketing" },
  ]
  const form = (reach: string | null, ...picked: string[]) => {
    const data = new FormData()
    if (reach !== null) data.set("reach", reach)
    for (const id of picked) data.append("bot", id)
    return data
  }

  it("is absent only for an explicit every bot", () => {
    expect(botsFrom(form("all"), bots)).toEqual({})
    expect(botsFrom(form("all", "b1"), bots)).toEqual({
      error: "You chose every bot and also ticked some. Choose one way.",
    })
    expect(botsFrom(form("some", "b2"), bots)).toEqual({ bots: ["b2"] })
    for (const reach of [null, "", "every"]) {
      expect(botsFrom(form(reach, "b2"), bots)).toEqual({
        error: "Choose which bots it may reach.",
      })
    }
    expect(botsFrom(form("some"), bots)).toEqual({
      error: "Choose at least one bot.",
    })
    expect(botsFrom(form("some", "b2", "gone"), bots)).toHaveProperty("error")
  })

  it("never manages bots", () => {
    expect(cappedLevel("manage", ["b2"])).toBe("act")
    expect(cappedLevel("act", ["b2"])).toBe("act")
    expect(cappedLevel("manage", undefined)).toBe("manage")
  })
})
