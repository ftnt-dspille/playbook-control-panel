"use strict";
// Controller tests: the view controller with a scripted $http. Every request is
// recorded so the save path's exact wire calls can be asserted. The pure rules
// are covered in pcp.test.js.

global.jasmine = global.jasmine || {};
require("angular");
require("angular-mocks");

angular.module("cybersponse", []); // eslint-disable-line no-undef
require("../widget/widgetAssets/js/pcp.js");
require("../widget/view.controller.js");

const CTRL = "playbookControlPanel1022DevCtrl";
const CID = "cccccccc-0000-4000-8000-0000000000c1";
const PB_A = "11111111-1111-4111-8111-111111111111";
const PB_B = "22222222-2222-4222-8222-222222222222";
const STEP_A = "aaaaaaaa-0000-4000-8000-000000000001";
const STEP_B = "bbbbbbbb-0000-4000-8000-000000000002";
const TRG_A = "a1a1a1a1-0000-4000-8000-000000000001";
const EMAIL_SCHEMA = { v: 1, settings: [{ name: "soc_admin_emails", kind: "email_list" }] };
const TRG_B = "b1b1b1b1-0000-4000-8000-000000000002";

// Scripted platform. Each route: [method, path-prefix-or-exact] -> handler(url, body) -> data.
function makePlatform(opts) {
  const o = Object.assign({ stepArgsA: { sase_group: "G1", threshold: "5", now: "{{ x }}" }, stepArgsB: { threshold: "7" }, triggerArgsA: {} }, opts || {});
  const state = { stepA: { "@id": "/api/3/workflow_steps/" + STEP_A, uuid: STEP_A, name: "Configuration", arguments: Object.assign({}, o.stepArgsA) },
    stepB: { "@id": "/api/3/workflow_steps/" + STEP_B, uuid: STEP_B, name: "Configuration", arguments: Object.assign({}, o.stepArgsB) } };
  const calls = [];
  const audit = [];
  state.audit = audit;
  const trig = (kind, args) => ({ stepType: { name: kind, displayName: "x" }, arguments: args || {} });
  const routes = [
    ["GET", "/api/3/actors/current", () => ({ "@id": "/api/3/people/p1", username: "tester" })],
    ["GET", "/api/3/workflows", () => ({ "hydra:member": [
      { uuid: PB_A, name: "Alpha", description: "Runs the alpha job.", isActive: true, triggerStep: "/api/3/workflow_steps/" + TRG_A },
      { uuid: PB_B, name: "Beta", isActive: true, triggerStep: "/api/3/workflow_steps/" + TRG_B }] })],
    ["GET", "/api/3/workflow_steps/" + TRG_A, () => trig("cybersponse.action", o.triggerArgsA)],
    ["GET", "/api/3/workflow_steps/" + TRG_B, () => trig("cybersponse.post_create")],
    ["GET", "/api/3/workflows/" + PB_A, () => ({ steps: ["/api/3/workflow_steps/" + STEP_A] })],
    ["GET", "/api/3/workflows/" + PB_B, () => ({ steps: ["/api/3/workflow_steps/" + STEP_B] })],
    ["POST", "/api/query/workflow_steps", (url, body) => ({ "hydra:member": body.filters[0].value.map((u) => {
      const s = u === STEP_A ? state.stepA : state.stepB; return { uuid: s.uuid, name: s.name, arguments: s.arguments }; }) })],
    ["GET", "/api/3/workflow_steps/" + STEP_A, () => state.stepA],
    ["GET", "/api/3/workflow_steps/" + STEP_B, () => state.stepB],
    ["PUT", "/api/3/workflow_steps/" + STEP_A, (url, body) => { state.stepA.arguments = body.arguments; return state.stepA; }],
    ["PUT", "/api/3/workflow_steps/" + STEP_B, (url, body) => { state.stepB.arguments = body.arguments; return state.stepB; }],
    ["POST", "/api/gateway/audit/activities", (url, body) => ({ content: state.audit.filter((a) => a.entityUuid === body.entityUuid) })]
  ];
  (o.extraRoutes || []).forEach((r) => routes.unshift(r));
  function fake(method, url, body) {
    calls.push({ method, url, body: body === undefined ? null : JSON.parse(JSON.stringify(body)) });
    const path = url.split("?")[0];
    const route = routes.find((r) => r[0] === method && r[1] === path);
    if (!route) throw new Error("unscripted " + method + " " + url);
    return { data: route[2](url, body) };
  }
  return { calls, state, fake, audit };
}

function setup(platform, permission, panels, extraCfg) {
  let $controller, $rootScope, $q, $timeout, $qRef, $location;
  const perms = { availablePermission: () => permission !== false };
  // $uibModal stub: each open() is recorded, and its result follows modal.answer
  // ("save" resolves the confirm box, "cancel" dismisses it). Defaults to save.
  const modal = { answer: "save", opened: [] };
  window.pcp = window.pcp || require("../widget/widgetAssets/js/pcp.js");
  angular.mock.module("cybersponse");
  angular.mock.module(($provide) => {
    $provide.value("currentPermissionsService", perms);
    $provide.factory("$uibModal", ["$q", ($qq) => ({
      open: (opts) => {
        modal.opened.push(opts);
        return { result: modal.answer === "save" ? $qq.resolve(true) : $qq.reject("cancel") };
      }
    })]);
    const wrap = (m, u, b) => {
      try { return $qRef.when(platform.fake(m, u, b)); } catch (e) { return $qRef.reject(e); }
    };
    $provide.value("$http", {
      get: (u) => wrap("GET", u),
      post: (u, b) => wrap("POST", u, b),
      put: (u, b) => wrap("PUT", u, b)
    });
  });
  angular.mock.inject((_$controller_, _$rootScope_, _$q_, _$timeout_, _$location_) => {
    $location = _$location_;
    $controller = _$controller_; $rootScope = _$rootScope_; $q = _$q_; $timeout = _$timeout_; $qRef = _$q_;
  });
  const $scope = $rootScope.$new();
  $controller(CTRL, { $scope, config: Object.assign({ collection: { uuid: CID, name: "Demo" }, panels: panels || ["settings", "actions"] }, extraCfg || {}) });
  const pump = () => { for (let i = 0; i < 20; i++) { $rootScope.$digest(); } };
  return { $scope, modal, $location, flush: () => { pump(); try { $timeout.flush(); } catch (e) { /* nothing deferred */ } pump(); } };
}

// Resolve the promise chain the controller builds.
function settle(ctx) {
  ctx.flush();
  ctx.flush();
}

describe("playbook control panel controller", () => {
  test("loads playbooks, reads settings and marks shared/conflicting vars", () => {
    const p = makePlatform();
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.playbooks.map((x) => x.name)).toEqual(["Alpha", "Beta"]);
    expect(s.playbooks[0].kind).toBe("manual");
    expect(s.playbooks[1].kind).toBe("on-create");
    const threshold = s.settings.fields.find((f) => f.name === "threshold");
    expect(threshold.holders).toHaveLength(2);
    expect(threshold.conflict).toBe(true);
    expect(s.settings.fields.find((f) => f.name === "now").readOnly).toBe(true);
    // Only the manual playbook is an action.
    expect(s.actions.rows.map((a) => a.name)).toEqual(["Alpha"]);
  });

  test("the inputs and runs tabs stamp when they were last checked, for the live refresh", () => {
    const ctx = setup(makePlatform(), true);
    settle(ctx);
    const s = ctx.$scope;
    s.loadInputs();
    settle(ctx);
    expect(typeof s.inputs.checkedAt).toBe("number");
    s.loadRuns();
    settle(ctx);
    expect(typeof s.runs.checkedAt).toBe("number");
  });

  test("an input row shows the prompt text, answers from its own row and blocks on a required field", () => {
    const ctx = setup(makePlatform(), true);
    settle(ctx);
    const s = ctx.$scope;
    const row = { id: 7, run: 99, stepId: 5, options: [{ label: "Approve", stepIri: "/s/1", primary: true }], fields: [{ name: "reason", required: true }], values: {}, busy: false };
    expect(s.inputBlocked(row)).toBe(true);
    row.values.reason = "ok";
    expect(s.inputBlocked(row)).toBe(false);
    expect(window.pcp.inputDescription({ input: { schema: { description: "Keep it?" } } })).toBe("Keep it?");
    const spec = window.pcp.inputFieldList({ input: { schema: { inputVariables: [{ name: "reason", label: "Reason", formType: "textarea", required: false }] } } })[0];
    expect(spec).toMatchObject({ name: "reason", label: "Reason", formType: "textarea", required: false, visibleWhen: null });
  });

  test("an action card carries the playbook description, expands, and counts its inputs", () => {
    const ctx = setup(makePlatform(), true);
    settle(ctx);
    const s = ctx.$scope;
    const a = s.actions.rows[0];
    expect(a.description).toBe("Runs the alpha job.");
    expect(a.open).toBe(false);
    expect(s.actionLong(a)).toBe(false);
    s.actionToggle(a);
    expect(a.open).toBe(true);
    expect(s.actionLong({ description: "x".repeat(200), fields: [] })).toBe(true);
    expect(s.actionRequired({ fields: [{ required: true }, { required: false }] })).toBe(1);
  });

  test("save PUTs only arguments on each Configuration step that holds the changed var and reads back", () => {
    const p = makePlatform();
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    s.settings.drafts.threshold = "9";
    s.saveSettings();
    settle(ctx);
    const puts = p.calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => c.url).sort()).toEqual(["/api/3/workflow_steps/" + STEP_A, "/api/3/workflow_steps/" + STEP_B].sort());
    puts.forEach((c) => expect(Object.keys(c.body)).toEqual(["arguments"]));
    const putA = puts.find((c) => c.url.endsWith(STEP_A)).body.arguments;
    expect(putA).toEqual({ sase_group: "G1", threshold: "9", now: "{{ x }}" });
    // Read-back: a GET of each written step after its PUT.
    const idxPut = p.calls.findIndex((c) => c.method === "PUT");
    expect(p.calls.slice(idxPut + 1).some((c) => c.method === "GET" && c.url.endsWith(STEP_A))).toBe(true);
    expect(p.calls.filter((c) => c.method === "POST" && c.url === "/api/3/comments")).toHaveLength(0);
    expect(s.settings.result.ok).toBe(true);
  });

  test("save is refused without playbook update permission and writes nothing", () => {
    const p = makePlatform();
    const ctx = setup(p, false);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.canSave).toBe(false);
    s.settings.drafts.threshold = "9";
    s.saveSettings();
    settle(ctx);
    expect(p.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    expect(s.settings.result.ok).toBe(false);
  });

  test("an out-of-range value is rejected before any write", () => {
    const schemaArgs = { threshold: "5", _settings_schema: JSON.stringify([{ name: "threshold", kind: "integer", min: 0, max: 10 }]) };
    const p = makePlatform({ stepArgsA: schemaArgs, stepArgsB: { threshold: "7", _settings_schema: schemaArgs._settings_schema } });
    const ctx = setup(p, true);
    settle(ctx);
    ctx.$scope.settings.drafts.threshold = "99";
    ctx.$scope.saveSettings();
    settle(ctx);
    expect(p.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    expect(ctx.$scope.settings.result.ok).toBe(false);
  });

  test("a Jinja-valued setting is never written even when edited", () => {
    const p = makePlatform();
    const ctx = setup(p, true);
    settle(ctx);
    ctx.$scope.settings.drafts.now = "123";
    ctx.$scope.saveSettings();
    settle(ctx);
    expect(p.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
  });

  test("manual action posts the start-form inputs to the notrigger route", () => {
    const p = makePlatform();
    const ctx = setup(p, true);
    settle(ctx);
    const row = ctx.$scope.actions.rows[0];
    row.fields = [{ name: "reason", label: "Reason", value: "test" }];
    ctx.$scope.runAction(row);
    settle(ctx);
    const call = p.calls.find((c) => c.method === "POST" && c.url === "/api/triggers/1/notrigger/" + PB_A);
    expect(call).toBeTruthy();
    expect(call.body).toEqual({ reason: "test" });
  });

  test("history reads the audit log for each Configuration step and shows from -> to", () => {
    const p = makePlatform();
    p.audit.push({ id: 1, entityUuid: STEP_A, user: "CS Admin", transactionDate: Date.parse("2024-01-02T12:00:00Z"),
      data: { arguments: { oldData: { threshold: "5" }, newData: { threshold: "9" } } } });
    const ctx = setup(p, true);
    settle(ctx);
    ctx.$scope.loadHistory();
    settle(ctx);
    const audits = p.calls.filter((c) => c.url === "/api/gateway/audit/activities");
    expect(audits.map((c) => c.body.entityUuid).sort()).toEqual([STEP_A, STEP_B].sort());
    expect(ctx.$scope.history.entries).toHaveLength(1);
    expect(ctx.$scope.history.entries[0].playbook).toBe("Alpha");
    expect(ctx.$scope.history.entries[0].changes).toEqual([{ name: "threshold", from: "5", to: "9" }]);
  });
});

describe("playbook control panel email_list save", () => {
  test("an email list is prefilled as a list, and saving it writes a list to every holder", () => {
    const p = makePlatform({ stepArgsA: { soc_admin_emails: ["a@x.com"], _settings_schema: EMAIL_SCHEMA }, stepArgsB: { soc_admin_emails: ["a@x.com"], _settings_schema: EMAIL_SCHEMA } });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.settings.drafts.soc_admin_emails).toEqual(["a@x.com"]);
    expect(s.changed(s.settings.fields.find((f) => f.name === "soc_admin_emails"))).toBe(false);
    s.settings.drafts.soc_admin_emails = ["a@x.com", "b@y.org"];
    s.startEdit();
    s.saveSettings();
    settle(ctx);
    const puts = p.calls.filter((c) => c.method === "PUT");
    expect(puts).toHaveLength(2);
    puts.forEach((c) => expect(c.body.arguments.soc_admin_emails).toEqual(["a@x.com", "b@y.org"]));
    expect(s.settings.result.ok).toBe(true);
  });
});

describe("playbook control panel runs filter", () => {
  test("the days filter defaults to a string that matches a select option (Any time)", () => {
    const p = makePlatform();
    const ctx = setup(p, true);
    settle(ctx);
    expect(ctx.$scope.runs.filter.days).toBe("0");
    expect(ctx.$scope.runs.filter.days).toEqual(expect.any(String));
  });
});

describe("playbook control panel records sample", () => {
  test("a busy playbook does not push another playbook's records out of the sample", () => {
    const p = makePlatform();
    const ALERT = "f0f0f0f0-0000-4000-8000-0000000000a1";
    const now = Date.now();
    const busy = [];
    for (let i = 1; i <= 30; i++) {
      busy.push({ pk: 100 + i, name: "Alpha", template_iri: "/api/3/workflows/" + PB_A, status: "finished",
        created: new Date(now - i * 60000).toISOString(), modified: new Date(now - i * 60000 + 1000).toISOString() });
    }
    const quiet = [{ pk: 900, name: "Beta", template_iri: "/api/3/workflows/" + PB_B, status: "finished",
      created: new Date(now - 5 * 3600e3).toISOString(), modified: new Date(now - 5 * 3600e3 + 1000).toISOString() }];
    const details = { 900: { env: { input: { records: ["/api/3/alerts/" + ALERT] } } } };
    const origFake = p.fake;
    p.fake = (method, url, body) => {
      const path = url.split("?")[0];
      if (method === "POST" && path === "/api/wf/api/workflows/log_list/") {
        const tpl = decodeURIComponent(/template_iri=([^&]+)/.exec(url)[1]);
        return { data: { "hydra:member": tpl === "/api/3/workflows/" + PB_A ? busy : quiet } };
      }
      if (method === "GET" && path === "/api/wf/api/historical-workflows/") return { data: { "hydra:member": [] } };
      const m = /^\/api\/wf\/api\/workflows\/(\d+)\/$/.exec(path);
      if (method === "GET" && m) return { data: details[m[1]] || { env: {} } };
      return origFake(method, url, body);
    };
    const ctx = setup(p, true);
    settle(ctx);
    ctx.$scope.loadRecords();
    settle(ctx);
    expect(JSON.stringify(ctx.$scope.records.rows)).toContain(ALERT);
  });
});

describe("playbook control panel records loading", () => {
  test("asks the archive first for archived runs, and counts its progress", () => {
    const p = makePlatform();
    const runs = (pb, base) => Array.from({ length: 30 }, (_, i) => ({ pk: base + i, name: "R", template_iri: "/api/3/workflows/" + pb, status: "finished",
      created: new Date(Date.now() - i * 60000).toISOString(), modified: new Date(Date.now() - i * 60000 + 1000).toISOString() }));
    const asked = [];
    const origFake = p.fake;
    p.fake = (method, url, body) => {
      const path = url.split("?")[0];
      if (method === "POST" && path === "/api/wf/api/workflows/log_list/") return { data: { "hydra:member": [] } };
      if (method === "GET" && path === "/api/wf/api/historical-workflows/") {
        const tpl = decodeURIComponent(/template_iri=([^&]+)/.exec(url)[1]);
        return { data: { "hydra:member": tpl.endsWith(PB_A) ? runs(PB_A, 1000) : runs(PB_B, 2000) } };
      }
      if (/^\/api\/wf\/api\/(historical-)?workflows\/\d+\/$/.test(path)) { asked.push(path); return { data: { steps: [{ name: "S", result: { ok: 1 } }], env: {} } }; }
      return origFake(method, url, body);
    };
    const ctx = setup(p, true);
    settle(ctx);
    asked.length = 0;
    ctx.$scope.loadRecords();
    expect(ctx.$scope.records.busy).toBe(true);
    expect(!!ctx.$scope.records.loaded).toBe(false);
    settle(ctx);
    expect(ctx.$scope.records).toMatchObject({ busy: false, loaded: true, sample: 20, done: 20, total: 20 });
    expect(asked.length).toBe(20);
    expect(asked.every((x) => x.indexOf("historical-") > 0)).toBe(true);
  });
});

describe("playbook control panel schema split", () => {
  test("with a schema, only schema settings are editable rows; the rest are other, read-only", () => {
    const schema = { v: 1, settings: [{ name: "threshold", kind: "integer" }] };
    const p = makePlatform({ stepArgsA: { threshold: 5, sase_group: "G1", _settings_schema: schema }, stepArgsB: { threshold: 7 } });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.schemaSettings().map((f) => f.name)).toEqual(["threshold"]);
    expect(s.otherSettings().map((f) => f.name)).toEqual(["sase_group"]);
    expect(s.otherSettings()[0].readOnly).toBe(true);
  });
});

describe("playbook control panel finished-run records", () => {
  test("a finished run with an empty live detail shows its records from the archived detail", () => {
    const p = makePlatform();
    const ALERT = "f0f0f0f0-0000-4000-8000-0000000000b2";
    const runRow = { pk: 900, name: "Beta", template_iri: "/api/3/workflows/" + PB_B, status: "finished",
      created: new Date(Date.now() - 3600e3).toISOString(), modified: new Date(Date.now() - 3600e3 + 1000).toISOString() };
    const origFake = p.fake;
    p.fake = (method, url, body) => {
      const path = url.split("?")[0];
      if (method === "POST" && path === "/api/wf/api/workflows/log_list/") return { data: { "hydra:member": [runRow] } };
      if (method === "GET" && path === "/api/wf/api/historical-workflows/") return { data: { "hydra:member": [] } };
      if (method === "GET" && path === "/api/wf/api/workflows/900/") return { data: { steps: [], env: {} } };
      if (method === "GET" && path === "/api/wf/api/historical-workflows/900/") {
        return { data: { steps: [{ name: "Block", result: { "@id": "/api/3/alerts/" + ALERT } }], env: { input: { records: ["/api/3/alerts/" + ALERT] } } } };
      }
      return origFake(method, url, body);
    };
    const ctx = setup(p, true);
    settle(ctx);
    ctx.$scope.loadRecords();
    settle(ctx);
    expect(JSON.stringify(ctx.$scope.records.rows)).toContain(ALERT);
  });
});

describe("playbook control panel record names", () => {
  test("records show the record's name and module label, resolved by a batched query", () => {
    const p = makePlatform();
    const ALERT = "f0f0f0f0-0000-4000-8000-0000000000c3";
    const runRow = { pk: 901, name: "Beta", template_iri: "/api/3/workflows/" + PB_B, status: "finished",
      created: new Date(Date.now() - 3600e3).toISOString(), modified: new Date(Date.now() - 3600e3 + 1000).toISOString() };
    const origFake = p.fake;
    const queried = [];
    p.fake = (method, url, body) => {
      const path = url.split("?")[0];
      if (method === "POST" && path === "/api/wf/api/workflows/log_list/") return { data: { "hydra:member": [runRow] } };
      if (method === "GET" && path === "/api/wf/api/workflows/901/") {
        return { data: { steps: [{ name: "Block", result: { "@id": "/api/3/alerts/" + ALERT } }], env: { input: { records: ["/api/3/alerts/" + ALERT] } } } };
      }
      if (method === "POST" && path === "/api/query/alerts") {
        queried.push(body);
        return { data: { "hydra:member": [{ uuid: ALERT, name: "Phish from finance" }] } };
      }
      return origFake(method, url, body);
    };
    const ctx = setup(p, true);
    settle(ctx);
    ctx.$scope.loadRecords();
    settle(ctx);
    const row = ctx.$scope.records.rows.find((r) => r.uuid === ALERT);
    expect(queried.length).toBe(1);
    expect(row.name).toBe("Phish from finance");
    expect(row.label).toBe("Alert");
  });
});

describe("playbook control panel records filter", () => {
  test("comments are hidden by default; the module filter narrows the rows", () => {
    const ctx = setup(makePlatform(), true);
    settle(ctx);
    const s = ctx.$scope;
    s.records.rows = [
      { module: "alerts", uuid: "a1", name: "Phish" },
      { module: "comments", uuid: "c1", name: "note" },
      { module: "indicators", uuid: "i1", name: "1.2.3.4" },
    ];
    expect(s.recordRows().map((r) => r.uuid)).toEqual(["a1", "i1"]);
    s.records.filter.showComments = true;
    expect(s.recordRows().map((r) => r.uuid)).toEqual(["a1", "c1", "i1"]);
    s.records.filter.showComments = false;
    s.records.filter.module = "indicators";
    expect(s.recordRows().map((r) => r.uuid)).toEqual(["i1"]);
    expect(s.recordModules().map((m) => m.value)).toEqual(["alerts", "indicators"]);
  });
});

describe("settings are locked behind the pencil", () => {
  test("locked by default: no draft can be saved until Edit is pressed", () => {
    const p = makePlatform();
    const ctx = setup(p, true);
    settle(ctx);
    expect(ctx.$scope.settings.editing).toBe(false);
    expect(ctx.$scope.settings.ui.sase_group.formType).toBe("text");
  });

  test("the pencil unlocks the settings", () => {
    const p = makePlatform();
    const ctx = setup(p, true);
    settle(ctx);
    ctx.$scope.startEdit();
    expect(ctx.$scope.settings.editing).toBe(true);
  });

  test("the pencil is refused without playbook update permission", () => {
    const ctx = setup(makePlatform(), false);
    settle(ctx);
    ctx.$scope.startEdit();
    expect(ctx.$scope.settings.editing).toBe(false);
  });

  test("cancel restores the values held when editing began and writes nothing", () => {
    const p = makePlatform();
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    s.startEdit();
    s.settings.drafts.sase_group = "G9";
    s.settings.drafts.sase_group = "G8";
    s.cancelEdit();
    settle(ctx);
    expect(s.settings.drafts.sase_group).toBe("G1");
    expect(s.settings.editing).toBe(false);
    expect(ctx.modal.opened).toHaveLength(0);
    expect(p.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
  });
});

describe("save asks first and lists the changes", () => {
  test("the confirm box lists field: old -> new before anything is written", () => {
    const p = makePlatform();
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    s.startEdit();
    s.settings.drafts.sase_group = "G2";
    s.saveSettings();
    settle(ctx);
    expect(ctx.modal.opened).toHaveLength(1);
    const rows = ctx.modal.opened[0].resolve.rows();
    expect(rows).toEqual([{ name: "sase_group", label: "sase_group", from: "G1", to: "G2" }]);
    expect(p.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
  });

  test("confirm-cancel writes nothing and leaves the panel unlocked for editing", () => {
    const p = makePlatform();
    const ctx = setup(p, true);
    settle(ctx);
    ctx.modal.answer = "cancel";
    const s = ctx.$scope;
    s.startEdit();
    s.settings.drafts.sase_group = "G2";
    s.saveSettings();
    settle(ctx);
    expect(ctx.modal.opened).toHaveLength(1);
    expect(p.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    expect(s.settings.editing).toBe(true);
    expect(s.settings.drafts.sase_group).toBe("G2");
  });

  test("with no change, Save opens no confirm box", () => {
    const p = makePlatform();
    const ctx = setup(p, true);
    settle(ctx);
    ctx.$scope.startEdit();
    ctx.$scope.saveSettings();
    settle(ctx);
    expect(ctx.modal.opened).toHaveLength(0);
    expect(p.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
  });
});

describe("start-form fields gate Run", () => {
  const triggerArgsA = { inputVariables: [
    { name: "scenario", label: "Scenario", formType: "text", options: ["phish", "brute"], defaultValue: "brute" },
    { name: "attacker_ip", label: "Attacker IP", formType: "ipv4", required: true }
  ] };

  test("choices render as a select with the default prefilled; required and IP block Run", () => {
    const p = makePlatform({ triggerArgsA });
    const ctx = setup(p, true);
    settle(ctx);
    const row = ctx.$scope.actions.rows[0];
    const scenario = row.fields.find((f) => f.name === "scenario");
    expect(scenario.formType).toBe("select");
    expect(scenario.options).toEqual(["phish", "brute"]);
    expect(scenario.value).toBe("brute");
    expect(ctx.$scope.actionBlocked(row)).toBe(true);
    ctx.$scope.runAction(row);
    settle(ctx);
    expect(p.calls.filter((c) => c.url.indexOf("/api/triggers/1/notrigger/") === 0)).toHaveLength(0);
    expect(row.errors.attacker_ip).toBe("Required.");
  });

  test("a bad IP still blocks Run; a valid one posts the parameters", () => {
    const p = makePlatform({ triggerArgsA });
    const ctx = setup(p, true);
    settle(ctx);
    const row = ctx.$scope.actions.rows[0];
    row.fields.find((f) => f.name === "attacker_ip").value = "999.1.1.1";
    ctx.$scope.actionFieldChanged();
    expect(ctx.$scope.actionBlocked(row)).toBe(true);
    row.fields.find((f) => f.name === "attacker_ip").value = "192.0.2.10";
    ctx.$scope.actionFieldChanged();
    expect(ctx.$scope.actionBlocked(row)).toBe(false);
    ctx.$scope.runAction(row);
    settle(ctx);
    const call = p.calls.find((c) => c.method === "POST" && c.url === "/api/triggers/1/notrigger/" + PB_A);
    expect(call.body).toEqual({ scenario: "brute", attacker_ip: "192.0.2.10" });
  });
  test("a typed start-form value clears the card's Required line without the change method", () => {
    const p = makePlatform({ triggerArgsA });
    const ctx = setup(p, true);
    settle(ctx);
    const row = ctx.$scope.actions.rows[0];
    expect(row.errors.attacker_ip).toBe("Required.");
    row.fields.find((f) => f.name === "attacker_ip").value = "198.51.100.7";   // typed: no change method call
    settle(ctx);
    expect(row.errors.attacker_ip).toBeFalsy();
  });
});

// ----------------------------------------------------------------- readiness
// The Readiness panel's controller: the cheap batch, the slow checks through the
// session cache, the default-flag write, manual ticks and the wizard. The fake
// platform keeps the connector's default flag so a re-read shows what the box holds.
const READY_CTRL_DECL = {
  v: 1,
  connectors: [{ name: "conn-a", configs: [] }],
  checks: [
    { id: "taxii", kind: "system_setting", label: "TAXII enabled", setting: "taxii", path: "status.enabled", equals: true, fix: "link" },
    { id: "feed", kind: "record_exists", label: "Block dataset", module: "system_queries", where: { name: "Block" }, fix: { run: "Alpha" } },
    { id: "group", kind: "setting_changed", label: "Group changed", setting: "sase_group", not: ["G-example"] },
    { id: "fgt", kind: "manual", label: "FortiGate feed set", help: "Set the URL on the FortiGate" }
  ]
};

function readinessPlatform(opts) {
  const o = Object.assign({ defaultFlag: false, masked: false, healthStatus: "Available", healthMessage: "probe", recordCount: 0 }, opts || {});
  const conn = { id: 4, name: "conn-a", version: "1.2.0", configuration: o.noConfig ? [] : [{ config_id: "c1", name: "Prod", default: o.defaultFlag }] };
  const record = { id: 7, name: "Prod", connector: 4, connector_version: "1.2.0", config_id: "c1", teams: [], agent: null,
    config: { server: "fsr.example.com", token: o.masked ? "NULL" : "real-token" } };
  const extraRoutes = [
    ["GET", "/api/integration/connectors/", () => ({ status: "ok", totalItems: 1, data: [conn] })],
    ["GET", "/api/integration/connectors/healthcheck/conn-a/1.2.0/", () => ({ name: "conn-a", status: o.healthStatus, message: o.healthMessage })],
    ["GET", "/api/integration/configuration/c1/", () => Object.assign({}, record, { default: conn.configuration[0].default })],
    ["PUT", "/api/integration/configuration/c1/", (url, body) => { conn.configuration[0].default = body.default; return body; }],
    ["GET", "/api/3/system_settings", () => ({ "hydra:member": [{ name: "TAXII", publicValues: { status: { enabled: true } } }] })],
    ["POST", "/api/query/system_queries", () => ({ "hydra:totalItems": o.recordCount })],
    ["POST", "/api/triggers/1/notrigger/" + PB_A, () => ({ status: "ok" })]
  ];
  return { extraRoutes, conn, opts: o };
}

function readyPlatform(opts) {
  const r = readinessPlatform(opts);
  const decl = JSON.stringify(READY_CTRL_DECL);
  // Alpha (manual, the one with the setup run) declares the readiness; Beta is on-create.
  return Object.assign(makePlatform({ stepArgsA: { sase_group: "G1", threshold: "5", _readiness: decl, _readiness_state: "{}" }, extraRoutes: r.extraRoutes }), { conn: r.conn, opts: r.opts });
}

function countCalls(p, method, prefix) {
  return p.calls.filter((c) => c.method === method && c.url.split("?")[0].indexOf(prefix) === 0).length;
}

// A later visit to the page: a new injector, the same browser storage and box.
function revisit(platform, panels) {
  angular.mock.module.$$cleanup();
  angular.mock.module.$$beforeEach.call({});
  return setup(platform, true, panels);
}

describe("readiness panel", () => {
  beforeEach(() => { window.sessionStorage.clear(); window.localStorage.clear(); });

  test("the tab label counts the passing checks; the healthcheck runs after the cheap batch", () => {
    const p = readyPlatform();
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    // conn-a config + default, TAXII, group pass; the feed and the manual tick fail; healthcheck passes.
    expect(s.readiness.items.map((i) => i.id)).toEqual(["conn:conn-a:config", "conn:conn-a:default", "conn:conn-a:health", "taxii", "feed", "group", "fgt"]);
    expect(s.tabLabel("readiness")).toBe("Use case health");
    expect(s.tabBadge("readiness")).toBe("3 not ready");
    expect(s.tabBadge("settings")).toBe("");
    expect(s.readinessResult({ id: "conn:conn-a:health" }).state).toBe("pass");
    const settingsAt = p.calls.findIndex((c) => c.method === "GET" && c.url.indexOf("/api/3/system_settings") === 0);
    const healthAt = p.calls.findIndex((c) => c.method === "GET" && c.url.indexOf("/healthcheck/") >= 0);
    expect(settingsAt).toBeGreaterThan(-1);
    expect(healthAt).toBeGreaterThan(settingsAt);
  });

  test("the healthcheck asks for the installed version, not a stale declared one", () => {
    const r = readinessPlatform();
    const decl = JSON.stringify(Object.assign({}, READY_CTRL_DECL, { connectors: [{ name: "conn-a", version: "1.0.1", configs: [] }] }));
    const p = makePlatform({ stepArgsA: { sase_group: "G1", threshold: "5", _readiness: decl, _readiness_state: "{}" }, extraRoutes: r.extraRoutes });
    const ctx = setup(p, true);
    settle(ctx);
    expect(countCalls(p, "GET", "/api/integration/connectors/healthcheck/conn-a/1.2.0/")).toBe(1);
    expect(countCalls(p, "GET", "/api/integration/connectors/healthcheck/conn-a/1.0.1/")).toBe(0);
    expect(ctx.$scope.readinessResult({ id: "conn:conn-a:health" }).state).toBe("pass");
  });
  test("a second load inside five minutes reads the healthcheck from the session cache", () => {
    const p = readyPlatform();
    const ctx = setup(p, true);
    settle(ctx);
    expect(countCalls(p, "GET", "/api/integration/connectors/healthcheck/")).toBe(1);
    ctx.$scope.loadReadiness({});
    settle(ctx);
    expect(countCalls(p, "GET", "/api/integration/connectors/healthcheck/")).toBe(1);
    expect(ctx.$scope.readinessResult({ id: "conn:conn-a:health" }).state).toBe("pass");
    expect(window.sessionStorage.getItem("pcp.readiness.cccccccc-0000-4000-8000-0000000000c1")).not.toBeNull();
  });

  test("the widget shows only a loading line until the first load is done", () => {
    const p = readyPlatform({ defaultFlag: true, recordCount: 1 });
    const ctx = setup(p, true);
    expect(ctx.$scope.booted).toBe(false);
    expect(ctx.$scope.viewClasses()).toContain("pcp-booting");
    expect(ctx.$scope.viewClassString()).toMatch(/pcp-booting/);
    settle(ctx);
    expect(ctx.$scope.booted).toBe(true);
    expect(ctx.$scope.viewClasses()).not.toContain("pcp-booting");
  });

  test("a check that just passed is not asked again until Re-check all", () => {
    const p = readyPlatform({ defaultFlag: true, recordCount: 1 });
    const ctx = setup(p, true);
    settle(ctx);
    const records = () => countCalls(p, "GET", "/api/3/system_settings");
    const first = records();
    expect(ctx.$scope.readinessResult({ id: "conn:conn-a:config" }).state).toBe("pass");
    ctx.$scope.loadReadiness({});
    settle(ctx);
    expect(records()).toBe(first);
    expect(ctx.$scope.readiness.provenCount).toBeGreaterThan(0);
    ctx.$scope.loadReadiness({ force: true });
    settle(ctx);
    expect(records()).toBeGreaterThan(first);
    expect(ctx.$scope.readiness.provenCount).toBe(0);
  });

  test("checks show in product groups; a group with a failing check starts open, a passing one closed", () => {
    const p = readyPlatform({ defaultFlag: true, recordCount: 1 });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.readiness.groups.map((g) => g.name)).toEqual(["Conn", "FortiSOAR", "To confirm"]);
    expect(s.readiness.open["Conn"]).toBe(false);
    expect(s.readiness.open["To confirm"]).toBe(true);
    expect(s.readinessGroupSummary(s.readiness.groups[0])).toMatchObject({ total: 3, passing: 3 });
    s.readinessToggleGroup(s.readiness.groups[0]);
    expect(s.readiness.open["Conn"]).toBe(true);
    s.loadReadiness({ force: true });
    settle(ctx);
    expect(s.readiness.open["Conn"]).toBe(true);
  });

  test("a collection with open checks opens on the setup wizard with the other tabs hidden; Skip setup warns first", () => {
    const p = readyPlatform({ defaultFlag: true, recordCount: 1 });
    const ctx = setup(p, true, ["readiness", "settings", "actions"]);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.gate.on).toBe(true);
    expect(s.active).toBe("readiness");
    expect(s.wizard.open).toBe(true);
    expect(s.wizardItem().kind).toBe("manual");
    s.gateSkip();
    expect(s.gate.confirm).toBe(true);
    expect(s.gate.on).toBe(true);
    expect(s.gateOpenChecks().map((i) => i.kind)).toContain("manual");
    s.gateStay();
    expect(s.gate.confirm).toBe(false);
    s.gateSkip();
    s.gateSkipAnyway();
    expect(s.gate.on).toBe(false);
    expect(s.gate.skipped).toBe(true);
    expect(window.sessionStorage.getItem("pcp.setupSkipped." + CID)).toBe("1");
    s.loadReadiness({ force: true });
    settle(ctx);
    expect(s.gate.on).toBe(false);
    s.gateResume();
    expect(s.gate.on).toBe(true);
    expect(s.wizard.open).toBe(true);
  });

  test("Open setup on a page that loaded with setup skipped: a re-check leaves the operator on their check", () => {
    window.sessionStorage.setItem("pcp.setupSkipped." + CID, "1");
    const ctx = setup(readyPlatform({ defaultFlag: true, recordCount: 0 }), true, ["readiness", "settings", "actions"]);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.gate.on).toBe(false);
    s.gateResume();
    const first = s.wizard.index;
    s.wizardNext(true);
    settle(ctx);
    const at = s.wizard.index;
    expect(at).toBeGreaterThan(first);
    s.loadReadiness({ force: true });
    settle(ctx);
    expect(s.wizard.index).toBe(at);
  });

  test("the first Re-check and next goes to the next open check, not past it", () => {
    const p = readyPlatform({ defaultFlag: true, recordCount: 0 });
    const ctx = setup(p, true, ["readiness", "settings", "actions"]);
    settle(ctx);
    const s = ctx.$scope;
    const from = s.wizard.index;
    const id = s.wizardItem().id;
    // The check the wizard opened on is fixed on the box, then the operator presses Re-check and next.
    const orig = window.pcp.evaluateCheap;
    window.pcp.evaluateCheap = (it, c) => (it.id === id ? { state: "pass", detail: "Fixed" } : orig(it, c));
    s.wizardNext(false);
    settle(ctx);
    window.pcp.evaluateCheap = orig;
    expect(s.wizard.index).toBe(from + 1);
  });

  test("a pass older than five minutes is read from the box again, so a connector that broke stops showing Ready", () => {
    const p = readyPlatform({ defaultFlag: true, recordCount: 1 });
    const now = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(now);
    try {
      settle(setup(p, true));
      p.opts.healthStatus = "Disconnected";
      clock.mockReturnValue(now + 4 * 60 * 1000);
      const soon = revisit(p);
      settle(soon);
      expect(soon.$scope.readinessResult({ id: "conn:conn-a:health" }).state).toBe("pass");
      clock.mockReturnValue(now + 6 * 60 * 1000);
      const later = revisit(p);
      settle(later);
      expect(later.$scope.readinessResult({ id: "conn:conn-a:health" }).state).toBe("fail");
      expect(later.$scope.readiness.provenCount).toBe(0);
    } finally { clock.mockRestore(); }
  });

  test("a check that fails after setup was finished shows a banner and leaves the other tabs open", () => {
    const p = readyPlatform({ defaultFlag: true, recordCount: 1 });
    const tabs = ["readiness", "settings", "actions"];
    const first = setup(p, true, tabs);
    settle(first);
    expect(first.$scope.gate.on).toBe(true);
    expect(first.$scope.gate.finished).toBe(false);
    first.$scope.readinessTick(first.$scope.readiness.items.filter((i) => i.id === "fgt")[0]);
    settle(first);
    first.$scope.loadReadiness({ force: true });
    settle(first);
    expect(first.$scope.gate.on).toBe(false);
    expect(first.$scope.gate.finished).toBe(true);
    p.opts.healthStatus = "Disconnected";
    window.localStorage.removeItem("pcp.proven." + CID);
    window.sessionStorage.clear();
    const later = revisit(p, tabs);
    settle(later);
    expect(later.$scope.gateOpenChecks().map((i) => i.id)).toEqual(["conn:conn-a:health"]);
    expect(later.$scope.gate.on).toBe(false);
    expect(later.$scope.gate.finished).toBe(true);
  });

  test("a count of 0 is never drawn as a problem", () => {
    const ctx = setup(readyPlatform(), true);
    settle(ctx);
    const s = ctx.$scope;
    s.overview.counts = { "A:0": 0, "A:1": 3, "A:2": 0 };
    expect(s.metricTone("A", 0, { tone: "bad" })).toBe("");
    expect(s.metricTone("A", 1, { tone: "bad" })).toBe("bad");
    expect(s.metricTone("A", 2, { tone: "ok" })).toBe("ok");
  });

  test("no gate when the Readiness tab is not shown", () => {
    const ctx = setup(readyPlatform({ defaultFlag: true, recordCount: 1 }), true);
    settle(ctx);
    expect(ctx.$scope.gate.on).toBe(false);
  });

  test("Take me there navigates the app to the link's path", () => {
    const p = readyPlatform();
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    const loc = ctx.$location;
    const item = s.readiness.items.filter((i) => i.id === "conn:conn-a:config")[0];
    s.readinessGo(item);
    expect(loc.url()).toBe("/content-hub/my-content/?contentType=connector&searchText=conn-a");
  });

  test("a connector with no configuration offers no Set as default", () => {
    const p = readyPlatform({ noConfig: true });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    const item = s.readiness.items.filter((i) => i.id === "conn:conn-a:default")[0];
    expect(s.readinessResult(item)).toMatchObject({ state: "fail", detail: "No configuration for conn-a; add one in Connectors" });
    expect(s.readinessCanFix(item)).toBe(false);
    // The healthcheck row says the same thing in plain words.
    const health = s.readiness.items.filter((i) => i.id === "conn:conn-a:health")[0];
    expect(s.readinessResult(health).detail).toBe("No configuration for conn-a; add one in Connectors");
  });

  test("the setup stepper: node states, the dependency line, skipped and revisited steps, and Finish on the last step", () => {
    const p = readyPlatform({ noConfig: true });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    s.openWizard();
    expect(s.wizard.list.slice(0, 3).map((i) => i.id)).toEqual(["conn:conn-a:config", "conn:conn-a:default", "conn:conn-a:health"]);
    expect(s.wizardNodeState(0)).toBe("current");
    expect(s.wizardNodeState(1)).toBe("pending");
    expect(s.wizardNodeClickable(1)).toBe(false);
    expect(s.wizardDetail()).toBe("No configuration for conn-a; add one in Connectors");
    // Skip for now marks the step skipped and moves on; the next step names the step it waits for.
    s.wizardNext(true);
    expect(s.wizardNodeState(0)).toBe("skipped");
    expect(s.wizardNodeClickable(0)).toBe(true);
    expect(s.wizardNodeState(1)).toBe("current");
    expect(s.wizardDetail()).toBe("Depends on step 1 (" + s.wizard.list[0].label + "). Finish that step first.");
    expect(s.wizardDetail()).toMatch(/conn-a/);
    s.wizardNext(true);
    expect(s.wizardNodeState(1)).toBe("skipped");
    expect(s.wizardDetail()).toBe("Depends on step 2 (" + s.wizard.list[1].label + "). Finish that step first.");
    // The stepper nodes are groups: the connector's checks share one node, with a count of passing checks.
    const group = s.wizardGroupCurrent();
    expect(group).toBe(0);
    expect(s.wizard.groups[group].indexes).toEqual([0, 1, 2]);
    expect(s.wizardGroupCount(group)).toEqual({ passing: 0, total: 3 });
    expect(s.wizardGroupState(group)).toBe("current");
    expect(s.wizardGroupItems()).toEqual([0, 1, 2]);
    expect(s.wizardCheckWord(0)).toBe("Skipped");
    // A visited step can be opened again from its node; a visited step that still fails is "not ready".
    s.wizardGoto(0);
    expect(s.wizard.index).toBe(0);
    expect(s.wizardNodeState(0)).toBe("current");
    expect(s.wizardNodeState(2)).toBe("bad");
    s.wizardGoto(2);
    expect(s.wizard.index).toBe(2);
    expect(s.wizardNodeState(2)).toBe("current");
    // Finish is the label on the last step; moving past it ends the list.
    while (!s.wizardIsLast()) s.wizardNext(true);
    expect(s.wizardIsLast()).toBe(true);
    s.wizardNext(true);
    expect(s.wizardDone()).toBe(true);
  });

  test("a connector's raw token error reads as a plain sentence, with the platform text kept for Details", () => {
    const raw = '500: {"code":500,"source":"token","error":{"message":"Internal Server Error."}} Connector :: fortinet-fortisaseV1.0.3';
    const p = readyPlatform({ healthStatus: "Unavailable", healthMessage: raw });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    const health = s.readiness.items.filter((i) => i.id === "conn:conn-a:health")[0];
    const r = s.readinessResult(health);
    expect(r.state).toBe("fail");
    expect(r.detail).toMatch(/ answered 500 \(Internal Server Error\) while getting a token\. Check the connector's credentials, then re-check\.$/);
    expect(r.detail).not.toMatch(/Connector ::|\{/);
    expect(r.raw).toBe(raw);
    s.toggleRaw(health.id);
    expect(s.rawOpen[health.id]).toBe(true);
    s.toggleRaw(health.id);
    expect(s.rawOpen[health.id]).toBe(false);
  });

  test("a no-configuration platform error is shown plainly, never as the INTEGRATION code", () => {
    const p = readyPlatform({ healthStatus: "Unavailable", healthMessage: "INTEGRATION-12: Could not find a connector configuration" });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    const health = s.readiness.items.filter((i) => i.id === "conn:conn-a:health")[0];
    expect(s.readinessResult(health)).toMatchObject({ state: "fail", detail: "No configuration for conn-a; add one in Connectors" });
    expect(JSON.stringify(s.readiness.results)).not.toMatch(/INTEGRATION-/);
    expect(s.readinessCanFix(health)).toBe(false);
  });

  test("Re-check runs the healthcheck again", () => {
    const p = readyPlatform();
    const ctx = setup(p, true);
    settle(ctx);
    ctx.$scope.loadReadiness({ force: true });
    settle(ctx);
    expect(countCalls(p, "GET", "/api/integration/connectors/healthcheck/")).toBe(2);
  });

  test("Set as default reads the record, writes only the default flag, then re-reads the box", () => {
    const p = readyPlatform({ defaultFlag: false });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    const item = s.readiness.items.filter((i) => i.id === "conn:conn-a:default")[0];
    expect(s.readinessResult(item).state).toBe("fail");
    expect(s.readinessCanFix(item)).toBe(true);
    s.readinessFix(item);
    settle(ctx);
    const put = p.calls.filter((c) => c.method === "PUT" && c.url === "/api/integration/configuration/c1/")[0];
    expect(put.body.default).toBe(true);
    expect(put.body.config).toEqual({ server: "fsr.example.com", token: "real-token" });
    expect(put.body.name).toBe("Prod");
    expect(s.readinessResult(item).state).toBe("pass");
    expect(s.readiness.notes[item.id]).toBe("Set as default.");
  });

  test("Set as default is refused when the stored secret came back masked: nothing is written", () => {
    const p = readyPlatform({ defaultFlag: false, masked: true });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    const item = s.readiness.items.filter((i) => i.id === "conn:conn-a:default")[0];
    s.readinessFix(item);
    settle(ctx);
    expect(p.calls.some((c) => c.method === "PUT" && c.url.indexOf("/api/integration/configuration/") === 0)).toBe(false);
    expect(s.readiness.notes[item.id]).toMatch(/masked/);
  });

  test("Set as default is disabled with a reason without connector permission", () => {
    const p = readyPlatform({ defaultFlag: false });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    s.canFixConnectors = false;
    const item = s.readiness.items.filter((i) => i.id === "conn:conn-a:default")[0];
    expect(s.readinessBlocked(item)).toMatch(/connector configurations/);
    s.readinessFix(item);
    settle(ctx);
    expect(p.calls.some((c) => c.method === "PUT")).toBe(false);
  });

  test("a manual tick writes _readiness_state on the declaring step, keeps the other arguments, and reads back", () => {
    const p = readyPlatform();
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    const item = s.readiness.items.filter((i) => i.id === "fgt")[0];
    s.readinessTick(item);
    settle(ctx);
    const put = p.calls.filter((c) => c.method === "PUT" && c.url === "/api/3/workflow_steps/" + STEP_A)[0];
    expect(put.body.arguments.sase_group).toBe("G1");
    expect(put.body.arguments.threshold).toBe("5");
    expect(put.body.arguments._readiness).toBeDefined();
    const state = JSON.parse(put.body.arguments._readiness_state);
    expect(Object.keys(state)).toEqual(["fgt"]);
    expect(state.fgt.by).toBe("tester");
    expect(s.readinessResult(item).state).toBe("pass");
    // Re-check all reads the tick back, not the step as it was when the page loaded.
    s.loadReadiness({ force: true });
    settle(ctx);
    expect(s.readinessResult(item).state).toBe("pass");
    // Ticking again clears it.
    s.readinessTick(item);
    settle(ctx);
    expect(s.readinessResult(item).state).toBe("fail");
  });

  test("a manual tick is refused without playbook update permission and writes nothing", () => {
    const p = readyPlatform();
    const ctx = setup(p, false);
    settle(ctx);
    const s = ctx.$scope;
    const item = s.readiness.items.filter((i) => i.id === "fgt")[0];
    expect(s.readinessBlocked(item)).toMatch(/permission/);
    s.readinessTick(item);
    settle(ctx);
    expect(p.calls.some((c) => c.method === "PUT")).toBe(false);
  });

  test("a settings save keeps the readiness vars in the arguments it writes", () => {
    const p = readyPlatform();
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    s.readinessTick(s.readiness.items.filter((i) => i.id === "fgt")[0]);
    settle(ctx);
    s.settings.drafts.sase_group = "G2";
    s.saveSettings();
    settle(ctx);
    const put = p.calls.filter((c) => c.method === "PUT" && c.url === "/api/3/workflow_steps/" + STEP_A).slice(-1)[0];
    expect(put.body.arguments.sase_group).toBe("G2");
    expect(JSON.parse(put.body.arguments._readiness_state).fgt).toBeDefined();
    expect(put.body.arguments._readiness).toBeDefined();
  });

  test("the wizard stops on the first open check, holds it when Next finds it still failing, and advances once it passes", () => {
    const p = readyPlatform({ defaultFlag: false });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    s.openWizard();
    expect(s.wizardItem().id).toBe("conn:conn-a:default");
    s.wizardNext(false);
    settle(ctx);
    expect(s.wizardItem().id).toBe("conn:conn-a:default");
    expect(s.wizard.message).toMatch(/Still not set/);
    p.conn.configuration[0].default = true;
    s.wizardNext(false);
    settle(ctx);
    expect(s.wizardItem().id).toBe("conn:conn-a:health");
  });

  test("the wizard's Skip moves on without a re-check, and Ready appears only when nothing is open", () => {
    const p = readyPlatform({ defaultFlag: true, recordCount: 0 });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    s.openWizard();
    expect(s.wizardItem().id).toBe("feed");
    s.wizardNext(true);
    expect(s.wizardItem().id).toBe("group");
    expect(s.wizardDone()).toBe(false);
    expect(s.wizardOpenItems().map((i) => i.id)).toEqual(["feed", "fgt"]);
  });

  test("a record check's run fix starts the named manual playbook and says so until the record appears", () => {
    const p = readyPlatform({ defaultFlag: true, recordCount: 0 });
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    const item = s.readiness.items.filter((i) => i.id === "feed")[0];
    expect(s.readinessCanFix(item)).toBe(true);
    s.readinessFix(item);
    settle(ctx);
    expect(p.calls.some((c) => c.method === "POST" && c.url === "/api/triggers/1/notrigger/" + PB_A)).toBe(true);
    expect(s.readiness.notes[item.id]).toMatch(/Re-check when the run finishes/);
  });

  test("a playbook with no readiness declaration shows an empty checklist and asks the box for nothing", () => {
    const p = makePlatform();
    const ctx = setup(p, true);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.readiness.items).toEqual([]);
    expect(s.tabLabel("readiness")).toBe("Use case health");
    expect(p.calls.some((c) => c.url.indexOf("/api/integration/connectors/") === 0)).toBe(false);
    expect(p.calls.some((c) => c.url.indexOf("/api/3/system_settings") === 0)).toBe(false);
  });
});

// ---------------------------------------------------------------- use cases
// A collection that declares use cases: A (core, on by default) is the only one
// on; B (the pull, with a schedule) needs A; C (a feed in another collection) is off.
const CID_FEEDS = "dddddddd-0000-4000-8000-0000000000d1";
const PB_C = "33333333-3333-4333-8333-333333333333";
const UC_DECL = { v: 1,
  useCases: [
    { id: "A", label: "Core work", summary: "The core.", default: "on", requires: [], playbooks: ["Alpha"], schedules: [],
      overview: { metrics: [{ label: "All widgets", module: "gadgets" },
        { label: "Broken", module: "gadgets", tone: "bad", filters: [{ field: "state.itemValue", value: "Broken" }] }],
        actions: [{ playbook: "Alpha", label: "Run alpha" }],
        steps: [{ title: "Look at the runs", text: "See what ran.", tab: "runs" }] } },
    { id: "B", label: "Pull", summary: "The pull.", default: "off", requires: ["A"], playbooks: ["Beta"], schedules: ["Nightly pull"] },
    { id: "C", label: "Feed", summary: "The feed.", default: "off", requires: [], playbooks: ["collection:Feeds"], schedules: [] }
  ],
  checks: [
    { id: "gv", kind: "manual", label: "Globals filled", useCase: "A" },
    { id: "feed", kind: "manual", label: "Feed URL set", useCase: "C" }
  ] };

function withCreate(decl) {
  const d = JSON.parse(JSON.stringify(decl));
  d.useCases[1].createSchedules = [{ name: "Nightly pull", playbook: "Beta", cron: "*/5 * * * *" }];
  return d;
}

// Playbooks, the Feeds collection and the scheduled task, all switched through the platform's own routes.
function useCasePlatform(opts) {
  const o = Object.assign({ activeA: false, activeB: false, schedOn: false, rotateSchedId: false }, opts || {});
  const wf = { [PB_A]: { name: "Alpha", isActive: o.activeA }, [PB_B]: { name: "Beta", isActive: o.activeB }, [PB_C]: { name: "Gamma", isActive: false } };
  const sched = { 9: { id: 9, name: "Nightly pull", enabled: o.schedOn, task: "workflow.tasks.periodic_task" } };
  let reads = 0;
  const put = (uuid) => (u, b) => { wf[uuid].isActive = b.isActive; return { uuid, isActive: b.isActive }; };
  const p = makePlatform({
    stepArgsA: { sase_group: "G1", threshold: "5", _readiness: JSON.stringify(o.createSched ? withCreate(UC_DECL) : UC_DECL), _readiness_state: "{}" },
    extraRoutes: [
      ["GET", "/api/3/workflow_collections", () => ({ "hydra:member": [{ uuid: CID_FEEDS, name: "Feeds" }] })],
      ["GET", "/api/3/workflows", (url) => (url.indexOf(encodeURIComponent("/api/3/workflow_collections/" + CID_FEEDS)) >= 0
        ? { "hydra:member": [{ uuid: PB_C, name: "Gamma", description: "Runs gamma.", isActive: wf[PB_C].isActive }] }
        : { "hydra:member": [
          { uuid: PB_A, name: "Alpha", isActive: wf[PB_A].isActive, triggerStep: "/api/3/workflow_steps/" + TRG_A },
          { uuid: PB_B, name: "Beta", isActive: wf[PB_B].isActive, triggerStep: "/api/3/workflow_steps/" + TRG_B }] })],
      ["GET", "/api/3/workflows/" + PB_A, () => ({ isActive: wf[PB_A].isActive, steps: ["/api/3/workflow_steps/" + STEP_A] })],
      ["GET", "/api/3/workflows/" + PB_B, () => ({ isActive: wf[PB_B].isActive, steps: ["/api/3/workflow_steps/" + STEP_B] })],
      ["POST", "/api/query/gadgets", (u, b) => ({ "hydra:totalItems": b.filters.length ? 3 : 12, "hydra:member": [] })],
      ["POST", "/api/triggers/1/notrigger/" + PB_A, () => ({})],
      ["PUT", "/api/3/workflows/" + PB_A, put(PB_A)],
      ["PUT", "/api/3/workflows/" + PB_B, put(PB_B)],
      ["PUT", "/api/3/workflows/" + PB_C, put(PB_C)],
      ["GET", "/api/wf/api/scheduled/", () => ({ "hydra:member": Object.keys(sched).map((k) => (o.rotateSchedId ? Object.assign({}, sched[k], { id: "tok" + (++reads) }) : sched[k])) })],
      ["POST", "/api/wf/api/scheduled/", (u, b) => { sched[9] = Object.assign({ id: 9 }, b); return sched[9]; }],
      ["PUT", "/api/wf/api/scheduled/9/", (u, b) => { sched[9].enabled = b.enabled; return sched[9]; }]
    ].concat(o.rotateSchedId ? Array.from({ length: 60 }, (_, i) => ["PUT", "/api/wf/api/scheduled/tok" + (i + 1) + "/", (u, b) => { sched[9].enabled = b.enabled; return sched[9]; }]) : [])
  });
  p.wf = wf; p.sched = sched;
  return p;
}

function writesTo(p, method, prefix) {
  return p.calls.filter((c) => c.method === method && c.url.split("?")[0] === prefix);
}

describe("use cases: the choice, the cascade, and the activation", () => {
  beforeEach(() => { window.sessionStorage.clear(); window.localStorage.clear(); });

  test("overview: the tab exists only for a chosen use case that declares one, counts come from its filters, and its action starts the playbook", () => {
    const p = useCasePlatform({ activeA: true });
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.panels).toContain("overview");
    expect(s.active).toBe("readiness");
    expect(s.panelShown("overview")).toBe(true);
    expect(s.overviewCards().map((u) => u.id)).toEqual(["A"]);
    s.setActive("overview");
    settle(ctx);
    expect(s.metricText("A", 0)).toBe("12");
    expect(s.metricText("A", 1)).toBe("3");
    const q = p.calls.filter((c) => c.method === "POST" && c.url.indexOf("/api/query/gadgets") === 0);
    expect(q.map((c) => c.body.filters)).toEqual([[], [{ field: "state.itemValue", operator: "eq", value: "Broken" }]]);
    s.overviewRun(s.overviewCards()[0].overview.actions[0]);
    settle(ctx);
    expect(writesTo(p, "POST", "/api/triggers/1/notrigger/" + PB_A).length).toBe(1);
    expect(s.overview.run.Alpha.ok).toBe(true);
  });

  test("the other tabs follow the chosen use cases: a chosen use case's playbooks from another collection are adopted, an unchosen one's are not", () => {
    const p = useCasePlatform({ activeA: true });
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.adopted.map((x) => x.name)).toEqual([]);
    s.useCaseToggle("C");
    s.loadReadiness({});
    settle(ctx);
    expect(s.adopted.map((x) => x.name)).toEqual(["Gamma"]);
    expect(s.adopted[0].description).toBe("Runs gamma.");
    expect(s.playbooks.map((x) => x.name)).not.toContain("Gamma");
    // Reached through "collection:Feeds", so it carries that collection's name; one of our own has its collection.
    expect(s.collectionOf({ uuid: PB_C }).name).toBe("Feeds");
    expect(s.collectionOf({ uuid: PB_A }).name).toBe("Demo");
    s.useCaseToggle("C");
    s.loadReadiness({});
    settle(ctx);
    expect(s.adopted).toEqual([]);
  });

  test("no saved choice: the wizard starts from the use cases that are on, so nothing in use is offered to be turned off", () => {
    const p = useCasePlatform({ activeA: true, activeB: true });
    const ctx = setup(p, true, ["readiness"]);
    settle(ctx);
    const s = ctx.$scope;
    expect(Object.keys(s.readiness.chosen).sort()).toEqual(["A", "B"]);
    const plan = s.useCasePlan();
    expect(plan.turnOff.playbooks).toEqual([]);
    // The upgrade switched the schedule off: turning it on again is what is left to do.
    expect(plan.turnOn.schedules.map((x) => x.name)).toEqual(["Nightly pull"]);
    expect(writesTo(p, "PUT", "/api/3/workflows/" + PB_A).length).toBe(0);
  });

  function turnOnB(p) {
    const ctx = setup(p, true, ["readiness"]);
    settle(ctx);
    ctx.$scope.useCaseToggle("B");
    expect(ctx.$scope.useCasePlan().missing.schedules).toEqual([]);
    expect(ctx.$scope.useCasePlan().turnOn.schedules.map((x) => x.name)).toEqual(["Nightly pull"]);
    ctx.$scope.useCaseApply();
    settle(ctx);
    expect(ctx.$scope.useCaseRun.result.ok).toBe(true);
    return writesTo(p, "POST", "/api/wf/api/scheduled/");
  }

  test("a described schedule the box does not have is created when its use case is turned on", () => {
    const p = useCasePlatform({ createSched: true });
    delete p.sched[9];
    const made = turnOnB(p);
    expect(made).toHaveLength(1);
    expect(made[0].body).toMatchObject({ name: "Nightly pull", enabled: true, crontab: { minute: "*/5", hour: "*", timezone: "UTC" }, kwargs: { wf_iri: "/api/3/workflows/" + PB_B } });
  });

  test("a described schedule that is already there is switched on and keeps its own time", () => {
    const p = useCasePlatform({ createSched: true });
    p.sched[9].crontab = { minute: "7" };
    expect(turnOnB(p)).toHaveLength(0);
    expect(p.sched[9]).toMatchObject({ enabled: true, crontab: { minute: "7" } });
  });

  test("no saved choice and nothing on: the wizard starts from the defaults", () => {
    const ctx = setup(useCasePlatform(), true, ["readiness"]);
    settle(ctx);
    expect(Object.keys(ctx.$scope.readiness.chosen)).toEqual(["A"]);
  });

  test("look: the configured styles apply, an unknown one falls back, and the picker is only there when asked for", () => {
    const ctx = setup(useCasePlatform(), true, ["readiness"]);
    settle(ctx);
    const l = ctx.$scope.look;
    expect([l.picker, l.tabs, l.wizard]).toEqual([false, "pills", "top"]);
    expect(l.panels).toEqual({ overview: "tiles", readiness: "table", settings: "table", actions: "grid", runs: "table", records: "table", inputs: "cards", history: "table" });
    expect(ctx.$scope.viewClasses()).toContain("pcp-v-runs-table");
    expect(ctx.$scope.wizardPct()).toBeGreaterThanOrEqual(0);
  });

  test("lists the page repeats over stay the same object until they change, so AngularJS does not redraw forever", () => {
    const ctx = setup(useCasePlatform({ activeA: true }), true, ["readiness", "records"]);
    settle(ctx);
    const s = ctx.$scope;
    const cards = s.useCaseCards();
    expect(cards.length).toBeGreaterThan(0);
    expect(s.useCaseCards()).toBe(cards);
    s.useCaseToggle("C");
    expect(s.useCaseCards()).not.toBe(cards);
    s.records.rows = [{ module: "alerts" }];
    const mods = s.recordModules();
    expect(s.recordModules()).toBe(mods);
    s.records.rows = [{ module: "alerts" }, { module: "indicators" }];
    expect(s.recordModules().length).toBe(2);
  });

  test("use case cards list the playbooks they turn on and open on a click; the bar counts ready checks", () => {
    const ctx = setup(useCasePlatform({ activeA: true }), true, ["readiness"]);
    settle(ctx);
    const s = ctx.$scope;
    const a = s.useCaseCards().filter((c) => c.id === "A")[0];
    expect(a.playbooks.length).toBeGreaterThan(0);
    expect(s.ucOpen.A).toBeFalsy();
    s.ucToggleOpen("A", { target: { tagName: "DIV" } });
    expect(s.ucOpen.A).toBe(true);
    s.ucToggleOpen("A", { target: { tagName: "INPUT" } });
    expect(s.ucOpen.A).toBe(true);
    s.wizard.list = [{ id: "x" }, { id: "y" }];
    s.readinessPassing = (it) => it.id === "x";
    expect(s.wizardReady()).toBe(1);
    expect(s.wizardPct()).toBe(50);
  });

  test("overview: a use case that is switched off, or that declares none, adds no tab", () => {
    const p = useCasePlatform();
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    s.useCaseToggle("A");
    expect(s.panelShown("overview")).toBe(false);
  });

  test("the schedule is found by name: the box gives its id as a token that is different on every read", () => {
    const p = useCasePlatform({ rotateSchedId: true });
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    s.useCaseToggle("B");
    s.useCaseApply();
    settle(ctx);
    expect(p.sched[9].enabled).toBe(true);
    expect(s.useCaseRun.result.ok).toBe(true);
    expect(s.useCaseRun.result.text).toBe("Turned on 2 playbooks and 1 schedule. Read back: as planned.");
  });

  test("Continue stays locked after Turn these on until the checks are read again", () => {
    const p = useCasePlatform();
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    let done;
    const real = s.loadReadiness;
    s.loadReadiness = (o) => real(o).then(() => ({ then: (ok) => { done = ok; } }));
    s.useCaseApply();
    settle(ctx);
    expect(s.useCaseRun.result.ok).toBe(true);
    expect(typeof done).toBe("function");
    expect(s.useCaseRun.busy).toBe(true);
    done();
    settle(ctx);
    expect(s.useCaseRun.busy).toBe(false);
  });

  test("a setting cannot be saved while the wizard re-checks, so an older answer never overwrites it", () => {
    const p = useCasePlatform();
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    const it = { id: "g1", kind: "global_variable", variable: "X" };
    s.globalDraft.g1 = "value";
    expect(s.globalSaveBlocked(it)).toBe(false);
    s.wizard.busy = true;
    expect(s.globalSaveBlocked(it)).toBe(true);
    s.wizard.busy = false;
    delete s.globalDraft.g1;
    expect(s.globalSaveBlocked(it)).toBe(true);
  });

  test("only the default choice is set up: B and C are not shown, counted, or asked for", () => {
    const p = useCasePlatform();
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.useCaseMode()).toBe(true);
    expect(s.readiness.useCases.map((u) => u.id)).toEqual(["A", "B", "C"]);
    expect(s.useCaseChosen("A")).toBe(true);
    expect(s.useCaseChosen("B")).toBe(false);
    const ids = s.readiness.items.map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining(["gv", "uc:A:activate"]));
    expect(ids).not.toContain("feed");
    expect(ids.filter((id) => /^uc:(B|C):/.test(id))).toEqual([]);
    // Not counted: the tab label totals only what is set up.
    expect(s.readinessSummary().total).toBe(ids.length);
    // No saved choice yet, so the wizard opens on the use-case step.
    expect(s.wizard.stage).toBe("choose");
    // A's globals check is not ticked yet, so A is still open.
    expect(s.useCaseStatusText()).toBe("Not ready yet: Core work. Not turned on: Pull, Feed");
  });

  test("turning B on turns A on too; saving writes the choice to the home step and reads it back", () => {
    const p = useCasePlatform();
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    s.useCaseToggle("B");
    expect(s.useCaseChosen("A")).toBe(true);
    expect(s.useCaseChosen("B")).toBe(true);
    expect(s.useCaseDirty()).toBe(true);
    s.useCaseSave();
    settle(ctx);
    const put = p.calls.filter((c) => c.method === "PUT" && c.url === "/api/3/workflow_steps/" + STEP_A)[0];
    expect(JSON.parse(put.body.arguments._use_cases_state).chosen).toEqual(["A", "B"]);
    expect(put.body.arguments.sase_group).toBe("G1");
    expect(put.body.arguments._readiness).toBeDefined();
    expect(s.useCaseDirty()).toBe(false);
    expect(s.readiness.saved.chosen).toEqual(["A", "B"]);
    expect(s.readiness.items.map((i) => i.id)).toEqual(expect.arrayContaining(["uc:B:activate"]));
  });

  test("the plan says what turns on; Turn these on switches the playbooks, then the schedule, and reads back", () => {
    const p = useCasePlatform();
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    s.useCaseToggle("B");
    expect(s.useCasePlan().text).toBe("Will turn on 2 playbooks and 1 schedule.");
    s.useCaseApply();
    settle(ctx);
    const pbPuts = p.calls.filter((c) => c.method === "PUT" && /^\/api\/3\/workflows\//.test(c.url));
    expect(pbPuts.map((c) => [c.url, c.body])).toEqual([
      ["/api/3/workflows/" + PB_A, { isActive: true }],
      ["/api/3/workflows/" + PB_B, { isActive: true }]
    ]);
    const schedIdx = p.calls.findIndex((c) => c.method === "PUT" && c.url.indexOf("/api/wf/api/scheduled/9/") === 0);
    const lastPbIdx = p.calls.lastIndexOf(pbPuts[pbPuts.length - 1]);
    expect(schedIdx).toBeGreaterThan(lastPbIdx);
    expect(p.calls[schedIdx].body.enabled).toBe(true);
    expect(p.sched[9].enabled).toBe(true);
    expect(p.wf[PB_B].isActive).toBe(true);
    expect(s.useCaseRun.result.ok).toBe(true);
    expect(s.useCaseRun.result.text).toBe("Turned on 2 playbooks and 1 schedule. Read back: as planned.");
    // The choice was saved first, because it had changed.
    expect(p.calls.some((c) => c.method === "PUT" && c.url === "/api/3/workflow_steps/" + STEP_A)).toBe(true);
    // Activation now passes for B, so the checks read ready for it.
    expect(s.readinessResult({ id: "uc:B:activate" }).state).toBe("pass");
  });

  test("turning B off switches its playbook and schedule off and leaves A on", () => {
    const p = useCasePlatform({ activeA: true, activeB: true, schedOn: true });
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.useCaseChosen("B")).toBe(true);
    s.useCaseToggle("B");
    expect(s.useCaseChosen("B")).toBe(false);
    expect(s.useCasePlan().text).toBe("Nothing to turn on. Will turn off 1 playbook and 1 schedule.");
    s.useCaseApply();
    settle(ctx);
    expect(p.wf[PB_B].isActive).toBe(false);
    expect(p.sched[9].enabled).toBe(false);
    expect(p.wf[PB_A].isActive).toBe(true);
    expect(writesTo(p, "PUT", "/api/3/workflows/" + PB_A)).toHaveLength(0);
  });

  test("a use case left off is never switched on: the Feeds playbook stays off until C is chosen", () => {
    const p = useCasePlatform();
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    s.useCaseApply();
    settle(ctx);
    expect(writesTo(p, "PUT", "/api/3/workflows/" + PB_C)).toHaveLength(0);
    expect(writesTo(p, "PUT", "/api/3/workflows/" + PB_B)).toHaveLength(0);
    expect(p.wf[PB_C].isActive).toBe(false);
  });

  test("C is chosen: its playbooks come from the Feeds collection and its operator check is asked", () => {
    const p = useCasePlatform();
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    s.useCaseToggle("C");
    s.useCaseSave();
    settle(ctx);
    // A is on by default and its Alpha playbook is still off, so the plan turns it on with C's Gamma.
    expect(s.useCasePlan().text).toBe("Will turn on 2 playbooks.");
    expect(s.readiness.items.map((i) => i.id)).toEqual(expect.arrayContaining(["feed", "uc:C:activate"]));
    expect(s.summaryTodo().map((t) => t.who)).toEqual(expect.arrayContaining(["Operator"]));
  });

  test("turning on is refused without playbook update permission and writes nothing", () => {
    const p = useCasePlatform();
    const ctx = setup(p, false, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    s.useCaseToggle("B");
    s.useCaseApply();
    settle(ctx);
    expect(writesTo(p, "PUT", "/api/3/workflows/" + PB_B)).toHaveLength(0);
    expect(p.wf[PB_B].isActive).toBe(false);
  });

  test("Continue saves a changed choice and starts the checks; the wizard then opens on the first open check", () => {
    const p = useCasePlatform();
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    s.useCaseToggle("B");
    s.wizardContinue();
    settle(ctx);
    expect(s.wizardStage()).toBe("check");
    expect(s.readiness.saved.chosen).toEqual(["A", "B"]);
  });

  test("a collection without use cases opens on its checks, with no use-case or activation requests", () => {
    const p = readyPlatform();
    const ctx = setup(p, true, ["readiness", "settings"]);
    settle(ctx);
    const s = ctx.$scope;
    expect(s.useCaseMode()).toBe(false);
    expect(s.wizardStage()).toBe("check");
    expect(p.calls.some((c) => c.url.indexOf("/api/wf/api/scheduled/") === 0)).toBe(false);
    expect(p.calls.some((c) => c.url.indexOf("/api/3/workflow_collections") === 0)).toBe(false);
  });
});


describe("several collections on one tile", () => {
  it("loads every playbook of every chosen collection and names them in the title", () => {
    const p = makePlatform({ extraRoutes: [
      ["GET", "/api/3/workflows", (url) => (url.indexOf(encodeURIComponent("/api/3/workflow_collections/" + CID_FEEDS)) >= 0
        ? { "hydra:member": [{ uuid: PB_C, name: "Gamma", isActive: true }] }
        : { "hydra:member": [{ uuid: PB_A, name: "Alpha", isActive: true }] })]
    ] });
    const ctx = setup(p, true, null, { collections: [{ uuid: CID, name: "Demo" }, { uuid: CID_FEEDS, name: "Feeds" }] });
    settle(ctx);
    expect(ctx.$scope.playbooks.map((x) => x.name)).toEqual(["Alpha", "Gamma"]);
    expect(ctx.$scope.playbooks.map((x) => x.collection.name)).toEqual(["Demo", "Feeds"]);
    expect(ctx.$scope.collectionTitle).toBe("Demo + Feeds");
    expect(ctx.$scope.collection.uuid).toBe(CID);
    expect(ctx.$scope.collectionOf({ uuid: PB_C }).name).toBe("Feeds");
  });
});
