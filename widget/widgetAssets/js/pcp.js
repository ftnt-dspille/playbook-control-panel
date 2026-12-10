/* Copyright start
   MIT License
   Copyright (c) 2026 Dylan Spille
   Copyright end */
"use strict";
// Playbook Control Panel -- pure core. No Angular, no $http: every rule the
// widget applies to playbook data lives here so jest can exercise it headless.
// Exposed as window.pcp (browser) and module.exports (jest).
//
// Settings adapter: the settings of a playbook are the variables of its
// `Configuration` step (set_variable). On a stock 8.0 box the step's
// `arguments` is a FLAT map of variable name -> value. A nested
// `arguments.variables` map is also accepted so the shape can change without a
// widget change. A `_settings_schema` variable (JSON) carries the typed schema
// when the fsrpb settings block is compiled in; without it every variable is an
// untyped text field. Keys starting with "_" are never user settings.
(function (root) {
  var SYSTEM_KEYS = {
    "_tmp": true, "for_each": true, "message": true, "name": true, "params": true,
    "result": true, "task_id": true, "variables": true, "__triggerLimit": true
  };
  var JINJA_RE = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/;
  var IRI_RE = /^\/api\/3\/([a-z_]+)\/([0-9a-fA-F-]{36})$/;
  var SCHEMA_VAR = "_settings_schema";

  function isPlainObject(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  }

  function isJinja(value) {
    return typeof value === "string" && JINJA_RE.test(value);
  }

  // ------------------------------------------------------------ schema adapter
  // The ONLY place the settings-schema wire shape is read. If the framework
  // changes where the schema lives, change this function and nothing else.
  function readSchema(container) {
    if (!isPlainObject(container)) return null;
    var raw = container[SCHEMA_VAR];
    if (raw === undefined || raw === null || raw === "") return null;
    var parsed = raw;
    if (typeof raw === "string") {
      try { parsed = JSON.parse(raw); } catch (e) { return null; }
    }
    // Wire shape (fsr-playbook-framework docs/SETTINGS_SCHEMA.md):
    //   {"v": 1, "settings": [{name, kind, label, tooltip?, min?, max?, options?,
    //     unit?, visible_when?: {setting, equals}, read_only, order}]}
    if (isPlainObject(parsed) && Array.isArray(parsed.settings)) parsed = parsed.settings;
    if (!Array.isArray(parsed)) return null;
    return parsed.filter(function (s) { return s && typeof s.name === "string" && s.name && s.name.charAt(0) !== "_"; });
  }

  // Read one playbook's Configuration step into { shape, vars, schema }.
  // vars: [{ name, value, jinja }] for every user setting, in step order.
  function readConfiguration(step) {
    var args = (step && step.arguments) || {};
    var nested = isPlainObject(args.variables);
    var container = nested ? args.variables : args;
    var shape = nested ? "variables" : "flat";
    var vars = [];
    Object.keys(container).forEach(function (k) {
      if (k.charAt(0) === "_" || SYSTEM_KEYS[k]) return;
      var v = container[k];
      if (isPlainObject(v) || Array.isArray(v)) v = JSON.stringify(v);
      if (v === null || v === undefined) v = "";
      v = String(v);
      vars.push({ name: k, value: v, jinja: isJinja(v) });
    });
    return { shape: shape, vars: vars, schema: readSchema(container) };
  }

  // Build the per-collection settings model from the Configuration steps of
  // every playbook in the collection. One field per setting name, however many
  // playbooks carry it; a field whose playbooks disagree is flagged `conflict`.
  // playbooks: [{ uuid, name, stepUuid, config: readConfiguration(...) }]
  function buildSettingsModel(playbooks) {
    var byName = {};
    var order = [];
    var schemaByName = {};
    var schemaOrder = [];
    (playbooks || []).forEach(function (pb) {
      var cfg = pb.config || { vars: [], schema: null };
      (cfg.schema || []).forEach(function (s) {
        if (!schemaByName[s.name]) { schemaByName[s.name] = s; schemaOrder.push(s.name); }
      });
      cfg.vars.forEach(function (v) {
        if (!byName[v.name]) {
          byName[v.name] = { name: v.name, holders: [] };
          order.push(v.name);
        }
        byName[v.name].holders.push({
          playbookUuid: pb.uuid, playbookName: pb.name, stepUuid: pb.stepUuid,
          value: v.value, jinja: v.jinja, shape: cfg.shape
        });
      });
    });
    // Schema-declared settings come first, in schema order, even when no
    // playbook has the var yet (they are then reported as missing).
    // Schema settings sorted by their `order` (then first-seen); each step lists
    // only the settings it carries, so the merge across steps is by name.
    var names = schemaOrder.slice().sort(function (a, b) {
      var oa = schemaByName[a].order, ob = schemaByName[b].order;
      oa = typeof oa === "number" ? oa : 1e9; ob = typeof ob === "number" ? ob : 1e9;
      return oa - ob;
    });
    order.forEach(function (n) { if (names.indexOf(n) < 0) names.push(n); });
    // With any schema present, only schema settings are editable; every other
    // variable is "other" and read-only (shown behind a collapsed toggle).
    var hasSchema = schemaOrder.length > 0;
    var fields = names.map(function (name) {
      var holder = byName[name] || { name: name, holders: [] };
      var spec = schemaByName[name] || { name: name, kind: "text" };
      var holders = holder.holders;
      var jinjaAny = holders.some(function (h) { return h.jinja; });
      var distinct = {};
      holders.forEach(function (h) { distinct[h.value] = true; });
      var values = Object.keys(distinct);
      var other = hasSchema && !schemaByName[name];
      return {
        name: name,
        label: spec.label || name,
        tooltip: spec.tooltip || "",
        kind: spec.kind || "text",
        spec: spec,
        holders: holders,
        missing: holders.length === 0,
        other: other,
        readOnly: jinjaAny || !!spec.read_only || other,
        visibleWhen: spec.visible_when || null,
        conflict: values.length > 1,
        shared: holders.length > 1,
        value: holders.length ? holders[0].value : ""
      };
    });
    return fields;
  }

  // Fields to show given the current values: a field with visible_when shows
  // only while the named setting equals the given value.
  // valueOf(name) returns the value in the form (draft or saved).
  function visibleFields(fields, valueOf) {
    return (fields || []).filter(function (f) {
      var vw = f.visibleWhen;
      if (!vw || !vw.setting) return true;
      return String(valueOf(vw.setting)) === String(vw.equals);
    });
  }

  // ----------------------------------------------------------- validation
  var EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
  var IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

  // Returns an error string, or null when the value is acceptable.
  function validateValue(spec, raw) {
    var s = spec || {};
    var v = raw === null || raw === undefined ? "" : String(raw);
    if (isJinja(v)) return null; // read-only values are never edited, so never rejected here
    if (s.required && v.trim() === "") return "A value is required.";
    if (v.trim() === "") return null;
    switch (s.kind) {
      case "integer": {
        if (!/^-?\d+$/.test(v.trim())) return "Enter a whole number.";
        var n = parseInt(v, 10);
        if (typeof s.min === "number" && n < s.min) return "Must be at least " + s.min + ".";
        if (typeof s.max === "number" && n > s.max) return "Must be at most " + s.max + ".";
        return null;
      }
      case "duration":
        if (!/^\d+$/.test(v.trim())) return "Enter a whole number of " + (s.unit || "units") + ".";
        return null;
      case "boolean":
        return /^(true|false)$/i.test(v.trim()) ? null : "Enter true or false.";
      case "ipv4":
        return IPV4_RE.test(v.trim()) ? null : "Enter an IPv4 address.";
      case "email":
        return EMAIL_RE.test(v.trim()) ? null : "Enter an email address.";
      case "email_list": {
        var bad = emailListItems(v).filter(function (p) { return !EMAIL_RE.test(p); });
        return bad.length ? "Not an email address: " + bad[0] + "." : null;
      }
      case "select":
        return (s.options || []).indexOf(v) >= 0 ? null : "Pick one of the listed options.";
      default:
        return null;
    }
  }

  // ------------------------------------------------------------ email lists
  // An email_list setting is stored on the box as a LIST (the playbook joins it
  // with ','), so it is written as a list, never as a string. It is edited one
  // address per line. Input may be a list, a JSON list string (how readConfiguration
  // shows it) or addresses separated by newlines, commas or semicolons.
  function emailListItems(value) {
    if (Array.isArray(value)) {
      return value.map(function (p) { return String(p).trim(); }).filter(Boolean);
    }
    var v = value === null || value === undefined ? "" : String(value).trim();
    if (v.charAt(0) === "[") {
      try {
        var parsed = JSON.parse(v);
        if (Array.isArray(parsed)) return emailListItems(parsed);
      } catch (e) { /* not JSON: split it as plain text */ }
    }
    return v.split(/[\n,;]+/).map(function (p) { return p.trim(); }).filter(Boolean);
  }

  function emailListText(value) { return emailListItems(value).join("\n"); }

  // The JSON value a draft is saved as, by the setting's kind: integer and
  // duration are numbers, boolean is true/false, email_list is a list, the rest
  // are strings. The playbook receives the same type the YAML declares.
  function storedValue(spec, draft) {
    var kind = spec && spec.kind;
    if (kind === "email_list") return emailListItems(draft);
    if (kind === "integer" || kind === "duration") {
      var t = String(draft === null || draft === undefined ? "" : draft).trim();
      return /^-?\d+$/.test(t) ? parseInt(t, 10) : t;
    }
    if (kind === "boolean") {
      var b = String(draft).trim().toLowerCase();
      return b === "true" ? true : b === "false" ? false : String(draft);
    }
    return String(draft);
  }

  // Is the draft the same as the saved value? Compared by the stored type:
  // "2" and 2 are the same integer; email lists compare as lists.
  function sameValue(spec, draft, saved) {
    var kind = spec && spec.kind;
    if (kind === "email_list") {
      return JSON.stringify(emailListItems(draft)) === JSON.stringify(emailListItems(saved));
    }
    if (kind === "integer" || kind === "duration") {
      return String(storedValue(spec, draft)) === String(storedValue(spec, saved));
    }
    return String(draft) === String(saved);
  }

  // ------------------------------------------------------------- save plan
  // Changes: { name: newValue }. Returns one write per Configuration step that
  // holds at least one changed name. Each write carries the FULL arguments
  // object with only the changed keys replaced, so no other variable, system
  // key or schema entry is touched. Jinja-valued holders are never written.
  function planSettingsSave(model, changes) {
    var writes = [];
    var byStep = {};
    (model || []).forEach(function (field) {
      if (!Object.prototype.hasOwnProperty.call(changes, field.name)) return;
      if (field.readOnly) return;
      field.holders.forEach(function (h) {
        if (h.jinja) return;
        if (!byStep[h.stepUuid]) byStep[h.stepUuid] = { playbookUuid: h.playbookUuid, playbookName: h.playbookName, shape: h.shape, set: {}, before: {} };
        byStep[h.stepUuid].set[field.name] = storedValue(field.spec, changes[field.name]);
        byStep[h.stepUuid].before[field.name] = h.value;
      });
    });
    Object.keys(byStep).forEach(function (stepUuid) {
      var w = byStep[stepUuid];
      writes.push({ stepUuid: stepUuid, playbookUuid: w.playbookUuid, playbookName: w.playbookName, shape: w.shape, set: w.set, before: w.before });
    });
    return writes;
  }

  // Arguments for a PUT: the step's current arguments with `set` applied.
  function argumentsWithChanges(currentArgs, write) {
    var args = JSON.parse(JSON.stringify(currentArgs || {}));
    if (write.shape === "variables" && isPlainObject(args.variables)) {
      Object.keys(write.set).forEach(function (k) { args.variables[k] = write.set[k]; });
    } else {
      Object.keys(write.set).forEach(function (k) { args[k] = write.set[k]; });
    }
    return args;
  }

  // Compare what the box holds after a save with what was written.
  // Returns the list of names whose read-back value differs (empty = verified).
  // Compared on the RAW stored values, by type: a number must read back as a
  // number, a boolean as a boolean, a list as a list (a "2" string is not 2).
  function verifyReadBack(write, readBackStep) {
    var args = (readBackStep && readBackStep.arguments) || {};
    var container = isPlainObject(args.variables) ? args.variables : args;
    return Object.keys(write.set).filter(function (k) {
      return !sameStoredType(write.set[k], container[k]);
    });
  }

  // Exact comparison of a written value with what the box returned.
  function sameStoredType(expected, actual) {
    if (Array.isArray(expected)) return Array.isArray(actual) && JSON.stringify(expected) === JSON.stringify(actual);
    if (isPlainObject(expected)) return isPlainObject(actual) && JSON.stringify(expected) === JSON.stringify(actual);
    return typeof expected === typeof actual && expected === actual;
  }

  // ----------------------------------------------------------- step helpers
  function uuidOfIri(iri) {
    if (!iri) return null;
    var m = IRI_RE.exec(String(iri));
    return m ? m[2] : String(iri).split("/").pop() || null;
  }

  function moduleOfIri(iri) {
    var m = IRI_RE.exec(String(iri || ""));
    return m ? m[1] : null;
  }

  // Trigger kind from the trigger step's type name. Unknown names are returned
  // as-is so the UI can show them rather than guessing.
  var TRIGGER_KIND = {
    "cybersponse.action": "manual",
    "cybersponse.abstract_trigger": "manual",
    "cybersponse.post_create": "on-create",
    "cybersponse.post_update": "on-update",
    "cybersponse.schedule": "schedule",
    "cybersponse.api_call": "api"
  };
  // Friendly trigger labels for the Runs table. Unknown kinds show as they came.
  var TRIGGER_LABEL = {
    "referenced": "Called by playbook",
    "manual": "Button",
    "on-create": "Record created",
    "on-update": "Record updated",
    "schedule": "Schedule",
    "system": "System",
    "api": "API"
  };
  function triggerLabel(kind) {
    if (!kind) return "";
    return TRIGGER_LABEL[kind] || String(kind);
  }

  // "1h 17m", "4m 12s", "42s", "2.2s". Under ten seconds keeps one decimal.
  function formatDuration(ms) {
    if (ms === null || ms === undefined || isNaN(ms) || ms < 0) return "";
    var secs = ms / 1000;
    if (secs < 10) return (Math.round(secs * 10) / 10).toFixed(1).replace(/\.0$/, "") + "s";
    if (secs < 60) return Math.round(secs) + "s";
    var total = Math.round(secs);
    var h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), r = total % 60;
    if (h) return h + "h " + m + "m";
    return m + "m" + (r ? " " + r + "s" : "");
  }

  // A run's own start and end from its steps (earliest step created, latest step
  // modified). The run row's modified can be touched later, e.g. when a parent
  // resumes, so a child's span is taken from its steps when they exist.
  function spanFromSteps(runDetail) {
    var steps = (runDetail && runDetail.steps) || [];
    var start = null, end = null;
    steps.forEach(function (s) {
      var a = Date.parse(s && s.created), b = Date.parse(s && s.modified);
      if (!isNaN(a) && (start === null || a < start)) start = a;
      if (!isNaN(b) && (end === null || b > end)) end = b;
    });
    if (start === null || end === null || end < start) return null;
    return { start: new Date(start).toISOString(), end: new Date(end).toISOString(), ms: end - start };
  }

  // Who started a run, from its `user` field: a person (/api/3/people/<uuid>), a
  // system appliance (/api/3/appliances/<uuid>), or nothing (a child, an approval
  // resume, or the scheduler).
  function userKindOf(iri) {
    var s = String(iri || "");
    var m = /\/api\/3\/(people|appliances)\/([^\/?#]+)/.exec(s);
    if (!m) return { kind: "none", uuid: null };
    return { kind: m[1] === "people" ? "people" : "appliance", uuid: m[2] };
  }

  // The trigger of one run. A child run is always "referenced". A person press is
  // a Button. A system user keeps the playbook's record trigger. With no user, a
  // record trigger keeps its label (approval resumes); otherwise a run that starts
  // within 10s of a matching schedule tick is the scheduler; anything else is System.
  function resolveTrigger(a) {
    if (a.parent) return "referenced";
    if (a.user === "people") return "manual";
    if (a.user === "appliance") {
      return a.kind && a.kind !== "manual" && a.kind !== "unknown" ? a.kind : "system";
    }
    if (a.kind === "on-create" || a.kind === "on-update") return a.kind;
    if (a.crontab && firesWithin(a.crontab, a.created)) return "schedule";
    return "system";
  }

  // The label shown in the Trigger column: the kind, then the person's name if known.
  function runTriggerLabel(run) {
    var label = triggerLabel(run && run.trigger);
    if (run && run.triggerUser && run.triggerName) label += " · " + run.triggerName;
    return label;
  }

  // Does one crontab field accept value n? Supports *, */k, a, a,b and a-b.
  function fieldMatches(field, n) {
    if (field === undefined || field === null || field === "*") return true;
    return String(field).split(",").some(function (part) {
      var step = /^\*\/(\d+)$/.exec(part);
      if (step) return Number(step[1]) > 0 && n % Number(step[1]) === 0;
      var range = /^(\d+)-(\d+)$/.exec(part);
      if (range) return n >= Number(range[1]) && n <= Number(range[2]);
      return Number(part) === n;
    });
  }

  // True when the crontab fires at the minute containing `ms` (UTC).
  function firesAt(cron, ms) {
    var d = new Date(ms);
    return fieldMatches(cron.minute, d.getUTCMinutes()) && fieldMatches(cron.hour, d.getUTCHours()) &&
      fieldMatches(cron.day_of_month, d.getUTCDate()) && fieldMatches(cron.month_of_year, d.getUTCMonth() + 1) &&
      fieldMatches(cron.day_of_week, d.getUTCDay());
  }

  // A run created within 10 seconds after a tick of the crontab is the scheduler.
  function firesWithin(cron, created) {
    var t = Date.parse(created);
    if (isNaN(t)) return false;
    var minuteStart = Math.floor(t / 60000) * 60000;
    return t - minuteStart <= 10000 && firesAt(cron, minuteStart);
  }

  // Enabled periodic tasks that run a playbook, keyed by the playbook uuid.
  function scheduleFor(entries) {
    var out = {};
    (entries || []).forEach(function (e) {
      if (!e || !e.enabled || e.task !== "workflow.tasks.periodic_task" || !e.crontab) return;
      var uuid = uuidOfIri(e.kwargs && e.kwargs.wf_iri);
      if (uuid) out[uuid] = e.crontab;
    });
    return out;
  }

  function triggerKind(stepTypeName, parentWf) {
    if (parentWf && parentWf !== "None") return "referenced";
    return TRIGGER_KIND[stepTypeName] || stepTypeName || "unknown";
  }

  // ----------------------------------------------------------- run helpers
  // Normalise one log row (live or historical). `ctx` carries what the request
  // knew that the row does not: the playbook uuid it was filtered on.
  function normalizeRun(row, ctx) {
    var c = ctx || {};
    var pk = null;
    var at = row["@id"] || "";
    // Live runs are .../workflows/<pk>/, archived ones .../historical-workflows/<pk>/.
    var m = /\/(\d+)\/?$/.exec(at);
    if (m) pk = m[1];
    if (!pk && row.pk !== undefined) pk = String(row.pk);
    var created = row.created || null;
    var modified = row.modified || null;
    var durationMs = null;
    if (created && modified) {
      var d = Date.parse(modified) - Date.parse(created);
      if (!isNaN(d) && d >= 0) durationMs = d;
    }
    var userKind = userKindOf(row.user);
    var parentRaw = row.parent_wf && row.parent_wf !== "None" ? String(row.parent_wf) : null;
    var pm = parentRaw ? /(\d+)\/?$/.exec(parentRaw) : null;
    var parent = pm ? pm[1] : null;
    return {
      pk: pk,
      name: row.name || c.playbookName || "",
      playbookUuid: c.playbookUuid || uuidOfIri(row.template_iri) || null,
      status: String(row.status || "unknown"),
      error: row.error_message || (row.result && row.result.error) || null,
      created: created,
      modified: modified,
      durationMs: durationMs,
      parentPk: parent,
      source: c.source || (at.indexOf("historical") >= 0 ? "historical" : "live"),
      triggerUser: userKind.kind === "people" ? userKind.uuid : null,
      trigger: resolveTrigger({ parent: parent, user: userKind.kind, kind: c.trigger, crontab: c.crontab, created: created }),
    };
  }

  function isTerminal(status) {
    return /^(finished|failed|terminated|success|error|skipped)$/i.test(String(status || ""));
  }

  // Keep the first occurrence per pk; later duplicates (live + historical) are dropped.
  function dedupeRuns(runs) {
    var seen = {};
    return runs.filter(function (r) {
      var key = r.pk || (r.name + "|" + r.created);
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    });
  }

  function sortRunsNewestFirst(runs) {
    return runs.slice().sort(function (a, b) {
      return String(b.modified || b.created || "").localeCompare(String(a.modified || a.created || ""));
    });
  }

  // Run detail -> step list with the first failed step and its error.
  // True when a run's step detail carries data (step results or the run's
  // input records). A finished run's detail can come back empty.
  function hasStepData(runDetail) {
    if (!runDetail) return false;
    var env = runDetail.env || {};
    if (env.input && env.input.records && (!Array.isArray(env.input.records) || env.input.records.length)) return true;
    return (runDetail.steps || []).some(function (s) {
      return s && s.result && typeof s.result === "object" && Object.keys(s.result).length > 0;
    });
  }

  function summarizeSteps(runDetail) {
    var steps = (runDetail && runDetail.steps) || [];
    var out = steps.map(function (s) {
      return {
        name: s.name || "",
        status: String(s.status || ""),
        started: s.started || null,
        completed: s.completed || null,
        result: s.result,
        error: s.status === "failed" ? errorText(s.result) : null
      };
    });
    var failed = out.filter(function (s) { return s.status === "failed"; })[0] || null;
    return { steps: out, failedStep: failed ? failed.name : null, failedError: failed ? failed.error : null };
  }

  function errorText(result) {
    if (result === null || result === undefined) return null;
    if (typeof result === "string") return result;
    if (isPlainObject(result)) {
      var e = result.error || result.message || result.err || (result.data && (result.data.error || result.data.message));
      if (e) return typeof e === "string" ? e : JSON.stringify(e);
    }
    return null;
  }

  // Input records of a run: env.input.records (IRI strings or objects with @id).
  // Notrigger/record-action runs carry the record IRIs in the trigger step's
  // result (`records`); env.input.records is empty for them.
  function inputRecordRefs(runDetail) {
    var env = (runDetail && runDetail.env) || {};
    var recs = (env.input && env.input.records) || [];
    if (!Array.isArray(recs)) recs = [recs];
    ((runDetail && runDetail.steps) || []).forEach(function (s) {
      var r = s && s.result && s.result.records;
      if (Array.isArray(r)) recs = recs.concat(r);
    });
    var out = [];
    var seenIri = {};
    recs.forEach(function (r) {
      var iri = typeof r === "string" ? r : (r && r["@id"]);
      if (!iri || !moduleOfIri(iri) || seenIri[iri]) return;
      seenIri[iri] = true;
      out.push({ iri: iri, module: moduleOfIri(iri), uuid: uuidOfIri(iri), action: "input", step: null });
    });
    return out;
  }

  function collectRecordIris(value, depth, out) {
    if (depth > 4 || value === null || value === undefined) return out;
    if (typeof value === "string") {
      if (moduleOfIri(value) && !/^\/api\/3\/(workflows|workflow_steps|workflow_collections)\//.test(value)) out.push(value);
      return out;
    }
    if (Array.isArray(value)) {
      value.forEach(function (v) { collectRecordIris(v, depth + 1, out); });
      return out;
    }
    if (isPlainObject(value)) {
      if (typeof value["@id"] === "string" && moduleOfIri(value["@id"]) && !/^\/api\/3\/(workflows|workflow_steps|workflow_collections)\//.test(value["@id"])) {
        out.push(value["@id"]);
      }
      Object.keys(value).forEach(function (k) {
        if (k !== "@id") collectRecordIris(value[k], depth + 1, out);
      });
    }
    return out;
  }

  // Records a run created or updated, from the result of its create_record /
  // update_record steps. `stepKinds` maps step name -> "create" | "update" (from
  // the playbook's own step definitions). Only IRIs found in the step result are
  // used; a step whose result carries no @id contributes nothing.
  // The record a create/update step produced: its top-level @id (or data.@id).
  // Nested @ids in the result are payload (picklists, owners), not the record.
  function createdIriOf(result) {
    var out = [];
    var cands = [result && result["@id"], result && result.data && result.data["@id"]];
    cands.forEach(function (iri) {
      if (typeof iri === "string" && moduleOfIri(iri) && !/^\/api\/3\/(workflows|workflow_steps|workflow_collections)\//.test(iri) && out.indexOf(iri) < 0) out.push(iri);
    });
    return out;
  }

  function outputRecordRefs(runDetail, stepKinds) {
    var out = [];
    var seen = {};
    ((runDetail && runDetail.steps) || []).forEach(function (s) {
      var kind = stepKinds && stepKinds[s.name];
      if (!kind || s.status === "skipped") return;
      createdIriOf(s.result).forEach(function (iri) {
        var key = kind + "|" + iri;
        if (seen[key]) return;
        seen[key] = true;
        out.push({ iri: iri, module: moduleOfIri(iri), uuid: uuidOfIri(iri), action: kind === "create" ? "created" : "updated", step: s.name });
      });
    });
    return out;
  }

  // Map a playbook's step definitions to create/update kinds by step type name.
  function stepKindsFromDefinitions(steps) {
    var kinds = {};
    (steps || []).forEach(function (s) {
      var t = String((s.stepType && (s.stepType.name || s.stepType.displayName)) || "").toLowerCase().replace(/[\s_]/g, "");
      if (t === "createrecord" || t === "insertdata") kinds[s.name] = "create";
      else if (t === "updaterecord" || t === "updatedata") kinds[s.name] = "update";
    });
    return kinds;
  }

  // Merge record refs across runs: one row per (iri, action), newest run first.
  // One row per record: a record created and later updated by runs is one row
  // whose `actions` lists every way the runs touched it. Keyed by IRI so the
  // row's test id and selection stay unique.
  // One colour per state across every panel: ok, warn, bad, info (running),
  // or "" for neutral. The word on screen is the status as the platform names it.
  function statusTone(status) {
    var s = String(status || "").toLowerCase();
    if (s === "finished" || s === "complete" || s === "completed" || s === "approved") return "ok";
    if (s === "failed" || s === "error" || s === "terminated" || s === "denied") return "bad";
    if (s === "awaiting" || s === "waiting" || s === "paused") return "warn";
    if (s === "running" || s === "in progress" || s === "started") return "info";
    return "";
  }

  // "just now", "12m ago", "3h ago", "2d ago". Takes an ISO string or epoch
  // seconds (or milliseconds, when the number is large). Absolute time goes in
  // a title attribute in the view.
  function relativeTime(value, nowMs) {
    if (value === null || value === undefined || value === "") return "";
    var ms = typeof value === "number" ? (value > 1e11 ? value : value * 1000) : Date.parse(String(value));
    if (isNaN(ms)) return "";
    var secs = Math.max(0, Math.floor(((nowMs || Date.now()) - ms) / 1000));
    if (secs < 10) return "just now";
    if (secs < 3600) return Math.floor(secs / 60) + "m ago";
    if (secs < 86400) return Math.floor(secs / 3600) + "h ago";
    return Math.floor(secs / 86400) + "d ago";
  }

  // Human labels for the modules a playbook touches; anything else is the
  // module's own name with the first letter capitalised.
  var MODULE_LABELS = {
    alerts: "Alert", incidents: "Incident", indicators: "Indicator", people: "Person",
    assets: "Asset", tasks: "Task", threat_intel_feeds: "Threat intel feed",
    vulnerabilities: "Vulnerability", ioc_auto_blocks: "IOC auto-block"
  };
  function moduleLabel(module) {
    if (!module) return "";
    if (MODULE_LABELS[module]) return MODULE_LABELS[module];
    return module.charAt(0).toUpperCase() + module.slice(1).replace(/_/g, " ");
  }

  // The record's display name from a batched query row. Never a UUID or IRI.
  function displayNameOf(rec) {
    if (!rec) return "";
    var name = rec.name || rec.title || rec.value;
    if (!name && (rec.firstname || rec.lastname)) name = [rec.firstname, rec.lastname].filter(Boolean).join(" ");
    if (!name && rec.content) name = snippet(rec.content, 60);
    return name ? String(name) : "";
  }

  // Plain text of an HTML fragment, cut to `max` characters on a word boundary.
  function snippet(html, max) {
    var text = String(html || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
      .replace(/\s+/g, " ").trim();
    if (text.length <= max) return text;
    var cut = text.slice(0, max);
    var sp = cut.lastIndexOf(" ");
    return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[.,;:\-]+$/, "") + "…";
  }

  // Fields asked for in the batched name lookup. A module without one of them
  // simply leaves it out of its row.
  var NAME_FIELDS = ["uuid", "name", "title", "value", "firstname", "lastname", "content"];

  function aggregateRecords(perRun) {
    var map = {};
    var rows = [];
    perRun.forEach(function (run) {
      (run.records || []).forEach(function (r) {
        var key = r.iri;
        if (!map[key]) {
          map[key] = { iri: r.iri, module: r.module, uuid: r.uuid, action: r.action, actions: [], runs: [] };
          rows.push(map[key]);
        }
        var row = map[key];
        if (row.actions.indexOf(r.action) < 0) row.actions.push(r.action);
        row.action = row.actions.join(", ");
        if (row.runs.indexOf(run.pk) < 0) row.runs.push(run.pk);
      });
    });
    return rows;
  }

  // ------------------------------------------------------------ inbox
  // Two list queries (unauthenticated_input off and on) merged on id. Each row
  // keeps the flag it was listed under, because retrieve/resume need that flag.
  function mergeInbox(lists) {
    var byId = {};
    var out = [];
    (lists || []).forEach(function (l) {
      (l.rows || []).forEach(function (row) {
        var id = String(row.id);
        if (byId[id]) {
          if (byId[id].listedUnder.indexOf(l.unauthenticated) < 0) byId[id].listedUnder.push(l.unauthenticated);
          return;
        }
        byId[id] = { id: id, row: row, listedUnder: [l.unauthenticated] };
        out.push(byId[id]);
      });
    });
    return out;
  }

  // The flag to open a row with: the one it was listed under (first listing wins).
  function openFlag(entry) {
    return entry.listedUnder[0] === true;
  }

  // Options from a retrieve_wfinput payload: [{ label, step_iri, primary }].
  function inputOptions(full) {
    var rm = (full && full.response_mapping) || {};
    var opts = rm.options || [];
    return opts.map(function (o) {
      return { label: o.option || o.label || o.name || "", stepIri: o.step_iri || o.stepIri || "", primary: !!o.primary };
    });
  }

  // Prompt title: the schema title (the step's title:), not the step name.
  function inputTitle(full) {
    var sch = full && full.input && full.input.schema;
    return (sch && sch.title) || (full && full.title) || "";
  }

  // Input fields a manual input declares: input.schema.inputVariables (the
  // live shape) or input.variables / custom_fields (fallbacks).
  function inputVariablesOf(full) {
    var sch = full && full.input && full.input.schema;
    var vars = (sch && sch.inputVariables) || (full && full.input && full.input.variables) || [];
    return Array.isArray(vars) ? vars : [];
  }

  // Shared field definitions across many inputs: keyed by variable name, the
  // type of the first input that declares it. A field with differing types
  // across rows is left out (bulk values would be ambiguous).
  function sharedInputFields(fulls) {
    var fields = {};
    var clash = {};
    (fulls || []).forEach(function (full) {
      inputVariablesOf(full).forEach(function (v) {
        var name = v.name || v.variable;
        if (!name) return;
        var type = v.formType || v.type || "text";
        if (fields[name] && fields[name].type !== type) clash[name] = true;
        if (!fields[name]) fields[name] = { name: name, type: type, label: v.label || v.title || name, options: v.options || null };
      });
    });
    return Object.keys(fields).filter(function (n) { return !clash[n]; }).map(function (n) { return fields[n]; });
  }

  // ------------------------------------------------------------ history
  // History comes from the platform audit log (POST /api/gateway/audit/
  // activities, entityUuid = a Configuration step). Every save is an Update of
  // that step and the audit row carries arguments.oldData / newData, so the
  // from -> to values are read back with no writes of our own.
  function historyFromAudit(items, playbookByStep) {
    var out = [];
    (items || []).forEach(function (it) {
      var data = it && it.data;
      var args = data && data.arguments;
      if (!args || !args.oldData || !args.newData) return;
      var oldD = args.oldData, newD = args.newData;
      var names = {};
      Object.keys(oldD).concat(Object.keys(newD)).forEach(function (k) { names[k] = true; });
      var changes = Object.keys(names).filter(function (k) {
        return String(oldD[k]) !== String(newD[k]) && k.charAt(0) !== "_" && !SYSTEM_KEYS[k];
      }).map(function (k) {
        return { name: k, from: oldD[k] === undefined ? "" : String(oldD[k]), to: newD[k] === undefined ? "" : String(newD[k]) };
      });
      if (!changes.length) return;
      var pb = (playbookByStep && playbookByStep[it.entityUuid]) || null;
      out.push({
        id: it.id,
        at: it.transactionDate ? new Date(it.transactionDate).toISOString() : null,
        user: it.user || "unknown",
        playbook: pb,
        changes: changes
      });
    });
    return out.sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
  }

  // ------------------------------------------------- platform field mapping
  // Each panel control is the platform's own field (data-cs-field), built from
  // the same formType the manual-input form uses (the moduleAttribute registry).
  // Settings kinds -> formType. ipv4/email_list are rendered with the platform's
  // ipv4 and tags fields; the pure rules (validateValue) still gate every save.
  var SETTING_FORM = {
    text: "text", textarea: "textarea", boolean: "checkbox", select: "select",
    integer: "integer", duration: "integer", ipv4: "text", email_list: "tags"
  };
  function noop() {}

  // The Field-like object csField renders for one setting. The value is bound by
  // the caller (ng-model); the methods are the Field API csField may call.
  function settingFieldSpec(f) {
    var form = SETTING_FORM[f.kind] || "text";
    var spec = f.spec || {};
    return {
      name: f.name, title: f.label, label: f.label, tooltip: f.tooltip || "",
      type: form, formType: form, writeable: true,
      options: form === "select" ? (spec.options || []).map(String) : [],
      required: !!spec.required, validation: { required: !!spec.required },
      evaluateRequired: noop, evaluateVisible: noop
    };
  }

  // The typed draft a control holds for a saved value: a checkbox a boolean, an
  // integer a number, an email list an array, the rest strings. A conflicting
  // field gets no draft (the control stays empty until the user picks a value).
  function draftOf(f) {
    var v = f.value;
    if (f.kind === "boolean") return /^true$/i.test(String(v).trim());
    if (f.kind === "email_list") return emailListItems(v);
    if (f.kind === "integer" || f.kind === "duration") {
      var t = String(v === null || v === undefined ? "" : v).trim();
      return /^-?\d+$/.test(t) ? parseInt(t, 10) : t;
    }
    return v === null || v === undefined ? "" : String(v);
  }

  // Text for a value in the confirm box.
  function displayValue(spec, v) {
    if (v === null || v === undefined || v === "") return "(empty)";
    if (spec && spec.kind === "email_list") {
      var items = emailListItems(v);
      return items.length ? items.join(", ") : "(empty)";
    }
    if (Array.isArray(v)) return v.length ? v.join(", ") : "(empty)";
    return String(v);
  }

  // The rows the confirm box lists: each editable field whose draft differs
  // from what the playbooks hold. from/to are display text. A conflicting
  // field shows "(differs)" as its current value.
  function changeRows(model, drafts) {
    var rows = [];
    (model || []).forEach(function (f) {
      if (f.readOnly || !f.holders.length) return;
      if (!Object.prototype.hasOwnProperty.call(drafts, f.name)) return;
      var d = drafts[f.name];
      if (sameValue(f.spec, d, f.value)) return;
      rows.push({
        name: f.name, label: f.label,
        from: f.conflict ? "(differs)" : displayValue(f.spec, f.value),
        to: displayValue(f.spec, d)
      });
    });
    return rows;
  }

  // ------------------------------------------------ action (start-form) inputs
  // A manual trigger's inputVariables are the playbook's own parameter
  // definitions (name, label, formType, defaultValue, required, options). The
  // platform's Execute dialog builds one Field per definition the same way.
  var ACTION_FORM = {
    text: "text", string: "text", textarea: "textarea", richtext: "textarea",
    email: "email", url: "url", domain: "domain", ipv4: "ipv4", ipv6: "ipv6",
    integer: "integer", decimal: "decimal", checkbox: "checkbox", boolean: "checkbox",
    select: "select", picklist: "picklist", multiselectpicklist: "picklist"
  };
  var ACTION_VALIDATE = { ipv4: "ipv4", integer: "integer", email: "email" };

  function optionLabel(o) {
    if (o !== null && typeof o === "object") return String(o.value !== undefined ? o.value : (o.name !== undefined ? o.name : o.label));
    return String(o);
  }

  // One start-form field per parameter definition, in definition order.
  // "attacker_ip" -> "Attacker IP": a readable label when the playbook gives none.
  function humanLabel(name) {
    return String(name || "").replace(/[_-]+/g, " ").trim().split(/\s+/).map(function (w) {
      var l = w.toLowerCase();
      if (["ip", "id", "url", "dns", "uuid", "ioc", "ssh", "rdp"].indexOf(l) >= 0) return l.toUpperCase();
      return l.charAt(0).toUpperCase() + l.slice(1);
    }).join(" ");
  }

  // A readable name for a record in a lookup list.
  function recordLabel(r) {
    if (!r) return "";
    var full = [r.firstname, r.lastname].filter(Boolean).join(" ");
    return String(r.name || full || r.title || r.email || r.username || r.id || "").trim();
  }

  function picklistNameOf(v) {
    var ds = v && v.dataSource;
    var filters = (ds && ds.model === "picklists" && ds.query && ds.query.filters) || [];
    for (var i = 0; i < filters.length; i++) {
      if (filters[i] && filters[i].field === "listName__name" && filters[i].value) return String(filters[i].value);
    }
    return "";
  }

  // required follows the platform: a parameter is required unless it says so.
  function actionFieldSpecs(inputVariables) {
    return (inputVariables || []).map(function (v) {
      var typed = typeof v === "string";
      var name = typed ? v : (v.name || v.variable);
      var raw = typed ? "text" : String(v.formType || v.type || "text");
      var choices = typed ? [] : (v.options || v.choices || []);
      var form = ACTION_FORM[raw] || "text";
      // A picklist parameter names its list in dataSource (listName__name = X). The platform
      // picklist control needs item objects this widget does not have, and in a run form it
      // grows an expression box: draw it as a plain select filled from that list instead.
      var listName = typed ? "" : picklistNameOf(v);
      if (listName) form = "select";
      // A lookup parameter points at a module (dataSource.model); the widget lists that
      // module's records in a select and sends the chosen record's IRI.
      var lookupModel = !typed && !listName && (raw === "lookup" || (v.dataType === "lookup")) && v.dataSource && v.dataSource.model ? String(v.dataSource.model) : "";
      if (lookupModel) form = "text";
      if (choices.length && (form === "text" || form === "picklist")) form = "select";
      var given = typed ? "" : (v.label || v.title || "");
      // A label that is just the variable name ("attacker_ip") reads like code: humanise it too.
      var label = given && given !== name ? given : humanLabel(name);
      var required = typed ? true : (v.required === undefined ? true : !!v.required);
      // The platform ipv4 control does not draw in every host (blank cell); a text field
      // plus validateAs gives the same check and always renders.
      var shown = form === "ipv4" ? "text" : form;
      return {
        name: name, label: label, title: label, tooltip: typed ? "" : (v.tooltip || ""),
        picklistName: listName || "",
        lookupModel: lookupModel || "",
        type: shown, formType: shown, writeable: true,
        options: form === "select" ? choices.map(optionLabel) : [],
        required: required, validation: { required: required },
        defaultValue: typed || v.defaultValue === undefined ? null : v.defaultValue,
        validateAs: ACTION_VALIDATE[form] || "",
        evaluateRequired: noop, evaluateVisible: noop
      };
    }).filter(function (s) { return s.name; });
  }

  // The starting value of a start-form field: its default, typed by its form.
  function actionDefault(spec) {
    var d = spec.defaultValue;
    // No default: a select or lookup starts with no value (null), not "", or the select
    // grows an extra blank "unknown value" row above its placeholder.
    if (d === null || d === undefined) {
      if (spec.formType === "checkbox") return false;
      return spec.formType === "select" || spec.lookupModel ? null : "";
    }
    if (spec.formType === "checkbox") return d === true || /^true$/i.test(String(d).trim());
    if (spec.formType === "integer" && /^-?\d+$/.test(String(d).trim())) return parseInt(String(d).trim(), 10);
    return String(d);
  }

  // Error text for one start-form field, or null. A required field that is
  // empty blocks Run; the typed checks (IP, email, whole number) run on the
  // value that will be sent.
  function actionFieldError(spec, value) {
    var empty = value === null || value === undefined || (typeof value === "string" && value.trim() === "");
    if (empty) return spec.required && spec.formType !== "checkbox" ? "Required." : null;
    if (spec.validateAs) return validateValue({ kind: spec.validateAs }, value);
    return null;
  }

  // Map of name -> error for the fields that fail; empty when Run may go.
  function actionErrors(specs, values) {
    var out = {};
    (specs || []).forEach(function (s) {
      var e = actionFieldError(s, values[s.name]);
      if (e) out[s.name] = e;
    });
    return out;
  }

  // The inputs posted to the notrigger route: every field with a value.
  function actionInputs(specs, values) {
    var out = {};
    (specs || []).forEach(function (s) {
      var v = values[s.name];
      if (v === null || v === undefined) return;
      if (typeof v === "string" && v === "") return;
      out[s.name] = v;
    });
    return out;
  }

  // ------------------------------------------------------------ run bodies and bulk runs
  // A manual run's body carries the inputs as TOP-LEVEL keys, the shape the platform's
  // Execute dialog sends. Nested under `inputs` they reach vars.inputs and the start
  // step reads them as empty (live-verified on a lab box). A record run adds the record
  // and its module beside the inputs, as the platform does.
  function runBody(inputs, opts) {
    var body = {};
    Object.keys(inputs || {}).forEach(function (k) { body[k] = inputs[k]; });
    if (opts && opts.record) {
      body.records = [opts.record];
      body.__resource = opts.module;
      body.singleRecordExecution = true;
    }
    return body;
  }

  // Plan one bulk run over the selected records. targets: [{iri, module, name}];
  // playbookFor(module) -> {uuid, name, fields} or null (the manual playbook a record of
  // that module runs). Inputs every playbook shares (same name and form) come back once
  // in `shared`. Each playbook's other inputs form a group keyed by that signature, so
  // records that all need the same extra inputs share one group, labelled "3 records
  // also need: Port". A record with no playbook is listed in `skipped`.
  function bulkPlan(targets, playbookFor) {
    var skipped = [];
    var routed = [];
    (targets || []).forEach(function (t) {
      var pb = playbookFor(t.module);
      if (pb) routed.push({ target: t, pb: pb });
      else skipped.push(t);
    });
    if (!routed.length) return { shared: [], groups: [], items: [], skipped: skipped };
    var seen = {};
    var playbooks = [];
    routed.forEach(function (r) { if (!seen[r.pb.uuid]) { seen[r.pb.uuid] = true; playbooks.push(r.pb); } });
    var shared = playbooks[0].fields.filter(function (s) {
      return playbooks.every(function (pb) {
        return pb.fields.some(function (o) { return o.name === s.name && o.formType === s.formType; });
      });
    });
    var sharedNames = {};
    shared.forEach(function (s) { sharedNames[s.name] = true; });
    var byKey = {};
    var groups = [];
    var items = routed.map(function (r) {
      var extra = r.pb.fields.filter(function (s) { return !sharedNames[s.name]; });
      var key = extra.map(function (s) { return s.name + ":" + s.formType; }).join("|");
      if (!byKey[key]) {
        byKey[key] = { key: key, specs: extra, count: 0, label: groupLabel(extra), records: [] };
        groups.push(byKey[key]);
      }
      byKey[key].count += 1;
      byKey[key].records.push(r.target.iri);
      return { target: r.target, pb: r.pb, groupKey: key };
    });
    return { shared: shared, groups: groups, items: items, skipped: skipped };
  }

  function groupLabel(extra) {
    if (!extra.length) return "";
    return extra.map(function (s) { return s.label || s.name; }).join(", ");
  }

  // Values for one record of a bulk run: the shared values plus its group's own values.
  // values: { shared: {name: v}, groups: {key: {name: v}} }.
  function bulkValuesFor(plan, groupKey, values) {
    var out = {};
    var sv = (values && values.shared) || {};
    var gv = ((values && values.groups) || {})[groupKey] || {};
    plan.shared.forEach(function (s) { out[s.name] = sv[s.name]; });
    var group = plan.groups.filter(function (g) { return g.key === groupKey; })[0];
    ((group && group.specs) || []).forEach(function (s) { out[s.name] = gv[s.name]; });
    return out;
  }

  // Errors per group, over the shared inputs and that group's own inputs. Run stays
  // blocked while any group has one. Returns {groupKey: {name: message}}, empty groups omitted.
  function bulkErrors(plan, values) {
    var out = {};
    plan.groups.forEach(function (g) {
      var specs = plan.shared.concat(g.specs);
      var errs = actionErrors(specs, bulkValuesFor(plan, g.key, values));
      if (Object.keys(errs).length) out[g.key] = errs;
    });
    return out;
  }

  // The body for one record of the bulk run: its group's values, empty ones dropped.
  function bulkBody(plan, item, values) {
    var specs = plan.shared.concat((plan.groups.filter(function (g) { return g.key === item.groupKey; })[0] || { specs: [] }).specs);
    var inputs = actionInputs(specs, bulkValuesFor(plan, item.groupKey, values));
    return runBody(inputs, { record: { "@id": item.target.iri }, module: item.target.module });
  }

  // ------------------------------------------------------------ paging
  function pageOf(items, page, size) {
    var s = Math.max(1, size || 25);
    var total = (items || []).length;
    var pages = Math.max(1, Math.ceil(total / s));
    var p = Math.min(Math.max(1, page || 1), pages);
    return { page: p, pages: pages, total: total, rows: (items || []).slice((p - 1) * s, p * s) };
  }

  var api = {
    SCHEMA_VAR: SCHEMA_VAR,
    isJinja: isJinja,
    readSchema: readSchema,
    readConfiguration: readConfiguration,
    buildSettingsModel: buildSettingsModel,
    visibleFields: visibleFields,
    validateValue: validateValue,
    emailListItems: emailListItems,
    emailListText: emailListText,
    storedValue: storedValue,
    sameValue: sameValue,
    planSettingsSave: planSettingsSave,
    argumentsWithChanges: argumentsWithChanges,
    verifyReadBack: verifyReadBack,
    uuidOfIri: uuidOfIri,
    moduleOfIri: moduleOfIri,
    triggerKind: triggerKind,
    normalizeRun: normalizeRun,
    isTerminal: isTerminal,
    dedupeRuns: dedupeRuns,
    sortRunsNewestFirst: sortRunsNewestFirst,
    summarizeSteps: summarizeSteps,
    firesAt: firesAt,
    userKindOf: userKindOf,
    resolveTrigger: resolveTrigger,
    runTriggerLabel: runTriggerLabel,
    scheduleFor: scheduleFor,
    triggerLabel: triggerLabel,
    formatDuration: formatDuration,
    spanFromSteps: spanFromSteps,
    snippet: snippet,
    moduleLabel: moduleLabel,
    statusTone: statusTone,
    relativeTime: relativeTime,
    displayNameOf: displayNameOf,
    NAME_FIELDS: NAME_FIELDS,
    hasStepData: hasStepData,
    inputRecordRefs: inputRecordRefs,
    outputRecordRefs: outputRecordRefs,
    stepKindsFromDefinitions: stepKindsFromDefinitions,
    aggregateRecords: aggregateRecords,
    mergeInbox: mergeInbox,
    openFlag: openFlag,
    inputOptions: inputOptions,
    sharedInputFields: sharedInputFields,
    inputTitle: inputTitle,
    inputVariablesOf: inputVariablesOf,
    historyFromAudit: historyFromAudit,
    pageOf: pageOf,
    SETTING_FORM: SETTING_FORM,
    settingFieldSpec: settingFieldSpec,
    draftOf: draftOf,
    displayValue: displayValue,
    changeRows: changeRows,
    actionFieldSpecs: actionFieldSpecs,
    picklistNameOf: picklistNameOf,
    recordLabel: recordLabel,
    actionDefault: actionDefault,
    actionFieldError: actionFieldError,
    actionErrors: actionErrors,
    actionInputs: actionInputs,
    runBody: runBody,
    bulkPlan: bulkPlan,
    bulkValuesFor: bulkValuesFor,
    bulkErrors: bulkErrors,
    bulkBody: bulkBody
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.pcp = api;
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this));
