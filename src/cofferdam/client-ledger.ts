/**
 * What the hub keeps about outside agents for decision 0097: each client's
 * calls per UTC day, against the caps; the reports the company Grok Bot sent
 * the Marketing bot, so what is filed on an issue is what arrived; and each
 * brief the Marketing bot posted, so an approval covers the comment it was
 * given for and no other. In the hub's SQLite.
 */
import { CLIENT_CALLS_PER_DAY, GROK_REPORT_MAX } from "./config"

export type CappedCall = keyof typeof CLIENT_CALLS_PER_DAY

export interface GrokReport {
  id: string
  /** The issue number the report begins with. */
  issue: number
  text: string
  /** When it arrived, ISO. */
  receivedAt: string
}

/** Reports kept, filed or not: the oldest go first. */
const REPORTS_KEPT = 500
/** A report nobody filed by then is no longer offered. */
const REPORT_OPEN_MS = 14 * 86_400_000
/** A repeated report has the same words, whatever its white space. */
const words = (text: string) => text.trim().replace(/\s+/g, " ")

/**
 * The issue a report begins with ("#12 …", "Issue 12: …", "**Brief #12**"), or
 * null. A bare number is not one: "2026-12-01 digest", "3 new mentions".
 */
export function reportedIssue(text: string): number | null {
  const m =
    /^[\s*_[(]*(?:(?:brief|issue|report)\s+)?#(\d{1,7})(?!\d)/i.exec(text) ??
    /^[\s*_[(]*issue\s+(\d{1,7})(?!\d)/i.exec(text)
  const n = m ? Number(m[1]) : 0
  return n > 0 ? n : null
}

/** A brief as it was posted: the comment an approval may cover. */
export interface PostedBrief {
  commentId: number
  body: string
}

interface ReportRow extends Record<string, SqlStorageValue> {
  id: string
  issue: number
  text: string
  at: number
}

export class ClientLedger {
  constructor(private readonly sql: SqlStorage) {}

  init() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS cofferdam_client_calls (
      day TEXT NOT NULL,
      client TEXT NOT NULL,
      call TEXT NOT NULL,
      n INTEGER NOT NULL,
      PRIMARY KEY (day, client, call)
    )`)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS cofferdam_grok_reports (
      id TEXT PRIMARY KEY,
      issue INTEGER NOT NULL,
      text TEXT NOT NULL,
      at INTEGER NOT NULL,
      filed_at INTEGER
    )`)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS cofferdam_briefs (
      issue INTEGER PRIMARY KEY,
      comment_id INTEGER NOT NULL,
      body TEXT NOT NULL,
      at INTEGER NOT NULL
    )`)
  }

  /** Keep the newest brief posted on an issue. */
  keepBrief(issue: number, brief: PostedBrief, now = Date.now()) {
    this.sql.exec(
      `INSERT OR REPLACE INTO cofferdam_briefs (issue, comment_id, body, at)
       VALUES (?, ?, ?, ?)`,
      issue,
      brief.commentId,
      brief.body,
      now
    )
  }

  brief(issue: number): PostedBrief | null {
    const row = this.sql
      .exec<{ comment_id: number; body: string }>(
        "SELECT comment_id, body FROM cofferdam_briefs WHERE issue = ?",
        issue
      )
      .toArray()[0] as { comment_id: number; body: string } | undefined
    return row ? { commentId: row.comment_id, body: row.body } : null
  }

  /** When the newest report on an issue arrived, filed or not; or null. */
  lastReport(issue: number): number | null {
    const row = this.sql
      .exec<{ at: number | null }>(
        "SELECT MAX(at) AS at FROM cofferdam_grok_reports WHERE issue = ?",
        issue
      )
      .toArray()[0] as { at: number | null } | undefined
    return row?.at ?? null
  }

  /**
   * Count one call by this client today, or say why it may not be made. By
   * client and label: a portal may register one client for several grants,
   * and one agent's calls must not use up another's.
   */
  take(
    client: { clientId: string; label: string },
    call: CappedCall,
    now = Date.now()
  ): string | null {
    const day = new Date(now).toISOString().slice(0, 10)
    const key = JSON.stringify([client.clientId, client.label])
    const row = this.sql
      .exec<{ n: number }>(
        "SELECT n FROM cofferdam_client_calls WHERE day = ? AND client = ? AND call = ?",
        day,
        key,
        call
      )
      .toArray()[0] as { n: number } | undefined
    const cap = CLIENT_CALLS_PER_DAY[call]
    if ((row?.n ?? 0) >= cap) {
      return `${call} is capped at ${cap} calls a day for one connection, and today's are used. It opens again at 00:00 UTC.`
    }
    this.sql.exec(
      `INSERT INTO cofferdam_client_calls (day, client, call, n)
       VALUES (?, ?, ?, 1)
       ON CONFLICT (day, client, call) DO UPDATE SET n = n + 1`,
      day,
      key,
      call
    )
    this.sql.exec("DELETE FROM cofferdam_client_calls WHERE day < ?", day)
    return null
  }

  /** Keep a report as it arrived. A retry under the same id is kept once. */
  keepReport(id: string, text: string, now = Date.now()) {
    const issue = reportedIssue(text)
    if (issue === null || text.length > GROK_REPORT_MAX) return false
    this.sql.exec(
      `INSERT INTO cofferdam_grok_reports (id, issue, text, at)
       VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      id,
      issue,
      text,
      now
    )
    this.sql.exec(
      `DELETE FROM cofferdam_grok_reports WHERE id NOT IN
       (SELECT id FROM cofferdam_grok_reports ORDER BY at DESC LIMIT ?)`,
      REPORTS_KEPT
    )
    return true
  }

  /** Reports not filed yet, newest first: on one issue, or on all. */
  openReports(issue?: number, now = Date.now()): GrokReport[] {
    return this.sql
      .exec<ReportRow>(
        `SELECT id, issue, text, at FROM cofferdam_grok_reports
         WHERE filed_at IS NULL AND at > ? AND (? = 0 OR issue = ?)
         ORDER BY at DESC LIMIT 100`,
        now - REPORT_OPEN_MS,
        issue ?? 0,
        issue ?? 0
      )
      .toArray()
      .map((row) => ({
        id: row.id,
        issue: row.issue,
        text: row.text,
        receivedAt: new Date(row.at).toISOString(),
      }))
  }

  /** The unfiled report on this issue with exactly these words, or null. */
  findReport(issue: number, text: string, now = Date.now()): GrokReport | null {
    const wanted = words(text)
    return (
      this.openReports(issue, now).find((r) => words(r.text) === wanted) ?? null
    )
  }

  /** Reports being filed now, so two approvals of one file it once. */
  readonly #filing = new Set<string>()

  /** Take a report to file it. False when it is filed or being filed. */
  takeToFile(report: GrokReport, now = Date.now()): boolean {
    if (this.#filing.has(report.id)) return false
    if (!this.openReports(report.issue, now).some((r) => r.id === report.id)) {
      return false
    }
    this.#filing.add(report.id)
    return true
  }

  /** It was filed: it is done, with any other that has the same words. */
  filed(report: GrokReport, now = Date.now()) {
    for (const same of this.openReports(report.issue, now)) {
      if (same.id === report.id || words(same.text) === words(report.text)) {
        this.sql.exec(
          "UPDATE cofferdam_grok_reports SET filed_at = ? WHERE id = ?",
          now,
          same.id
        )
      }
    }
    this.#filing.delete(report.id)
  }

  /** Filing failed: the report is open as it was. */
  release(report: GrokReport) {
    this.#filing.delete(report.id)
  }
}
