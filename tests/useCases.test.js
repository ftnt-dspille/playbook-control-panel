"use strict";
// Pure-core tests for the use-case wizard rules in widgetAssets/js/pcp.js: the
// declaration, the choice and its dependencies, the visibility filter, the
// activation plan, the status line and the worked NOC example. No Angular, no DOM.

const pcp = require("../widget/widgetAssets/js/pcp.js");
const NOC = require("../examples/noc-policy-request.readiness.json");

const PB_A = "11111111-1111-4111-8111-111111111111";

function decl(obj) {
  return pcp.readReadinessDecl({ _readiness: JSON.stringify(Object.assign({ v: 1 }, obj)) });
}

const UC = [
  { id: "A", label: "Core", summary: "", default: "on", requires: [], playbooks: ["Pb A"], schedules: [] },
  { id: "B", label: "Pull", summary: "", default: "off", requires: ["A"], playbooks: ["Pb B"], schedules: ["Sched B"] },
  { id: "C", label: "Feed", summary: "", default: "off", requires: [], playbooks: ["Pb C", "Pb A"], schedules: [] }
];
const useCases = pcp.normalizeUseCases(UC);

describe("normalizeUseCases", () => {
  test("drops a missing or repeated id, keeps the first, and defaults to on unless default is off", () => {
    const out = pcp.normalizeUseCases([
      { id: "A", label: "First" }, { id: "A", label: "Second" }, { id: "" }, { label: "no id" },
      { id: "B", default: "off" }, { id: "C", default: "on" }
    ]);
    expect(out.map((u) => u.id)).toEqual(["A", "B", "C"]);
    expect(out[0].label).toBe("First");
    expect(out.map((u) => u.defaultOn)).toEqual([true, false, true]);
  });

  test("requires keeps only known ids and never the use case itself", () => {
    const out = pcp.normalizeUseCases([{ id: "A", requires: ["A", "Z", "B"] }, { id: "B" }]);
    expect(out[0].requires).toEqual(["B"]);
  });

  test("a label defaults to the id; playbook names are trimmed and de-duplicated", () => {
    const out = pcp.normalizeUseCases([{ id: "X", playbooks: [" P ", "P", ""], schedules: [] }]);
    expect(out[0].label).toBe("X");
    expect(out[0].playbooks).toEqual(["P"]);
  });
});

describe("declaration carries use cases and tags", () => {
  test("readReadinessDecl passes useCases through and keeps connector tags", () => {
    const d = decl({
      useCases: UC,
      connectors: [{ name: "svc", useCase: ["B"], configs: [] }, { name: "other" }],
      checks: [{ id: "x", kind: "manual", label: "X", useCase: "C" }]
    });
    expect(d.useCases.map((u) => u.id)).toEqual(["A", "B", "C"]);
    expect(d.connectors[0].useCase).toEqual(["B"]);
    expect(d.connectors[1].useCase).toBeUndefined();
  });

  test("without useCases the declaration reads as before and every item stays visible", () => {
    const d = decl({ connectors: [{ name: "svc" }], checks: [{ id: "x", kind: "manual", label: "X" }] });
    expect(d.useCases).toEqual([]);
    const merged = pcp.mergeReadiness([{ playbook: { uuid: PB_A, stepUuid: "s" }, decl: d, state: {} }]);
    const items = pcp.expandReadiness(merged);
    expect(pcp.visibleItems(items, [], {})).toHaveLength(items.length);
    expect(items.every((it) => (it.ucs || []).length === 0)).toBe(true);
  });

  test("expandReadiness puts the tags on connector items and on declared checks", () => {
    const d = decl({ connectors: [{ name: "svc", useCase: ["B"] }], checks: [{ id: "x", kind: "manual", label: "X", useCase: ["C", "B"] }] });
    const items = pcp.expandReadiness(pcp.mergeReadiness([{ playbook: { uuid: PB_A, stepUuid: "s" }, decl: d, state: {} }]));
    expect(items.filter((i) => i.connector === "svc").every((i) => i.ucs.join() === "B")).toBe(true);
    expect(items.find((i) => i.id === "x").ucs).toEqual(["C", "B"]);
  });

  test("a connector with one untagged declaration is part of every set-up", () => {
    const a = decl({ connectors: [{ name: "svc", useCase: ["B"] }] });
    const b = decl({ connectors: [{ name: "svc" }] });
    const merged = pcp.mergeReadiness([
      { playbook: { uuid: PB_A, stepUuid: "s1" }, decl: a, state: {} },
      { playbook: { uuid: PB_A, stepUuid: "s2" }, decl: b, state: {} }
    ]);
    expect(merged.connectors[0].ucs).toBeUndefined();
  });

  test("merge takes the use cases, the home step and its saved choice from the first declaration that has them", () => {
    const withUc = decl({ useCases: UC });
    const plain = decl({ checks: [{ id: "x", kind: "manual", label: "X" }] });
    const merged = pcp.mergeReadiness([
      { playbook: { uuid: "p0", stepUuid: "s0" }, decl: plain, state: {} },
      { playbook: { uuid: PB_A, stepUuid: "s1" }, decl: withUc, state: {}, useCaseState: { chosen: ["A"] } }
    ]);
    expect(merged.useCases.map((u) => u.id)).toEqual(["A", "B", "C"]);
    expect(merged.useCaseHome).toEqual({ uuid: PB_A, stepUuid: "s1" });
    expect(merged.useCaseSaved).toEqual({ chosen: ["A"] });
  });
});

describe("choice and dependencies", () => {
  test("with nothing saved, the defaults apply (with what they require)", () => {
    expect(pcp.chosenIds(useCases, pcp.chosenFrom(useCases, null))).toEqual(["A"]);
  });

  test("a saved choice is closed over requires: a saved B brings A", () => {
    expect(pcp.chosenIds(useCases, pcp.chosenFrom(useCases, ["B"]))).toEqual(["A", "B"]);
  });

  test("turning B on turns A on; turning A off takes B with it and leaves C alone", () => {
    let ch = pcp.setUseCase(useCases, {}, "B", true);
    expect(pcp.chosenIds(useCases, ch)).toEqual(["A", "B"]);
    ch = pcp.setUseCase(useCases, Object.assign({ C: true }, ch), "A", false);
    expect(pcp.chosenIds(useCases, ch)).toEqual(["C"]);
  });

  test("turning off a use case that nothing requires leaves the others on", () => {
    const ch = pcp.setUseCase(useCases, { A: true, B: true, C: true }, "C", false);
    expect(pcp.chosenIds(useCases, ch)).toEqual(["A", "B"]);
  });
});

describe("visibility", () => {
  const items = [
    { id: "untagged" }, { id: "onlyB", ucs: ["B"] }, { id: "onlyC", ucs: ["C"] },
    { id: "unknownTag", ucs: ["Z"] }, { id: "BandC", ucs: ["B", "C"] }
  ];

  test("only items of chosen use cases (or untagged, or with an unknown tag) are shown", () => {
    const shown = pcp.visibleItems(items, useCases, { A: true }).map((i) => i.id);
    expect(shown).toEqual(["untagged", "unknownTag"]);
    const withB = pcp.visibleItems(items, useCases, { A: true, B: true }).map((i) => i.id);
    expect(withB).toEqual(["untagged", "onlyB", "unknownTag", "BandC"]);
  });

  test("with no use cases declared nothing is filtered", () => {
    expect(pcp.visibleItems(items, [], {})).toHaveLength(items.length);
  });
});

describe("activation plan", () => {
  const state = {
    playbooks: {
      "Pb A": { uuid: "ua", active: false }, "Pb B": { uuid: "ub", active: false },
      "Pb C": { uuid: "uc", active: true }
    },
    schedules: { "Sched B": { id: 9, enabled: false } }
  };

  test("with B chosen the plan turns on A and B's playbooks and the schedule, and says so in one line", () => {
    const plan = pcp.activationPlan(useCases, { A: true, B: true }, state);
    expect(plan.turnOn.playbooks.map((p) => p.name)).toEqual(["Pb A", "Pb B"]);
    expect(plan.turnOn.schedules.map((s) => s.name)).toEqual(["Sched B"]);
    expect(plan.text).toBe("Will turn on 2 playbooks and 1 schedule. Will turn off 1 playbook.");
  });

  test("a playbook the chosen set needs is never turned off, even when an unchosen use case names it", () => {
    const plan = pcp.activationPlan(useCases, { A: true }, { playbooks: { "Pb A": { uuid: "ua", active: true }, "Pb C": { uuid: "uc", active: true } }, schedules: {} });
    expect(plan.turnOff.playbooks.map((p) => p.name)).toEqual(["Pb C"]);
    expect(plan.turnOff.playbooks.some((p) => p.name === "Pb A")).toBe(false);
  });

  test("changing the mind switches off the unchosen playbooks and schedules that are on", () => {
    const on = { playbooks: { "Pb A": { uuid: "ua", active: true }, "Pb B": { uuid: "ub", active: true } },
      schedules: { "Sched B": { id: 9, enabled: true } } };
    const plan = pcp.activationPlan(useCases, { A: true }, on);
    expect(plan.turnOff.playbooks.map((p) => p.name)).toEqual(["Pb B"]);
    expect(plan.turnOff.schedules.map((s) => s.name)).toEqual(["Sched B"]);
    expect(plan.text).toBe("Nothing to turn on. Will turn off 1 playbook and 1 schedule.");
  });

  test("a name that is not on the box is listed as missing, not switched", () => {
    const plan = pcp.activationPlan(useCases, { A: true, B: true }, { playbooks: {}, schedules: {} });
    expect(plan.missing.playbooks).toEqual(["Pb A", "Pb B"]);
    expect(plan.missing.schedules).toEqual(["Sched B"]);
    expect(plan.turnOn.playbooks).toHaveLength(0);
  });

  test("planIsEmpty is true when nothing would change", () => {
    const on = { playbooks: { "Pb A": { uuid: "ua", active: true } }, schedules: {} };
    expect(pcp.planIsEmpty(pcp.activationPlan(useCases, { A: true }, on))).toBe(true);
  });
});

describe("activation check", () => {
  const item = pcp.activationItems(useCases).filter((i) => i.ucs[0] === "A")[0];

  test("passes when every playbook and schedule of the use case is on", () => {
    const r = pcp.evaluateCheap(item, { activation: { playbooks: { "Pb A": { uuid: "u", active: true } }, schedules: {} } });
    expect(r.state).toBe("pass");
  });

  test("fails with the count still off, and with the name when it is not on the box", () => {
    const off = pcp.evaluateCheap(item, { activation: { playbooks: { "Pb A": { uuid: "u", active: false } }, schedules: {} } });
    expect(off.state).toBe("fail");
    expect(off.detail).toBe("Off: 1 playbook");
    const gone = pcp.evaluateCheap(item, { activation: { playbooks: {}, schedules: {} } });
    expect(gone.detail).toBe("Not on this box: Pb A");
  });

  test("activation items only exist for use cases that name playbooks or schedules", () => {
    const ids = pcp.activationItems(pcp.normalizeUseCases([{ id: "Q" }, { id: "R", playbooks: ["x"] }])).map((i) => i.id);
    expect(ids).toEqual(["uc:R:activate"]);
  });
});

describe("status line and to-do list", () => {
  const items = [
    { id: "a1", ucs: ["A"], kind: "manual", label: "a1" },
    { id: "b1", ucs: ["B"], kind: "manual", label: "b1" }
  ];

  test("names the use cases that are ready and the ones not turned on", () => {
    const results = { a1: { state: "pass" }, b1: { state: "pass" } };
    const s = pcp.useCaseStatus(useCases, { A: true, B: true }, items, results);
    expect(s.text).toBe("Ready: Core, Pull. Not turned on: Feed");
    expect(s.open).toEqual([]);
  });

  test("a chosen use case with a check not yet passing is named as not ready yet", () => {
    const results = { a1: { state: "pass" }, b1: { state: "fail" } };
    const s = pcp.useCaseStatus(useCases, { A: true, B: true }, items, results);
    expect(s.ready).toEqual(["A"]);
    expect(s.open).toEqual(["B"]);
    expect(s.text).toBe("Ready: Core. Not ready yet: Pull. Not turned on: Feed");
  });

  test("an unchosen use case's failing checks never count", () => {
    const s = pcp.useCaseStatus(useCases, { A: true }, items, { a1: { state: "pass" }, b1: { state: "fail" } });
    expect(s.open).toEqual([]);
    expect(s.text).toBe("Ready: Core. Not turned on: Pull, Feed");
  });

  test("todoFor names the owner and the step in plain words", () => {
    const t = pcp.todoFor({ kind: "connector_action", connector: "servicenow", operation: "get_change" });
    expect(t.who).toBe("Connector administrator");
    expect(t.text).toMatch(/^servicenow must pass its check: get_change/);
    expect(pcp.todoFor({ kind: "manual", label: "Filled in" }).who).toBe("Operator");
  });
});

describe("saved choice on the Configuration step", () => {
  test("round-trips through the step arguments and keeps the other arguments", () => {
    const args = pcp.argsWithUseCaseState({ sase_group: "G1", _readiness: "{}" }, { chosen: ["A", "B"], by: "tester", at: "2026-12-17" });
    expect(args.sase_group).toBe("G1");
    expect(pcp.readUseCaseState(args)).toEqual({ chosen: ["A", "B"], by: "tester", at: "2026-12-17" });
  });

  test("a step with no saved choice reads as null", () => {
    expect(pcp.readUseCaseState({ sase_group: "G1" })).toBeNull();
  });

  test("the nested variables container is the one written", () => {
    const args = pcp.argsWithUseCaseState({ variables: { x: 1 } }, { chosen: ["A"] });
    expect(JSON.parse(args.variables._use_cases_state).chosen).toEqual(["A"]);
    expect(args._use_cases_state).toBeUndefined();
  });
});

describe("worked NOC example declaration", () => {
  const d = pcp.readReadinessDecl({ _readiness: JSON.stringify(NOC) });
  const merged = pcp.mergeReadiness([{ playbook: { uuid: PB_A, stepUuid: "s" }, decl: d, state: {} }]);
  const all = pcp.activationItems(d.useCases).concat(pcp.expandReadiness(merged));
  const visible = (chosen) => pcp.visibleItems(all, d.useCases, chosen).map((i) => i.id);

  test("declares five use cases A to E, with A on by default and the rest off", () => {
    expect(d.useCases.map((u) => u.id)).toEqual(["A", "B", "C", "D", "E"]);
    expect(pcp.chosenIds(d.useCases, pcp.defaultChoice(d.useCases))).toEqual(["A"]);
  });

  test("only A: no ServiceNow, no TAXII and no pull schedule is asked for or counted", () => {
    const ids = visible({ A: true });
    expect(ids.filter((id) => /servicenow/.test(id))).toEqual([]);
    expect(ids).not.toContain("taxii-server");
    expect(ids).toContain("conn:fortinet-fortimanager-json-rpc:config");
    expect(ids).toContain("uc:A:activate");
    expect(ids.filter((id) => /^uc:(B|C|D|E):/.test(id))).toEqual([]);
  });

  test("turning B on brings A and the ServiceNow checks, and never the TAXII ones", () => {
    const ids = visible(pcp.setUseCase(d.useCases, {}, "B", true));
    expect(ids).toContain("conn:servicenow:config");
    expect(ids).toContain("uc:B:activate");
    expect(ids).not.toContain("taxii-server");
  });

  test("a collection reference expands to that collection's playbooks for the plan", () => {
    const resolved = pcp.resolveCollectionRefs(d.useCases, { "00 - Policy Request Automation": ["Pb 1", "Pb 2"] });
    const plan = pcp.activationPlan(resolved, { A: true }, { playbooks: {}, schedules: {} });
    expect(plan.missing.playbooks).toEqual(["Pb 1", "Pb 2"]);
    expect(pcp.collectionRefNames(d.useCases)).toContain("NOC Firewall Rule Change");
  });

  test("an unknown collection stays as its reference, so the plan lists it as missing", () => {
    const resolved = pcp.resolveCollectionRefs(d.useCases, {});
    const plan = pcp.activationPlan(resolved, { A: true }, { playbooks: {}, schedules: {} });
    expect(plan.missing.playbooks).toEqual(["collection:00 - Policy Request Automation"]);
  });
});

describe("overview declaration", () => {
  test("normalizeOverview keeps well-formed metrics, actions and steps and drops the rest", () => {
    const o = pcp.normalizeOverview({
      metrics: [{ label: "Open", module: "things", filters: [{ field: "state.itemValue", value: "Open" }, { field: "x" }], tone: "warn" },
        { label: "no module" }, { module: "things" }],
      actions: ["Pb One", { playbook: "Pb Two", label: "Go" }, { label: "no playbook" }],
      steps: [{ title: "Do it", text: "now", tab: "runs" }, { title: "Odd tab", tab: "nope" }, { text: "no title" }]
    });
    expect(o.metrics).toEqual([{ label: "Open", module: "things", filters: [{ field: "state.itemValue", operator: "eq", value: "Open" }], tone: "warn" }]);
    expect(o.actions).toEqual([{ playbook: "Pb One", label: "Pb One" }, { playbook: "Pb Two", label: "Go" }]);
    expect(o.steps).toEqual([{ title: "Do it", text: "now", tab: "runs" }, { title: "Odd tab", text: "", tab: "" }]);
  });

  test("an empty or missing overview is null, so the use case adds no tab", () => {
    expect(pcp.normalizeOverview(undefined)).toBeNull();
    expect(pcp.normalizeOverview({ metrics: [], actions: [], steps: [] })).toBeNull();
  });

  test("overviewCards lists only the chosen use cases that have one, and metricQuery is just the filters", () => {
    const ucs = pcp.normalizeUseCases([
      { id: "A", overview: { actions: ["P"] } }, { id: "B", overview: { actions: ["Q"] } }, { id: "C" }]);
    expect(pcp.overviewCards(ucs, { A: true, C: true }).map((u) => u.id)).toEqual(["A"]);
    expect(pcp.metricQuery({ filters: [{ field: "f", operator: "eq", value: 1 }] })).toEqual({ logic: "AND", filters: [{ field: "f", operator: "eq", value: 1 }] });
  });
});
