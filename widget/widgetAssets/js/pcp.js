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
    // "Reference a Playbook": started only by another playbook, never from a button.
    "cybersponse.abstract_trigger": "referenced",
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
  // The collections a widget covers: cfg.collections (a list) or the older single cfg.collection.
  // Each entry is {uuid, name}; a bare uuid string is accepted; duplicates are dropped.
  function collectionList(cfg) {
    var raw = cfg && Array.isArray(cfg.collections) && cfg.collections.length ? cfg.collections : (cfg && cfg.collection ? [cfg.collection] : []);
    var seen = {}, out = [];
    raw.forEach(function (c) {
      var o = typeof c === "string" ? { uuid: c, name: "" } : c;
      if (!o || !o.uuid || seen[o.uuid]) return;
      seen[o.uuid] = true; out.push({ uuid: o.uuid, name: o.name || "" });
    });
    return out;
  }
  function collectionTitle(list) {
    var names = (list || []).map(function (c) { return c.name; }).filter(Boolean);
    return names.length > 2 ? names.length + " collections" : names.join(" + ");
  }

  function scheduleFor(entries) {
    var out = {};
    (entries || []).forEach(function (e) {
      if (!e || !e.enabled || e.task !== "workflow.tasks.periodic_task" || !e.crontab) return;
      var uuid = uuidOfIri(e.kwargs && e.kwargs.wf_iri);
      if (uuid) out[uuid] = e.crontab;
    });
    return out;
  }


  // ---------------------------------------------------------- dashboard blocks
  // Everything the Overview charts show is computed here from run rows (normalizeRun), so the
  // view only draws. Days are local calendar days, oldest first.
  function dayKey(ms) {
    var d = new Date(ms);
    return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  }
  function median(list) {
    var a = list.filter(function (x) { return x !== null && x !== undefined && !isNaN(x); }).sort(function (x, y) { return x - y; });
    if (!a.length) return null;
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  function runBucket(status) {
    var t = statusTone(status);
    return t === "ok" ? "ok" : t === "bad" ? "bad" : t === "warn" ? "waiting" : "other";
  }
  // Rows of the activity heatmap. By default only playbooks that ran on their own (not as a step of another
  // playbook), because helper playbooks would drown the ones people know; `all` lists every playbook.
  function heatmap(list, buckets, all) {
    var rows = list.filter(function (pb) { return all || pb.top > 0; });
    var max = 0;
    rows.forEach(function (pb) { Object.keys(pb.byDay).forEach(function (k) { if (pb.byDay[k] > max) max = pb.byDay[k]; }); });
    return { max: max, hidden: list.length - list.filter(function (pb) { return pb.top > 0; }).length,
      days: buckets.map(function (b) { return { key: b.key, label: b.label }; }),
      rows: rows.sort(function (a, b) { return b.total - a.total; }).slice(0, 10).map(function (pb) {
        return { name: pb.name, uuid: pb.uuid, total: pb.total, bad: pb.bad, cells: buckets.map(function (b) { return { n: pb.byDay[b.key] || 0, bad: pb.badDay[b.key] || 0 }; }) };
      }) };
  }
  function dashboardStats(runs, opts) {
    var o = opts || {};
    var days = o.days || 7;
    var now = o.now || Date.now();
    var buckets = [];
    var index = {};
    for (var i = days - 1; i >= 0; i--) {
      var ms = now - i * 86400000;
      var d = new Date(ms);
      var b = { key: dayKey(ms), label: d.toLocaleDateString(undefined, { weekday: "short" }), date: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
        ok: 0, bad: 0, waiting: 0, other: 0, total: 0, durations: [] };
      index[b.key] = b;
      buckets.push(b);
    }
    var per = {};
    var kept = [];
    var oldest = null;
    (runs || []).forEach(function (r) {
      var at = Date.parse(r.created || r.modified || "");
      if (isNaN(at)) return;
      var b = index[dayKey(at)];
      if (!b) return;
      kept.push(r);
      var k = runBucket(r.status);
      b[k] += 1;
      b.total += 1;
      if (r.durationMs !== null && r.durationMs !== undefined && k === "ok") b.durations.push(r.durationMs);
      if (k === "waiting" && (!oldest || at < oldest.at)) oldest = { name: r.name || "(unnamed)", uuid: r.playbookUuid || null, at: at };
      var name = r.name || "(unnamed)";
      var pb = per[name] || (per[name] = { name: name, uuid: r.playbookUuid || null, total: 0, bad: 0, ok: 0, durations: [], last: null, lastStatus: null, byDay: {}, badDay: {}, top: 0 });
      if (!r.parentPk) pb.top += 1;
      if (k === "bad") pb.badDay[b.key] = (pb.badDay[b.key] || 0) + 1;
      pb.total += 1;
      if (k === "bad") pb.bad += 1;
      if (k === "ok") { pb.ok += 1; if (r.durationMs !== null && r.durationMs !== undefined) pb.durations.push(r.durationMs); }
      if (!pb.last || at > pb.last) { pb.last = at; pb.lastStatus = r.status; }
      pb.byDay[b.key] = (pb.byDay[b.key] || 0) + 1;
    });
    var ok = 0, bad = 0, waiting = 0;
    buckets.forEach(function (b) { ok += b.ok; bad += b.bad; waiting += b.waiting; });
    var today = buckets[buckets.length - 1];
    var list = Object.keys(per).map(function (k) { return per[k]; });
    var maxDay = 0;
    buckets.forEach(function (b) { if (b.total > maxDay) maxDay = b.total; });
    return {
      days: buckets,
      maxDay: maxDay,
      oldestWaiting: oldest,
      kpi: { total: kept.length, ok: ok, bad: bad, waiting: waiting, today: today.total,
        rate: ok + bad ? Math.round(ok * 1000 / (ok + bad)) / 10 : null,
        medianMs: median(buckets.reduce(function (a, b) { return a.concat(b.durations); }, [])) },
      failing: list.filter(function (pb) { return pb.bad > 0; }).sort(function (a, b) { return b.bad - a.bad || b.total - a.total; }).slice(0, 5)
        .map(function (pb) { return { name: pb.name, uuid: pb.uuid, bad: pb.bad, total: pb.total, last: pb.last }; }),
      slowest: list.map(function (pb) { return { name: pb.name, uuid: pb.uuid, ms: median(pb.durations), runs: pb.ok }; })
        .filter(function (x) { return x.ms !== null; }).sort(function (a, b) { return b.ms - a.ms; }).slice(0, 5),
      feed: (kept.filter(function (r) { return !r.parentPk; }).length ? kept.filter(function (r) { return !r.parentPk; }) : kept).slice().sort(function (a, b) { return Date.parse(b.created || b.modified) - Date.parse(a.created || a.modified); }).slice(0, 12),
      heat: heatmap(list, buckets, false), heatAll: heatmap(list, buckets, true),
      spark: { runs: buckets.map(function (b) { return b.total; }), failed: buckets.map(function (b) { return b.bad; }),
        rate: buckets.map(function (b) { return b.ok + b.bad ? b.ok / (b.ok + b.bad) : null; }) }
    };
  }
  // Stacked bar rectangles for the outcomes chart, in a w x h box (bottom axis kept clear).
  function chartBars(stats, w, h) {
    var n = stats.days.length || 1;
    var slot = w / n;
    var bw = Math.max(6, Math.min(40, slot * 0.6));
    var top = 6, bottom = 20;
    var plot = h - top - bottom;
    var max = Math.max(stats.maxDay, 1);
    return stats.days.map(function (d, i) {
      var x = i * slot + (slot - bw) / 2;
      var y = h - bottom;
      var segs = [];
      [["ok", d.ok], ["waiting", d.waiting], ["other", d.other], ["bad", d.bad]].forEach(function (kv) {
        if (!kv[1]) return;
        var sh = Math.max(2, plot * kv[1] / max);
        y -= sh;
        segs.push({ cls: kv[0], x: x, y: y, w: bw, h: sh, n: kv[1] });
      });
      return { label: d.label, date: d.date, total: d.total, cx: x + bw / 2, segs: segs, ok: d.ok, bad: d.bad, waiting: d.waiting };
    });
  }
  // "x,y x,y" points of a sparkline; null values break nothing (they are skipped).
  function sparkPoints(values, w, h) {
    var v = (values || []).map(function (x) { return x === null || x === undefined ? null : x; });
    var nums = v.filter(function (x) { return x !== null; });
    if (nums.length < 2) return "";
    var lo = Math.min.apply(null, nums), hi = Math.max.apply(null, nums);
    var span = hi - lo || 1;
    var step = w / Math.max(v.length - 1, 1);
    var pts = [];
    v.forEach(function (x, i) { if (x !== null) pts.push((Math.round(i * step * 10) / 10) + "," + (Math.round((h - 2 - (x - lo) / span * (h - 4)) * 10) / 10)); });
    return pts.join(" ");
  }
  // stroke-dasharray of a progress ring of radius r.
  function ringDash(frac, r) {
    var c = 2 * Math.PI * r;
    var f = Math.max(0, Math.min(1, frac || 0));
    return (Math.round(c * f * 10) / 10) + " " + (Math.round(c * 10) / 10);
  }
  // The next minute (epoch ms) a crontab fires after `from`, scanning up to `horizonDays`; null if none.
  function nextFire(cron, from, horizonDays) {
    if (!cron) return null;
    var start = Math.floor(from / 60000) * 60000 + 60000;
    var end = start + (horizonDays || 7) * 1440 * 60000;
    for (var t = start; t < end; t += 60000) if (firesAt(cron, t)) return t;
    return null;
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
    if (secs < 60) return secs + "s ago";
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
    if (!name && rec.requestID) name = rec.requestID;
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
  var NAME_FIELDS = ["uuid", "name", "title", "value", "firstname", "lastname", "requestID", "content"];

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

  // The prompt's own text (what the playbook wants decided) and its answer fields, for display on the row.
  function inputDescription(full) {
    var sch = full && full.input && full.input.schema;
    return (sch && sch.description) ? String(sch.description) : "";
  }
  // A manual input's answer fields are drawn like a start form: the same specs (select, picklist, lookup, checkbox,
  // integer, IP...), plus the rule that shows the field only when another answer has a given value.
  function inputFieldList(full) {
    var vars = inputVariablesOf(full);
    var specs = actionFieldSpecs(vars);
    var byName = {};
    vars.forEach(function (v) { if (v && typeof v === "object") byName[v.name || v.variable] = v; });
    specs.forEach(function (s) {
      var v = byName[s.name];
      var q = v && (v.visibilityQuery || v.visibleWhen);
      s.visibleWhen = q && Array.isArray(q.filters) && q.filters.length ? { logic: q.logic === "OR" ? "OR" : "AND", filters: q.filters } : null;
    });
    return specs;
  }

  function sameAnswer(a, b) {
    if (a === null || a === undefined) a = "";
    if (b === null || b === undefined) b = "";
    return String(a) === String(b);
  }

  function visibleFilterHolds(f, values) {
    var v = values ? values[f.field] : undefined;
    var op = f.operator || "eq";
    var list = Array.isArray(f.value) ? f.value : [f.value];
    var empty = v === null || v === undefined || v === "";
    if (op === "eq") return sameAnswer(v, f.value);
    if (op === "neq") return !sameAnswer(v, f.value);
    if (op === "in") return list.some(function (x) { return sameAnswer(v, x); });
    if (op === "nin") return !list.some(function (x) { return sameAnswer(v, x); });
    if (op === "isnull") return f.value === false || f.value === "false" ? !empty : empty;
    var n = Number(v), m = Number(f.value);
    if (empty || isNaN(n) || isNaN(m)) return false;
    if (op === "lt") return n < m;
    if (op === "lte") return n <= m;
    if (op === "gt") return n > m;
    if (op === "gte") return n >= m;
    return true;
  }

  // A conditional field shows only while its rule holds for the answers typed so far.
  function fieldVisible(spec, values) {
    var q = spec && spec.visibleWhen;
    if (!q || !q.filters || !q.filters.length) return true;
    var holds = q.filters.map(function (f) { return visibleFilterHolds(f, values || {}); });
    return q.logic === "OR" ? holds.some(Boolean) : holds.every(Boolean);
  }

  // Errors for the fields a person can see; a hidden field is never required.
  function answerErrors(specs, values) {
    return actionErrors((specs || []).filter(function (s) { return fieldVisible(s, values); }), values || {});
  }

  // The answer body: visible fields with a value (a ticked or unticked checkbox is a value).
  function answerValues(specs, values) {
    var out = {};
    (specs || []).forEach(function (s) {
      if (!fieldVisible(s, values)) return;
      var v = (values || {})[s.name];
      if (v === null || v === undefined || v === "") return;
      out[s.name] = v;
    });
    return out;
  }

  // The starting values of an answer form: each field's default.
  function answerDefaults(specs) {
    var out = {};
    (specs || []).forEach(function (s) { out[s.name] = actionDefault(s); });
    return out;
  }

  // Shared field definitions across many inputs: keyed by variable name, the
  // type of the first input that declares it. A field with differing types
  // across rows is left out (bulk values would be ambiguous).
  function sharedInputFields(fulls) {
    var fields = {};
    var clash = {};
    (fulls || []).forEach(function (full) {
      inputFieldList(full).forEach(function (spec) {
        if (fields[spec.name] && fields[spec.name].formType !== spec.formType) clash[spec.name] = true;
        if (!fields[spec.name]) fields[spec.name] = spec;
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
    select: "select", picklist: "picklist", multiselectpicklist: "picklist",
    dynamiclist: "select", multiselect: "select"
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
      var form = ACTION_FORM[raw] || ACTION_FORM[raw.toLowerCase()] || "text";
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

  // ------------------------------------------------------------ readiness
  // Wire contract (fsrpb emits it, this widget only reads it). Each playbook's
  // Configuration step may carry `_readiness`, a JSON string:
  //   {"v":1,"connectors":[{"name","version"|null,"configs":[names]}],
  //    "checks":[{id,kind,label,help?,after?,fix?,cost?, ...kind fields}]}
  // Manual ticks live in `_readiness_state` on the same step: {id:{by,at}}.
  // Both are `_` vars, so the settings adapter never shows them, and a save
  // writes the whole arguments object back, so they survive it.
  var READINESS_VAR = "_readiness";
  var READINESS_STATE_VAR = "_readiness_state";
  var READINESS_TTL_MS = 5 * 60 * 1000;
  var READINESS_KINDS = {
    system_setting: true, record_exists: true, setting_changed: true, global_variable: true, role_permission: true, connector_action: true, manual: true
  };
  // Items the widget makes itself from each connector in `connectors`.
  var CONN_CONFIG = "connector.config";
  var CONN_DEFAULT = "connector.default";
  var HEALTH = "healthcheck";
  // Links that are always the same, so a declared `fix: link` needs no URL.
  // FortiSOAR routes are plain paths (html5 mode), not #/ hashes.
  var CONNECTOR_LINK = "/content-hub/my-content/?contentType=connector";
  var SYSTEM_SETTINGS_LINK = "/system/system-configuration/application-configuration";
  // Settings that live on their own page, not under System Configuration. The TAXII
  // server switch is Intelligence > Feed Configurations > TAXII Server; the Intelligence
  // page is the module list of threat_intel_feeds (it shows its setup wizard until
  // Threat Intel Management is configured).
  var SETTING_LINKS = {
    taxii: { url: "/modules/threat_intel_feeds", label: "Open Intelligence",
      where: "Intelligence > Feed Configurations > TAXII Server" }
  };
  function settingLink(key) {
    return SETTING_LINKS[String(key || "").toLowerCase()] || { url: SYSTEM_SETTINGS_LINK, label: null, where: null };
  }
  // With the connector's Content Hub id (its solutionpacks record) the link opens the
  // connector itself, on its Configurations tab; without it, the list filtered to it.
  function connectorLink(name, hubUuid) {
    return CONNECTOR_LINK + (hubUuid ? "&uuid=" + encodeURIComponent(hubUuid) : "") +
      "&searchText=" + encodeURIComponent(name || "");
  }
  // Point every connector item's link at the connector's own Content Hub page.
  function applyHubLinks(items, hubIds) {
    (items || []).forEach(function (it) {
      if (it.connector && it.linkLabel === "Open connector" && hubIds && hubIds[it.connector]) {
        it.linkUrl = connectorLink(it.connector, hubIds[it.connector]);
      }
    });
    return items;
  }
  // An app path from an authored link: "#/modules/x" and "/modules/x" both mean /modules/x.
  function appPath(url) {
    var u = String(url || "").replace(/^#/, "");
    return u.charAt(0) === "/" ? u : "/" + u;
  }

  // The variables container of a step: the flat arguments, or its nested `variables` map.
  function varsContainer(args) {
    if (!isPlainObject(args)) return {};
    return isPlainObject(args.variables) ? args.variables : args;
  }

  function parseJsonVar(raw) {
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw === "string") {
      try { return JSON.parse(raw); } catch (e) { return null; }
    }
    return raw;
  }

  // The declaration one Configuration step carries, or null when it has none
  // (or a contract version this widget does not read).
  function readReadinessDecl(args) {
    var d = parseJsonVar(varsContainer(args)[READINESS_VAR]);
    if (!isPlainObject(d)) return null;
    if (d.v !== undefined && Number(d.v) !== 1) return null;
    var connectors = (Array.isArray(d.connectors) ? d.connectors : []).filter(function (c) {
      return isPlainObject(c) && typeof c.name === "string" && c.name;
    }).map(function (c) {
      var out = {
        name: c.name,
        version: typeof c.version === "string" && c.version ? c.version : null,
        configs: (Array.isArray(c.configs) ? c.configs : []).filter(function (n) { return typeof n === "string" && n; })
      };
      var tags = itemUseCases(c.useCase);
      if (tags.length) out.useCase = tags;
      return out;
    });
    var checks = (Array.isArray(d.checks) ? d.checks : []).filter(function (c) {
      return isPlainObject(c) && typeof c.id === "string" && c.id && READINESS_KINDS[c.kind] === true;
    });
    return { v: 1, connectors: connectors, checks: checks, useCases: normalizeUseCases(d.useCases) };
  }

  // Manual ticks stored on a step: { checkId: { by, at } }.
  function readReadinessState(args) {
    var s = parseJsonVar(varsContainer(args)[READINESS_STATE_VAR]);
    return isPlainObject(s) ? s : {};
  }

  // Arguments for a PUT: the step's arguments with one manual tick set (or
  // cleared when tick is null). Everything else is kept as it is.
  function argsWithReadinessState(currentArgs, id, tick) {
    var args = JSON.parse(JSON.stringify(currentArgs || {}));
    var container = varsContainer(args);
    var state = readReadinessState(args);
    if (tick) state[id] = tick; else delete state[id];
    container[READINESS_STATE_VAR] = JSON.stringify(state);
    return args;
  }

  // Merge every playbook's declaration. Connectors merge by name (version from
  // the first that has one, configuration names unioned). Checks merge by id:
  // the first declaration wins, and its playbook (`home`) is where a manual tick
  // is written. perPlaybook: [{ playbook: {uuid, name, stepUuid}, decl, state }].
  // A connector is tagged with the use cases of its declarations; one declaration
  // with no tag makes it part of every set-up (its ucs is then []). The use cases
  // come from the first declaration that has any; its saved choice is read from
  // the same Configuration step (useCaseHome).
  function mergeReadiness(perPlaybook) {
    var connectors = {}, connOrder = [], checks = {}, checkOrder = [], state = {};
    var useCases = [], useCaseHome = null, useCaseSaved = null;
    (perPlaybook || []).forEach(function (p) {
      if (!p || !p.decl) return;
      Object.keys(p.state || {}).forEach(function (id) { if (!state[id]) state[id] = p.state[id]; });
      if (!useCaseHome && p.decl.useCases && p.decl.useCases.length) {
        useCases = p.decl.useCases;
        useCaseHome = p.playbook;
        useCaseSaved = p.useCaseState || null;
      }
      p.decl.connectors.forEach(function (c) {
        var m = connectors[c.name];
        if (!m) {
          m = connectors[c.name] = { name: c.name, version: null, configs: [], ucs: [], ucsOpen: false };
          connOrder.push(c.name);
        }
        if (!m.version && c.version) m.version = c.version;
        c.configs.forEach(function (n) { if (m.configs.indexOf(n) < 0) m.configs.push(n); });
        if (!c.useCase || !c.useCase.length) m.ucsOpen = true;
        (c.useCase || []).forEach(function (t) { if (m.ucs.indexOf(t) < 0) m.ucs.push(t); });
      });
      p.decl.checks.forEach(function (c) {
        if (checks[c.id]) return;
        checks[c.id] = { check: c, home: p.playbook };
        checkOrder.push(c.id);
      });
    });
    return {
      connectors: connOrder.map(function (n) {
        var m = connectors[n];
        var out = { name: m.name, version: m.version, configs: m.configs };
        if (!m.ucsOpen && m.ucs.length) out.ucs = m.ucs;
        return out;
      }),
      checks: checkOrder.map(function (id) { return checks[id]; }),
      state: state,
      useCases: useCases,
      useCaseHome: useCaseHome,
      useCaseSaved: useCaseSaved
    };
  }

  // A declared fix: "link" | {run: playbook name} | {url: "#/..."}.
  function normalizeFix(f) {
    if (f === "link") return { type: "link", url: null };
    if (isPlainObject(f) && typeof f.run === "string" && f.run) return { type: "run", playbook: f.run };
    if (isPlainObject(f) && typeof f.url === "string" && f.url) return { type: "link", url: f.url };
    return null;
  }

  function extendInto(dst, src) {
    Object.keys(src).forEach(function (k) { dst[k] = src[k]; });
    return dst;
  }

  function declaredItem(c, home) {
    var item = {
      id: c.id, kind: c.kind, label: c.label || c.id, help: c.help || "", after: c.after || null,
      cost: c.cost || null, home: home, fix: normalizeFix(c.fix), linkUrl: null, linkLabel: "Take me there", target: null,
      group: (typeof c.group === "string" && c.group.trim()) ? c.group.trim() : null,
      ucs: itemUseCases(c.useCase)
    };
    if (c.kind === "system_setting") {
      item.setting = c.setting; item.path = c.path; item.equals = c.equals;
      var sl = settingLink(c.setting);
      item.linkUrl = sl.url;
      if (sl.label) item.linkLabel = sl.label;
      if (sl.where && !item.help) item.help = sl.where;
    }
    if (c.kind === "record_exists") {
      item.module = c.module; item.where = isPlainObject(c.where) ? c.where : {};
      item.min = (typeof c.min === "number" && c.min >= 1) ? Math.floor(c.min) : 1;
    }
    if (c.kind === "setting_changed") {
      item.setting = c.setting; item.not = Array.isArray(c.not) ? c.not : []; item.target = "settings";
    }
    if (c.kind === "role_permission") {
      item.role = c.role; item.module = c.module;
      var allG = ["create", "read", "update", "delete", "execute"];
      item.grants = Array.isArray(c.grants) ? c.grants.filter(function (g) { return allG.indexOf(g) >= 0; }) : allG;
      if (!item.grants.length) item.grants = allG;
    }
    if (c.kind === "global_variable") {
      item.variable = c.name; item.not = Array.isArray(c.not) ? c.not : [];
      // A value a playbook writes, such as "READY (...)": the check reads it and offers no field to type in.
      item.starts = (typeof c.starts === "string" && c.starts.trim()) ? c.starts.trim() : null;
    }
    if (c.kind === "connector_action") {
      item.connector = c.connector; item.operation = c.operation;
      item.params = isPlainObject(c.params) ? c.params : {}; item.expect = c.expect === "error" ? "error" : "ok";
    }
    if (item.fix && item.fix.type === "link" && item.fix.url) item.linkUrl = item.fix.url;
    return item;
  }

  // Every check the collection asks for as one flat list: each connector becomes
  // three items (has a configuration, one is default, healthcheck passes), then
  // the declared checks in declaration order.
  function expandReadiness(merged) {
    var items = [];
    ((merged && merged.connectors) || []).forEach(function (c) {
      var base = "conn:" + c.name;
      var open = { linkUrl: connectorLink(c.name), linkLabel: "Open connector" };
      items.push(extendInto({
        id: base + ":config", kind: CONN_CONFIG, connector: c.name, version: c.version, pins: c.configs, after: null,
        label: c.name + ": has a configuration",
        help: "Create the configuration on the connector page. This widget never creates one.",
        fix: null, target: null, home: null, ucs: c.ucs || []
      }, open));
      items.push(extendInto({
        id: base + ":default", kind: CONN_DEFAULT, connector: c.name, version: c.version, pins: c.configs,
        after: base + ":config", label: c.name + ": one configuration is the default",
        help: "A step that names no configuration uses the default one.",
        fix: { type: "set-default" }, target: null, home: null, ucs: c.ucs || []
      }, open));
      items.push(extendInto({
        id: base + ":health", kind: HEALTH, connector: c.name, version: c.version, pins: c.configs,
        after: base + ":default", label: c.name + ": healthcheck passes",
        help: "Asks the connector to reach its service.", fix: null, target: null, home: null, ucs: c.ucs || []
      }, open));
    });
    ((merged && merged.checks) || []).forEach(function (entry) {
      items.push(declaredItem(entry.check, entry.home));
    });
    return items;
  }

  // Order for the wizard and the list: an item comes after the one its `after`
  // names. Unknown or cyclic references keep declaration order.
  function orderReadiness(items) {
    var out = [], done = {}, ids = {};
    var left = (items || []).slice();
    left.forEach(function (i) { ids[i.id] = true; });
    var progress = true;
    while (left.length && progress) {
      progress = false;
      left = left.filter(function (it) {
        if (it.after && ids[it.after] && !done[it.after]) return true;
        out.push(it);
        done[it.id] = true;
        progress = true;
        return false;
      });
    }
    return out.concat(left);
  }

  // Items answered by a request after first paint.
  // A pass worth remembering: it cost the box a call, and nothing in this widget changes it.
  // It is kept for READINESS_TTL_MS. Manual ticks are already saved, activation follows the operator, settings are read for free.
  function isProvable(item) {
    return !!item && item.kind !== "manual" && item.kind !== ACTIVATE && item.kind !== "setting_changed";
  }

  function isSlowItem(item) {
    return item.kind === HEALTH || item.kind === "connector_action";
  }

  // Installed connectors by machine name:
  // { name: { id, version, configs: [{configId, name, isDefault}] } }.
  function indexConnectors(rows) {
    var out = {};
    (rows || []).forEach(function (r) {
      if (!isPlainObject(r) || !r.name) return;
      var list = Array.isArray(r.configuration) ? r.configuration : (Array.isArray(r.configurations) ? r.configurations : []);
      out[r.name] = {
        id: r.id, version: r.version || null, label: r.label || null,
        configs: list.map(function (c) {
          return { configId: c.config_id || null, name: c.name || "", isDefault: c.default === true };
        })
      };
    });
    return out;
  }

  function pathGet(obj, path) {
    if (!isPlainObject(obj) || typeof path !== "string" || !path) return undefined;
    var cur = obj;
    var parts = path.split(".");
    for (var i = 0; i < parts.length; i++) {
      if (!isPlainObject(cur)) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }

  // The record a setting names. In order: a record whose uuid or name (case-insensitive)
  // is the key; a named record whose name contains it (the TAXII switch is the
  // "TAXII Server Details" section); the root record's group of that key (the root
  // carries groups such as "playbook"). Returns null when none matches.
  function findSettingRecord(records, key) {
    var k = String(key || "");
    var lower = k.toLowerCase();
    if (!lower) return null;
    var list = (records || []).filter(isPlainObject);
    var exact = list.filter(function (r) {
      return r.uuid === k || (r.name && String(r.name).toLowerCase() === lower);
    })[0];
    if (exact) return exact;
    var contains = list.filter(function (r) {
      return r.name && String(r.name).toLowerCase().indexOf(lower) >= 0;
    })[0];
    if (contains) return contains;
    var root = list.filter(function (r) { return !r.name && isPlainObject(r.publicValues); })[0];
    if (root && isPlainObject(root.publicValues[k])) return { name: k, publicValues: root.publicValues[k] };
    return null;
  }

  // A setting's value: publicValues first, then the first privateValues entry.
  function settingValue(rec, path) {
    var v = pathGet(rec && rec.publicValues, path);
    if (v !== undefined) return v;
    var priv = rec && rec.privateValues && Array.isArray(rec.privateValues.values) ? rec.privateValues.values[0] : undefined;
    return pathGet(priv, path);
  }

  function sameScalar(v, want) {
    if (v === undefined || v === null) return false;
    if (typeof want === "boolean") return v === want || String(v).toLowerCase() === String(want);
    return String(v) === String(want);
  }

  function showValue(v) {
    if (v === undefined || v === null || v === "") return "(empty)";
    if (isPlainObject(v) || Array.isArray(v)) return JSON.stringify(v);
    return String(v);
  }

  function verdict(state, detail, extra) {
    var r = { state: state, detail: detail || "" };
    if (extra) Object.keys(extra).forEach(function (k) { r[k] = extra[k]; });
    return r;
  }

  // The name a connector row shows: its label, else its machine name.
  function connectorTitle(name, label) {
    return String(label || name || "this connector");
  }

  // The plain message for a connector with no configuration to run with.
  function noConfigDetail(title) {
    return "No configuration for " + title + "; add one in Connectors";
  }

  // A platform error that says the connector has no configuration, such as
  // "INTEGRATION-12: Could not find a connector configuration ...". The INTEGRATION-*
  // code is platform plumbing, so it is never shown to the operator.
  function isNoConfigError(text) {
    var s = String(text || "");
    return /INTEGRATION-\d+/i.test(s) && /config/i.test(s);
  }

  var HTTP_REASON = { 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found",
    500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout" };
  var READ_CONNECTORS = "Could not read the connectors on this box. Re-check in a moment.";

  // A plain sentence for any error a connector or the box returns. The raw text never goes into the
  // sentence: failureVerdict keeps it beside the result, behind a Details toggle.
  // subject names what failed ("FortiSASE", "The box").
  function plainError(raw, subject) {
    var s = String(raw || "");
    var who = subject || "The box";
    if (isNoConfigError(s)) return noConfigDetail(who);
    if (/time ?out|timed out/i.test(s)) return who + " did not answer in time. Re-check in a moment.";
    if (/ECONN|ENOTFOUND|unreachable|not reachable|disconnected|refused|network|certificate|SSL/i.test(s)) {
      return who + " could not be reached. Check its address and the network, then re-check.";
    }
    var m = s.match(/^\s*([45]\d\d)\b|\banswered ([45]\d\d)\b|\bHTTP ([45]\d\d)\b|:\s*([45]\d\d)\b/);
    var code = m ? Number(m[1] || m[2] || m[3] || m[4]) : 0;
    if (code) {
      var reason = HTTP_REASON[code] ? " (" + HTTP_REASON[code] + ")" : "";
      var token = /token/i.test(s) ? " while getting a token" : "";
      var fix = token ? "Check the connector's credentials, then re-check." : "Check the connector's configuration, then re-check.";
      return who + " answered " + code + reason + token + ". " + fix;
    }
    return who + " reported an error. Re-check, and check its configuration if it persists.";
  }

  // The verdict for a failed check from raw platform or connector text: a no-configuration error
  // becomes the plain message; any other error becomes a plain sentence, with the raw text kept for Details.
  function failureVerdict(raw, title, subject) {
    if (isNoConfigError(raw)) return verdict("fail", noConfigDetail(title));
    return verdict("fail", plainError(raw, subject || title), { raw: String(raw || "") });
  }

  // "Set as default" is offered only when there is a configuration to promote.
  function canPromote(conn, result) {
    return !!(conn && conn.configs && conn.configs.length && result && result.target);
  }

  // The setup stepper's nodes: the wizard's checks grouped as the Readiness tab groups them (by product,
  // FortiSOAR, To confirm), each group with the positions of its checks in the wizard's list.
  function wizardGroups(list, connectors) {
    return groupReadiness(list, connectors).map(function (g) {
      return { name: g.name, indexes: g.items.map(function (it) { return list.indexOf(it); }) };
    });
  }

  // How many of a group's checks pass, out of how many.
  function groupCount(indexes, list, results) {
    var passing = (indexes || []).filter(function (i) {
      var r = (results || {})[list[i].id];
      return !!r && r.state === "pass";
    }).length;
    return { passing: passing, total: (indexes || []).length };
  }

  // A check that failed only because the check before it has no configuration waits for that
  // check. Returns the check it waits for (so the panel can say so), or null.
  function dependsOn(item, results, list) {
    if (!item || !item.after) return null;
    var pre = (list || []).filter(function (x) { return x.id === item.after; })[0];
    var pr = pre && (results || {})[pre.id];
    var mine = (results || {})[item.id];
    if (!pr || pr.state === "pass" || !mine || mine.state !== "fail") return null;
    return /^No configuration for /.test(mine.detail || "") ? pre : null;
  }

  // The panel line for a waiting check: names the step it depends on (by its full label, which names the
  // connector) instead of repeating its message.
  function dependencyText(pre, stepNumber) {
    return "Depends on step " + stepNumber + " (" + pre.label + "). Finish that step first.";
  }

  // ------------------------------------------------------------ use cases
  // A declaration may list `useCases`: what the operator can choose to set up. Each
  // connector and check may carry `useCase` (one id or a list of ids); an item with
  // no tag is part of every set-up. With no `useCases` nothing is filtered, so a
  // collection without them behaves as before.
  //   useCases: [{ id, label, summary, default: "on"|"off", requires: [ids],
  //                playbooks: [playbook name | "collection:<collection name>"],
  //                schedules: [scheduled task name] }]
  // The operator's choice is stored as the list of chosen ids in `_use_cases_state`
  // on the home Configuration step. Until it is saved, the defaults apply.
  var USE_CASE_STATE_VAR = "_use_cases_state";
  var ACTIVATE = "activation";
  var ACTIVATE_GROUP = "Playbooks and schedules";

  function itemUseCases(raw) {
    var list = Array.isArray(raw) ? raw : (typeof raw === "string" ? [raw] : []);
    var out = [];
    list.forEach(function (id) {
      var t = typeof id === "string" ? id.trim() : "";
      if (t && out.indexOf(t) < 0) out.push(t);
    });
    return out;
  }

  function nameList(raw) {
    var out = [];
    (Array.isArray(raw) ? raw : []).forEach(function (n) {
      var t = typeof n === "string" ? n.trim() : "";
      if (t && out.indexOf(t) < 0) out.push(t);
    });
    return out;
  }

  // Schedules the wizard may create: [{ name, playbook, cron, timezone }]. An entry without a playbook or with a cron that
  // is not five fields is dropped, so its schedule is reported as missing.
  function scheduleSpecs(raw) {
    var out = [];
    (Array.isArray(raw) ? raw : []).forEach(function (s) {
      if (!isPlainObject(s) || typeof s.name !== "string" || typeof s.playbook !== "string" || typeof s.cron !== "string") return;
      var f = s.cron.trim().split(/\s+/);
      if (!s.name.trim() || !s.playbook.trim() || f.length !== 5) return;
      out.push({ name: s.name.trim(), playbook: s.playbook.trim(), cron: f,
        timezone: typeof s.timezone === "string" && s.timezone.trim() ? s.timezone.trim() : "UTC" });
    });
    return out;
  }

  // The body that creates a scheduled task, as FortiSOAR's own schedule form sends it.
  function newScheduleBody(name, spec) {
    var kwargs = { exit_if_running: true, wf_iri: "/api/3/workflows/" + spec.uuid, timezone: spec.timezone };
    if (spec.timezone === "UTC") kwargs.utcOffset = "UTC+00:00";
    return { name: name, enabled: true, expires: null, start_time: null, kwargs: kwargs,
      crontab: { minute: spec.cron[0], hour: spec.cron[1], day_of_month: spec.cron[2], month_of_year: spec.cron[3], day_of_week: spec.cron[4], timezone: spec.timezone } };
  }

  // Normalised use cases in declaration order. A missing or repeated id is dropped
  // (the first entry wins); `requires` keeps only ids that exist and are not itself.
  function normalizeUseCases(raw) {
    var out = [], seen = {};
    (Array.isArray(raw) ? raw : []).forEach(function (u) {
      if (!isPlainObject(u) || typeof u.id !== "string" || !u.id.trim()) return;
      var id = u.id.trim();
      if (seen[id]) return;
      seen[id] = true;
      out.push({
        id: id,
        label: (typeof u.label === "string" && u.label.trim()) ? u.label.trim() : id,
        summary: typeof u.summary === "string" ? u.summary.trim() : "",
        defaultOn: !(u.default === "off" || u.default === false),
        requires: itemUseCases(u.requires),
        playbooks: nameList(u.playbooks),
        schedules: nameList(u.schedules),
        createSchedules: scheduleSpecs(u.createSchedules),
        overview: normalizeOverview(u.overview)
      });
    });
    out.forEach(function (u) {
      u.requires = u.requires.filter(function (r) { return r !== u.id && seen[r] === true; });
    });
    return out;
  }

  // A use case may carry an `overview`: what to show once it is set up. Nothing in it is
  // specific to one pack; every name, module and filter comes from the declaration.
  //   overview: { metrics: [{ label, module, filters: [{field, operator, value}], tone }],
  //               actions: [playbook name | {playbook, label}],
  //               steps:   [{ title, text, tab }] }
  // A metric is a record count. A picklist field is filtered as "<field>.itemValue".
  // tone is "ok", "warn" or "bad" and colours the number. A step's tab names a panel to open.
  var OVERVIEW_TABS = ["readiness", "overview", "settings", "actions", "runs", "records", "inputs", "history"];
  var OVERVIEW_TONES = ["ok", "warn", "bad"];
  function str(v) { return typeof v === "string" ? v.trim() : ""; }
  function normalizeOverview(raw) {
    if (!isPlainObject(raw)) return null;
    var metrics = [], actions = [], steps = [];
    (Array.isArray(raw.metrics) ? raw.metrics : []).forEach(function (m) {
      if (!isPlainObject(m) || !str(m.label) || !str(m.module)) return;
      var filters = [];
      (Array.isArray(m.filters) ? m.filters : []).forEach(function (f) {
        if (!isPlainObject(f) || !str(f.field) || f.value === undefined) return;
        filters.push({ field: str(f.field), operator: str(f.operator) || "eq", value: f.value });
      });
      metrics.push({ label: str(m.label), module: str(m.module), filters: filters,
        tone: OVERVIEW_TONES.indexOf(m.tone) >= 0 ? m.tone : "" });
    });
    (Array.isArray(raw.actions) ? raw.actions : []).forEach(function (a) {
      var name = typeof a === "string" ? str(a) : (isPlainObject(a) ? str(a.playbook) : "");
      if (!name) return;
      actions.push({ playbook: name, label: (isPlainObject(a) && str(a.label)) || name });
    });
    (Array.isArray(raw.steps) ? raw.steps : []).forEach(function (s) {
      if (!isPlainObject(s) || !str(s.title)) return;
      steps.push({ title: str(s.title), text: str(s.text), tab: OVERVIEW_TABS.indexOf(s.tab) >= 0 ? s.tab : "" });
    });
    if (!metrics.length && !actions.length && !steps.length) return null;
    return { metrics: metrics, actions: actions, steps: steps };
  }

  // The chosen use cases that have something to show, in declaration order.
  function overviewCards(useCases, chosen) {
    return (useCases || []).filter(function (u) { return u.overview && (chosen || {})[u.id]; });
  }

  // The query body that counts one metric's records.
  function metricQuery(metric) {
    return { logic: "AND", filters: (metric.filters || []).map(function (f) {
      return { field: f.field, operator: f.operator, value: f.value };
    }) };
  }

  function useCaseById(useCases, id) {
    return (useCases || []).filter(function (u) { return u.id === id; })[0] || null;
  }

  // The ids a choice needs, itself included, followed through `requires` (a map {id: true}).
  function withRequires(useCases, ids) {
    var out = {};
    var stack = (ids || []).slice();
    while (stack.length) {
      var id = stack.pop();
      var u = useCaseById(useCases, id);
      if (!u || out[id]) continue;
      out[id] = true;
      u.requires.forEach(function (r) { stack.push(r); });
    }
    return out;
  }

  // The choice before the operator saves one: every use case that defaults on, with what it needs.
  function defaultChoice(useCases) {
    return withRequires(useCases, (useCases || []).filter(function (u) { return u.defaultOn; }).map(function (u) { return u.id; }));
  }

  // The choice in effect: the saved list of ids, or the defaults when none is saved.
  function chosenFrom(useCases, saved) {
    if (!saved) return defaultChoice(useCases);
    return withRequires(useCases, saved);
  }

  // The use cases already running on the box: every playbook they name is there and on. Used when no choice is saved,
  // so a pack upgrade that clears the saved choice does not offer to turn off what is in use. Null when none is.
  function runningUseCases(useCases, state) {
    var pb = (state && state.playbooks) || {};
    var ids = (useCases || []).filter(function (u) {
      return u.playbooks.length && u.playbooks.every(function (n) { return pb[n] && pb[n].active; });
    }).map(function (u) { return u.id; });
    return ids.length ? ids : null;
  }

  // Turn a use case on (it brings what it requires) or off (it takes with it every
  // use case that requires it). Returns the new choice as a map.
  function setUseCase(useCases, chosen, id, on) {
    var out = {};
    Object.keys(chosen || {}).forEach(function (k) { if (chosen[k]) out[k] = true; });
    if (on) return withRequires(useCases, Object.keys(out).concat([id]));
    Object.keys(out).forEach(function (k) {
      if (k === id || withRequires(useCases, [k])[id]) delete out[k];
    });
    return out;
  }

  // The chosen ids in declaration order, for the saved list and for display.
  function chosenIds(useCases, chosen) {
    return (useCases || []).filter(function (u) { return !!(chosen || {})[u.id]; }).map(function (u) { return u.id; });
  }

  // Whether an item is part of the set-up. Untagged items always are; a tagged item
  // is when one of its use cases is chosen. Tags naming no known use case are ignored.
  function itemInChoice(item, useCases, chosen) {
    var known = (item.ucs || []).filter(function (id) { return !!useCaseById(useCases, id); });
    if (!known.length) return true;
    return known.some(function (id) { return !!(chosen || {})[id]; });
  }

  // The items to show, count and gate on. Without use cases every item is kept.
  function visibleItems(items, useCases, chosen) {
    if (!useCases || !useCases.length) return items || [];
    return (items || []).filter(function (it) { return itemInChoice(it, useCases, chosen); });
  }

  // The wizard's activation check for each use case with something to switch on.
  function activationItems(useCases) {
    return (useCases || []).filter(function (u) { return u.playbooks.length || u.schedules.length; }).map(function (u) {
      return {
        id: "uc:" + u.id + ":activate", kind: ACTIVATE, label: u.label + ": its playbooks and schedules are on",
        help: "The pack ships every playbook off. Turning a use case on switches on its playbooks and schedules; turning it off switches them off again.",
        after: null, cost: null, home: null, fix: null, linkUrl: null, linkLabel: null, target: "usecases",
        group: ACTIVATE_GROUP, ucs: [u.id], connector: null,
        pbNames: u.playbooks.slice(), scNames: u.schedules.slice()
      };
    });
  }

  // The collection names a declaration refers to with "collection:<name>" playbook entries.
  function collectionRefNames(useCases) {
    var out = [];
    (useCases || []).forEach(function (u) {
      u.playbooks.forEach(function (n) {
        var m = /^collection:(.*)$/.exec(n);
        if (m && out.indexOf(m[1].trim()) < 0) out.push(m[1].trim());
      });
    });
    return out;
  }

  // "collection:<name>" entries become the playbook names of that collection.
  // collections: {name: [playbook names]}. An unknown collection keeps its entry,
  // so the plan lists it as missing rather than dropping it.
  function resolveCollectionRefs(useCases, collections) {
    return (useCases || []).map(function (u) {
      var pbs = [];
      u.playbooks.forEach(function (n) {
        var m = /^collection:(.*)$/.exec(n);
        var list = m ? (collections || {})[m[1].trim()] : null;
        (list || [n]).forEach(function (x) { if (pbs.indexOf(x) < 0) pbs.push(x); });
      });
      return Object.assign({}, u, { playbooks: pbs });
    });
  }

  function countWord(n, word, plural) { return n + " " + (n === 1 ? word : plural); }

  // "14 playbooks and 1 schedule" from the counts of one side of a plan.
  function countsText(pb, sc) {
    var parts = [];
    if (pb) parts.push(countWord(pb, "playbook", "playbooks"));
    if (sc) parts.push(countWord(sc, "schedule", "schedules"));
    return parts.join(" and ");
  }

  // What switching the choice on means: which playbooks and schedules go on and which go off.
  // state: { playbooks: {name: {uuid, active}}, schedules: {name: {id, enabled}} } as found on the box.
  // A name a chosen use case needs is never switched off, even if an unchosen one also names it.
  function activationPlan(useCases, chosen, state) {
    var st = state || {}, pbState = st.playbooks || {}, scState = st.schedules || {};
    var wantPb = {}, wantSc = {}, offPb = {}, offSc = {};
    (useCases || []).forEach(function (u) {
      if (!(chosen || {})[u.id]) return;
      u.playbooks.forEach(function (n) { wantPb[n] = true; });
      u.schedules.forEach(function (n) { wantSc[n] = true; });
    });
    (useCases || []).forEach(function (u) {
      if ((chosen || {})[u.id]) return;
      u.playbooks.forEach(function (n) { if (!wantPb[n]) offPb[n] = true; });
      u.schedules.forEach(function (n) { if (!wantSc[n]) offSc[n] = true; });
    });
    var plan = { turnOn: { playbooks: [], schedules: [] }, turnOff: { playbooks: [], schedules: [] },
      alreadyOn: 0, missing: { playbooks: [], schedules: [] } };
    Object.keys(wantPb).forEach(function (n) {
      var f = pbState[n];
      if (!f) { plan.missing.playbooks.push(n); return; }
      if (f.active) plan.alreadyOn += 1; else plan.turnOn.playbooks.push({ name: n, uuid: f.uuid });
    });
    Object.keys(wantSc).forEach(function (n) {
      var f = scState[n];
      if (!f) { plan.missing.schedules.push(n); return; }
      if (f.enabled) plan.alreadyOn += 1; else plan.turnOn.schedules.push(f.create ? { name: n, id: f.id, create: f.create } : { name: n, id: f.id });
    });
    Object.keys(offPb).forEach(function (n) {
      var f = pbState[n];
      if (f && f.active) plan.turnOff.playbooks.push({ name: n, uuid: f.uuid });
    });
    Object.keys(offSc).forEach(function (n) {
      var f = scState[n];
      if (f && f.enabled) plan.turnOff.schedules.push({ name: n, id: f.id });
    });
    plan.text = planText(plan);
    return plan;
  }

  // "Will turn on 14 playbooks and 1 schedule. Will turn off 2 playbooks."
  function planText(plan) {
    var on = countsText(plan.turnOn.playbooks.length, plan.turnOn.schedules.length);
    var off = countsText(plan.turnOff.playbooks.length, plan.turnOff.schedules.length);
    var text = on ? "Will turn on " + on + "." : "Nothing to turn on.";
    if (off) text += " Will turn off " + off + ".";
    return text;
  }

  function planIsEmpty(plan) {
    return !plan.turnOn.playbooks.length && !plan.turnOn.schedules.length &&
      !plan.turnOff.playbooks.length && !plan.turnOff.schedules.length;
  }

  function useCaseLabel(useCases, id) {
    var u = useCaseById(useCases, id);
    return (u && u.label) || id;
  }

  // Which use cases are ready, still open, or not selected, and the one-line summary.
  // A chosen use case is ready when every check tagged with it passes.
  function useCaseStatus(useCases, chosen, items, results) {
    var ready = [], open = [], off = [];
    (useCases || []).forEach(function (u) {
      if (!(chosen || {})[u.id]) { off.push(u.id); return; }
      var mine = (items || []).filter(function (it) { return (it.ucs || []).indexOf(u.id) >= 0; });
      var failing = mine.some(function (it) {
        var r = (results || {})[it.id];
        return !r || r.state !== "pass";
      });
      (failing ? open : ready).push(u.id);
    });
    // Names, not ids: "A" means nothing to someone who has not read the declaration.
    var names = function (ids) { return ids.map(function (id) { return useCaseLabel(useCases, id); }).join(", "); };
    var parts = [];
    if (ready.length) parts.push("Ready: " + names(ready));
    if (open.length) parts.push("Not ready yet: " + names(open));
    if (off.length) parts.push("Not turned on: " + names(off));
    var text = parts.length ? parts.join(". ") : "No use cases declared";
    return { ready: ready, open: open, off: off, text: text };
  }

  // The owner and the plain-words step for an open check, for the summary's "what each person must do".
  var OWNER = {
    connector: "Connector administrator", box: "Box administrator",
    playbook: "Playbook editor", operator: "Operator"
  };
  function todoFor(item) {
    var c = item.connector;
    switch (item.kind) {
      case CONN_CONFIG: return { who: OWNER.connector, text: "Create a configuration for " + c + " on its connector page." };
      case CONN_DEFAULT: return { who: OWNER.connector, text: "Mark one configuration of " + c + " as the default." };
      case HEALTH: return { who: OWNER.connector, text: c + " must reach its service (its healthcheck must pass)." };
      case "connector_action": return { who: OWNER.connector, text: c + " must pass its check: " + (item.operation || "connector action") + "." };
      case "system_setting": return { who: OWNER.box, text: item.label + " (set it in System Configuration)." };
      case "record_exists": return { who: OWNER.playbook, text: item.label + "." };
      case "setting_changed": return { who: OWNER.playbook, text: item.label + " (change it on Settings)." };
      case "global_variable": return { who: OWNER.playbook, text: item.label + (item.starts ? (item.fix && item.fix.playbook ? " (run " + item.fix.playbook + ")." : ".") : " (type it here and save).") };
      case "role_permission": return { who: OWNER.box, text: item.label + " (grant it on the role under Roles)." };
      case "manual": return { who: OWNER.operator, text: "Confirm: " + item.label + "." };
      case ACTIVATE: return { who: OWNER.playbook, text: "Turn on the playbooks and schedules of this use case." };
      default: return { who: OWNER.playbook, text: item.label + "." };
    }
  }

  // The saved choice on a Configuration step: { chosen: [ids], by, at }, or null when none is saved.
  function readUseCaseState(args) {
    var s = parseJsonVar(varsContainer(args)[USE_CASE_STATE_VAR]);
    if (!isPlainObject(s) || !Array.isArray(s.chosen)) return null;
    return { chosen: itemUseCases(s.chosen), by: s.by || null, at: s.at || null };
  }

  // Arguments for a PUT: the step's arguments with the use-case choice set. Everything else is kept.
  function argsWithUseCaseState(currentArgs, state) {
    var args = JSON.parse(JSON.stringify(currentArgs || {}));
    varsContainer(args)[USE_CASE_STATE_VAR] = JSON.stringify(state);
    return args;
  }

  // Cheap evaluation from data loaded in one batch. ctx: {
  //   connectors: indexConnectors(...), records: {itemId: {count}|{error}},
  //   settings: [system settings records], fields: {name: settings field},
  //   state: manual ticks, failed: {connectors|settings: message} }
  // Healthcheck and connector_action stay "pending" until their slow result lands.
  function evaluateCheap(item, ctx) {
    var c = ctx || {};
    var failed = c.failed || {};
    var conn = (c.connectors || {})[item.connector];
    switch (item.kind) {
      case CONN_CONFIG:
        if (failed.connectors) return verdict("error", READ_CONNECTORS, { raw: failed.connectors });
        if (!conn) return verdict("fail", "Not installed on this box");
        if (!conn.configs.length) return verdict("fail", noConfigDetail(connectorTitle(item.connector, conn.label)));
        return verdict("pass", conn.configs.length + " configuration(s)");
      case CONN_DEFAULT: {
        if (failed.connectors) return verdict("error", READ_CONNECTORS, { raw: failed.connectors });
        if (!conn) return verdict("fail", "Not installed on this box");
        // No configuration means nothing to promote: no target, so no "Set as default".
        if (!conn.configs.length) return verdict("fail", noConfigDetail(connectorTitle(item.connector, conn.label)));
        var defaults = conn.configs.filter(function (x) { return x.isDefault; });
        if (defaults.length === 1) return verdict("pass", "Default: " + defaults[0].name);
        if (defaults.length > 1) return verdict("fail", "More than one configuration is marked default");
        var pins = item.pins || [];
        var pinned = conn.configs.filter(function (x) { return pins.indexOf(x.name) >= 0; });
        if (pins.length && pinned.length === pins.length) return verdict("pass", "Steps name: " + pins.join(", "));
        var first = conn.configs.filter(function (x) { return x.name === pins[0]; })[0] || conn.configs[0];
        return verdict("fail", "No default set", { target: first.configId });
      }
      case "system_setting": {
        if (failed.settings) return verdict("error", "Could not read the system settings on this box. Re-check in a moment.", { raw: failed.settings });
        var rec = findSettingRecord(c.settings, item.setting);
        if (!rec) return verdict("fail", "Setting not found on this box");
        var v = settingValue(rec, item.path);
        return verdict(sameScalar(v, item.equals) ? "pass" : "fail", "Now: " + showValue(v));
      }
      case "record_exists": {
        var rc = (c.records || {})[item.id];
        if (!rc) return verdict("pending", "");
        if (rc.error) return verdict("error", "Could not count these records on this box. Re-check in a moment.", { raw: rc.error });
        var need = item.min || 1;
        if (need === 1) return rc.count > 0 ? verdict("pass", rc.count + " found") : verdict("fail", "None found");
        return rc.count >= need ? verdict("pass", rc.count + " found")
          : verdict("fail", rc.count + " of " + need + " needed");
      }
      case "role_permission": {
        if (failed.roles) return verdict("error", "Could not read the roles on this box. Re-check in a moment.", { raw: failed.roles });
        var role = (c.roles || {})[item.role];
        if (!role) return verdict("fail", "No role named " + item.role);
        var perm = (role.perms || {})[item.module];
        if (!perm) return verdict("fail", item.role + " has no grant on " + item.module);
        var lacks = item.grants.filter(function (g2) { return !perm[g2]; });
        var cap = function (s) { return s.charAt(0).toUpperCase() + s.slice(1); };
        return lacks.length ? verdict("fail", "Missing: " + lacks.map(cap).join(", ")) : verdict("pass", "Has " + item.grants.map(cap).join(", "));
      }
      case "global_variable": {
        var g = (c.globals || {})[item.variable];
        if (!g) return verdict("fail", item.starts ? "Not run yet" : "Not created yet");
        var gv = String(g.value === undefined || g.value === null ? "" : g.value).trim();
        if (item.starts) {
          if (!gv) return verdict("fail", "Not run yet");
          return gv.indexOf(item.starts) === 0 ? verdict("pass", gv) : verdict("fail", "Now: " + gv);
        }
        if (!gv) return verdict("fail", "Empty");
        var ex = (item.not || []).some(function (n) { return String(n).trim().toLowerCase() === gv.toLowerCase(); });
        return ex ? verdict("fail", "Still the example value: " + gv) : verdict("pass", "Set to " + gv);
      }
      case "setting_changed": {
        var f = (c.fields || {})[item.setting];
        if (!f || f.missing) return verdict("fail", "Not set in any playbook");
        if (f.conflict) return verdict("fail", "Differs between playbooks");
        var val = String(f.value === undefined || f.value === null ? "" : f.value).trim();
        if (!val) return verdict("fail", "Empty");
        var example = (item.not || []).some(function (n) { return String(n).trim().toLowerCase() === val.toLowerCase(); });
        return example ? verdict("fail", "Still the example value: " + val) : verdict("pass", "Set");
      }
      case "manual": {
        var t = (c.state || {})[item.id];
        if (t) return verdict("pass", "Confirmed by " + (t.by || "someone") + (t.at ? " on " + String(t.at).slice(0, 10) : ""));
        return verdict("fail", "Not confirmed yet");
      }
      case ACTIVATE: {
        // ctx.activation: { playbooks: {name: {uuid, active}}, schedules: {name: {id, enabled}} }
        if (failed.activation) return verdict("error", "Could not read the playbooks on this box. Re-check in a moment.", { raw: failed.activation });
        var act = c.activation || {};
        var pbs = item.pbNames || [], scs = item.scNames || [];
        var notFound = pbs.filter(function (n) { return !(act.playbooks || {})[n]; })
          .concat(scs.filter(function (n) { return !(act.schedules || {})[n]; }));
        if (notFound.length) return verdict("fail", "Not on this box: " + notFound.join(", "));
        var offPb = pbs.filter(function (n) { return !act.playbooks[n].active; }).length;
        var offSc = scs.filter(function (n) { return !act.schedules[n].enabled; }).length;
        if (!offPb && !offSc) return verdict("pass", "All on");
        return verdict("fail", "Off: " + countsText(offPb, offSc));
      }
      case HEALTH:
      case "connector_action":
        return verdict("pending", "");
      default:
        return verdict("error", "Unknown check kind");
    }
  }

  // Which configurations a healthcheck covers: the ones the steps name, else the default, else the first.
  function healthTargets(item, conn) {
    if (!conn) return [];
    var pins = item.pins || [];
    var named = conn.configs.filter(function (x) { return pins.indexOf(x.name) >= 0; });
    if (named.length) return named;
    var def = conn.configs.filter(function (x) { return x.isDefault; });
    if (def.length) return def.slice(0, 1);
    return conn.configs.slice(0, 1);
  }

  // Verdict from healthcheck replies [{name, status, message}]. "Available" passes.
  // title: the connector's label (or machine name); subject: the short product name a sentence uses.
  function healthVerdict(replies, title, subject) {
    var list = replies || [];
    var name = connectorTitle(title, null);
    if (!list.length) return verdict("fail", noConfigDetail(name));
    var bad = list.filter(function (r) { return r.status !== "Available"; });
    if (!bad.length) return verdict("pass", list.length > 1 ? "All " + list.length + " reachable" : "Reachable");
    var b = bad[0];
    if (b.status === "no-config" || isNoConfigError(b.message)) return verdict("fail", noConfigDetail(name));
    var v = failureVerdict(b.message || b.status || "not reachable", name, subject || name);
    // Name the configuration that was checked: a connector can have several, and the one a
    // playbook step is pinned to is not always the default one the connector page opens on.
    if (b.name && v && v.detail) v.detail = "Configuration \"" + b.name + "\": " + v.detail;
    return v;
  }

  // Verdict from a connector_action reply ({status: "Success"|...}). expect "error" inverts it.
  function actionVerdict(item, resp, title, subject) {
    var ok = !!resp && resp.status === "Success";
    if (item.expect === "error") {
      return ok ? verdict("fail", "Expected an error, got success") : verdict("pass", "Failed as expected");
    }
    if (ok) return verdict("pass", "Succeeded");
    var text = (resp && (resp.message || resp.status)) || "Failed";
    var name = connectorTitle(title || item.connector, null);
    return failureVerdict(text, name, subject || name);
  }

  // Counts for the tab label: passing of total, with failing and pending.
  // Display groups. A check's declared group wins; a connector check goes under its
  // product (the connector's label, else a name read from the connector id); checks on
  // the box itself go under FortiSOAR; a manual tick with no group goes last.
  var BUILTIN_PRODUCT = { "code-snippet": "FortiSOAR", "cyops_utilities": "FortiSOAR", "smtp": "FortiSOAR", "servicenow": "ServiceNow" };
  var MANUAL_GROUP = "To confirm";
  function productName(connector, label) {
    var n = String(connector || "");
    if (BUILTIN_PRODUCT[n]) return BUILTIN_PRODUCT[n];
    var head = n.replace(/^fortinet[-_]/i, "").split(/[-_]/)[0] || n;
    if (/^forti/i.test(head)) {
      var rest = head.slice(5);
      var upper = rest.length <= 4 && /^(sase|siem|edr|ndr|dlp|dast|ai)$/i.test(rest);
      return "Forti" + (upper ? rest.toUpperCase() : rest.charAt(0).toUpperCase() + rest.slice(1));
    }
    if (label) return String(label).split(/\s+/)[0];
    if (BUILTIN_PRODUCT[head]) return BUILTIN_PRODUCT[head];
    return head.charAt(0).toUpperCase() + head.slice(1);
  }
  // Connector names for one line of text. Two connectors of one product (ServiceNow and ServiceNow CMDB) get
  // their full names, so the line never lists the same name twice.
  function connectorNames(ids, connectors) {
    var labelOf = function (c) { var conn = (connectors || {})[c]; return (conn && conn.label) || null; };
    var short = (ids || []).map(function (c) { return productName(c, labelOf(c)); });
    return (ids || []).map(function (c, i) {
      if (short.indexOf(short[i]) === short.lastIndexOf(short[i])) return short[i];
      if (labelOf(c)) return labelOf(c);
      var rest = String(c).replace(/^fortinet[-_]/i, "").split(/[-_]/).slice(1).map(function (w) {
        return w.length <= 4 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1);
      });
      return [short[i]].concat(rest).join(" ");
    });
  }
  function readinessGroupOf(item, connectors) {
    if (item.group) return item.group;
    if (item.connector) {
      var conn = (connectors || {})[item.connector];
      return productName(item.connector, conn && conn.label);
    }
    if (item.kind === "manual") return MANUAL_GROUP;
    return "FortiSOAR";
  }
  // Groups in the order their first item appears, the manual catch-all last.
  function groupReadiness(items, connectors) {
    var byName = {}, order = [];
    (items || []).forEach(function (it) {
      var g = readinessGroupOf(it, connectors);
      if (!byName[g]) { byName[g] = { name: g, items: [] }; order.push(g); }
      byName[g].items.push(it);
    });
    var tail = order.indexOf(MANUAL_GROUP);
    if (tail >= 0) { order.splice(tail, 1); order.push(MANUAL_GROUP); }
    return order.map(function (g) { return byName[g]; });
  }

  function summarizeReadiness(items, results) {
    var s = { total: (items || []).length, passing: 0, failing: 0, pending: 0 };
    (items || []).forEach(function (it) {
      var r = (results || {})[it.id];
      var st = r ? r.state : "pending";
      if (st === "pass") s.passing += 1;
      else if (st === "pending") s.pending += 1;
      else s.failing += 1;
    });
    return s;
  }

  // Body that marks one configuration the default: the record echoed back with
  // only `default` changed. A record whose secrets came back as the "NULL"
  // sentinel is refused (re-sending it would overwrite the stored secret).
  function promoteBody(cur, connectorName, version) {
    if (!isPlainObject(cur) || !isPlainObject(cur.config) || cur.id === undefined || cur.id === null || !cur.name) {
      return { error: "The box returned no configuration for this id." };
    }
    var masked = Object.keys(cur.config).filter(function (k) { return cur.config[k] === "NULL"; });
    if (masked.length) {
      return { error: "Not changed: " + masked.join(", ") + " came back masked, so re-sending would overwrite it." };
    }
    var body = {
      connector: cur.connector, connector_name: connectorName,
      connector_version: cur.connector_version || version || "",
      name: cur.name, default: true, config_id: cur.config_id, config: cur.config
    };
    if (Array.isArray(cur.teams) && cur.teams.length) {
      body.teams = cur.teams.map(function (t) { return /^\/api\//.test(t) ? t : "/api/3/teams/" + t; });
    }
    if (cur.agent) body.agent = cur.agent;
    return { body: body };
  }

  function readinessCacheKey(collectionUuid) { return "pcp.readiness." + collectionUuid; }

  // A cache entry {at, results} is usable for READINESS_TTL_MS after its stamp.
  function cacheFresh(entry, nowMs) {
    return !!entry && typeof entry.at === "number" && nowMs - entry.at >= 0 && nowMs - entry.at < READINESS_TTL_MS;
  }

  var api = {
    normalizeOverview: normalizeOverview,
    overviewCards: overviewCards,
    metricQuery: metricQuery,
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
    collectionList: collectionList,
    collectionTitle: collectionTitle,
    dashboardStats: dashboardStats,
    chartBars: chartBars,
    sparkPoints: sparkPoints,
    ringDash: ringDash,
    nextFire: nextFire,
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
    inputDescription: inputDescription,
    inputFieldList: inputFieldList,
    fieldVisible: fieldVisible,
    answerErrors: answerErrors,
    answerValues: answerValues,
    answerDefaults: answerDefaults,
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
    bulkBody: bulkBody,
    READINESS_VAR: READINESS_VAR,
    READINESS_STATE_VAR: READINESS_STATE_VAR,
    READINESS_TTL_MS: READINESS_TTL_MS,
    CONNECTOR_LINK: CONNECTOR_LINK,
    connectorLink: connectorLink,
    applyHubLinks: applyHubLinks,
    appPath: appPath,
    SYSTEM_SETTINGS_LINK: SYSTEM_SETTINGS_LINK,
    settingLink: settingLink,
    CONN_CONFIG: CONN_CONFIG,
    CONN_DEFAULT: CONN_DEFAULT,
    HEALTH: HEALTH,
    readReadinessDecl: readReadinessDecl,
    readReadinessState: readReadinessState,
    argsWithReadinessState: argsWithReadinessState,
    mergeReadiness: mergeReadiness,
    normalizeFix: normalizeFix,
    expandReadiness: expandReadiness,
    orderReadiness: orderReadiness,
    isSlowItem: isSlowItem,
    isProvable: isProvable,
    indexConnectors: indexConnectors,
    findSettingRecord: findSettingRecord,
    settingValue: settingValue,
    evaluateCheap: evaluateCheap,
    healthTargets: healthTargets,
    healthVerdict: healthVerdict,
    actionVerdict: actionVerdict,
    connectorTitle: connectorTitle,
    noConfigDetail: noConfigDetail,
    isNoConfigError: isNoConfigError,
    plainError: plainError,
    failureVerdict: failureVerdict,
    wizardGroups: wizardGroups,
    groupCount: groupCount,
    canPromote: canPromote,
    dependsOn: dependsOn,
    dependencyText: dependencyText,
    summarizeReadiness: summarizeReadiness,
    productName: productName,
    connectorNames: connectorNames,
    readinessGroupOf: readinessGroupOf,
    groupReadiness: groupReadiness,
    promoteBody: promoteBody,
    readinessCacheKey: readinessCacheKey,
    cacheFresh: cacheFresh,
    USE_CASE_STATE_VAR: USE_CASE_STATE_VAR,
    ACTIVATE: ACTIVATE,
    normalizeUseCases: normalizeUseCases,
    newScheduleBody: newScheduleBody,
    withRequires: withRequires,
    defaultChoice: defaultChoice,
    chosenFrom: chosenFrom,
    runningUseCases: runningUseCases,
    setUseCase: setUseCase,
    chosenIds: chosenIds,
    itemInChoice: itemInChoice,
    visibleItems: visibleItems,
    activationItems: activationItems,
    collectionRefNames: collectionRefNames,
    resolveCollectionRefs: resolveCollectionRefs,
    activationPlan: activationPlan,
    planText: planText,
    planIsEmpty: planIsEmpty,
    countsText: countsText,
    useCaseStatus: useCaseStatus,
    useCaseLabel: useCaseLabel,
    todoFor: todoFor,
    readUseCaseState: readUseCaseState,
    argsWithUseCaseState: argsWithUseCaseState
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.pcp = api;
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this));
