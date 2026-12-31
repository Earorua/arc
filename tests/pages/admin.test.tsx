import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AdminPage, { AdminHealthView } from "../../app/admin/page";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const snapshot = {
  service: "degraded" as const,
  ai: { enabled: false, callsToday: 7, acceptedToday: 5, budgetUnitsToday: 5 },
  research: {
    queued: 1,
    researching: 0,
    validating: 1,
    ready: 2,
    needsReview: 1,
    failed: 1,
    reservedMicros: 1_200,
    settledMicros: 430,
    conservativeHoldMicros: 700,
  },
  migrations: { pending: 1, failed24h: 2, completed24h: 9 },
  failures: [{
    requestId: "00000000-0000-4000-8000-000000000009",
    route: "/api/workspace",
    code: "INTERNAL",
    occurredAt: "2026-07-28T00:00:00.000Z",
  }],
};

describe("Arc admin health view", () => {
  it.each([401, 403])("distinguishes login from missing permission (%s)", async status => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status })));
    render(<AdminPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent(status === 401 ? "Sign in to view site administration" : "This account does not have administrator access");
    expect(screen.getByRole("link", { name: status === 401 ? "Sign in and return" : "Back to home" })).toHaveAttribute("href", status === 401 ? "/sign-in?next=%2Fadmin&reauth=1" : "/");
  });
  it("distinguishes a personal daily exemption from shared spending and rate limits", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ health: snapshot, unlimitedDailyResearch: true })));
    render(<AdminPage />);
    expect(await screen.findByText(/No daily Research limit on your account/)).toHaveTextContent(/rate and site budget limits still apply/i);
  });

  it("labels the personal monthly allowance separately from the shared day and standard month", () => {
    const base = { limitMicros: 5_000_000, settledMicros: 1_000_000, reservedMicros: 0, availableMicros: 4_000_000, resetsAt: 123456 };
    const { container } = render(<AdminHealthView unlimitedDailyResearch snapshot={{ ...snapshot,
      researchBudget: { maximumMicros: 3_000_000, asOf: 1234, day: base, month: base,
        adminMonth: { ...base, limitMicros: 20_000_000, availableMicros: 19_000_000 } } }} />);
    expect(container).toHaveTextContent(/Your monthly balance.*\$19\.00.*\$20\.00/);
    expect(container).toHaveTextContent(/Standard monthly balance.*\$4\.00.*\$5\.00/);
    expect(container).toHaveTextContent(/shared daily/i);
  });

  it("shows a per-account limit and total spend without a shared monthly balance or false low-balance warning", () => {
    const base = { limitMicros: 5_000_000, settledMicros: 1_000_000, reservedMicros: 0, availableMicros: 4_000_000, resetsAt: 123456 };
    const { container } = render(<AdminHealthView unlimitedDailyResearch snapshot={{ ...snapshot,
      researchBudget: { maximumMicros: 3_000_000, asOf: 1234, day: base,
        month: { ...base, limitMicros: 20_000_000, availableMicros: 19_000_000 },
        perAccount: { standardLimitMicros: 5_000_000, siteSettledMicros: 9_250_000, siteReservedMicros: 3_000_000 } } }} />);
    expect(container).toHaveTextContent(/Your monthly balance.*\$19\.00.*\$20\.00/);
    expect(container).toHaveTextContent(/Standard monthly limit.*\$5\.00 per account/);
    expect(container).toHaveTextContent(/Site total.*\$9\.25 spent.*\$3\.00 reserved/i);
    expect(container).not.toHaveTextContent(/Standard monthly balance|share the standard monthly|budget is below/i);
    expect(container).toHaveTextContent(/Shared daily balance/);
  });

  it("shows exact spendable balances and UTC resets with a single per-run ceiling", () => {
    const { container } = render(<AdminHealthView snapshot={{ ...snapshot, researchBudget: {
      maximumMicros: 3_000_000, asOf: Date.parse("2026-12-30T12:00:00Z"),
      day: { limitMicros: 5_000_000, settledMicros: 1_081_998, reservedMicros: 0, availableMicros: 3_918_002, resetsAt: Date.parse("2026-12-31T00:00:00Z") },
      month: { limitMicros: 5_000_000, settledMicros: 1_508_619, reservedMicros: 1_000_000, availableMicros: 2_491_381, resetsAt: Date.parse("2027-01-01T00:00:00Z") },
    } }} />);
    expect(screen.getByRole("heading", { name: "Research budget" })).toBeVisible();
    expect(container).toHaveTextContent(/\$3\.00 per request/i);
    expect(container).toHaveTextContent(/Daily.*\$3\.918002.*\$5\.00/);
    expect(container).toHaveTextContent(/Monthly.*\$2\.491381.*\$5\.00/);
    expect(container).toHaveTextContent(/monthly budget.*below/i);
    expect(container).toHaveTextContent(/\$1\.00 reserved/);
    expect(container.querySelector('time[datetime="2026-12-31T00:00:00.000Z"]')).toBeVisible();
    expect(container.querySelector('time[datetime="2027-01-01T00:00:00.000Z"]')).toBeVisible();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows denominators, stage rates and reasons separately from the budget", () => {
    const { container } = render(<AdminHealthView snapshot={{ ...snapshot, researchQuality: {
      total: 5, ready: 4, measured: 4, seen: 20, removed: 3, attempts: 2, repaired: 1, blocked: 2,
      spentMicros: 600000, costs: 3, durationMs: 370000, timed: 2, asOf: 1797900000000,
      stages: [{ stage: "search", reached: 4, failed: 1 }], reasons: [{ reason: "no-approved-sources", count: 1 }],
    } }} />);
    expect(screen.getByRole("heading", { name: "Research quality" })).toBeVisible();
    for (const value of ["80%", "15%", "50%", "$0.20", "3m 05s", "25%", "No approved course sources",
      "4 of 5", "Last 7 days", "2 blocked"]) expect(container).toHaveTextContent(value);
  });

  it("does not show false zero rates when legacy jobs lack telemetry", () => {
    const { container } = render(<AdminHealthView snapshot={{ ...snapshot, researchQuality: {
      total: 1, ready: 1, measured: 0, seen: 0, removed: 0, attempts: 0, repaired: 0, blocked: 0,
      spentMicros: 0, costs: 0, durationMs: 0, timed: 0, asOf: 1797900000000, stages: [], reasons: [],
    } }} />);
    expect(container).toHaveTextContent("100%");
    expect(container).toHaveTextContent("No samples");
    expect(container).not.toHaveTextContent(/\$0\.00|\b0%|NaN|Infinity/);
  });

  it("separates raw generation, safe local changes and first-pass issues", () => {
    const { container } = render(<AdminHealthView snapshot={{ ...snapshot, researchQuality: {
      total: 2, ready: 2, measured: 2, seen: 20, removed: 3, attempts: 1, repaired: 1, blocked: 0,
      spentMicros: 600000, costs: 2, durationMs: 370000, timed: 2, asOf: 1797900000000, stages: [], reasons: [],
      firstPass: { runs: 2, direct: 1, found: 2, outlines: 2, covered: 1, activities: 12, adjusted: 2,
        accepted: 11, requested: 1, missing: 0, format: 1, resource: 0, timing: 0, rescheduled: 1, fields: { rubric: 1 } },
    } }} />);
    expect(screen.getByRole("heading", { name: "First-pass quality" })).toBeVisible();
    expect(container).toHaveTextContent("9 / 12");
    expect(container).toHaveTextContent("75%");
    expect(container).toHaveTextContent("91.7%");
    expect(container).toHaveTextContent("Scoring rubric");
    expect(container).toHaveTextContent("1 / 2");
  });

  it("shows five restrained read-only operational cards", () => {
    render(<AdminHealthView snapshot={snapshot} />);

    expect(screen.getByRole("heading", { name: "Service" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "AI switch" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Usage" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Migrations" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Recent failures" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("renders aggregates and sanitized request diagnostics only", () => {
    const { container } = render(<AdminHealthView snapshot={snapshot} />);
    expect(screen.getByText("7 calls / 5 accepted")).toBeInTheDocument();
    expect(screen.getByText("1 pending / 2 failed / 9 completed")).toBeInTheDocument();
    expect(container.textContent).toContain("/api/workspace");
    expect(container.textContent).not.toMatch(/email|user id|role description|proof text|credential/i);
  });
});
