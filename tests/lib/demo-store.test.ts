import { describe, expect, it } from "vitest";
import {
  completeDemoUnit,
  createDemoState,
  DEMO_STORAGE_KEY,
  fingerprintDemoState,
  hasMeaningfulDemoState,
  loadDemoState,
  mergeSetup,
  readDemoStateForMigration,
  saveDemoState,
} from "../../app/lib/demo-store";
import { flagshipRole } from "../../app/data/flagship-role";

describe("demo store", () => {
  it("exposes the unchanged v7 key and reads an exact migration snapshot without writing", () => {
    const original = mergeSetup(createDemoState(), {
      roleId: "ai-native-full-stack-engineer",
      level: "advanced",
      weeklyMinutes: 600,
      targetWeeks: 12,
    });
    const storage = {
      getItem(key: string) {
        expect(key).toBe("arc-demo-state-v1");
        return JSON.stringify(original);
      },
    };

    const result = readDemoStateForMigration(storage);

    expect(DEMO_STORAGE_KEY).toBe("arc-demo-state-v1");
    expect(result).toEqual({
      found: true,
      state: original,
      fingerprint: fingerprintDemoState(original),
    });
    if (result.found) {
      result.state.setup.weeklyMinutes = 30;
      expect(original.setup.weeklyMinutes).toBe(600);
    }
  });

  it("rejects absent, malformed, partial, and non-exact migration snapshots", () => {
    const valid = createDemoState();
    const cases = [
      null,
      "not-json",
      JSON.stringify({ ...valid, setup: { ...valid.setup, targetWeeks: 99 } }),
      JSON.stringify({ ...valid, extra: true }),
      JSON.stringify({ ...valid, setup: { ...valid.setup, extra: true } }),
    ];

    for (const raw of cases) {
      expect(readDemoStateForMigration({ getItem: () => raw })).toEqual({ found: false });
    }
  });

  it("distinguishes an untouched sample from meaningful local work", () => {
    expect(hasMeaningfulDemoState(createDemoState())).toBe(false);
    expect(hasMeaningfulDemoState(mergeSetup(createDemoState(), {
      ...createDemoState().setup,
      weeklyMinutes: 300,
    }))).toBe(true);
    expect(hasMeaningfulDemoState(completeDemoUnit(createDemoState(), flagshipRole.today))).toBe(true);
  });

  it("fingerprints the validated snapshot deterministically and detects migration-relevant changes", () => {
    const initial = createDemoState();
    const same = createDemoState();
    const setupChanged = mergeSetup(initial, {
      ...initial.setup,
      weeklyMinutes: 300,
    });
    const progressChanged = completeDemoUnit(initial, flagshipRole.today);

    expect(fingerprintDemoState(initial)).toBe(fingerprintDemoState(same));
    expect(fingerprintDemoState(setupChanged)).not.toBe(fingerprintDemoState(initial));
    expect(fingerprintDemoState(progressChanged)).not.toBe(fingerprintDemoState(initial));
    expect(fingerprintDemoState(initial)).toMatch(/^v1-[0-9a-f]{16}$/);
  });

  it("merges setup answers without erasing progress", () => {
    const state = completeDemoUnit(createDemoState(), flagshipRole.today);
    const next = mergeSetup(state, { roleId: flagshipRole.id, level: "beginner", weeklyMinutes: 420, targetWeeks: 18 });
    expect(next.completedUnitIds).toEqual([flagshipRole.today.id]);
    expect(next.setup.weeklyMinutes).toBe(420);
  });

  it("creates exactly one unverified compatibility proof for an idempotent completion", () => {
    const once = completeDemoUnit(createDemoState(), flagshipRole.today);
    const twice = completeDemoUnit(once, flagshipRole.today);
    expect(twice.completedUnitIds).toEqual([flagshipRole.today.id]);
    expect(twice.proofs).toHaveLength(1);
    expect(twice.proofs[0].kind).toBe("completion");
    expect(twice.proofs[0].verified).toBe(false);
  });

  it("still reads a persisted v7 completion whose verified flag is true", () => {
    const legacy = completeDemoUnit(createDemoState(), flagshipRole.today);
    legacy.proofs[0]!.verified = true;

    expect(loadDemoState({ getItem: () => JSON.stringify(legacy) }).proofs[0]?.verified)
      .toBe(true);
    expect(readDemoStateForMigration({ getItem: () => JSON.stringify(legacy) })).toMatchObject({
      found: true,
      state: { proofs: [{ verified: true }] },
    });
  });

  it("prevents stale tabs from replacing newer records without blocking first saves", () => {
    let stored: string | null = null;
    const storage = {
      getItem: () => stored,
      setItem: (_key: string, value: string) => { stored = value; },
    };
    const initial = createDemoState();
    expect(saveDemoState(initial, storage, initial)).toBe(true);
    const newer = completeDemoUnit(initial, flagshipRole.today);
    expect(saveDemoState(newer, storage, initial)).toBe(true);
    const staleEdit = mergeSetup(initial, { ...initial.setup, weeklyMinutes: 180 });
    expect(saveDemoState(staleEdit, storage, initial)).toBe(false);
    expect(loadDemoState(storage)).toEqual(newer);
    expect(readDemoStateForMigration(storage)).toMatchObject({ found: true, state: newer });
  });

  it("reports whether device storage accepted a write", () => {
    expect(saveDemoState(createDemoState(), { setItem() {} })).toBe(true);
    const storage = { setItem() { throw new Error("storage unavailable"); } };
    expect(saveDemoState(createDemoState(), storage)).toBe(false);
  });

  it("falls back to safe defaults when persisted JSON has the wrong shapes", () => {
    const state = loadDemoState({
      getItem: () => JSON.stringify({
        setup: {},
        completedUnitIds: "bad",
        proofs: [{ bad: true }],
      }),
    });

    expect(state.setup).toEqual(createDemoState().setup);
    expect(state.completedUnitIds).toEqual([]);
    expect(state.proofs).toEqual([]);
  });

  it("merges valid persisted fields and retains only valid progress", () => {
    const state = loadDemoState({
      getItem: () => JSON.stringify({
        setup: {
          roleId: "data-product-manager",
          level: "advanced",
          weeklyMinutes: 600,
          targetWeeks: 53,
        },
        completedUnitIds: ["unit-one", "", 9],
        proofs: [
          {
            id: "proof-local-completion",
            title: "A local completion",
            kind: "completion",
            skillIds: ["react"],
            verified: true,
          },
          {
            id: "proof-unit-one",
            title: "A verified deliverable",
            kind: "project",
            skillIds: ["product-thinking"],
            verified: true,
          },
          { id: "bad-proof", title: "Bad", kind: "invalid", skillIds: [], verified: true },
        ],
      }),
    });

    expect(state.setup).toEqual({
      roleId: "data-product-manager",
      level: "advanced",
      weeklyMinutes: 600,
      targetWeeks: 18,
    });
    expect(state.completedUnitIds).toEqual(["unit-one"]);
    expect(state.proofs).toEqual([
      {
        id: "proof-local-completion",
        title: "A local completion",
        kind: "completion",
        skillIds: ["react"],
        verified: true,
      },
      {
        id: "proof-unit-one",
        title: "A verified deliverable",
        kind: "project",
        skillIds: ["product-thinking"],
        verified: true,
      },
    ]);
  });
});
