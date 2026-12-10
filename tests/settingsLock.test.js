"use strict";
// Pure rules behind the settings lock/confirm and the start-form fields. The
// controller that drives them is covered in view.controller.test.js.

const pcp = require("../widget/widgetAssets/js/pcp.js");

describe("settings map to the platform field types", () => {
  test("each settings kind renders with its platform formType", () => {
    const form = (kind) => pcp.settingFieldSpec({ name: "x", label: "X", kind, spec: { kind, options: ["a", "b"] } }).formType;
    expect(form("text")).toBe("text");
    expect(form("textarea")).toBe("textarea");
    expect(form("boolean")).toBe("checkbox");
    expect(form("select")).toBe("select");
    expect(form("integer")).toBe("integer");
    expect(form("duration")).toBe("integer");
    expect(form("ipv4")).toBe("text");   // drawn as text (the platform ipv4 control is blank in some hosts); validateValue still checks it
    expect(form("email_list")).toBe("tags");
    expect(form("something-new")).toBe("text");
  });

  test("a select carries its options; required follows the schema", () => {
    const spec = pcp.settingFieldSpec({ name: "mode", label: "Mode", kind: "select", spec: { kind: "select", options: ["on", "off"], required: true } });
    expect(spec.options).toEqual(["on", "off"]);
    expect(spec.required).toBe(true);
    expect(spec.validation.required).toBe(true);
  });
});

describe("typed drafts", () => {
  test("a control holds a value typed for its kind", () => {
    expect(pcp.draftOf({ kind: "boolean", value: "true" })).toBe(true);
    expect(pcp.draftOf({ kind: "boolean", value: "false" })).toBe(false);
    expect(pcp.draftOf({ kind: "integer", value: "42" })).toBe(42);
    expect(pcp.draftOf({ kind: "email_list", value: '["a@x.io","b@x.io"]' })).toEqual(["a@x.io", "b@x.io"]);
    expect(pcp.draftOf({ kind: "text", value: "hello" })).toBe("hello");
    expect(pcp.draftOf({ kind: "text", value: null })).toBe("");
  });
});

describe("the confirm box lists each change as field: old -> new", () => {
  const model = (fields) => fields;
  const field = (over) => Object.assign({ name: "x", label: "X", kind: "text", spec: { kind: "text" }, holders: [{ stepUuid: "s" }],
    readOnly: false, conflict: false, value: "" }, over);

  test("a changed field lists its saved value and its new value", () => {
    const rows = pcp.changeRows(model([field({ name: "sase_group", label: "SASE group", value: "G1" })]), { sase_group: "G2" });
    expect(rows).toEqual([{ name: "sase_group", label: "SASE group", from: "G1", to: "G2" }]);
  });

  test("an unchanged field is not listed, and no change lists nothing", () => {
    expect(pcp.changeRows(model([field({ value: "G1" })]), { x: "G1" })).toEqual([]);
    expect(pcp.changeRows(model([field({ value: "G1" })]), {})).toEqual([]);
  });

  test("an empty value reads as (empty); a conflicting field reads as (differs)", () => {
    const rows = pcp.changeRows(model([
      field({ name: "a", value: "" }),
      field({ name: "b", value: "5", conflict: true })
    ]), { a: "new", b: "9" });
    expect(rows[0]).toEqual({ name: "a", label: "X", from: "(empty)", to: "new" });
    expect(rows[1].from).toBe("(differs)");
    expect(rows[1].to).toBe("9");
  });

  test("a read-only field is never listed", () => {
    expect(pcp.changeRows(model([field({ readOnly: true, value: "a" })]), { x: "b" })).toEqual([]);
  });

  test("an email list shows its addresses, one list per value", () => {
    const rows = pcp.changeRows(model([field({ name: "emails", label: "Emails", kind: "email_list", spec: { kind: "email_list" }, value: '["a@x.io"]' })]),
      { emails: ["a@x.io", "b@x.io"] });
    expect(rows[0].from).toBe("a@x.io");
    expect(rows[0].to).toBe("a@x.io, b@x.io");
  });
});

describe("start-form fields come from the playbook's parameter definitions", () => {
  test("a choices parameter is a select with its options; the default is prefilled", () => {
    const [scenario] = pcp.actionFieldSpecs([{ name: "scenario", label: "Scenario", formType: "text", options: ["phish", "brute"], defaultValue: "brute" }]);
    expect(scenario.formType).toBe("select");
    expect(scenario.options).toEqual(["phish", "brute"]);
    expect(pcp.actionDefault(scenario)).toBe("brute");
  });

  test("an ipv4 parameter is drawn as a text field and validates as an IP", () => {
    const [ip] = pcp.actionFieldSpecs([{ name: "attacker_ip", label: "Attacker IP", formType: "ipv4", required: true }]);
    expect(ip.formType).toBe("text");
    expect(ip.validateAs).toBe("ipv4");
    expect(pcp.actionFieldError(ip, "192.0.2.10")).toBeNull();
    expect(pcp.actionFieldError(ip, "999.1.1.1")).toBe("Enter an IPv4 address.");
    expect(pcp.actionFieldError(ip, "")).toBe("Required.");
  });

  test("a picklist parameter becomes a select that names its list", () => {
    const [sev] = pcp.actionFieldSpecs([{ name: "sev", formType: "picklist", required: false,
      dataSource: { model: "picklists", query: { filters: [{ field: "listName__name", value: "Severity", operator: "eq" }] } } }]);
    expect(sev.formType).toBe("select");
    expect(sev.picklistName).toBe("Severity");
    expect(sev.label).toBe("Sev");
  });

  test("a lookup parameter names its module and starts empty", () => {
    const [owner] = pcp.actionFieldSpecs([{ name: "owner", formType: "lookup", dataType: "lookup", required: false,
      dataSource: { model: "people" } }]);
    expect(owner.lookupModel).toBe("people");
    expect(pcp.actionDefault(owner)).toBeNull();
    expect(pcp.recordLabel({ firstname: "Ada", lastname: "Lovelace" })).toBe("Ada Lovelace");
  });

  test("a select with no default starts as no value, so no extra blank row", () => {
    const [sel] = pcp.actionFieldSpecs([{ name: "sev", formType: "picklist",
      dataSource: { model: "picklists", query: { filters: [{ field: "listName__name", value: "Severity" }] } } }]);
    expect(pcp.actionDefault(sel)).toBeNull();
  });

  test("a parameter with no label gets a readable one", () => {
    const [a, b, c, d] = pcp.actionFieldSpecs(["attacker_ip", { name: "sev" }, { name: "x", label: "Kept as given" },
      { name: "attacker_ip", label: "attacker_ip" }]);
    expect(d.label).toBe("Attacker IP");
    expect(a.label).toBe("Attacker IP");
    expect(b.label).toBe("Sev");
    expect(c.label).toBe("Kept as given");
  });

  test("required follows the platform: unset means required, required false means optional", () => {
    const [unset, optional] = pcp.actionFieldSpecs([{ name: "a", label: "A" }, { name: "b", label: "B", required: false }]);
    expect(unset.required).toBe(true);
    expect(pcp.actionFieldError(unset, "")).toBe("Required.");
    expect(optional.required).toBe(false);
    expect(pcp.actionFieldError(optional, "")).toBeNull();
  });

  test("a checkbox default is a boolean and an integer default is a number", () => {
    const [flag, count] = pcp.actionFieldSpecs([{ name: "dry_run", formType: "checkbox", defaultValue: "true" }, { name: "n", formType: "integer", defaultValue: "3" }]);
    expect(pcp.actionDefault(flag)).toBe(true);
    expect(pcp.actionDefault(count)).toBe(3);
  });

  test("actionErrors gates Run; actionInputs posts only the filled values", () => {
    const specs = pcp.actionFieldSpecs([
      { name: "scenario", formType: "select", options: ["a", "b"], defaultValue: "a" },
      { name: "attacker_ip", formType: "ipv4", required: true }
    ]);
    const empty = { scenario: "a", attacker_ip: "" };
    expect(pcp.actionErrors(specs, empty)).toEqual({ attacker_ip: "Required." });
    const filled = { scenario: "a", attacker_ip: "192.0.2.10" };
    expect(pcp.actionErrors(specs, filled)).toEqual({});
    expect(pcp.actionInputs(specs, filled)).toEqual({ scenario: "a", attacker_ip: "192.0.2.10" });
    expect(pcp.actionInputs(specs, { scenario: "", attacker_ip: "192.0.2.10" })).toEqual({ attacker_ip: "192.0.2.10" });
  });

  test("a plain-string parameter name is accepted as a text field", () => {
    const [s] = pcp.actionFieldSpecs(["reason"]);
    expect(s.name).toBe("reason");
    expect(s.formType).toBe("text");
  });
});

describe("email validation", () => {
  test("validateValue checks one address", () => {
    expect(pcp.validateValue({ kind: "email" }, "soc@example.com")).toBeNull();
    expect(pcp.validateValue({ kind: "email" }, "not-an-address")).toBe("Enter an email address.");
  });
});
