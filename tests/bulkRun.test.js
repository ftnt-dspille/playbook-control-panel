"use strict";
// Pure rules for a manual run's body and for a bulk run over the selected records:
// which inputs every record shares, which records need their own group, what each
// record posts, and what blocks Run. The controller that drives them is in
// view.controller.test.js.

const pcp = require("../widget/widgetAssets/js/pcp.js");

const IRI_A = "/api/3/alerts/00000000-0000-4000-8000-00000000000a";
const IRI_B = "/api/3/alerts/00000000-0000-4000-8000-00000000000b";
const IRI_C = "/api/3/alerts/00000000-0000-4000-8000-00000000000c";

const scenario = { name: "scenario", label: "Scenario", formType: "select", options: ["Random", "SSH"], required: false, defaultValue: null };
const ip = { name: "attacker_ip", label: "Attacker IP", formType: "ipv4", validateAs: "ipv4", required: true };
const port = { name: "port", label: "Port", formType: "integer", validateAs: "integer", required: true };
const note = { name: "note", label: "Note", formType: "text", required: false };

// Two playbooks on the same module with different input sets.
const pbA = { uuid: "pb-a", name: "Bulk A", fields: [scenario, ip, note] };
const pbB = { uuid: "pb-b", name: "Bulk B", fields: [scenario, port] };
const byModule = (m) => (m === "alerts" ? pbA : m === "incidents" ? pbB : null);

describe("runBody", () => {
  test("inputs are top-level keys, never nested under inputs", () => {
    const body = pcp.runBody({ scenario: "SSH", attacker_ip: "192.0.2.10" });
    expect(body).toEqual({ scenario: "SSH", attacker_ip: "192.0.2.10" });
    expect(body.inputs).toBeUndefined();
  });

  test("a record run adds the record, its module and singleRecordExecution", () => {
    const body = pcp.runBody({ port: 22 }, { record: { "@id": IRI_A }, module: "alerts" });
    expect(body).toEqual({ port: 22, records: [{ "@id": IRI_A }], __resource: "alerts", singleRecordExecution: true });
  });
});

describe("bulkPlan", () => {
  test("inputs every playbook shares appear once, in shared", () => {
    const plan = pcp.bulkPlan([{ iri: IRI_A, module: "alerts" }, { iri: IRI_C, module: "incidents" }], byModule);
    expect(plan.shared.map((s) => s.name)).toEqual(["scenario"]);
  });

  test("records whose playbook needs extra inputs get their own labelled group", () => {
    const plan = pcp.bulkPlan(
      [{ iri: IRI_A, module: "alerts" }, { iri: IRI_B, module: "alerts" }, { iri: IRI_C, module: "incidents" }],
      byModule
    );
    const alertsGroup = plan.groups.filter((g) => g.key.indexOf("attacker_ip") !== -1)[0];
    const portGroup = plan.groups.filter((g) => g.key.indexOf("port") !== -1)[0];
    expect(alertsGroup.count).toBe(2);
    expect(alertsGroup.label).toBe("Attacker IP, Note");
    expect(portGroup.count).toBe(1);
    expect(portGroup.label).toBe("Port");
  });

  test("records with the same extra inputs share one group", () => {
    const plan = pcp.bulkPlan([{ iri: IRI_A, module: "alerts" }, { iri: IRI_B, module: "alerts" }], byModule);
    expect(plan.groups.length).toBe(1);
    expect(plan.groups[0].count).toBe(2);
    expect(plan.groups[0].records).toEqual([IRI_A, IRI_B]);
  });

  test("a record with no manual playbook is skipped, not run", () => {
    const plan = pcp.bulkPlan([{ iri: IRI_A, module: "alerts" }, { iri: "/api/3/people/x", module: "people" }], byModule);
    expect(plan.skipped.map((t) => t.module)).toEqual(["people"]);
    expect(plan.items.length).toBe(1);
  });

  test("an input with the same name but a different form is not shared", () => {
    const other = { uuid: "pb-c", name: "C", fields: [{ name: "scenario", formType: "text" }] };
    const plan = pcp.bulkPlan([{ iri: IRI_A, module: "alerts" }, { iri: IRI_B, module: "x" }], (m) => (m === "alerts" ? pbA : other));
    expect(plan.shared.map((s) => s.name)).toEqual([]);
  });

  test("no targets, no plan", () => {
    const plan = pcp.bulkPlan([], byModule);
    expect(plan.items).toEqual([]);
    expect(plan.groups).toEqual([]);
  });
});

describe("bulkErrors and bulkBody", () => {
  const plan = pcp.bulkPlan([{ iri: IRI_A, module: "alerts" }, { iri: IRI_C, module: "incidents" }], byModule);
  const groupOf = (module) => plan.items.filter((i) => i.target.module === module)[0].groupKey;

  test("a missing required group input blocks only that group", () => {
    const values = { shared: { scenario: "Random" }, groups: { [groupOf("alerts")]: { attacker_ip: "" }, [groupOf("incidents")]: { port: 22 } } };
    const errs = pcp.bulkErrors(plan, values);
    expect(Object.keys(errs)).toEqual([groupOf("alerts")]);
    expect(errs[groupOf("alerts")]).toEqual({ attacker_ip: "Required." });
  });

  test("a bad IP in a group is rejected; a valid one clears it", () => {
    const bad = { shared: {}, groups: { [groupOf("alerts")]: { attacker_ip: "999.1.1.1" } } };
    expect(pcp.bulkErrors(plan, bad)[groupOf("alerts")].attacker_ip).toBe("Enter an IPv4 address.");
    const good = { shared: {}, groups: { [groupOf("alerts")]: { attacker_ip: "192.0.2.10" } } };
    expect(pcp.bulkErrors(plan, good)[groupOf("alerts")]).toBeUndefined();
  });

  test("bulkBody posts shared and group inputs at top level with the record", () => {
    const values = { shared: { scenario: "SSH" }, groups: { [groupOf("alerts")]: { attacker_ip: "192.0.2.10", note: "" } } };
    const item = plan.items.filter((i) => i.target.module === "alerts")[0];
    expect(pcp.bulkBody(plan, item, values)).toEqual({
      scenario: "SSH",
      attacker_ip: "192.0.2.10",
      records: [{ "@id": IRI_A }],
      __resource: "alerts",
      singleRecordExecution: true,
    });
  });

  test("an empty optional input is left out of the body (no value sent)", () => {
    const values = { shared: { scenario: "Random" }, groups: { [groupOf("alerts")]: { attacker_ip: "192.0.2.10", note: "" } } };
    const item = plan.items.filter((i) => i.target.module === "alerts")[0];
    expect(pcp.bulkBody(plan, item, values)).not.toHaveProperty("note");
  });
});
