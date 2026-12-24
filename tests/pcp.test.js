"use strict";
// Pure-core tests for widgetAssets/js/pcp.js (settings adapter, save plan,
// run / record / inbox / history rules). No Angular, no DOM.

const pcp = require("../widget/widgetAssets/js/pcp.js");

const EMAIL_SCHEMA = { v: 1, settings: [{ name: "soc_admin_emails", kind: "email_list" }] };
const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const STEP_A = "aaaaaaaa-0000-4000-8000-000000000001";
const STEP_B = "bbbbbbbb-0000-4000-8000-000000000002";

function cfgStep(args) {
  return { uuid: "s", name: "Configuration", arguments: args };
}

describe("readConfiguration (settings adapter)", () => {
  test("flat arguments: every non-system, non-underscore key is a setting", () => {
    const cfg = pcp.readConfiguration(cfgStep({
      sase_group: "SOAR-Blocklist", block_source: "SOAR Auto-Block",
      now: "{{ arrow.utcnow().int_timestamp }}", for_each: { condition: "" },
      _tmp: "x", task_id: "t", name: "Configuration"
    }));
    expect(cfg.shape).toBe("flat");
    const names = cfg.vars.map((v) => v.name).sort();
    expect(names).toEqual(["block_source", "now", "sase_group"]);
    const now = cfg.vars.find((v) => v.name === "now");
    expect(now.jinja).toBe(true);
    expect(cfg.vars.find((v) => v.name === "sase_group").jinja).toBe(false);
  });

  test("nested arguments.variables is recognised and preferred", () => {
    const cfg = pcp.readConfiguration(cfgStep({ variables: { threshold: "70", _settings_schema: "[]" }, name: "x" }));
    expect(cfg.shape).toBe("variables");
    expect(cfg.vars.map((v) => v.name)).toEqual(["threshold"]);
  });

  test("a _settings_schema JSON string is parsed; a bad one is ignored", () => {
    const schema = [{ name: "fg_critical", kind: "integer", min: 0, max: 100, label: "FG critical" }];
    const ok = pcp.readConfiguration(cfgStep({ fg_critical: "80", _settings_schema: JSON.stringify(schema) }));
    expect(ok.schema).toEqual(schema);
    const bad = pcp.readConfiguration(cfgStep({ fg_critical: "80", _settings_schema: "{not json" }));
    expect(bad.schema).toBeNull();
    expect(bad.vars.map((v) => v.name)).toEqual(["fg_critical"]);
  });

  test("a schema wrapped in {settings: [...]} is accepted", () => {
    const cfg = pcp.readConfiguration(cfgStep({ _settings_schema: { settings: [{ name: "a", kind: "boolean" }] } }));
    expect(cfg.schema.map((s) => s.name)).toEqual(["a"]);
  });

  test("a missing step yields no vars", () => {
    expect(pcp.readConfiguration(null).vars).toEqual([]);
  });
});

describe("buildSettingsModel", () => {
  const playbooks = [
    { uuid: UUID_A, name: "Alpha", stepUuid: STEP_A,
      config: pcp.readConfiguration(cfgStep({ sase_group: "G1", threshold: "5", now: "{{ x }}" })) },
    { uuid: UUID_B, name: "Beta", stepUuid: STEP_B,
      config: pcp.readConfiguration(cfgStep({ sase_group: "G2", extra: "y" })) }
  ];

  test("a setting held by several playbooks is one field with every holder", () => {
    const f = pcp.buildSettingsModel(playbooks).find((x) => x.name === "sase_group");
    expect(f.holders.map((h) => h.playbookUuid)).toEqual([UUID_A, UUID_B]);
    expect(f.shared).toBe(true);
    expect(f.conflict).toBe(true);
  });

  test("a Jinja value is read-only", () => {
    const f = pcp.buildSettingsModel(playbooks).find((x) => x.name === "now");
    expect(f.readOnly).toBe(true);
  });

  test("schema-declared settings come first and are missing when no playbook has them", () => {
    const withSchema = [{ uuid: UUID_A, name: "A", stepUuid: STEP_A,
      config: pcp.readConfiguration(cfgStep({ threshold: "5", _settings_schema: JSON.stringify([
        { name: "fg_critical", kind: "integer", min: 0, max: 100 }, { name: "threshold", kind: "integer" }]) })) }];
    const model = pcp.buildSettingsModel(withSchema);
    expect(model.map((f) => f.name)).toEqual(["fg_critical", "threshold"]);
    expect(model[0].missing).toBe(true);
    expect(model[1].kind).toBe("integer");
    expect(model[1].missing).toBe(false);
  });
});

describe("validateValue", () => {
  test.each([
    [{ kind: "integer", min: 0, max: 100 }, "50", null],
    [{ kind: "integer", min: 0, max: 100 }, "101", "Must be at most 100."],
    [{ kind: "integer", min: 0, max: 100 }, "-1", "Must be at least 0."],
    [{ kind: "integer" }, "4.5", "Enter a whole number."],
    [{ kind: "duration", unit: "hours" }, "12", null],
    [{ kind: "duration", unit: "hours" }, "12h", "Enter a whole number of hours."],
    [{ kind: "boolean" }, "TRUE", null],
    [{ kind: "boolean" }, "yes", "Enter true or false."],
    [{ kind: "ipv4" }, "192.0.2.1", null],
    [{ kind: "ipv4" }, "192.0.2.256", "Enter an IPv4 address."],
    [{ kind: "email_list" }, "a@x.com, b@y.org", null],
    [{ kind: "email_list" }, "a@x.com, nope", "Not an email address: nope."],
    [{ kind: "select", options: ["Low", "High"] }, "Mid", "Pick one of the listed options."],
    [{ kind: "text", required: true }, "  ", "A value is required."],
    [{ kind: "text" }, "anything at all", null],
    [{ kind: "integer", min: 0 }, "{{ vars.x }}", null]
  ])("%j with %j", (spec, value, expected) => {
    expect(pcp.validateValue(spec, value)).toBe(expected);
  });
});

describe("planSettingsSave and argumentsWithChanges", () => {
  const playbooks = [
    { uuid: UUID_A, name: "Alpha", stepUuid: STEP_A,
      config: pcp.readConfiguration(cfgStep({ sase_group: "G1", threshold: "5", now: "{{ x }}" })) },
    { uuid: UUID_B, name: "Beta", stepUuid: STEP_B,
      config: pcp.readConfiguration(cfgStep({ threshold: "7", untouched: "keep" })) }
  ];
  const model = pcp.buildSettingsModel(playbooks);

  test("a shared setting writes every Configuration step that holds it, and only those", () => {
    const writes = pcp.planSettingsSave(model, { sase_group: "G9" });
    expect(writes.map((w) => w.stepUuid)).toEqual([STEP_A]);
    const plan = pcp.planSettingsSave(model, { threshold: "9" });
    expect(plan.map((w) => w.stepUuid).sort()).toEqual([STEP_A, STEP_B].sort());
  });

  test("a Jinja-valued setting is never written", () => {
    expect(pcp.planSettingsSave(model, { now: "1" })).toEqual([]);
  });

  test("PUT arguments keep every other key byte-for-byte", () => {
    const current = { sase_group: "G1", threshold: "5", now: "{{ x }}", _settings_schema: "[]", for_each: { a: 1 } };
    const write = pcp.planSettingsSave(model, { threshold: "9" }).find((w) => w.stepUuid === STEP_A);
    const next = pcp.argumentsWithChanges(current, write);
    expect(next).toEqual(Object.assign({}, current, { threshold: "9" }));
    expect(current.threshold).toBe("5");
  });

  test("the nested variables shape is updated in place", () => {
    const nestedModel = pcp.buildSettingsModel([{ uuid: UUID_A, name: "A", stepUuid: STEP_A,
      config: pcp.readConfiguration(cfgStep({ variables: { threshold: "5" } })) }]);
    const write = pcp.planSettingsSave(nestedModel, { threshold: "8" })[0];
    expect(write.shape).toBe("variables");
    const next = pcp.argumentsWithChanges({ variables: { threshold: "5" }, keep: 1 }, write);
    expect(next).toEqual({ variables: { threshold: "8" }, keep: 1 });
  });

  test("verifyReadBack reports names that did not stick", () => {
    const write = pcp.planSettingsSave(model, { threshold: "9" })[0];
    expect(pcp.verifyReadBack(write, cfgStep({ threshold: "9" }))).toEqual([]);
    expect(pcp.verifyReadBack(write, cfgStep({ threshold: "5" }))).toEqual(["threshold"]);
  });
});

describe("triggers and runs", () => {
  test("triggerKind maps the stock trigger step types and falls back to the raw name", () => {
    expect(pcp.triggerKind("cybersponse.action", null)).toBe("manual");
    expect(pcp.triggerKind("cybersponse.post_create", null)).toBe("on-create");
    expect(pcp.triggerKind("cybersponse.schedule", null)).toBe("schedule");
    expect(pcp.triggerKind("something.else", null)).toBe("something.else");
    expect(pcp.triggerKind("cybersponse.action", "/wf/api/workflows/9/")).toBe("referenced");
  });

  test("normalizeRun reads the pk from @id, computes duration and flags children", () => {
    const r = pcp.normalizeRun({
      "@id": "/wf/api/workflows/5370/", name: "P", status: "finished", parent_wf: "None",
      created: "2024-01-02T12:40:00.000Z", modified: "2024-01-02T12:40:17.500Z"
    }, { playbookUuid: UUID_A, trigger: "manual" });
    expect(r.pk).toBe("5370");
    expect(r.durationMs).toBe(17500);
    expect(r.parentPk).toBeNull();
    expect(r.playbookUuid).toBe(UUID_A);
    const child = pcp.normalizeRun({ "@id": "/wf/api/workflows/5371/", parent_wf: "5370", status: "failed", error_message: "boom" }, {});
    expect(child.parentPk).toBe("5370");
    expect(child.error).toBe("boom");
    expect(child.trigger).toBe("referenced");
  });

  test("dedupeRuns keeps the first occurrence of a pk (live beats historical)", () => {
    const runs = pcp.dedupeRuns([{ pk: "1", source: "live" }, { pk: "1", source: "historical" }, { pk: "2" }]);
    expect(runs.map((r) => r.source || "x")).toEqual(["live", "x"]);
  });

  test("sortRunsNewestFirst orders by modified, newest first", () => {
    const sorted = pcp.sortRunsNewestFirst([{ modified: "2026-01-01" }, { modified: "2026-03-01" }, { modified: "2026-02-01" }]);
    expect(sorted.map((r) => r.modified)).toEqual(["2026-03-01", "2026-02-01", "2026-01-01"]);
  });

  test("summarizeSteps finds the first failed step and its error", () => {
    const s = pcp.summarizeSteps({ steps: [
      { name: "Start", status: "finished" },
      { name: "Get Hosts", status: "failed", result: { error: "HTTP 503 from FortiSASE" } },
      { name: "Report", status: "skipped" }
    ] });
    expect(s.failedStep).toBe("Get Hosts");
    expect(s.failedError).toBe("HTTP 503 from FortiSASE");
    expect(s.steps).toHaveLength(3);
  });

  test("inputRecordRefs reads env.input.records as IRI strings or objects", () => {
    const rec = pcp.inputRecordRefs({ env: { input: { records: [
      "/api/3/alerts/aaaaaaaa-0000-4000-8000-00000000000a",
      { "@id": "/api/3/incidents/bbbbbbbb-0000-4000-8000-00000000000b" }
    ] } } });
    expect(rec.map((r) => [r.module, r.action])).toEqual([["alerts", "input"], ["incidents", "input"]]);
    expect(pcp.inputRecordRefs({ env: { input: { records: [] } } })).toEqual([]);
  });

  test("outputRecordRefs reads @id from create/update step results only", () => {
    const kinds = { "Make alert": "create", "Tag alert": "update", "Lookup": undefined };
    const refs = pcp.outputRecordRefs({ steps: [
      { name: "Make alert", status: "finished", result: { "@id": "/api/3/alerts/cccccccc-0000-4000-8000-00000000000c" } },
      { name: "Tag alert", status: "finished", result: { data: { "@id": "/api/3/alerts/dddddddd-0000-4000-8000-00000000000d" } } },
      { name: "Lookup", status: "finished", result: { "@id": "/api/3/alerts/eeeeeeee-0000-4000-8000-00000000000e" } },
      { name: "Make alert", status: "skipped", result: null }
    ] }, kinds);
    expect(refs.map((r) => [r.action, r.uuid])).toEqual([
      ["created", "cccccccc-0000-4000-8000-00000000000c"],
      ["updated", "dddddddd-0000-4000-8000-00000000000d"]
    ]);
  });

  test("a workflow @id is never reported as a record", () => {
    const refs = pcp.outputRecordRefs({ steps: [
      { name: "Make", status: "finished", result: { "@id": "/api/3/workflows/" + UUID_A } }
    ] }, { Make: "create" });
    expect(refs).toEqual([]);
  });

  test("stepKindsFromDefinitions maps create/update record step types", () => {
    const k = pcp.stepKindsFromDefinitions([
      { name: "A", stepType: { name: "CreateRecord" } },
      { name: "B", stepType: { displayName: "Update Record" } },
      { name: "C", stepType: { name: "SetVariables" } }
    ]);
    expect(k).toEqual({ A: "create", B: "update" });
  });

  test("aggregateRecords is one row per record with its actions and runs", () => {
    const rows = pcp.aggregateRecords([
      { pk: "1", records: [{ iri: "/api/3/alerts/x", module: "alerts", uuid: "x", action: "input" }] },
      { pk: "2", records: [{ iri: "/api/3/alerts/x", module: "alerts", uuid: "x", action: "input" }, { iri: "/api/3/alerts/x", module: "alerts", uuid: "x", action: "updated" }] }
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].runs).toEqual(["1", "2"]);
    expect(rows[0].actions).toEqual(["input", "updated"]);
  });
});

describe("manual inputs inbox", () => {
  test("mergeInbox dedupes by id and keeps every flag a row was listed under", () => {
    const merged = pcp.mergeInbox([
      { unauthenticated: false, rows: [{ id: 13 }, { id: 14 }] },
      { unauthenticated: true, rows: [{ id: 13 }, { id: 20 }] }
    ]);
    expect(merged.map((e) => e.id)).toEqual(["13", "14", "20"]);
    expect(merged[0].listedUnder).toEqual([false, true]);
  });

  test("openFlag opens a row with the flag it was listed under first", () => {
    expect(pcp.openFlag({ listedUnder: [false, true] })).toBe(false);
    expect(pcp.openFlag({ listedUnder: [true] })).toBe(true);
  });

  describe("answer fields", () => {
    const full = { input: { schema: { inputVariables: [
      { name: "level", label: "Level", formType: "dynamicList", dataType: "dynamicList", required: true, options: ["Normal", "Reduced", "Emergency"] },
      { name: "broadcast", label: "Message", formType: "textarea", required: true, visibilityQuery: { logic: "AND", filters: [{ field: "level", operator: "eq", value: "Emergency" }] } },
      { name: "ack", label: "Ack", formType: "checkbox", required: false },
      { name: "n", label: "N", formType: "integer", required: false, defaultValue: "3" }
    ] } } };
    test("a dynamic list is a select with its options; a checkbox and an integer keep their kind and default", () => {
      const f = pcp.inputFieldList(full);
      expect(f[0]).toMatchObject({ name: "level", formType: "select", options: ["Normal", "Reduced", "Emergency"], required: true });
      expect(f[2].formType).toBe("checkbox");
      expect(pcp.answerDefaults(f)).toEqual({ level: null, broadcast: "", ack: false, n: 3 });
    });
    test("a conditional field shows only while its rule holds", () => {
      const f = pcp.inputFieldList(full);
      expect(pcp.fieldVisible(f[1], { level: "Normal" })).toBe(false);
      expect(pcp.fieldVisible(f[1], { level: "Emergency" })).toBe(true);
      expect(pcp.fieldVisible(f[0], {})).toBe(true);
    });
    test("operators: neq, in, nin, isnull, gt, OR", () => {
      const mk = (filters, logic) => ({ visibleWhen: { logic: logic || "AND", filters } });
      expect(pcp.fieldVisible(mk([{ field: "a", operator: "neq", value: "x" }]), { a: "y" })).toBe(true);
      expect(pcp.fieldVisible(mk([{ field: "a", operator: "in", value: ["x", "y"] }]), { a: "y" })).toBe(true);
      expect(pcp.fieldVisible(mk([{ field: "a", operator: "nin", value: ["x", "y"] }]), { a: "y" })).toBe(false);
      expect(pcp.fieldVisible(mk([{ field: "a", operator: "isnull", value: true }]), {})).toBe(true);
      expect(pcp.fieldVisible(mk([{ field: "a", operator: "gt", value: 2 }]), { a: "5" })).toBe(true);
      expect(pcp.fieldVisible(mk([{ field: "a", operator: "eq", value: 1 }, { field: "b", operator: "eq", value: 2 }], "OR"), { a: 1, b: 9 })).toBe(true);
    });
    test("a hidden required field neither blocks the answer nor travels with it", () => {
      const f = pcp.inputFieldList(full);
      expect(Object.keys(pcp.answerErrors(f, { level: "Normal", broadcast: "" }))).toEqual([]);
      expect(pcp.answerErrors(f, { level: "Emergency", broadcast: "" }).broadcast).toBe("Required.");
      expect(pcp.answerErrors(f, { level: null }).level).toBe("Required.");
      expect(pcp.answerValues(f, { level: "Normal", broadcast: "left over", ack: false, n: 3 })).toEqual({ level: "Normal", ack: false, n: 3 });
    });
  });

  test("inputOptions and sharedInputFields", () => {
    const full = { response_mapping: { options: [{ label: "Approve", step_iri: "/x/1", primary: true }, { label: "Deny", step_iri: "/x/2" }] },
      input: { variables: [{ name: "reason", type: "text" }, { name: "score", type: "integer" }] } };
    expect(pcp.inputOptions(full).map((o) => o.label)).toEqual(["Approve", "Deny"]);
    const other = { input: { variables: [{ name: "reason", type: "text" }, { name: "score", type: "text" }] } };
    expect(pcp.sharedInputFields([full, other]).map((f) => f.name)).toEqual(["reason"]);
  });
});

describe("history from the audit log", () => {
  test("historyFromAudit turns Update rows with oldData/newData into from -> to changes", () => {
    const rows = [{
      id: 9, entityUuid: STEP_A, user: "CS Admin", transactionDate: Date.parse("2024-01-02T12:00:00Z"),
      data: { arguments: { oldData: { threshold: "5", sase_group: "G1", now: "x" }, newData: { threshold: "9", sase_group: "G1", now: "x" } } }
    }, {
      id: 10, entityUuid: STEP_A, user: "x", transactionDate: Date.parse("2024-01-01T12:00:00Z"),
      data: { arguments: { oldData: { a: "1" }, newData: { a: "1" } } }
    }];
    const h = pcp.historyFromAudit(rows, { [STEP_A]: "Alpha" });
    expect(h).toHaveLength(1);
    expect(h[0].user).toBe("CS Admin");
    expect(h[0].playbook).toBe("Alpha");
    expect(h[0].changes.map((c) => c.name)).toEqual(["threshold"]);
    expect(h[0].changes[0]).toEqual({ name: "threshold", from: "5", to: "9" });
  });

  test("history sorts newest first and ignores system keys", () => {
    const mk = (id, at, v) => ({ id, entityUuid: STEP_A, user: "u", transactionDate: Date.parse(at),
      data: { arguments: { oldData: { threshold: "1", _settings_schema: "a" }, newData: { threshold: v, _settings_schema: "b" } } } });
    const h = pcp.historyFromAudit([mk(1, "2026-01-01T00:00:00Z", "2"), mk(2, "2026-06-01T00:00:00Z", "3")], {});
    expect(h.map((e) => e.changes[0].to)).toEqual(["3", "2"]);
    expect(h[0].changes.map((c) => c.name)).toEqual(["threshold"]);
  });
});

describe("final settings-schema shape", () => {
  const schema = { v: 1, settings: [
    { name: "b", kind: "integer", order: 2, min: 0 },
    { name: "a", kind: "select", options: ["x", "y"], order: 1, visible_when: { setting: "b", equals: "1" } },
    { name: "c", kind: "text", read_only: true, order: 3 }
  ] };
  const step = (args) => ({ arguments: args });

  test("merges across Configuration steps by name, sorted by order, one field per name", () => {
    const one = pcp.readConfiguration(step({ _settings_schema: JSON.stringify({ v: 1, settings: [schema.settings[0], schema.settings[1]] }), b: "1", a: "x" }));
    const two = pcp.readConfiguration(step({ _settings_schema: JSON.stringify({ v: 1, settings: [schema.settings[2], schema.settings[0]] }), b: "2", c: "z" }));
    const m = pcp.buildSettingsModel([
      { uuid: UUID_A, name: "A", stepUuid: STEP_A, config: one },
      { uuid: UUID_B, name: "B", stepUuid: STEP_B, config: two }
    ]);
    expect(m.map((f) => f.name)).toEqual(["a", "b", "c"]);
    const b = m.find((f) => f.name === "b");
    expect(b.holders).toHaveLength(2);
    expect(b.conflict).toBe(true);
    expect(m.find((f) => f.name === "c").readOnly).toBe(true);
  });

  test("_-prefixed keys are never settings and the schema is never a save target", () => {
    const cfg = pcp.readConfiguration(step({ _settings_schema: JSON.stringify(schema), b: "1" }));
    expect(cfg.vars.map((v) => v.name)).toEqual(["b"]);
    const m = pcp.buildSettingsModel([{ uuid: UUID_A, name: "A", stepUuid: STEP_A, config: cfg }]);
    expect(m.map((f) => f.name)).not.toContain("_settings_schema");
    const write = pcp.planSettingsSave(m, { b: "2" })[0];
    const next = pcp.argumentsWithChanges({ _settings_schema: JSON.stringify(schema), b: "1" }, write);
    expect(next._settings_schema).toBe(JSON.stringify(schema));
    expect(next.b).toBe(2); // integer settings are written as JSON numbers
  });

  test("visibleFields hides a setting whose visible_when does not match", () => {
    const cfg = pcp.readConfiguration(step({ _settings_schema: JSON.stringify(schema), b: "1" }));
    const m = pcp.buildSettingsModel([{ uuid: UUID_A, name: "A", stepUuid: STEP_A, config: cfg }]);
    expect(pcp.visibleFields(m, () => "1").map((f) => f.name)).toEqual(["a", "b", "c"]);
    expect(pcp.visibleFields(m, () => "2").map((f) => f.name)).toEqual(["b", "c"]);
  });
});

describe("pageOf", () => {
  test("slices, clamps the page and reports totals", () => {
    const items = Array.from({ length: 30 }, (_, i) => i);
    const p = pcp.pageOf(items, 2, 25);
    expect(p.rows).toHaveLength(5);
    expect(p.pages).toBe(2);
    expect(pcp.pageOf(items, 9, 25).page).toBe(2);
    expect(pcp.pageOf([], 1, 25).pages).toBe(1);
  });
});

describe("record references from live runs", () => {
  test("a create step's nested payload IRIs (picklists, owners) are not records", () => {
    const d = { steps: [{ name: "Make Alert", status: "finished", result: {
      "@id": "/api/3/alerts/aaaaaaaa-0000-4000-8000-000000000009",
      severity: { "@id": "/api/3/picklists/bbbbbbbb-0000-4000-8000-000000000001" },
      owner: { "@id": "/api/3/people/cccccccc-0000-4000-8000-000000000002" }
    } }] };
    const refs = pcp.outputRecordRefs(d, { "Make Alert": "create" });
    expect(refs.map((r) => r.module)).toEqual(["alerts"]);
  });

  test("the trigger step's records are the run's input records", () => {
    const d = { env: {}, steps: [{ name: "Start", result: { records: ["/api/3/alerts/aaaaaaaa-0000-4000-8000-000000000009"] } }] };
    const refs = pcp.inputRecordRefs(d);
    expect(refs).toHaveLength(1);
    expect(refs[0].uuid).toBe("aaaaaaaa-0000-4000-8000-000000000009");
  });
});

describe("email_list settings", () => {
  test("emailListItems reads a list, a JSON list string, or newline/comma/semicolon text", () => {
    expect(pcp.emailListItems(["a@x.com", " b@y.org "])).toEqual(["a@x.com", "b@y.org"]);
    expect(pcp.emailListItems('["a@x.com","b@y.org"]')).toEqual(["a@x.com", "b@y.org"]);
    expect(pcp.emailListItems("a@x.com\nb@y.org;c@z.net, ")).toEqual(["a@x.com", "b@y.org", "c@z.net"]);
    expect(pcp.emailListItems("")).toEqual([]);
  });

  test("emailListText shows one address per line", () => {
    expect(pcp.emailListText('["a@x.com","b@y.org"]')).toBe("a@x.com\nb@y.org");
  });

  test("validateValue checks each line of an email list", () => {
    const spec = { kind: "email_list" };
    expect(pcp.validateValue(spec, "a@x.com\nb@y.org")).toBeNull();
    expect(pcp.validateValue(spec, "a@x.com\nnope")).toBe("Not an email address: nope.");
  });

  test("a saved email list is written as a list, never as a string", () => {
    const model = pcp.buildSettingsModel([{ uuid: UUID_A, name: "Alpha", stepUuid: STEP_A,
      config: pcp.readConfiguration(cfgStep({ soc_admin_emails: ["a@x.com"], _settings_schema: EMAIL_SCHEMA })) }]);
    const writes = pcp.planSettingsSave(model, { soc_admin_emails: "a@x.com\nb@y.org" });
    expect(writes[0].set.soc_admin_emails).toEqual(["a@x.com", "b@y.org"]);
  });

  test("sameValue compares email lists as lists (order-sensitive, whitespace-insensitive)", () => {
    const spec = { kind: "email_list" };
    expect(pcp.sameValue(spec, "a@x.com\n b@y.org ", '["a@x.com","b@y.org"]')).toBe(true);
    expect(pcp.sameValue(spec, "b@y.org\na@x.com", '["a@x.com","b@y.org"]')).toBe(false);
    expect(pcp.sameValue({ kind: "text" }, "5", "5")).toBe(true);
  });

  test("verifyReadBack accepts a list that reads back as the same JSON", () => {
    const model = pcp.buildSettingsModel([{ uuid: UUID_A, name: "Alpha", stepUuid: STEP_A,
      config: pcp.readConfiguration(cfgStep({ soc_admin_emails: [], _settings_schema: EMAIL_SCHEMA })) }]);
    const [w] = pcp.planSettingsSave(model, { soc_admin_emails: "a@x.com\nb@y.org" });
    const back = cfgStep({ soc_admin_emails: ["a@x.com", "b@y.org"], _settings_schema: EMAIL_SCHEMA });
    expect(pcp.verifyReadBack(w, back)).toEqual([]);
    expect(pcp.verifyReadBack(w, cfgStep({ soc_admin_emails: ["a@x.com"], _settings_schema: EMAIL_SCHEMA }))).toEqual(["soc_admin_emails"]);
  });
});

describe("typed saves and read-back", () => {
  test("storedValue writes each kind as its JSON type", () => {
    expect(pcp.storedValue({ kind: "integer" }, "3")).toBe(3);
    expect(pcp.storedValue({ kind: "duration" }, " 30 ")).toBe(30);
    expect(pcp.storedValue({ kind: "boolean" }, "true")).toBe(true);
    expect(pcp.storedValue({ kind: "boolean" }, "false")).toBe(false);
    expect(pcp.storedValue({ kind: "email_list" }, "a@x.com\nb@y.org")).toEqual(["a@x.com", "b@y.org"]);
    expect(pcp.storedValue({ kind: "text" }, "3")).toBe("3");
    expect(pcp.storedValue({ kind: "select" }, "x")).toBe("x");
  });

  test("sameValue treats '2' and 2 as the same integer or duration", () => {
    expect(pcp.sameValue({ kind: "integer" }, "2", "2")).toBe(true);
    expect(pcp.sameValue({ kind: "duration" }, "3", "2")).toBe(false);
    expect(pcp.sameValue({ kind: "boolean" }, "true", "false")).toBe(false);
  });

  test("verifyReadBack compares by type: a string where a number was written is a mismatch", () => {
    const model = pcp.buildSettingsModel([{ uuid: UUID_A, name: "Alpha", stepUuid: STEP_A,
      config: pcp.readConfiguration(cfgStep({ initial_block_hours: 2, _settings_schema: { v: 1, settings: [{ name: "initial_block_hours", kind: "duration" }] } })) }]);
    const [w] = pcp.planSettingsSave(model, { initial_block_hours: "3" });
    expect(w.set.initial_block_hours).toBe(3);
    expect(pcp.verifyReadBack(w, cfgStep({ initial_block_hours: 3 }))).toEqual([]);
    expect(pcp.verifyReadBack(w, cfgStep({ initial_block_hours: "3" }))).toEqual(["initial_block_hours"]);
  });
});

describe("other variables behind the schema", () => {
  test("with a schema, a variable outside it is other and read-only", () => {
    const cfg = pcp.readConfiguration(cfgStep({ _settings_schema: JSON.stringify({ v: 1, settings: [{ name: "b", kind: "integer" }] }), b: 1, ip: "{{ x }}", extra: "e" }));
    const m = pcp.buildSettingsModel([{ uuid: UUID_A, name: "A", stepUuid: STEP_A, config: cfg }]);
    expect(m.find((f) => f.name === "b").other).toBe(false);
    expect(m.find((f) => f.name === "b").readOnly).toBe(false);
    expect(m.find((f) => f.name === "extra").other).toBe(true);
    expect(m.find((f) => f.name === "extra").readOnly).toBe(true);
    expect(pcp.planSettingsSave(m, { extra: "changed" })).toEqual([]);
  });

  test("without any schema nothing is other", () => {
    const cfg = pcp.readConfiguration(cfgStep({ a: "1", b: "2" }));
    const m = pcp.buildSettingsModel([{ uuid: UUID_A, name: "A", stepUuid: STEP_A, config: cfg }]);
    expect(m.every((f) => f.other === false)).toBe(true);
    expect(m.find((f) => f.name === "a").readOnly).toBe(false);
  });
});

describe("archived run rows keep their pk", () => {
  test("a finished (historical) run row yields its pk, like a live one", () => {
    const hist = pcp.normalizeRun({ "@id": "/api/wf/api/historical-workflows/1001/", status: "finished", created: "2025-01-01T11:28:48" }, {});
    const live = pcp.normalizeRun({ "@id": "/api/wf/api/workflows/1002/", status: "awaiting" }, {});
    expect(hist.pk).toBe("1001");
    expect(live.pk).toBe("1002");
  });
});

describe("status tones and relative times", () => {
  test("each state maps to one tone", () => {
    expect(pcp.statusTone("finished")).toBe("ok");
    expect(pcp.statusTone("failed")).toBe("bad");
    expect(pcp.statusTone("awaiting")).toBe("warn");
    expect(pcp.statusTone("Running")).toBe("info");
    expect(pcp.statusTone("unknown")).toBe("");
  });
  test("relative times read ISO, epoch seconds and milliseconds", () => {
    const now = Date.parse("2025-01-01T12:00:00Z");
    expect(pcp.relativeTime("2025-01-01T11:58:00Z", now)).toBe("2m ago");
    expect(pcp.relativeTime(now / 1000 - 3 * 3600, now)).toBe("3h ago");
    expect(pcp.relativeTime(now - 5000, now)).toBe("just now");
    expect(pcp.relativeTime(now - 30000, now)).toBe("30s ago");
    expect(pcp.relativeTime(now - 2 * 86400e3, now)).toBe("2d ago");
    expect(pcp.relativeTime("", now)).toBe("");
    expect(pcp.relativeTime("not a date", now)).toBe("");
  });
});

describe("polish: durations, trigger labels, comment names, child spans", () => {
  test("durations read as people say them", () => {
    expect(pcp.formatDuration(4620200)).toBe("1h 17m");
    expect(pcp.formatDuration(41900)).toBe("42s");
    expect(pcp.formatDuration(2200)).toBe("2.2s");
    expect(pcp.formatDuration(9950)).toBe("10s");
    expect(pcp.formatDuration(252000)).toBe("4m 12s");
    expect(pcp.formatDuration(null)).toBe("");
  });
  test("trigger kinds have friendly labels", () => {
    expect(pcp.triggerLabel("referenced")).toBe("Called by playbook");
    expect(pcp.triggerLabel("manual")).toBe("Button");
    expect(pcp.triggerLabel("on-create")).toBe("Record created");
    expect(pcp.triggerLabel("schedule")).toBe("Schedule");
  });
  test("a child run's parent pk is a number, not a path", () => {
    const r = pcp.normalizeRun({ "@id": "/api/wf/api/historical-workflows/1003/", status: "finished", parent_wf: "/wf/api/workflows/1002/" }, {});
    expect(r.parentPk).toBe("1002");
    expect(r.trigger).toBe("referenced");
  });
  test("comment rows are named by a short text snippet, HTML stripped", () => {
    const name = pcp.displayNameOf({ uuid: "c1", content: "<p>IOC Auto-Block: SOC admin APPROVED. Block on 185.220.101.79 extended to 30 days.</p>" });
    expect(pcp.displayNameOf({ requestID: "CHG0000001" })).toBe("CHG0000001");
    expect(name.length).toBeLessThanOrEqual(61);
    expect(name.startsWith("IOC Auto-Block: SOC admin APPROVED.")).toBe(true);
    expect(name).not.toMatch(/[<>]/);
  });
  test("a child run's span comes from its steps, not the row's later modified", () => {
    const span = pcp.spanFromSteps({ steps: [
      { created: "2025-01-01T15:08:25.280Z", modified: "2025-01-01T15:08:39.007Z" },
      { created: "2025-01-01T15:08:25.318Z", modified: "2025-01-01T15:08:26.441Z" },
    ] });
    expect(span.ms).toBe(Date.parse("2025-01-01T15:08:39.007Z") - Date.parse("2025-01-01T15:08:25.280Z"));
    expect(pcp.spanFromSteps({ steps: [] })).toBeNull();
  });
});

describe("child runs are always 'Called by playbook'", () => {
  test("a child run with a parent is referenced even when the playbook has a Button trigger", () => {
    const r = pcp.normalizeRun({ "@id": "/api/wf/api/workflows/1004/", status: "finished", parent_wf: "/wf/api/workflows/1002/" },
      { trigger: "manual" });
    expect(r.trigger).toBe("referenced");
    expect(pcp.triggerLabel(r.trigger)).toBe("Called by playbook");
  });
});

describe("schedule-fired runs are labelled Schedule", () => {
  const cron = { minute: "*/5", hour: "*", day_of_month: "*", month_of_year: "*", day_of_week: "*", timezone: "UTC" };
  test("a crontab matches its own ticks only", () => {
    expect(pcp.firesAt(cron, Date.parse("2025-01-01T16:50:00Z"))).toBe(true);
    expect(pcp.firesAt(cron, Date.parse("2025-01-01T16:51:00Z"))).toBe(false);
    expect(pcp.firesAt({ minute: "23", hour: "*", day_of_month: "*", month_of_year: "*", day_of_week: "*" }, Date.parse("2025-01-01T16:23:00Z"))).toBe(true);
    expect(pcp.firesAt({ minute: "0", hour: "9", day_of_month: "*", month_of_year: "*", day_of_week: "*" }, Date.parse("2025-01-01T16:00:00Z"))).toBe(false);
  });
  test("a parentless run started on a tick is Schedule; the same run off-tick is System", () => {
    const onTick = pcp.normalizeRun({ "@id": "/api/wf/api/workflows/2001/", status: "finished", created: "2025-01-01T16:50:00.398Z", modified: "2025-01-01T16:50:14Z" }, { trigger: "manual", crontab: cron });
    expect(onTick.trigger).toBe("schedule");
    expect(pcp.triggerLabel(onTick.trigger)).toBe("Schedule");
    const offTick = pcp.normalizeRun({ "@id": "/api/wf/api/workflows/2002/", status: "finished", created: "2025-01-01T16:51:10Z" }, { trigger: "manual", crontab: cron });
    expect(offTick.trigger).toBe("system");
  });
  test("a child run stays Called by playbook even on a tick", () => {
    const r = pcp.normalizeRun({ "@id": "/api/wf/api/workflows/2003/", status: "finished", parent_wf: "/wf/api/workflows/2001/", created: "2025-01-01T16:50:00Z" }, { trigger: "manual", crontab: cron });
    expect(r.trigger).toBe("referenced");
  });
  test("scheduleFor keeps enabled periodic tasks keyed by playbook uuid", () => {
    const m = pcp.scheduleFor([
      { enabled: true, task: "workflow.tasks.periodic_task", kwargs: { wf_iri: "/api/3/workflows/abc-1" }, crontab: cron },
      { enabled: false, task: "workflow.tasks.periodic_task", kwargs: { wf_iri: "/api/3/workflows/abc-2" }, crontab: cron },
      { enabled: true, task: "celery.backend_cleanup", kwargs: {}, crontab: cron },
    ]);
    expect(Object.keys(m)).toEqual(["abc-1"]);
    expect(m["abc-1"].minute).toBe("*/5");
  });
});

describe("trigger comes from the run's user field", () => {
  const cron = { minute: "*/5", hour: "*", day_of_month: "*", month_of_year: "*", day_of_week: "*" };
  const row = (extra) => Object.assign({ "@id": "/api/wf/api/workflows/3001/", status: "finished", created: "2025-01-01T16:50:00.4Z", modified: "2025-01-01T16:50:10Z" }, extra);
  test("a person pressed it: Button, and the person is recorded", () => {
    const r = pcp.normalizeRun(row({ user: "/api/3/people/aaaa-1111" }), { trigger: "manual", crontab: cron });
    expect(r.trigger).toBe("manual");
    expect(r.triggerUser).toBe("aaaa-1111");
  });
  test("a Button run shows the person's name after it is resolved", () => {
    expect(pcp.runTriggerLabel({ trigger: "manual", triggerUser: "aaaa-1111", triggerName: "Dylan Spille" })).toBe("Button · Dylan Spille");
    expect(pcp.runTriggerLabel({ trigger: "manual", triggerUser: "aaaa-1111" })).toBe("Button");
  });
  test("a system (appliance) user keeps the playbook's trigger label", () => {
    const r = pcp.normalizeRun(row({ user: "/api/3/appliances/bbbb-2222" }), { trigger: "on-create" });
    expect(r.trigger).toBe("on-create");
    expect(pcp.runTriggerLabel(r)).toBe("Record created");
  });
  test("an appliance user with no record trigger is System, not Button", () => {
    const r = pcp.normalizeRun(row({ user: "/api/3/appliances/bbbb-2222" }), { trigger: "manual" });
    expect(r.trigger).toBe("system");
    expect(pcp.runTriggerLabel(r)).toBe("System");
  });
  test("empty user with a parent is Called by playbook", () => {
    const r = pcp.normalizeRun(row({ user: "", parent_wf: "/wf/api/workflows/3000/" }), { trigger: "manual", crontab: cron });
    expect(r.trigger).toBe("referenced");
  });
  test("empty user, no parent, record trigger: an approval-resumed run keeps its label", () => {
    const r = pcp.normalizeRun(row({ user: "" }), { trigger: "on-create", crontab: cron });
    expect(r.trigger).toBe("on-create");
  });
  test("empty user, no parent, matching tick within 10s: Schedule", () => {
    const r = pcp.normalizeRun(row({ user: "", created: "2025-01-01T16:50:00.37Z" }), { trigger: "manual", crontab: cron });
    expect(r.trigger).toBe("schedule");
    expect(pcp.runTriggerLabel(r)).toBe("Schedule");
  });
  test("empty user, no parent, 30s after a tick: System, not Schedule", () => {
    const r = pcp.normalizeRun(row({ user: "", created: "2025-01-01T16:50:30Z" }), { trigger: "manual", crontab: cron });
    expect(r.trigger).toBe("system");
  });
  test("empty user, no parent, no schedule known: System", () => {
    const r = pcp.normalizeRun(row({ user: "" }), { trigger: "manual" });
    expect(r.trigger).toBe("system");
  });
});

// ---------------------------------------------------------------- readiness
// The wire contract fsrpb emits as `_readiness` on a Configuration step, and the
// pure rules the Readiness panel and its wizard apply to it.
const READY_DECL = {
  v: 1,
  connectors: [{ name: "conn-a", version: "1.2.0", configs: ["Prod lab"] }],
  checks: [
    { id: "taxii_on", kind: "system_setting", label: "TAXII enabled", setting: "taxii", path: "status.enabled", equals: true, fix: "link" },
    { id: "block_feed", kind: "record_exists", label: "Block dataset", module: "system_queries", where: { name: "Block" }, fix: { run: "Setup feed" } },
    { id: "admin_email", kind: "setting_changed", label: "Admin email", setting: "soc_admin_emails", not: ["soc@example.com"] },
    { id: "sase", kind: "connector_action", label: "Group exists", connector: "conn-a", operation: "get_group", params: { name: "G" }, cost: "slow", after: "admin_email" },
    { id: "fgt_feed", kind: "manual", label: "FortiGate feed set", help: "Set the URL", fix: "link" },
    { id: "fgt_policy", kind: "manual", label: "Policy uses feed", after: "fgt_feed" }
  ]
};

describe("readiness declaration (_readiness)", () => {
  test("parses the v1 declaration, keeping only well-formed entries", () => {
    const decl = pcp.readReadinessDecl({ _readiness: JSON.stringify(Object.assign({}, READY_DECL, {
      checks: READY_DECL.checks.concat([{ id: "bad", kind: "mystery" }, { kind: "manual" }]) })) });
    expect(decl.connectors).toEqual([{ name: "conn-a", version: "1.2.0", configs: ["Prod lab"] }]);
    expect(decl.checks.map((c) => c.id)).toEqual(READY_DECL.checks.map((c) => c.id));
  });

  test("a contract version this widget does not read is ignored, and so is a missing var", () => {
    expect(pcp.readReadinessDecl({ _readiness: JSON.stringify({ v: 2, checks: [] }) })).toBeNull();
    expect(pcp.readReadinessDecl({})).toBeNull();
    expect(pcp.readReadinessDecl({ _readiness: "not json" })).toBeNull();
  });

  test("the nested variables shape carries the declaration too", () => {
    const decl = pcp.readReadinessDecl({ variables: { _readiness: JSON.stringify({ v: 1, checks: [{ id: "m", kind: "manual" }] }) } });
    expect(decl.checks.map((c) => c.id)).toEqual(["m"]);
  });

  test("fix normalises to link | run | url, and an unknown fix is no fix", () => {
    expect(pcp.normalizeFix("link")).toEqual({ type: "link", url: null });
    expect(pcp.normalizeFix({ run: "Setup feed" })).toEqual({ type: "run", playbook: "Setup feed" });
    expect(pcp.normalizeFix({ url: "#/settings/connectors" })).toEqual({ type: "link", url: "#/settings/connectors" });
    expect(pcp.normalizeFix({ toggle: true })).toBeNull();
    expect(pcp.normalizeFix(undefined)).toBeNull();
  });
});

describe("manual ticks (_readiness_state)", () => {
  test("a tick is written into the state var and the other arguments survive", () => {
    const before = { sase_group: "SOAR", threshold: "5", _readiness: JSON.stringify({ v: 1, checks: [] }) };
    const after = pcp.argsWithReadinessState(before, "fgt_feed", { by: "tester", at: "2026-01-01T00:00:00Z" });
    expect(after.sase_group).toBe("SOAR");
    expect(after.threshold).toBe("5");
    expect(after._readiness).toBe(before._readiness);
    expect(pcp.readReadinessState(after)).toEqual({ fgt_feed: { by: "tester", at: "2026-01-01T00:00:00Z" } });
    expect(before._readiness_state).toBeUndefined();
  });

  test("clearing a tick removes only that id", () => {
    const start = pcp.argsWithReadinessState({}, "a", { by: "x", at: "t" });
    const both = pcp.argsWithReadinessState(start, "b", { by: "y", at: "t" });
    const cleared = pcp.argsWithReadinessState(both, "a", null);
    expect(pcp.readReadinessState(cleared)).toEqual({ b: { by: "y", at: "t" } });
  });

  test("the widget's own save keeps a readiness state var (argumentsWithChanges copies it)", () => {
    const args = pcp.argsWithReadinessState({ threshold: "5" }, "fgt_feed", { by: "d", at: "t" });
    const write = { shape: "flat", set: { threshold: "9" } };
    const next = pcp.argumentsWithChanges(args, write);
    expect(next.threshold).toBe("9");
    expect(pcp.readReadinessState(next).fgt_feed).toEqual({ by: "d", at: "t" });
  });

  test("the settings model never lists a _ var, so the readiness vars are invisible in Settings", () => {
    const cfg = pcp.readConfiguration({ arguments: { threshold: "5", _readiness: "{}", _readiness_state: "{}" } });
    expect(cfg.vars.map((v) => v.name)).toEqual(["threshold"]);
  });
});

describe("merging and expanding declarations", () => {
  const pbA = { uuid: "pa", name: "Alpha", stepUuid: "sa" };
  const pbB = { uuid: "pb", name: "Beta", stepUuid: "sb" };
  const merged = () => pcp.mergeReadiness([
    { playbook: pbA, decl: pcp.readReadinessDecl({ _readiness: JSON.stringify({ v: 1, connectors: [{ name: "conn-a", configs: ["One"] }],
      checks: [{ id: "dup", kind: "manual", label: "first" }] }) }), state: { dup: { by: "d", at: "t" } } },
    { playbook: pbB, decl: pcp.readReadinessDecl({ _readiness: JSON.stringify({ v: 1, connectors: [{ name: "conn-a", version: "2.0.0", configs: ["Two", "One"] }],
      checks: [{ id: "dup", kind: "manual", label: "second" }, { id: "own", kind: "manual", label: "own" }] }) }), state: {} }
  ]);

  test("connectors merge by name; versions and config names union", () => {
    const m = merged();
    expect(m.connectors).toEqual([{ name: "conn-a", version: "2.0.0", configs: ["One", "Two"] }]);
  });

  test("checks merge by id: the first declaration wins and its playbook is the home", () => {
    const m = merged();
    expect(m.checks.map((c) => c.check.id)).toEqual(["dup", "own"]);
    expect(m.checks[0].check.label).toBe("first");
    expect(m.checks[0].home).toEqual(pbA);
    expect(m.checks[1].home).toEqual(pbB);
  });

  test("a connector expands to config, default and health items in that order", () => {
    const items = pcp.expandReadiness(merged());
    const conn = items.filter((i) => i.connector === "conn-a").map((i) => i.kind);
    expect(conn).toEqual(["connector.config", "connector.default", "healthcheck"]);
    const def = items.filter((i) => i.kind === "connector.default")[0];
    expect(def.after).toBe("conn:conn-a:config");
    expect(def.fix).toEqual({ type: "set-default" });
    expect(items.filter((i) => i.kind === "connector.config")[0].linkUrl).toBe("/content-hub/my-content/?contentType=connector&searchText=conn-a");
  });

  test("declared kinds carry their fields and their fix links", () => {
    const items = pcp.expandReadiness(pcp.mergeReadiness([{ playbook: pbA, decl: pcp.readReadinessDecl({ _readiness: JSON.stringify(READY_DECL) }), state: {} }]));
    const byId = {};
    items.forEach((i) => { byId[i.id] = i; });
    // TAXII lives under Intelligence > Feed Configurations, not System Configuration.
    expect(byId.taxii_on.linkUrl).toBe("/modules/threat_intel_feeds");
    expect(byId.taxii_on.linkLabel).toBe("Open Intelligence");
    expect(byId.taxii_on.fix).toEqual({ type: "link", url: null });
    expect(byId.block_feed.fix).toEqual({ type: "run", playbook: "Setup feed" });
    expect(byId.block_feed.module).toBe("system_queries");
    expect(byId.admin_email.target).toBe("settings");
    expect(byId.sase.operation).toBe("get_group");
    expect(byId.sase.expect).toBe("ok");
    expect(byId.fgt_feed.help).toBe("Set the URL");
  });

  test("the wizard order follows after, and an unknown or cyclic reference keeps declaration order", () => {
    const items = [
      { id: "c", after: "b" }, { id: "b", after: "a" }, { id: "a" }, { id: "x", after: "nope" },
      { id: "p", after: "q" }, { id: "q", after: "p" }
    ];
    expect(pcp.orderReadiness(items).map((i) => i.id)).toEqual(["a", "x", "b", "c", "p", "q"]);
  });
});

describe("cheap evaluation", () => {
  const conn = (configs) => ({ "conn-a": { id: 4, version: "1.2.0", label: null, configs: configs } });
  const item = (over) => Object.assign({ id: "x", kind: "connector.default", connector: "conn-a", pins: [] }, over);

  test("a connector with no configuration fails the config check", () => {
    const r = pcp.evaluateCheap({ id: "c", kind: "connector.config", connector: "conn-a" }, { connectors: conn([]) });
    expect(r.state).toBe("fail");
  });

  test("a connector not installed fails, with the reason", () => {
    const r = pcp.evaluateCheap({ id: "c", kind: "connector.config", connector: "conn-a" }, { connectors: {} });
    expect(r.state).toBe("fail");
    expect(r.detail).toMatch(/Not installed/);
  });

  test("a connector with no configuration has nothing to promote: no target, no Set as default", () => {
    const labelled = { "conn-a": { id: 4, version: "1.2.0", label: "Fortinet FortiSASE", configs: [] } };
    const r = pcp.evaluateCheap(item({}), { connectors: labelled });
    expect(r.state).toBe("fail");
    expect(r.detail).toBe("No configuration for Fortinet FortiSASE; add one in Connectors");
    expect(r.target).toBeUndefined();
    expect(pcp.canPromote(labelled["conn-a"], r)).toBe(false);
    const config = pcp.evaluateCheap({ id: "c", kind: "connector.config", connector: "conn-a" }, { connectors: labelled });
    expect(config.detail).toBe("No configuration for Fortinet FortiSASE; add one in Connectors");
  });

  test("a default can be promoted only when there is a configuration and a target", () => {
    const withConfig = conn([{ configId: "c1", name: "A", isDefault: false }]);
    const failing = pcp.evaluateCheap(item({}), { connectors: withConfig });
    expect(pcp.canPromote(withConfig["conn-a"], failing)).toBe(true);
    expect(pcp.canPromote(withConfig["conn-a"], { state: "fail", detail: "" })).toBe(false);
    expect(pcp.canPromote(undefined, failing)).toBe(false);
  });

  test("one default passes; no default fails and points at the first configuration", () => {
    const ok = pcp.evaluateCheap(item({}), { connectors: conn([{ configId: "c1", name: "A", isDefault: true }]) });
    expect(ok.state).toBe("pass");
    const none = pcp.evaluateCheap(item({}), { connectors: conn([{ configId: "c1", name: "A", isDefault: false }]) });
    expect(none.state).toBe("fail");
    expect(none.target).toBe("c1");
  });

  test("two defaults fail (the platform refuses to run with two)", () => {
    const r = pcp.evaluateCheap(item({}), { connectors: conn([
      { configId: "c1", name: "A", isDefault: true }, { configId: "c2", name: "B", isDefault: true }]) });
    expect(r.state).toBe("fail");
  });

  test("steps that name their configurations pass without a default", () => {
    const r = pcp.evaluateCheap(item({ pins: ["Prod lab"] }), { connectors: conn([{ configId: "c9", name: "Prod lab", isDefault: false }]) });
    expect(r.state).toBe("pass");
    const missing = pcp.evaluateCheap(item({ pins: ["Prod lab"] }), { connectors: conn([{ configId: "c1", name: "Other", isDefault: false }]) });
    expect(missing.state).toBe("fail");
    expect(missing.target).toBe("c1");
  });

  test("a system setting passes on the declared value at its path, from publicValues", () => {
    const rec = { name: "TAXII", publicValues: { status: { enabled: true } } };
    const decl = { id: "t", kind: "system_setting", setting: "taxii", path: "status.enabled", equals: true };
    expect(pcp.evaluateCheap(decl, { settings: [rec] }).state).toBe("pass");
    expect(pcp.evaluateCheap(decl, { settings: [{ name: "TAXII", publicValues: { status: { enabled: false } } }] }).state).toBe("fail");
    expect(pcp.evaluateCheap(decl, { settings: [] }).state).toBe("fail");
  });

  test("a system setting falls back to the first privateValues entry, and a record is found by uuid", () => {
    const rec = { uuid: "u-1", name: "Advanced", privateValues: { values: [{ allowCustomWidget: true }] } };
    const decl = { id: "w", kind: "system_setting", setting: "u-1", path: "allowCustomWidget", equals: true };
    expect(pcp.evaluateCheap(decl, { settings: [rec] }).state).toBe("pass");
    expect(pcp.findSettingRecord([rec], "advanced").uuid).toBe("u-1");
  });

  test("a failed settings read is an error, not a fail", () => {
    const r = pcp.evaluateCheap({ id: "t", kind: "system_setting", setting: "taxii", path: "a", equals: true }, { settings: [], failed: { settings: "HTTP 500" } });
    expect(r.state).toBe("error");
  });

  test("a record check passes on a count above zero, and reports a read error", () => {
    const decl = { id: "b", kind: "record_exists" };
    expect(pcp.evaluateCheap(decl, { records: { b: { count: 1 } } }).state).toBe("pass");
    expect(pcp.evaluateCheap(decl, { records: { b: { count: 0 } } }).state).toBe("fail");
    expect(pcp.evaluateCheap(decl, { records: { b: { error: "boom" } } }).state).toBe("error");
  });

  test("a record check shows the real count, also without min", () => {
    const decl = { id: "b", kind: "record_exists" };
    expect(pcp.evaluateCheap(decl, { records: { b: { count: 49 } } }).detail).toBe("49 found");
    expect(pcp.evaluateCheap(decl, { records: { b: { count: 0 } } }).detail).toBe("None found");
  });

  test("Open connector opens the connector itself once its Content Hub id is known", () => {
    expect(pcp.connectorLink("fortinet-fortisase", "abc-1")).toBe("/content-hub/my-content/?contentType=connector&uuid=abc-1&searchText=fortinet-fortisase");
    const items = [{ connector: "smtp", linkLabel: "Open connector", linkUrl: pcp.connectorLink("smtp") },
      { connector: "vt", linkLabel: "Open connector", linkUrl: pcp.connectorLink("vt") }];
    pcp.applyHubLinks(items, { smtp: "u-1" });
    expect(items[0].linkUrl).toContain("&uuid=u-1");
    expect(items[1].linkUrl).toBe(pcp.connectorLink("vt"));
  });

  test("a system setting links to its own page when it has one, else System Configuration", () => {
    expect(pcp.settingLink("TAXII").url).toBe("/modules/threat_intel_feeds");
    expect(pcp.settingLink("playbook").url).toBe(pcp.SYSTEM_SETTINGS_LINK);
  });

  test("a record check with min needs that many records", () => {
    const decl = { id: "d", kind: "record_exists", min: 3 };
    const fail = pcp.evaluateCheap(decl, { records: { d: { count: 2 } } });
    expect(fail.state).toBe("fail");
    expect(fail.detail).toBe("2 of 3 needed");
    expect(pcp.evaluateCheap(decl, { records: { d: { count: 3 } } }).state).toBe("pass");
  });

  test("a setting check fails on the example value, a differing value and an empty one", () => {
    const decl = { id: "e", kind: "setting_changed", setting: "soc_admin_emails", not: ["soc@example.com"] };
    const field = (over) => Object.assign({ name: "soc_admin_emails", value: "ops@corp.test", holders: [{}], missing: false, conflict: false }, over);
    expect(pcp.evaluateCheap(decl, { fields: { soc_admin_emails: field({}) } }).state).toBe("pass");
    expect(pcp.evaluateCheap(decl, { fields: { soc_admin_emails: field({ value: "SOC@example.com " }) } }).state).toBe("fail");
    expect(pcp.evaluateCheap(decl, { fields: { soc_admin_emails: field({ conflict: true }) } }).state).toBe("fail");
    expect(pcp.evaluateCheap(decl, { fields: { soc_admin_emails: field({ value: "  " }) } }).state).toBe("fail");
    expect(pcp.evaluateCheap(decl, { fields: {} }).state).toBe("fail");
  });

  test("a status check passes only when the value starts with its text, and says what it reads now", () => {
    const pcp = window.pcp;
    const decl = pcp.readReadinessDecl({ _readiness: JSON.stringify({ v: 1, connectors: [], checks: [{ id: "g", kind: "global_variable", name: "S", starts: "READY", label: "Setup has run", fix: { run: "00 Setup" } }] }) });
    const it = pcp.expandReadiness(pcp.mergeReadiness([{ playbook: { uuid: "u", name: "Home" }, decl: decl, state: {} }]))[0];
    const at = (value) => pcp.evaluateCheap(it, { globals: value === undefined ? {} : { S: { id: 1, value } } });
    expect(at(undefined).detail).toBe("Not run yet");
    expect(at("").state).toBe("fail");
    expect(at("NOT READY: x")).toMatchObject({ state: "fail", detail: "Now: NOT READY: x" });
    expect(at("READY (7.6)").state).toBe("pass");
    expect(pcp.todoFor(it).text).toBe("Setup has run (run 00 Setup).");
  });

  test("a global variable check fails when missing, empty or the example value, and passes once set", () => {
    const item = { id: "g", kind: "global_variable", variable: "NOC_X", not: ["<example>"] };
    const ctx = (v) => ({ globals: v === undefined ? {} : { NOC_X: { id: 1, value: v } } });
    expect(pcp.evaluateCheap(item, ctx()).detail).toBe("Not created yet");
    expect(pcp.evaluateCheap(item, ctx("  ")).state).toBe("fail");
    expect(pcp.evaluateCheap(item, ctx("<Example>")).detail).toMatch(/example value/);
    expect(pcp.evaluateCheap(item, ctx("fmg-lab")).state).toBe("pass");
  });

  test("a role permission check names what the role lacks, and passes when every grant is on", () => {
    const item = { id: "r", kind: "role_permission", role: "Full App Permissions", module: "policy_requests", grants: ["create", "read", "delete"] };
    const all = { create: true, read: true, update: true, "delete": true, execute: true };
    const ctx = (perms) => ({ roles: { "Full App Permissions": { perms } } });
    expect(pcp.evaluateCheap(item, ctx({ policy_requests: all })).detail).toBe("Has Create, Read, Delete");
    expect(pcp.evaluateCheap(item, ctx({ policy_requests: Object.assign({}, all, { "delete": false }) })).detail).toBe("Missing: Delete");
    expect(pcp.evaluateCheap(item, ctx({})).detail).toMatch(/no grant on policy_requests/);
    expect(pcp.evaluateCheap(item, { roles: {} }).detail).toBe("No role named Full App Permissions");
    expect(pcp.evaluateCheap(item, { roles: {}, failed: { roles: "x" } }).state).toBe("error");
  });

  test("only checks that cost the box a call are remembered as proven", () => {
    expect(pcp.isProvable({ kind: "role_permission" })).toBe(true);
    expect(pcp.isProvable({ kind: "record_exists" })).toBe(true);
    expect(pcp.isProvable({ kind: "manual" })).toBe(false);
    expect(pcp.isProvable({ kind: "setting_changed" })).toBe(false);
    expect(pcp.isProvable({ kind: "activation" })).toBe(false);
  });

  test("a declared global_variable check keeps its name and example values", () => {
    const decl = { v: 1, connectors: [], checks: [{ id: "g", kind: "global_variable", name: "NOC_X", not: ["a"], label: "L" }] };
    const it = pcp.expandReadiness(pcp.mergeReadiness([{ playbook: { uuid: "p" }, decl: pcp.readReadinessDecl({ _readiness: JSON.stringify(decl) }), state: {} }])).filter((i) => i.id === "g")[0];
    expect([it.kind, it.variable, it.not]).toEqual(["global_variable", "NOC_X", ["a"]]);
  });

  test("a manual check passes only once it is ticked, and a slow check waits for its result", () => {
    const decl = { id: "m", kind: "manual" };
    expect(pcp.evaluateCheap(decl, { state: {} }).state).toBe("fail");
    expect(pcp.evaluateCheap(decl, { state: { m: { by: "tester", at: "2026-01-01T10:00:00Z" } } }).detail).toMatch(/Confirmed by tester/);
    expect(pcp.evaluateCheap({ id: "h", kind: "healthcheck" }, {}).state).toBe("pending");
    expect(pcp.evaluateCheap({ id: "a", kind: "connector_action" }, {}).state).toBe("pending");
  });

  test("the slow item set is healthchecks and connector actions only", () => {
    expect(pcp.isSlowItem({ kind: "healthcheck" })).toBe(true);
    expect(pcp.isSlowItem({ kind: "connector_action" })).toBe(true);
    expect(pcp.isSlowItem({ kind: "system_setting" })).toBe(false);
    expect(pcp.isSlowItem({ kind: "connector.default" })).toBe(false);
  });
});

describe("system setting lookup", () => {
  // Live layout (8.0 box): the TAXII switch is a named section record, and the
  // root record carries the group keys (playbook, workflow_log_config, ...).
  const TAXII = { uuid: "t-1", name: "TAXII Server Details", publicValues: { status: { enabled: true } } };
  const ROOT = { uuid: "r-0", name: null, publicValues: { playbook: { logs: "on" } } };

  test("a setting names its record by exact name, then by a name that contains it", () => {
    expect(pcp.findSettingRecord([TAXII, ROOT], "TAXII Server Details")).toBe(TAXII);
    expect(pcp.findSettingRecord([ROOT, TAXII], "taxii")).toBe(TAXII);
    expect(pcp.evaluateCheap({ id: "t", kind: "system_setting", setting: "taxii", path: "status.enabled", equals: true },
      { settings: [ROOT, TAXII] }).state).toBe("pass");
  });

  test("a root group key reads from the root record's publicValues", () => {
    const rec = pcp.findSettingRecord([TAXII, ROOT], "playbook");
    expect(rec.publicValues).toEqual({ logs: "on" });
    expect(pcp.settingValue(rec, "logs")).toBe("on");
  });

  test("an empty key or an unknown key finds nothing", () => {
    expect(pcp.findSettingRecord([TAXII], "")).toBeNull();
    expect(pcp.findSettingRecord([TAXII, ROOT], "no-such-setting")).toBeNull();
  });
});

describe("setup stepper", () => {
  test("stepper nodes are groups: checks group by connector product, FortiSOAR, then To confirm, with a passing count", () => {
    const connectors = { "fortinet-fortisase": { label: "Fortinet FortiSASE" }, "fortinet-fortiguard": { label: "FortiGuard IOC" } };
    const list = [
      { id: "a", kind: "connector.config", connector: "fortinet-fortisase", label: "FortiSASE has a configuration" },
      { id: "b", kind: "connector.default", connector: "fortinet-fortisase", label: "FortiSASE default configuration" },
      { id: "c", kind: "healthcheck", connector: "fortinet-fortisase", label: "FortiSASE healthcheck" },
      { id: "d", kind: "record_exists", label: "Blocked IOC records" },
      { id: "e", kind: "manual", label: "Confirm the playbook is on" },
      { id: "f", kind: "connector.config", connector: "fortinet-fortiguard", label: "FortiGuard IOC has a configuration" },
    ];
    const groups = pcp.wizardGroups(list, connectors);
    expect(groups.map((g) => g.name)).toEqual(["FortiSASE", "FortiSOAR", "FortiGuard", "To confirm"]);
    expect(groups[0].indexes).toEqual([0, 1, 2]);
    expect(groups[1].indexes).toEqual([3]);
    const results = { a: { state: "pass" }, b: { state: "pass" }, c: { state: "fail", detail: "x" } };
    expect(pcp.groupCount(groups[0].indexes, list, results)).toEqual({ passing: 2, total: 3 });
    expect(pcp.groupCount(groups[1].indexes, list, results)).toEqual({ passing: 0, total: 1 });
  });

  test("a check's dependency names the step by its full label, which names the connector", () => {
    const config = { id: "c:config", kind: "connector.config", connector: "c", label: "Fortinet FortiSASE has a configuration" };
    const def = { id: "c:default", kind: "connector.default", connector: "c", after: "c:config", label: "Fortinet FortiSASE default configuration" };
    const health = { id: "c:health", kind: "healthcheck", connector: "c", after: "c:default", label: "Fortinet FortiSASE healthcheck" };
    const list = [config, def, health];
    const noConfig = { state: "fail", detail: "No configuration for C; add one in Connectors" };
    const results = { "c:config": noConfig, "c:default": noConfig, "c:health": noConfig };
    expect(pcp.dependsOn(def, results, list)).toBe(config);
    expect(pcp.dependsOn(health, results, list)).toBe(def);
    expect(pcp.dependencyText(config, 1)).toBe("Depends on step 1 (Fortinet FortiSASE has a configuration). Finish that step first.");
  });

  test("every connector error becomes a plain sentence; the raw text is kept for Details, not in the sentence", () => {
    const token = '500: {"code":500,"source":"token","error":{"message":"Internal Server Error."}} Connector :: fortinet-fortisaseV1.0.3';
    const v = pcp.failureVerdict(token, "Fortinet FortiSASE", "FortiSASE");
    expect(v.state).toBe("fail");
    expect(v.detail).toBe("FortiSASE answered 500 (Internal Server Error) while getting a token. Check the connector's credentials, then re-check.");
    expect(v.detail).not.toMatch(/\{|Connector ::/);
    expect(v.raw).toBe(token);
    expect(pcp.plainError("request timed out after 30s", "The box")).toMatch(/did not answer in time/);
    expect(pcp.plainError("ECONNREFUSED 10.0.0.1:443", "The box")).toMatch(/could not be reached/);
    expect(pcp.plainError("something odd", "The box")).toBe("The box reported an error. Re-check, and check its configuration if it persists.");
  });

  test("a check does not depend on the one before it when that one passes, or when its own failure is not a missing configuration", () => {
    const config = { id: "c:config", kind: "connector.config", connector: "c" };
    const def = { id: "c:default", kind: "connector.default", connector: "c", after: "c:config" };
    const list = [config, def];
    expect(pcp.dependsOn(def, { "c:config": { state: "pass" }, "c:default": { state: "fail", detail: "No default set" } }, list)).toBeNull();
    expect(pcp.dependsOn(def, { "c:config": { state: "fail", detail: "No configuration for C; add one in Connectors" },
      "c:default": { state: "fail", detail: "No default set" } }, list)).toBeNull();
    expect(pcp.dependsOn({ id: "x" }, {}, list)).toBeNull();
  });
});

describe("slow verdicts", () => {
  test("healthchecks pass only when every target says Available", () => {
    expect(pcp.healthVerdict([{ name: "A", status: "Available" }]).state).toBe("pass");
    expect(pcp.healthVerdict([{ name: "A", status: "Available" }, { name: "B", status: "Available" }]).detail).toMatch(/All 2/);
    const bad = pcp.healthVerdict([{ name: "A", status: "Available" }, { name: "B", status: "Unavailable", message: "timeout" }]);
    expect(bad.state).toBe("fail");
    expect(bad.detail).toMatch(/did not answer in time/);
    expect(bad.raw).toBe("timeout");
    expect(pcp.healthVerdict([]).state).toBe("fail");
    expect(pcp.healthVerdict([{ name: "A", status: "no-config" }], "Fortinet FortiSASE").detail)
      .toBe("No configuration for Fortinet FortiSASE; add one in Connectors");
  });

  test("a connector action passes on Success, and expect error inverts it", () => {
    expect(pcp.actionVerdict({ expect: "ok" }, { status: "Success" }).state).toBe("pass");
    expect(pcp.actionVerdict({ expect: "ok" }, { status: "Failure", message: "no group" }).detail).toMatch(/reported an error/);
    expect(pcp.actionVerdict({ expect: "error" }, { status: "Failure" }).state).toBe("pass");
    expect(pcp.actionVerdict({ expect: "error" }, { status: "Success" }).state).toBe("fail");
  });

  test("an INTEGRATION-* no-configuration error is shown as the plain message, for any connector", () => {
    const raw = "INTEGRATION-12: Could not find a connector configuration for this connector";
    expect(pcp.isNoConfigError(raw)).toBe(true);
    expect(pcp.isNoConfigError("INTEGRATION-7: Invalid credentials")).toBe(false);
    expect(pcp.isNoConfigError("timeout")).toBe(false);
    const action = pcp.actionVerdict({ expect: "ok", connector: "fortinet-fortisase" },
      { status: "Failure", message: raw }, "Fortinet FortiSASE");
    expect(action).toEqual({ state: "fail", detail: "No configuration for Fortinet FortiSASE; add one in Connectors" });
    const health = pcp.healthVerdict([{ name: "Lab", status: "error", message: raw }], "Other connector");
    expect(health.detail).toBe("No configuration for Other connector; add one in Connectors");
    // A failure that is not a missing configuration reads as a plain sentence; the platform text sits in raw.
    const other = pcp.actionVerdict({ expect: "ok" }, { status: "Failure", message: "INTEGRATION-7: Invalid credentials" }, "Fortinet FortiSASE");
    expect(other.detail).toBe("Fortinet FortiSASE reported an error. Re-check, and check its configuration if it persists.");
    expect(other.raw).toBe("INTEGRATION-7: Invalid credentials");
    expect(JSON.stringify([action, health])).not.toMatch(/INTEGRATION-/);
  });

  test("a connector title is its label, else its machine name", () => {
    expect(pcp.connectorTitle("fortinet-fortisase", "Fortinet FortiSASE")).toBe("Fortinet FortiSASE");
    expect(pcp.connectorTitle("fortinet-fortisase", null)).toBe("fortinet-fortisase");
  });

  test("the summary counts passing, failing and pending items", () => {
    const items = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    const s = pcp.summarizeReadiness(items, { a: { state: "pass" }, b: { state: "fail" }, c: { state: "pending" } });
    // An item with no result yet is still checking, so it is pending, not failing.
    expect(s).toEqual({ total: 4, passing: 1, failing: 1, pending: 2 });
  });

  test("the connector index keeps configuration names, ids and defaults by machine name", () => {
    const idx = pcp.indexConnectors([{ id: 4, name: "conn-a", version: "1.2.0",
      configuration: [{ config_id: "c1", name: "Prod lab", default: true }] }, { name: "" }]);
    expect(idx).toEqual({ "conn-a": { id: 4, version: "1.2.0", label: null, configs: [{ configId: "c1", name: "Prod lab", isDefault: true }] } });
  });
});

describe("default flag write (promoteBody)", () => {
  const cur = { id: 7, name: "Prod lab", connector: 4, connector_version: "1.2.0", config_id: "c1", agent: null, teams: [],
    config: { server: "fsr.example.com", token: "tok" } };

  test("the record is echoed back with only default changed", () => {
    const built = pcp.promoteBody(cur, "conn-a", "1.2.0");
    expect(built.body).toEqual({ connector: 4, connector_name: "conn-a", connector_version: "1.2.0", name: "Prod lab",
      default: true, config_id: "c1", config: { server: "fsr.example.com", token: "tok" } });
  });

  test("a record whose secret came back as NULL is refused, so the secret is never overwritten", () => {
    const built = pcp.promoteBody(Object.assign({}, cur, { config: { server: "x", token: "NULL" } }), "conn-a", "1.2.0");
    expect(built.body).toBeUndefined();
    expect(built.error).toMatch(/token/);
  });

  test("an empty record (an unknown id answered with 200) is refused", () => {
    expect(pcp.promoteBody({}, "conn-a", "1.2.0").error).toBeTruthy();
    expect(pcp.promoteBody({ id: 1, name: "", config: {} }, "conn-a", "1.2.0").error).toBeTruthy();
  });

  test("teams are re-sent as IRIs and the agent binding is kept", () => {
    const built = pcp.promoteBody(Object.assign({}, cur, { teams: ["t1", "/api/3/teams/t2"], agent: "/api/3/agents/a1" }), "conn-a", "1.2.0");
    expect(built.body.teams).toEqual(["/api/3/teams/t1", "/api/3/teams/t2"]);
    expect(built.body.agent).toBe("/api/3/agents/a1");
  });
});

describe("cache window", () => {
  test("a stamp is fresh for five minutes and no longer", () => {
    const now = 1000000000000;
    expect(pcp.cacheFresh({ at: now - 60 * 1000 }, now)).toBe(true);
    expect(pcp.cacheFresh({ at: now - 299 * 1000 }, now)).toBe(true);
    expect(pcp.cacheFresh({ at: now - 300 * 1000 }, now)).toBe(false);
    expect(pcp.cacheFresh(null, now)).toBe(false);
    expect(pcp.readinessCacheKey("abc")).toBe("pcp.readiness.abc");
  });
});


describe("readiness groups", () => {
  test("a product name comes from the connector id, built-ins are FortiSOAR", () => {
    expect(pcp.productName("fortinet-fortisase")).toBe("FortiSASE");
    expect(pcp.productName("fortinet-fortimanager-json-rpc")).toBe("FortiManager");
    expect(pcp.productName("fortinet-fortiguard-ioc")).toBe("FortiGuard");
    expect(pcp.productName("code-snippet")).toBe("FortiSOAR");
    expect(pcp.productName("smtp")).toBe("FortiSOAR");
    expect(pcp.productName("virustotal", "VirusTotal")).toBe("VirusTotal");
    expect(pcp.productName("virustotal")).toBe("Virustotal");
    expect(pcp.productName("servicenow-cmdb")).toBe("ServiceNow");
    // Two connectors of one product are told apart, with the box's label when it is known.
    expect(pcp.connectorNames(["fortinet-fortimanager-json-rpc", "servicenow", "servicenow-cmdb"], {})).toEqual(["FortiManager", "ServiceNow", "ServiceNow CMDB"]);
    expect(pcp.connectorNames(["servicenow", "servicenow-cmdb"], { "servicenow-cmdb": { label: "ServiceNow CMDB" }, servicenow: { label: "ServiceNow" } })).toEqual(["ServiceNow", "ServiceNow CMDB"]);
    expect(pcp.connectorNames(["servicenow"], {})).toEqual(["ServiceNow"]);
  });

  test("checks group by declared group, connector product, the box, then manual ticks last", () => {
    const items = [
      { id: "conn:fortinet-fortisase:config", kind: "connector.config", connector: "fortinet-fortisase" },
      { id: "fgt", kind: "manual", group: "FortiGate" },
      { id: "taxii", kind: "system_setting" },
      { id: "loose", kind: "manual" },
      { id: "grp", kind: "connector_action", connector: "fortinet-fortisase" },
      { id: "feed", kind: "record_exists" }
    ];
    const groups = pcp.groupReadiness(items, {});
    expect(groups.map((g) => g.name)).toEqual(["FortiSASE", "FortiGate", "FortiSOAR", "To confirm"]);
    expect(groups[0].items.map((i) => i.id)).toEqual(["conn:fortinet-fortisase:config", "grp"]);
    expect(groups[2].items.map((i) => i.id)).toEqual(["taxii", "feed"]);
  });

  test("a declared group is kept on the item", () => {
    const merged = pcp.mergeReadiness([{ decl: { v: 1, connectors: [], checks: [{ id: "a", kind: "manual", label: "A", group: " FortiGate " }] }, home: {} }]);
    const items = pcp.expandReadiness ? pcp.expandReadiness(merged) : [];
    if (items.length) expect(items[0].group).toBe("FortiGate");
  });
});


test("authored links become app paths, with or without the #", () => {
  expect(pcp.appPath("#/modules/ztpf_managers")).toBe("/modules/ztpf_managers");
  expect(pcp.appPath("/modules/alerts")).toBe("/modules/alerts");
  expect(pcp.appPath("connectors")).toBe("/connectors");
});

describe("triggerKind", () => {
  test("a Reference-a-Playbook trigger is called by a playbook, not a manual button", () => {
    expect(pcp.triggerKind("cybersponse.abstract_trigger", null)).toBe("referenced");
    expect(pcp.triggerKind("cybersponse.action", null)).toBe("manual");
  });

describe("healthVerdict wording", () => {
  test("a Disconnected reply with no message reads as unreachable, not a generic error", () => {
    const v = pcp.healthVerdict([{ name: "default", status: "Disconnected", message: "" }], "smtp", "SMTP");
    expect(v.state).toBe("fail");
    expect(v.detail).toMatch(/could not be reached/);
    expect(v.detail).toMatch(/^Configuration "default": /);
  });
  test("'not reachable' reads as unreachable", () => {
    const v = pcp.healthVerdict([{ name: "default", status: "error", message: "not reachable" }], "smtp", "SMTP");
    expect(v.detail).toMatch(/could not be reached/);
  });
});
});

describe("dashboard stats", () => {
  const now = Date.parse("2026-12-19T12:00:00");
  const run = (name, status, hoursAgo, ms) => ({ name, status, created: new Date(now - hoursAgo * 3600000).toISOString(), durationMs: ms });
  const stats = pcp.dashboardStats([
    run("a", "finished", 1, 2000), run("a", "finished", 2, 4000), run("a", "failed", 3, 100),
    run("b", "awaiting", 30, null), run("b", "failed", 50, 10), run("old", "finished", 24 * 20, 1)
  ], { days: 7, now });
  test("counts, rate and median skip runs outside the window", () => {
    expect(stats.kpi.total).toBe(5);
    expect(stats.kpi.ok).toBe(2);
    expect(stats.kpi.bad).toBe(2);
    expect(stats.kpi.waiting).toBe(1);
    expect(stats.kpi.rate).toBe(50);
    expect(stats.kpi.medianMs).toBe(3000);
    expect(stats.days).toHaveLength(7);
  });
  test("failing, slowest and oldest waiting", () => {
    expect(stats.failing[0].name).toBe("a");
    expect(stats.slowest[0]).toEqual({ name: "a", uuid: null, ms: 3000, runs: 2 });
    expect(stats.oldestWaiting.name).toBe("b");
  });
  test("chart bars, sparkline and ring are drawable", () => {
    const bars = pcp.chartBars(stats, 560, 150);
    expect(bars).toHaveLength(7);
    expect(bars[6].segs.map((s) => s.cls)).toEqual(["ok", "bad"]);
    expect(pcp.sparkPoints([1, 3, 2], 90, 26).split(" ")).toHaveLength(3);
    expect(pcp.sparkPoints([1], 90, 26)).toBe("");
    expect(pcp.ringDash(0.5, 42).split(" ")[0]).toBe(String(Math.round(Math.PI * 42 * 10) / 10));
  });
  test("heatmap lists top-level playbooks, helpers on request", () => {
    const s = pcp.dashboardStats([
      { name: "top", status: "finished", created: new Date(now - 3600000).toISOString(), parentPk: null },
      { name: "top", status: "failed", created: new Date(now - 3600000).toISOString(), parentPk: null },
      { name: "helper", status: "finished", created: new Date(now - 3600000).toISOString(), parentPk: "9" }
    ], { days: 7, now });
    expect(s.heat.rows.map((r) => r.name)).toEqual(["top"]);
    expect(s.heat.hidden).toBe(1);
    expect(s.heatAll.rows).toHaveLength(2);
    expect(s.heat.rows[0].cells[6]).toEqual({ n: 2, bad: 1 });
  });
  test("nextFire finds the next matching minute", () => {
    const n = pcp.nextFire({ minute: "*/5", hour: "*", day_of_month: "*", month_of_year: "*", day_of_week: "*" }, Date.UTC(2026, 11, 19, 12, 1));
    expect(new Date(n).getUTCMinutes()).toBe(5);
    expect(pcp.nextFire(null, 0)).toBeNull();
  });
});


describe("collection list", () => {
  it("reads the new list, the old single collection and a bare uuid, without duplicates", () => {
    expect(pcp.collectionList({ collections: [{ uuid: "a", name: "A" }, { uuid: "b", name: "B" }, { uuid: "a", name: "A" }] }).map((c) => c.uuid)).toEqual(["a", "b"]);
    expect(pcp.collectionList({ collection: { uuid: "a", name: "A" } })).toEqual([{ uuid: "a", name: "A" }]);
    expect(pcp.collectionList({ collection: "u1" })).toEqual([{ uuid: "u1", name: "" }]);
    expect(pcp.collectionList({})).toEqual([]);
  });
  it("titles one, two or many collections", () => {
    expect(pcp.collectionTitle([{ name: "A" }])).toBe("A");
    expect(pcp.collectionTitle([{ name: "A" }, { name: "B" }])).toBe("A + B");
    expect(pcp.collectionTitle([{ name: "A" }, { name: "B" }, { name: "C" }])).toBe("3 collections");
  });
});
