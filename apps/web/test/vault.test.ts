import { describe, expect, it } from "vitest";
import type { Amount } from "../src/lib/amounts.ts";
import {
  dailyAllowance,
  expiryFromDays,
  inOfferOrder,
  isLinkableEndpoint,
  isLocalEndpoint,
  sessionEnd,
  sessionStatus,
  spentPercent,
  statusLabel,
} from "../src/lib/vault.ts";
import type { Session } from "../src/lib/vault.ts";
import { remaining } from "../src/screens/buyer/AppsCard.tsx";

const GRACE = 7_200n;
const NOW = 1_800_000_000n;
const DAY = Math.floor(Number(NOW) / 86_400);

function session(overrides: Partial<Session> = {}): Session {
  return {
    buyer: "0x1111111111111111111111111111111111111111",
    apiId: 1n,
    sessionKey: "0x2222222222222222222222222222222222222222",
    pricePerCall: 1_000n,
    expiresAt: NOW + 3_600n,
    revokedAt: 0n,
    closed: false,
    day: DAY,
    setAside: `0x${"ab".repeat(32)}`,
    spent: `0x${"cd".repeat(32)}`,
    dailyLimit: `0x${"ef".repeat(32)}`,
    dayCeiling: `0x${"01".repeat(32)}`,
    ...overrides,
  };
}

describe("what an app may use in a day", () => {
  const amounts = (setAside: Amount, spent: Amount, limit: Amount, ceiling: Amount) => {
    const row = session();
    const known = new Map([
      [row.setAside, setAside],
      [row.spent, spent],
      [row.dailyLimit, limit],
      [row.dayCeiling, ceiling],
    ]);
    return (at: number) => dailyAllowance(row, (handle) => known.get(handle) ?? "refused", at);
  };
  const now = Number(NOW);

  it("is what is left of today's share, and the whole of it again tomorrow", () => {
    const left = amounts(10_000n, 2_500n, 3_000n, 3_000n);
    expect(left(now)).toEqual({ limit: 3_000n, left: 500n });
    expect(left(now + 86_400)).toEqual({ limit: 3_000n, left: 3_000n });
  });

  it("is never more than what is left of the session", () => {
    expect(amounts(10_000n, 9_000n, 3_000n, 9_000n)(now + 86_400)).toEqual({ limit: 3_000n, left: 1_000n });
    expect(amounts(10_000n, 3_000n, 3_000n, 3_000n)(now)).toEqual({ limit: 3_000n, left: 0n });
  });

  it("is not there for a session with no daily limit, or before every number is", () => {
    expect(amounts(10_000n, 0n, 10_000n, 10_000n)(now)).toBeUndefined();
    expect(amounts(10_000n, 0n, 3_000n, "reading")(now)).toBeUndefined();
    expect(amounts("hidden", "hidden", "hidden", "hidden")(now)).toBeUndefined();
  });
});

describe("a session's end", () => {
  it("is the expiry when it was never revoked", () => {
    expect(sessionEnd({ expiresAt: 100n, revokedAt: 0n })).toBe(100n);
  });

  it("is the revocation when that came first", () => {
    expect(sessionEnd({ expiresAt: 100n, revokedAt: 40n })).toBe(40n);
  });

  it("stays at the expiry when the revocation is later, so a revoke cannot extend a session", () => {
    expect(sessionEnd({ expiresAt: 100n, revokedAt: 140n })).toBe(100n);
  });
});

describe("a session's status", () => {
  it("is live before the expiry", () => {
    expect(sessionStatus(session(), NOW, GRACE)).toEqual({ kind: "live", expiresAt: NOW + 3_600n });
  });

  it("settles for the whole grace after the expiry, not a moment less", () => {
    const expired = session({ expiresAt: NOW - 1n });
    expect(sessionStatus(expired, NOW, GRACE)).toEqual({
      kind: "settling",
      reason: "expired",
      settlesAt: NOW - 1n + GRACE,
    });
    // One second before the window closes it is still the seller's.
    expect(sessionStatus(expired, NOW - 2n + GRACE, GRACE).kind).toBe("settling");
  });

  it("becomes closeable the second the window passes", () => {
    const expired = session({ expiresAt: NOW - 1n });
    expect(sessionStatus(expired, NOW - 1n + GRACE, GRACE)).toEqual({ kind: "closeable" });
  });

  it("says revoked rather than expired when the buyer revoked it", () => {
    const revoked = session({ revokedAt: NOW - 10n });
    const status = sessionStatus(revoked, NOW, GRACE);
    expect(status).toEqual({ kind: "settling", reason: "revoked", settlesAt: NOW - 10n + GRACE });
  });

  it("is not live after a revoke that is newer than the clock here", () => {
    expect(sessionStatus(session({ revokedAt: NOW + 9n }), NOW, GRACE).kind).toBe("settling");
  });

  it("is closed once it has been closed, whatever the clock says", () => {
    expect(sessionStatus(session({ closed: true }), NOW, GRACE)).toEqual({ kind: "closed" });
    expect(sessionStatus(session({ closed: true, expiresAt: NOW + 10_000n }), NOW, GRACE)).toEqual({ kind: "closed" });
  });
});

describe("the status label", () => {
  it("names the deadline while a seller can still settle", () => {
    const label = statusLabel({ kind: "settling", reason: "revoked", settlesAt: 42n }, (at) => `at ${at}`);
    expect(label).toBe("Settling, the seller has until at 42");
  });

  it("never promises money back before the window has passed", () => {
    const label = statusLabel({ kind: "settling", reason: "expired", settlesAt: 42n }, () => "later");
    expect(label).not.toMatch(/balance/i);
  });
});

describe("linking an endpoint", () => {
  it("links plain https", () => {
    expect(isLinkableEndpoint("https://seller.example/rpc")).toBe(true);
  });

  it("refuses everything that could run in the page", () => {
    // Registration is permissionless, so these are strings an attacker chooses.
    expect(isLinkableEndpoint("javascript:alert(1)")).toBe(false);
    expect(isLinkableEndpoint("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isLinkableEndpoint("http://seller.example")).toBe(false);
    expect(isLinkableEndpoint("not a url")).toBe(false);
    expect(isLinkableEndpoint("")).toBe(false);
  });
});

describe("which listings an app can reach", () => {
  it("knows an address that means the seller's own machine", () => {
    for (const local of ["http://127.0.0.1:8787/rpc", "http://localhost:3000", "http://[::1]:8787", "not a url"]) {
      expect(isLocalEndpoint(local), local).toBe(true);
    }
    expect(isLocalEndpoint("https://nullfetch-seller.fly.dev/rpc")).toBe(false);
    expect(isLocalEndpoint("https://localhost.example")).toBe(false);
  });

  it("offers the reachable ones first, newest first, and leaves none out", () => {
    const local = "http://127.0.0.1:8787/rpc";
    const apis = [
      { apiId: 1n, endpoint: local },
      { apiId: 2n, endpoint: "https://a.example" },
      { apiId: 3n, endpoint: local },
      { apiId: 10n, endpoint: "https://b.example" },
    ];
    expect(inOfferOrder(apis).map((api) => api.apiId)).toEqual([10n, 2n, 3n, 1n]);
    expect(apis[0]?.apiId).toBe(1n);
  });
});

describe("an expiry in days", () => {
  it("adds whole days", () => {
    expect(expiryFromDays(7, 1_000n)).toBe(1_000n + 604_800n);
  });

  it("refuses anything that is not a positive whole number of days", () => {
    expect(() => expiryFromDays(0, 1_000n)).toThrow(RangeError);
    expect(() => expiryFromDays(-1, 1_000n)).toThrow(RangeError);
    expect(() => expiryFromDays(1.5, 1_000n)).toThrow(RangeError);
  });
});

describe("what is left on a session", () => {
  it("is the set-aside less what was spent", () => {
    expect(remaining(5_000n, 1_250n)).toBe(3_750n);
  });

  it("floors at zero rather than going negative", () => {
    // A settlement that landed between the two reads can put spent ahead for a moment. A negative
    // here would read as the buyer owing money.
    expect(remaining(5_000n, 5_000n)).toBe(0n);
    expect(remaining(5_000n, 9_000n)).toBe(0n);
  });

  it("says why it is not known when one of the two is not, and never guesses", () => {
    expect(remaining("waiting", 0n)).toBe("waiting");
    expect(remaining(5_000n, "waiting")).toBe("waiting");
    expect(remaining("hidden", "hidden")).toBe("hidden");
  });
});

describe("the bar that shows how much is spent", () => {
  it("has no length until both numbers are revealed, because its length is one of them", () => {
    expect(spentPercent("hidden", "hidden")).toBeUndefined();
    expect(spentPercent(5_000_000n, "waiting")).toBeUndefined();
    expect(spentPercent("waiting", 1n)).toBeUndefined();
  });

  it("measures spent against set aside, and stops at the end", () => {
    expect(spentPercent(5_000_000n, 3_214_000n)).toBe(64);
    expect(spentPercent(5_000_000n, 0n)).toBe(0);
    expect(spentPercent(5n, 9n)).toBe(100);
    expect(spentPercent(0n, 0n)).toBe(0);
  });

  it("keeps its precision at the top of a uint64", () => {
    expect(spentPercent(2n ** 64n - 1n, 2n ** 63n)).toBe(50);
  });
});
