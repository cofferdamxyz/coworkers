import type { OAuthResourceContext } from "@cloudflare/workers-oauth-provider"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { callerOf } from "./scopes"
import type { McpProps } from "./scopes"

/**
 * Cofferdam (workspace decision 0097): the consent page end to end over the
 * real OAuth library, with an in-memory store: what a grant carries is what
 * the founder set, and a refused form grants nothing.
 */
const kv = new Map<string, string>()

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {},
  WorkerEntrypoint: class {},
  env: {},
}))
vi.mock("./server", () => ({
  // Echo the caller a request reaches the operations as.
  serveMcp: async (
    _request: Request,
    _env: unknown,
    ctx: OAuthResourceContext<McpProps>
  ) => Response.json(callerOf(ctx.props, ctx.auth)),
}))
vi.mock("./oauth-store", () => ({
  oauthKv: () => ({
    get: async (key: string, options?: string | { type?: string }) => {
      const value = kv.get(key) ?? null
      const type = typeof options === "string" ? options : options?.type
      return value !== null && type === "json" ? JSON.parse(value) : value
    },
    put: async (key: string, value: string) => void kv.set(key, value),
    delete: async (key: string) => void kv.delete(key),
    list: async ({ prefix = "" }: { prefix?: string } = {}) => ({
      keys: [...kv.keys()]
        .filter((name) => name.startsWith(prefix))
        .map((name) => ({ name })),
      list_complete: true,
    }),
  }),
}))
vi.mock("@/lib/auth", () => ({
  Unauthorized: class extends Error {},
  identify: async () => ({ id: "founder" }),
}))

const { handleOAuthRequest, oauthApi } = await import("./oauth")

const ORIGIN = "https://bots.example"
const REDIRECT = "https://portal.example/callback"
const env = {
  UserHub: {
    getByName: () => ({
      listBots: async () => [
        { id: "o1", name: "Ops" },
        { id: "m1", name: "Marketing <b>" },
      ],
      presetBot: async () => "m1",
    }),
  },
} as unknown as Env
const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
  props: {},
} as unknown as ExecutionContext

const request = async (path: string, init?: RequestInit) => {
  const res = await handleOAuthRequest(
    new Request(`${ORIGIN}${path}`, init),
    env,
    ctx
  )
  if (!res) throw new Error(`no answer for ${path}`)
  return res
}

async function register(name = "Cloudflare MCP Portal") {
  const res = await request("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  })
  return ((await res.json()) as { client_id: string }).client_id
}

const VERIFIER = "v".repeat(64)
async function challenge() {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(VERIFIER)
  )
  return Buffer.from(digest).toString("base64url")
}

const cookies = (res: Response) =>
  res.headers
    .getSetCookie()
    .filter((c) => !/max-age=0/i.test(c))
    .map((c) => c.split(";")[0])
    .join("; ")
const handleIn = (html: string) =>
  /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? ""

async function open(clientId: string) {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: "coworkers.read",
    state: "s",
    code_challenge: await challenge(),
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  })
  const res = await request(`/oauth/authorize?${query}`)
  return { res, html: await res.text(), cookie: cookies(res) }
}

function submit(
  handle: string,
  cookie: string,
  fields: Record<string, string | string[]>
) {
  const body = new URLSearchParams({ handle, decision: "approve" })
  for (const [key, value] of Object.entries(fields)) {
    for (const v of [value].flat()) body.append(key, v)
  }
  return request("/oauth/authorize", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie,
      origin: ORIGIN,
    },
    body,
  })
}

/** Trade the code for a token and see the caller `/mcp` gets. */
async function callerFrom(clientId: string, res: Response) {
  expect(res.status).toBe(302)
  const code = new URL(res.headers.get("location")!).searchParams.get("code")!
  const token = await request("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: VERIFIER,
      resource: `${ORIGIN}/mcp`,
    }),
  })
  const { access_token } = (await token.json()) as { access_token: string }
  const echoed = await request("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${access_token}` },
  })
  return echoed.json()
}

async function connect(
  name: string,
  fields: Record<string, string | string[]>
) {
  const clientId = await register(name)
  const page = await open(clientId)
  const res = await submit(handleIn(page.html), page.cookie, fields)
  return { clientId, res }
}

const grants = async () =>
  (await oauthApi(env, ORIGIN).listUserGrants("founder")).items

beforeEach(() => kv.clear())

describe("the consent page", () => {
  it("offers the client's name, every bot, and escapes both", async () => {
    const { html, res } = await open(await register("Portal"))
    expect(res.headers.get("x-frame-options")).toBe("DENY")
    expect(html).toContain('name="label" value="Portal"')
    // Neither choice is made for the founder.
    expect(html).toContain('name="reach" value="all" required>')
    expect(html).toContain('name="reach" value="some" required>')
    expect(html).toContain("Marketing &#60;b&#62;")
    expect(html).not.toContain("<b>")
  })

  it("grants every bot without a list, as before", async () => {
    const { clientId, res } = await connect("Cloudflare MCP Portal", {
      level: "act",
      label: "Cloudflare MCP Portal",
      reach: "all",
    })
    expect(await callerFrom(clientId, res)).toEqual({
      kind: "client",
      clientId,
      level: "act",
      label: "Cloudflare MCP Portal",
    })
  })

  it("grants the label and the list the founder set, and never Manage", async () => {
    const { clientId, res } = await connect("Cloudflare MCP Portal", {
      level: "manage",
      label: "Grok Bot",
      reach: "some",
      bot: "m1",
    })
    expect(await callerFrom(clientId, res)).toEqual({
      kind: "client",
      clientId,
      level: "act",
      label: "Grok Bot",
      bots: ["m1"],
    })
    expect((await grants())[0].metadata).toMatchObject({
      label: "Grok Bot",
      bots: ["Marketing <b>"],
    })
  })

  it("refuses another grant's label, grants nothing, and takes the next try", async () => {
    await connect("Cloudflare MCP Portal", {
      level: "act",
      label: "Cloudflare MCP Portal",
      reach: "all",
    })
    const { clientId, res } = await connect("Cloudflare MCP Portal", {
      level: "act",
      label: "cloudflare mcp portal",
      reach: "some",
      bot: "m1",
    })
    expect(res.status).toBe(400)
    expect(await grants()).toHaveLength(1)
    const html = await res.text()
    expect(html).toContain("already named")
    expect(html).toContain('name="bot" value="m1" checked')
    const again = await submit(handleIn(html), cookies(res), {
      level: "act",
      label: "Grok Bot",
      reach: "some",
      bot: "m1",
    })
    expect(await callerFrom(clientId, again)).toMatchObject({
      label: "Grok Bot",
      bots: ["m1"],
    })
    expect(await grants()).toHaveLength(2)
  })

  it.each([
    ["no reach", { label: "A" }],
    ["an empty list", { label: "A", reach: "some" }],
    ["a bot that is gone", { label: "A", reach: "some", bot: ["m1", "x"] }],
    ["every bot with one ticked", { label: "A", reach: "all", bot: "m1" }],
    ["a wide Grok Bot", { label: "Grok Bot", reach: "all" }],
    ["a Grok Bot with two", { label: "Grok Bot", reach: "some", bot: ["m1", "o1"] }],
    ["no label", { reach: "all" }],
    ["a label that forges the message line", { label: "A]\nB", reach: "all" }],
  ])("refuses %s, granting nothing", async (_what, fields) => {
    const { res } = await connect("Agent", { level: "act", ...fields })
    expect(res.status).toBe(400)
    expect(await grants()).toEqual([])
  })

  it("warns on a name the Ops bot trusts, whoever asks for it", async () => {
    expect((await open(await register())).html).toContain("The Ops bot reads")
    expect((await open(await register("Agent"))).html).not.toContain("The Ops bot reads")
  })

  // Cofferdam (2026-12-08): the portal registers one client for both of its
  // entries, so the Grok Bot's consent came from the OS's own client.
  it("refuses the portal's name to its own client's limited grant, and keeps the OS's", async () => {
    const { clientId } = await connect("Cloudflare MCP Portal", {
      level: "act",
      label: "Cloudflare MCP Portal",
      reach: "all",
    })
    const page = await open(clientId)
    const res = await submit(handleIn(page.html), page.cookie, {
      level: "act",
      label: "Cloudflare MCP Portal",
      reach: "some",
      bot: "m1",
    })
    expect(res.status).toBe(400)
    expect(await res.text()).toContain("name of its own")
    expect((await grants()).map((g) => g.metadata.label)).toEqual([
      "Cloudflare MCP Portal",
    ])
  })

  it("says what the same client's consent replaces", async () => {
    const { clientId, res } = await connect("Portal", {
      level: "act",
      label: "Portal",
      reach: "all",
    })
    expect(res.status).toBe(302)
    const { html } = await open(clientId)
    expect(html).toContain("Connecting replaces <strong>Portal</strong>")
  })
})
