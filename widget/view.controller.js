/* Copyright start
   MIT License
   Copyright (c) 2026 Dylan Spille
   Copyright end */
"use strict";
// VIEW controller for the Playbook Control Panel. The harness/SOAR resolves
// the controller name as `<name><numericVersion>` plus the dev suffix.
//
// Every rule about playbook data lives in widgetAssets/js/pcp.js (window.pcp),
// so this controller only orchestrates REST calls and holds view state.
//
// Sources (all platform REST, no custom backend):
//   collection + playbooks   GET /api/3/workflows?collection=<iri>
//   playbook steps           GET /api/3/workflows/<uuid>?$relationships=true,
//                            then POST /api/query/workflow_steps (uuid in [...])
//   settings write           PUT /api/3/workflow_steps/<uuid> (arguments only)
//   manual actions           POST /api/triggers/1/notrigger/<uuid> (inputs as top-level keys)
//   run history              POST /api/wf/api/workflows/log_list/ (live) and
//                            GET /api/wf/api/historical-workflows/ (archive)
//   run detail               GET /api/wf/api/workflows/<pk>/?step_detail=true
//   manual inputs            POST /api/wf/api/manual-wf-input/list_wfinput/
//                            POST .../<id>/retrieve_wfinput/,
//                            POST /api/wf/api/workflows/<pk>/wfinput_resume/
//   bulk record update       PUT /api/3/<module>/<uuid> per record (the bulk
//                            /api/3/update route returns 500 on the lab box)
//   change log               comments on the collection record
(function () {
  angular
    .module("cybersponse")
    .controller("playbookControlPanel1023DevCtrl", playbookControlPanel1023DevCtrl);

  playbookControlPanel1023DevCtrl.$inject = ["$scope", "config", "$http", "$q", "$timeout", "$window", "$injector", "$uibModal"];

  function playbookControlPanel1023DevCtrl($scope, config, $http, $q, $timeout, $window, $injector, $uibModal) {
    var pcp = $window.pcp;
    var PANELS = ["readiness", "overview", "settings", "actions", "runs", "records", "inputs", "history"];
    var RUN_PAGE = 25;
    var RECORD_RUNS_PER_PLAYBOOK = 10;
    var DETAIL_CONCURRENCY = 6;
    var CONCURRENCY = 4;
    var HISTORY_PER_STEP = 50;
    var PLAYBOOK_PERMISSION_MODULE = "workflows";
    // The save confirm box. A $uibModal sits outside the widget root, so the
    // template carries the root class to pick up the panel styles.
    var CONFIRM_TEMPLATE = '<div class="pcp-widget pcp-confirm" data-testid="pcp-confirm">' +
      '<div class="modal-header"><h3 class="modal-title">{{ title }}</h3></div>' +
      '<div class="modal-body"><p class="pcp-section-note">{{ note }}</p>' +
      '<table class="pcp-table" data-testid="pcp-confirm-table"><thead><tr><th>{{ headName }}</th><th>{{ headFrom }}</th><th>{{ headTo }}</th></tr></thead><tbody>' +
      '<tr data-ng-repeat="r in rows" data-testid="pcp-confirm-row-{{ r.name }}"><td><strong>{{ r.label }}</strong></td><td class="pcp-small" data-testid="pcp-confirm-from-{{ r.name }}">{{ r.from }}</td><td data-testid="pcp-confirm-to-{{ r.name }}">{{ r.to }}</td></tr>' +
      '</tbody></table></div>' +
      '<div class="modal-footer"><button type="button" class="pcp-btn" data-testid="pcp-confirm-cancel" data-ng-click="cancel()">Cancel</button>' +
      ' <button type="button" class="pcp-btn primary" data-testid="pcp-confirm-save" data-ng-click="save()">{{ okLabel }}</button></div></div>';

    $scope.cfg = angular.extend({ collection: null, panels: PANELS.slice() }, config || {});
    $scope.panels = PANELS.filter(function (p) { return p === "overview" || $scope.cfg.panels.indexOf(p) >= 0; });
    $scope.active = $scope.panels.filter(function (p) { return p !== "overview"; })[0] || null;
    // One or several collections; the first is the primary one (readiness, history and setup keys).
    $scope.collections = pcp.collectionList($scope.cfg);
    $scope.collection = $scope.collections.length ? ($scope.cfg.collections && $scope.cfg.collections.length ? $scope.collections[0] : $scope.cfg.collection) : null;
    $scope.collectionTitle = pcp.collectionTitle($scope.collections);
    $scope.loading = false;
    $scope.error = null;
    $scope.playbooks = [];
    // Playbooks of the chosen use cases that live outside this collection. Actions, Runs,
    // Records and Inputs cover them too; Settings and the checks stay on the collection.
    $scope.adopted = [];
    $scope.scopedPlaybooks = function () { return scoped(); };
    function scoped() { return $scope.adopted.length ? $scope.playbooks.concat($scope.adopted) : $scope.playbooks; }
    $scope.canSave = canUpdatePlaybooks();
    // Settings are locked: `editing` is false until the pencil is clicked. `drafts`
    // holds typed values for the platform controls; `snapshot` is what Cancel restores.
    $scope.settings = { fields: [], drafts: {}, ui: {}, errors: {}, writes: [], result: null, saving: false, editing: false, snapshot: null };
    $scope.actions = { rows: [], busy: {}, last: {} };
    // Bulk run over the selected records: one playbook per module, inputs shared or grouped.
    $scope.bulk = { plan: null, choice: {}, choices: {}, shared: [], groups: [], busy: false, result: null, errors: {} };
    // days is the select's model: its options are strings ("0", "1", ...), so the
    // default must be a string too or the select shows blank.
    $scope.runs = { rows: [], page: 1, filter: { playbook: "all", status: "", days: "0" }, busy: false, open: null, children: [] };
    $scope.records = { rows: [], selected: {}, field: null, value: "", busy: false, sample: 0, result: null, byModule: {},
      filter: { module: "all", showComments: false } };

    // Rows the Records table shows: the module filter, and comments only when asked for.
    $scope.recordRows = function () {
      var f = $scope.records.filter;
      return $scope.records.rows.filter(function (r) {
        if (r.module === "comments" && !f.showComments) return false;
        return f.module === "all" || r.module === f.module;
      });
    };
    // The page asks for these lists on every digest. Handing back a new array of new objects each time makes
    // AngularJS redraw until it gives up (infdig), so the last list is kept until its content changes.
    function steady(build) {
      var key, last;
      return function () {
        var next = build(), k = angular.toJson(next);
        if (k !== key) { key = k; last = next; }
        return last;
      };
    }
    $scope.recordModules = steady(function () {
      var seen = {};
      $scope.records.rows.forEach(function (r) { if (r.module !== "comments" || $scope.records.filter.showComments) seen[r.module] = pcp.moduleLabel(r.module); });
      return Object.keys(seen).map(function (m) { return { value: m, label: seen[m] }; })
        .sort(function (a, b) { return a.label < b.label ? -1 : 1; });
    });
    $scope.inputs = { rows: [], selected: {}, options: [], optionStep: null, values: {}, fields: [], busy: false, result: null, scope: "" };
    $scope.history = { entries: [], busy: false, error: null };

    // ------------------------------------------------------------- look
    // How the tabs and the setup wizard are laid out. The widget setting is the default; the
    // picker in the header (cfg.layoutPicker) lets a viewer try the others, remembered per browser.
    var LOOK_KEY = "pcp.look";
    $scope.lookTabs = [{ id: "pills", label: "Pills" }, { id: "underline", label: "Underline" }, { id: "rail", label: "Side rail" }];
    $scope.lookWizard = [{ id: "top", label: "Steps on top" }, { id: "side", label: "Steps on the side" }, { id: "bar", label: "Progress bar" }];
    var TABLE_VIEWS = [{ id: "table", label: "Table" }, { id: "compact", label: "Compact table" }, { id: "cards", label: "Cards" }];
    // The views each tab offers. The first is the default.
    $scope.lookViews = {
      readiness: TABLE_VIEWS, settings: TABLE_VIEWS, runs: TABLE_VIEWS, records: TABLE_VIEWS, inputs: [{ id: "cards", label: "Cards" }, { id: "compact", label: "Compact" }], history: TABLE_VIEWS,
      actions: [{ id: "grid", label: "Grid of cards" }, { id: "list", label: "List" }, { id: "compact", label: "Compact" }],
      overview: [{ id: "tiles", label: "Tiles" }, { id: "cards", label: "Cards" }, { id: "compact", label: "Compact" }]
    };
    $scope.lookPanels = ["overview", "readiness", "settings", "actions", "runs", "records", "inputs", "history"];
    function lookId(list, id, dflt) { return list.some(function (o) { return o.id === id; }) ? id : dflt; }
    (function initLook() {
      var saved = {};
      try { saved = JSON.parse($window.localStorage.getItem(LOOK_KEY) || "{}") || {}; } catch (e) { saved = {}; }
      var picker = $scope.cfg.layoutPicker === true;
      var set = $scope.cfg.panelStyles || {};
      var mine = (picker && saved.panels) || {};
      $scope.look = {
        picker: picker, open: false, panels: {},
        tabs: lookId($scope.lookTabs, picker ? saved.tabs : null, lookId($scope.lookTabs, $scope.cfg.tabStyle, "pills")),
        wizard: lookId($scope.lookWizard, picker ? saved.wizard : null, lookId($scope.lookWizard, $scope.cfg.wizardStyle, "top"))
      };
      $scope.lookPanels.forEach(function (p) {
        var list = $scope.lookViews[p];
        $scope.look.panels[p] = lookId(list, mine[p], lookId(list, set[p], list[0].id));
      });
    })();
    $scope.lookChanged = function () {
      try { $window.localStorage.setItem(LOOK_KEY, JSON.stringify({ tabs: $scope.look.tabs, wizard: $scope.look.wizard, panels: $scope.look.panels })); } catch (e) { /* storage off */ }
    };
    // Root classes: pcp-v-<panel>-<view> for every tab.
    $scope.viewClassString = function () { return $scope.viewClasses().join(" "); };
    $scope.viewClasses = function () {
      var cls = $scope.lookPanels.map(function (p) { return "pcp-v-" + p + "-" + $scope.look.panels[p]; });
      if (!$scope.booted) cls.push("pcp-booting");
      return cls;
    };
    // The progress bar shows how many checks are ready, not which step you are on.
    $scope.wizardReady = function () {
      return ($scope.wizard.list || []).filter(function (it) { return $scope.readinessPassing(it); }).length;
    };
    $scope.wizardPct = function () {
      var n = ($scope.wizard.list || []).length;
      return n ? Math.round(100 * $scope.wizardReady() / n) : 0;
    };

    $scope.setActive = function (p) {
      $scope.active = p;
      if (p === "overview") { $scope.loadOverview(); $scope.loadDash(); }
    };
    // The Overview tab only exists when a chosen use case declares one.
    $scope.panelShown = function (p) { return p !== "overview" || $scope.overviewCards().length > 0 || ($scope.dashExplicit && $scope.dashBlocks.length > 0); };
    $scope.isPanel = function (p) { return $scope.active === p; };

    // ------------------------------------------------------------ permission
    // Platform RBAC service (KB section 21). The harness stubs it; SOAR provides it.
    function canUpdatePlaybooks() {
      return canUpdate(PLAYBOOK_PERMISSION_MODULE);
    }
    function canUpdate(module) {
      var perms = $injector.has("currentPermissionsService") ? $injector.get("currentPermissionsService") : null;
      if (!perms || typeof perms.availablePermission !== "function") return false;
      return !!perms.availablePermission(module, "update");
    }

    // ------------------------------------------------------------- transport
    function get(url) { return $http.get(url).then(function (r) { return r.data; }); }
    function post(url, body) { return $http.post(url, body || {}).then(function (r) { return r.data; }); }
    function put(url, body) { return $http.put(url, body).then(function (r) { return r.data; }); }
    function members(resp) { return (resp && resp["hydra:member"]) || (Array.isArray(resp) ? resp : []); }
    function actor() {
      return get("/api/3/actors/current").then(function (me) {
        return (me && (me["@id"] || me.username)) || "unknown";
      }, function () { return "unknown"; });
    }

    // Run fn over items with at most CONCURRENCY in flight.
    function mapLimit(items, fn, limit) {
      var results = new Array(items.length);
      var next = 0;
      function worker() {
        if (next >= items.length) return $q.when();
        var i = next++;
        return $q.when(fn(items[i], i)).then(function (r) { results[i] = r; }, function (e) { results[i] = { error: e }; })
          .then(worker);
      }
      var ws = [];
      for (var k = 0; k < Math.min(limit || CONCURRENCY, items.length); k++) ws.push(worker());
      return $q.all(ws).then(function () { return results; });
    }

    // ------------------------------------------------------------- playbooks
    // False until the first load has finished: the widget shows one loading line, then the
    // finished view (wizard or tabs), never the half-filled steps in between.
    $scope.booted = false;
    $scope.load = function () {
      if (!$scope.collection || !$scope.collection.uuid) {
        $scope.error = "No collection is configured. Open the widget settings and pick one.";
        $scope.booted = true;
        return $q.when();
      }
      $scope.loading = true;
      $scope.error = null;
      return mapLimit($scope.collections, function (col) {
        var cid = "/api/3/workflow_collections/" + col.uuid;
        return get("/api/3/workflows?collection=" + encodeURIComponent(cid) + "&$limit=500").then(function (resp) {
          return members(resp).map(function (w) { w.__col = col; return w; });
        });
      }).then(function (lists) {
        var seenPb = {}, rows = [];
        lists.forEach(function (l) { if (l && l.error) throw l.error; (l || []).forEach(function (w) { var u = w.uuid || pcp.uuidOfIri(w["@id"]); if (!seenPb[u]) { seenPb[u] = true; rows.push(w); } }); });
        $scope.playbooks = rows.map(function (w) {
          return {
            collection: w.__col,
            uuid: w.uuid || pcp.uuidOfIri(w["@id"]),
            name: w.name,
            description: w.description || "",
            active: !!w.isActive,
            triggerStep: w.triggerStep || null,
            kind: null,
            steps: null,
            own: true
          };
        }).sort(function (a, b) { return a.name.localeCompare(b.name); });
        return resolveTriggers();
      }).then(function () {
        return loadSettings();
      }).then(function () {
        return loadActions();
      }).then(function () {
        return $scope.loadReadiness({});
      }).catch(function (e) {
        $scope.error = "Could not load the collection: " + describe(e);
      }).finally(function () { $scope.loading = false; $scope.booted = true; });
    };

    // The platform's own text for a failed request (kept only where a Details toggle shows it).
    function rawOf(e) {
      if (!e) return "unknown error";
      var d = e.data && (e.data["hydra:description"] || e.data.message || e.data.detail);
      return String(d || e.statusText || ("HTTP " + (e.status || "error")));
    }
    // What the panels show for a failed request: a plain sentence, never the platform's text.
    function describe(e) { return pcp.plainError(rawOf(e), "The box"); }

    // Trigger kind per playbook: the trigger step's stepType name.
    function resolveTriggers() {
      return mapLimit($scope.playbooks, function (pb) {
        if (!pb.triggerStep) { pb.kind = "unknown"; return null; }
        return get(pb.triggerStep).then(function (st) {
          pb.kind = pcp.triggerKind(st.stepType && st.stepType.name, null);
          pb.triggerTitle = (st.stepType && st.stepType.displayName) || "";
          pb.triggerArgs = st.arguments || {};
        });
      });
    }

    // Every step of every playbook, in one batched query for the collection.
    function loadSteps() {
      return mapLimit($scope.playbooks, function (pb) {
        return get("/api/3/workflows/" + pb.uuid + "?$relationships=true").then(function (d) {
          pb.stepUuids = (d.steps || []).map(function (s) { return pcp.uuidOfIri(typeof s === "string" ? s : s["@id"]); });
        });
      }).then(function () {
        var all = [];
        $scope.playbooks.forEach(function (pb) { all = all.concat(pb.stepUuids || []); });
        if (!all.length) return [];
        return post("/api/query/workflow_steps?$limit=" + Math.max(all.length, 1), {
          logic: "AND",
          filters: [{ field: "uuid", operator: "in", value: all }],
          __selectFields: ["uuid", "name", "arguments", "stepType"]
        }).then(members);
      }).then(function (rows) {
        var byUuid = {};
        rows.forEach(function (r) { byUuid[r.uuid] = r; });
        $scope.playbooks.forEach(function (pb) {
          pb.steps = (pb.stepUuids || []).map(function (u) { return byUuid[u]; }).filter(Boolean);
        });
        return $scope.playbooks;
      });
    }

    // ------------------------------------------------------------- settings
    function loadSettings() {
      return loadSteps().then(function () {
        var configs = [];
        $scope.playbooks.forEach(function (pb) {
          var cfgStep = (pb.steps || []).filter(function (s) { return s.name === "Configuration"; })[0];
          if (!cfgStep) return;
          configs.push({ uuid: pb.uuid, name: pb.name, stepUuid: cfgStep.uuid, config: pcp.readConfiguration(cfgStep) });
        });
        $scope.settings.playbooksWithConfig = configs.length;
        $scope.settings.fields = pcp.buildSettingsModel(configs);
        $scope.settings.drafts = {};
        $scope.settings.ui = {};
        $scope.settings.errors = {};
        $scope.settings.editing = false;
        $scope.settings.snapshot = null;
        // Each editable control holds its saved value, typed for its platform field.
        // A conflicting field gets no draft and shows "(differs)" until the user picks
        // a value. A field with no value shows its placeholder.
        $scope.settings.fields.forEach(function (f) {
          $scope.settings.ui[f.name] = pcp.settingFieldSpec(f);
          if (f.readOnly || !f.holders.length || f.conflict) return;
          $scope.settings.drafts[f.name] = pcp.draftOf(f);
        });
      });
    }

    // The pencil: unlock the settings. Cancel restores the values the panel held
    // when editing began, so nothing typed since is kept.
    $scope.startEdit = function () {
      if (!$scope.canSave || $scope.settings.saving) return;
      $scope.settings.snapshot = angular.copy($scope.settings.drafts);
      $scope.settings.errors = {};
      $scope.settings.result = null;
      $scope.settings.editing = true;
    };
    $scope.cancelEdit = function () {
      if ($scope.settings.snapshot) $scope.settings.drafts = angular.copy($scope.settings.snapshot);
      $scope.settings.snapshot = null;
      $scope.settings.errors = {};
      $scope.settings.editing = false;
    };
    // A platform control changed: validate that one value as it is typed.
    $scope.settingChanged = function (value, field) {
      var f = $scope.settings.fields.filter(function (x) { return x.name === field.name; })[0];
      if (!f) return;
      $scope.settings.drafts[f.name] = value;
      $scope.validateField(f);
    };

    $scope.visibleSettings = function () {
      return pcp.visibleFields($scope.settings.fields, function (name) {
        var d = $scope.settings.drafts[name];
        if (d !== undefined) return d;
        var f = $scope.settings.fields.filter(function (x) { return x.name === name; })[0];
        return f ? f.value : "";
      });
    };

    // Schema settings are the editable table; other variables (only present when
    // a schema exists) sit behind a collapsed, read-only toggle.
    $scope.other = { open: false };
    $scope.schemaSettings = function () {
      return $scope.visibleSettings().filter(function (f) { return !f.other; });
    };
    $scope.otherSettings = function () {
      return $scope.visibleSettings().filter(function (f) { return f.other; });
    };

    // A setting counts as changed only when the user has a draft that differs
    // from the saved value (an untouched field has no draft at all).
    $scope.changed = function (field) {
      var d = $scope.settings.drafts[field.name];
      return !!field.holders.length && d !== undefined && !pcp.sameValue(field.spec, d, field.value);
    };

    $scope.dirtyCount = function () {
      return $scope.settings.fields.filter(function (f) {
        return !f.readOnly && Object.prototype.hasOwnProperty.call($scope.settings.drafts, f.name) && $scope.changed(f);
      }).length;
    };

    $scope.validateField = function (field) {
      var v = $scope.settings.drafts[field.name];
      if (v === undefined) v = field.value;
      $scope.settings.errors[field.name] = pcp.validateValue(field.spec, v);
      return !$scope.settings.errors[field.name];
    };

    // Save: validate, plan, PUT only the changed Configuration steps, read each
    // back, then write one change-log comment. Refuses without playbook update
    // permission.
    // Save is two steps: the confirm box lists each change (field: old -> new), and
    // only its Save button reaches commitSettings. Cancel in the box writes nothing.
    $scope.saveSettings = function () {
      if (!$scope.canSave) { $scope.settings.result = { ok: false, message: "You do not have permission to update playbooks." }; return $q.when(); }
      var ok = true;
      $scope.settings.fields.forEach(function (f) {
        if (f.readOnly || !$scope.changed(f)) return;
        if (!$scope.validateField(f)) ok = false;
      });
      if (!ok) { $scope.settings.result = { ok: false, message: "Fix the highlighted values, then save." }; return $q.when(); }
      var rows = pcp.changeRows($scope.settings.fields, $scope.settings.drafts);
      if (!rows.length) { $scope.settings.result = { ok: true, message: "Nothing to save." }; return $q.when(); }
      return confirmChanges(rows).then(function () {
        return $scope.commitSettings();
      }, function () {
        // Cancelled in the box: nothing is written and the panel stays unlocked.
        return null;
      });
    };

    // The confirm box: a $uibModal in the panel's own style. Resolves on Save only.
    function confirmChanges(rows, opts) {
      var copy = opts || {};
      return $uibModal.open({
        template: CONFIRM_TEMPLATE,
        controller: ["$scope", "$uibModalInstance", "rows", function (s, inst, list) {
          s.rows = list;
          s.title = copy.title || "Save these changes?";
          s.okLabel = copy.okLabel || "Save";
          s.headName = copy.headName || "Setting";
          s.headFrom = copy.headFrom === undefined ? "Current" : copy.headFrom;
          s.headTo = copy.headTo || "New";
          s.note = copy.note || "Each value is written to the Configuration step of every playbook that holds it, then read back.";
          s.save = function () { inst.close(true); };
          s.cancel = function () { inst.dismiss("cancel"); };
        }],
        windowClass: "pcp-confirm-window",
        backdrop: "static",
        resolve: { rows: function () { return rows; } }
      }).result;
    }

    // Writes the confirmed changes: PUT each Configuration step, read it back, then
    // the change-log comment. Called only after the confirm box's Save.
    $scope.commitSettings = function () {
      var changes = {};
      $scope.settings.fields.forEach(function (f) {
        if (f.readOnly || !$scope.changed(f)) return;
        changes[f.name] = $scope.settings.drafts[f.name];
      });
      if (!Object.keys(changes).length) return $q.when();
      var writes = pcp.planSettingsSave($scope.settings.fields, changes);
      $scope.settings.saving = true;
      $scope.settings.result = null;
      var log = [];
      return mapLimit(writes, function (w) {
        return get("/api/3/workflow_steps/" + w.stepUuid).then(function (step) {
          var args = pcp.argumentsWithChanges(step.arguments, w);
          return put("/api/3/workflow_steps/" + w.stepUuid, { arguments: args }).then(function () {
            return get("/api/3/workflow_steps/" + w.stepUuid);
          }).then(function (back) {
            var missing = pcp.verifyReadBack(w, back);
            log.push({ playbook: w.playbookName, ok: missing.length === 0, missing: missing });
          });
        });
      }).then(function () {
        var failed = log.filter(function (l) { return !l.ok; });
        $scope.settings.result = {
          ok: failed.length === 0,
          message: failed.length ? "Some playbooks did not read back the saved values." : "Saved to " + writes.length + " playbook(s) and read back. Recorded in History.",
          playbooks: log
        };
      }).catch(function (e) {
        $scope.settings.result = { ok: false, message: "Save failed: " + describe(e) };
      }).finally(function () {
        $scope.settings.saving = false;
        return loadSettings();
      });
    };

    // ---------------------------------------------------------------- actions
    // Each start-form field is the playbook's own parameter definition rendered as
    // the platform's field (choices -> select, ipv4 -> ipv4, required, default).
    function loadActions() {
      $scope.actions.rows = scoped().filter(function (p) { return p.active && p.kind === "manual"; }).map(function (p) {
        var fields = pcp.actionFieldSpecs((p.triggerArgs && p.triggerArgs.inputVariables) || []);
        fields.forEach(function (f) { f.value = pcp.actionDefault(f); });
        var title = String((p.triggerArgs && p.triggerArgs.title) || "").trim();
        var row = { uuid: p.uuid, name: p.name, label: title || p.name, description: p.description || "", open: false, form: false, module: (p.triggerArgs && p.triggerArgs.resources && p.triggerArgs.resources[0]) || null, fields: fields, errors: {} };
        row.errors = pcp.actionErrors(fields, actionValues(row));
        fillPicklists(fields);
        return row;
      });
    }
    // Actions card: expandable description and links into the designer.
    $scope.actionLong = function (a) { return !!a.description && (a.description.length > 110 || a.description.indexOf("\n") >= 0); };
    $scope.actionToggle = function (a) { a.open = !a.open; };
    $scope.actionModule = function (a) { return pcp.moduleLabel(a.module); };
    // The start form stays closed until someone wants to run the playbook, so the cards line up.
    $scope.actionForm = function (a, open) { a.form = open; };
    // A field nobody has filled in yet is not an error: the line by Run says what is missing.
    $scope.actionFieldError = function (a, f) {
      var empty = f.value === undefined || f.value === null || f.value === "";
      return empty ? "" : ((a.errors || {})[f.name] || "");
    };
    $scope.actionMissing = function (a) {
      var n = (a.fields || []).filter(function (f) { return a.errors[f.name] && !$scope.actionFieldError(a, f); }).length;
      return n ? "Fill in " + n + " required " + (n === 1 ? "field" : "fields") + " to run." : "";
    };
    $scope.actionRequired = function (a) { return (a.fields || []).filter(function (f) { return f.required; }).length; };
    function goTo(path) {
      var loc = $injector.has("$location") ? $injector.get("$location") : null;
      if (loc) loc.url(path); else $window.location.href = path;
    }
    $scope.openPlaybook = function (a) { goTo("/playbooks/" + a.uuid); };
    // The collection a playbook or action row belongs to (the primary one when it is not known).
    // A playbook adopted from a use case has no ticked collection: its own is named only when the
    // use case reached it through a collection reference; otherwise it has none to show.
    $scope.collectionOf = function (a) {
      var hit = a && scoped().filter(function (p) { return p.uuid === a.uuid; })[0];
      if (!hit) return $scope.collection;
      return hit.collection || (hit.own === false ? { name: hit.collectionName || "" } : $scope.collection);
    };
    $scope.openCollection = function (a) {
      var c = a ? $scope.collectionOf(a) : $scope.collection;
      var id = c && typeof c === "object" ? c.uuid : c;
      if (id) goTo("/playbooks/collections/" + id);
    };
    // Picklist parameters: fetch each named list once and show its values as the options.
    var picklistCache = {};
    function picklistValues(name) {
      if (!picklistCache[name]) {
        picklistCache[name] = $http.get("/api/3/picklist_names", { params: { name: name, "$relationships": true } }).then(function (r) {
          var list = ((r.data && r.data["hydra:member"]) || [])[0] || {};
          return (list.picklists || []).slice().sort(function (a, b) { return (a.orderIndex || 0) - (b.orderIndex || 0); })
            .map(function (i) { return i.itemValue; }).filter(Boolean);
        }).catch(function () { delete picklistCache[name]; return []; });
      }
      return picklistCache[name];
    }
    // Lookup parameters: list the target module's records (newest first) by a readable name.
    var lookupCache = {};
    function lookupRecords(model) {
      if (!lookupCache[model]) {
        lookupCache[model] = $http.get("/api/3/" + encodeURIComponent(model), { params: { "$limit": 500, "$orderby": "-modifyDate" } }).then(function (r) {
          return ((r.data && r.data["hydra:member"]) || []).map(function (rec) {
            return { iri: rec["@id"], label: pcp.recordLabel(rec) || rec["@id"] };
          }).filter(function (o) { return o.iri; }).sort(function (a, b) { return a.label.localeCompare(b.label); });
        }).catch(function () { delete lookupCache[model]; return []; });
      }
      return lookupCache[model];
    }
    function fillPicklists(fields) {
      (fields || []).forEach(function (f) {
        if (f.lookupModel) {
          f.lookupLoading = true;
          lookupRecords(f.lookupModel).then(function (opts) { f.lookupOptions = opts; }).finally(function () { f.lookupLoading = false; });
          return;
        }
        if (!f.picklistName) return;
        picklistValues(f.picklistName).then(function (values) { f.options = values; });
      });
    }
    function actionValues(row) {
      var out = {};
      (row.fields || []).forEach(function (f) { out[f.name] = f.value; });
      return out;
    }
    // A platform control changed (csField calls this with value and field): recompute
    // every row's errors, so Run stays blocked until each required parameter is filled
    // and each typed one is valid.
    $scope.actionFieldChanged = function () {
      $scope.actions.rows.forEach(function (r) { r.errors = pcp.actionErrors(r.fields, actionValues(r)); });
    };
    // The platform's text controls do not call the change method while typing, so a card whose fields are all text
    // would keep a stale "Required." line: re-check whenever any start-form value changes.
    $scope.$watch(function () {
      return ($scope.actions.rows || []).map(function (r) { return (r.fields || []).map(function (f) { return f.value; }); });
    }, function (now, before) { if (now !== before) $scope.actionFieldChanged(); }, true);
    $scope.$watch(function () {
      if (!$scope.bulk || !$scope.bulk.shared) return null;
      return [($scope.bulk.shared || []).map(function (f) { return f.value; }),
        ($scope.bulk.groups || []).map(function (g) { return g.fields.map(function (f) { return f.value; }); })];
    }, function (now, before) { if (now !== before && now && $scope.bulkValueChanged) $scope.bulkValueChanged(); }, true);
    $scope.actionBlocked = function (row) {
      return !!$scope.actions.busy[row.uuid] || Object.keys(pcp.actionErrors(row.fields, actionValues(row))).length > 0;
    };

    $scope.runAction = function (row) {
      row.errors = pcp.actionErrors(row.fields, actionValues(row));
      if (Object.keys(row.errors).length) {
        $scope.actions.last[row.uuid] = { ok: false, message: "Fill in the highlighted parameters, then run." };
        return $q.when();
      }
      var inputs = pcp.actionInputs(row.fields, actionValues(row));
      $scope.actions.busy[row.uuid] = true;
      return post("/api/triggers/1/notrigger/" + row.uuid, pcp.runBody(inputs)).then(function (r) {
        $scope.actions.last[row.uuid] = { ok: true, message: "Started. Follow it on the Runs tab." };
        $scope.runs.filter.playbook = "all";
        return null;
      }).catch(function (e) {
        $scope.actions.last[row.uuid] = { ok: false, message: "Could not start: " + describe(e) };
      }).finally(function () { $scope.actions.busy[row.uuid] = false; });
    };

    // ------------------------------------------------------------- dashboard blocks
    // Charts above the use-case cards on the Overview, computed from the last days of runs of the
    // collection's playbooks. cfg.dashboardBlocks picks the blocks and their order.
    var DASH_BLOCKS = ["kpis", "outcomes", "attention", "feed", "ring", "schedules", "heatmap"];
    var DASH_RUNS = 200;
    $scope.dashBlocks = Array.isArray($scope.cfg.dashboardBlocks) ? $scope.cfg.dashboardBlocks.filter(function (b) { return DASH_BLOCKS.indexOf(b) >= 0; }) : DASH_BLOCKS.slice();
    $scope.dash = { stats: null, days: 7, busy: false, checkedAt: null, schedules: [], error: null, bars: [], waiting: null };
    // Charts alone (no use-case cards) only when the settings list them: the default set rides on the cards.
    $scope.dashExplicit = Array.isArray($scope.cfg.dashboardBlocks) && $scope.cfg.dashboardBlocks.length > 0;
    $scope.dashHas = function (b) { return $scope.dashBlocks.indexOf(b) >= 0; };
    function dashRunsFor(pb, source) {
      var qs = "?format=json&limit=" + DASH_RUNS + "&ordering=-modified&template_iri=" + encodeURIComponent("/api/3/workflows/" + pb.uuid);
      var base = source === "live" ? "/api/wf/api/workflows/log_list/" : "/api/wf/api/historical-workflows/";
      var req = source === "live" ? post(base + qs, {}) : get(base + qs);
      return req.then(function (resp) {
        return members(resp).map(function (r) { return pcp.normalizeRun(r, { playbookUuid: pb.uuid, playbookName: pb.name, source: source, trigger: pb.kind }); });
      }).catch(function () { return []; });
    }
    $scope.loadDash = function () {
      var D = $scope.dash;
      if (D.busy || !$scope.dashBlocks.length || !scoped().length) return $q.when();
      D.busy = true;
      var targets = scoped();
      var days = Number(D.days) || 7;
      return $q.all([
        mapLimit(targets, function (pb) {
          return $q.all([dashRunsFor(pb, "live"), dashRunsFor(pb, "historical")]).then(function (both) { return both[0].concat(both[1]); });
        }),
        get("/api/wf/api/scheduled/?format=json&limit=500").then(members).catch(function () { return []; })
      ]).then(function (res) {
        var all = [];
        res[0].forEach(function (l) { if (l && !l.error) all = all.concat(l); });
        all = pcp.dedupeRuns(all);
        D.stats = pcp.dashboardStats(all, { days: days });
        D.bars = pcp.chartBars(D.stats, 1000, 170);
        var lastBy = {};
        all.forEach(function (r) { var t = Date.parse(r.created || ""); if (!isNaN(t) && (!lastBy[r.playbookUuid] || t > lastBy[r.playbookUuid].t)) lastBy[r.playbookUuid] = { t: t, status: r.status }; });
        var names = {};
        targets.forEach(function (pb) { names[pb.uuid] = pb.name; });
        D.schedules = res[1].filter(function (e) { return e && e.enabled && e.task === "workflow.tasks.periodic_task" && e.crontab; }).map(function (e) {
          var uuid = pcp.uuidOfIri(e.kwargs && e.kwargs.wf_iri);
          return { uuid: uuid, name: e.name || names[uuid] || "", playbook: names[uuid] || null,
            next: pcp.nextFire(e.crontab, Date.now()), last: lastBy[uuid] || null };
        }).filter(function (e) { return e.playbook; });
        D.checkedAt = Date.now();
        D.error = null;
      }).catch(function (e) { D.error = describe(e); }).finally(function () { D.busy = false; });
    };
    // Every block leads to where the detail is: Runs filtered to the playbook/status/period, Inputs, or Use case health.
    $scope.goRuns = function (uuid, status) {
      var f = $scope.runs.filter;
      f.playbook = uuid && scoped().some(function (p) { return p.uuid === uuid; }) ? uuid : "all";
      f.status = status || "";
      f.days = Number($scope.dash.days) > 7 ? "30" : "7";
      $scope.runs.page = 1;
      // Rows loaded under another filter must not stay on screen: the tab loads again with this one.
      $scope.runs.rows = [];
      $scope.runs.checkedAt = 0;
      $scope.setActive("runs");
    };
    $scope.goTab = function (p) { if ($scope.panels.indexOf(p) >= 0) $scope.setActive(p); };
    $scope.dashDays = function (n) { $scope.dash.days = n; return $scope.loadDash(); };
    $scope.dashBarTitle = function (b) { return b.date + ": " + b.total + " runs (" + b.ok + " succeeded, " + b.bad + " failed, " + b.waiting + " waiting)"; };
    $scope.dashSpark = function (key) { return $scope.dash.stats ? pcp.sparkPoints($scope.dash.stats.spark[key], 90, 26) : ""; };
    $scope.dashRing = function () { return pcp.ringDash($scope.wizardPct() / 100, 42); };
    $scope.heat = function () { var st = $scope.dash.stats; return st ? (st.heatAll && $scope.dash.heatAll ? st.heatAll : st.heat) : { rows: [], days: [], max: 0 }; };
    $scope.heatCols = function () { return { "grid-template-columns": "minmax(160px, 2fr) repeat(" + $scope.heat().days.length + ", minmax(34px, 1fr)) 44px" }; };
    $scope.heatBg = function (c) {
      if (!c.n) return null;
      var pct = Math.round(35 + 65 * (c.n / ($scope.heat().max || 1)));
      return "color-mix(in srgb, var(" + (c.bad ? "--bad" : "--ok") + ") " + pct + "%, transparent)";
    };
    $scope.dashHeat = function (n) { var m = $scope.heat().max; return n && m ? Math.max(0.35, n / m) : 0; };
    $scope.dashTime = function (ms) { return ms ? pcp.relativeTime(ms) : ""; };
    $scope.dashDuration = function (ms) { return pcp.formatDuration(ms) || "n/a"; };
    $scope.dashFuture = function (ms) {
      if (!ms) return "none in 7 days";
      var m = Math.max(1, Math.round((ms - Date.now()) / 60000));
      if (m < 60) return "in " + m + "m";
      return m < 1440 ? "in " + Math.round(m / 60) + "h" : "in " + Math.round(m / 1440) + "d";
    };

    // ------------------------------------------------------------- overview
    // What each chosen use case shows once it is set up: record counts, buttons that start
    // its playbooks, and a short guide. All of it comes from the declaration's `overview`.
    $scope.overview = { counts: {}, loading: false, at: null, run: {} };
    $scope.overviewCards = function () {
      var R = $scope.readiness;
      return pcp.overviewCards(R.resolved || R.useCases, R.chosen);
    };
    // A count of 0 "on hold" is good news: warn and bad colour only a count above zero.
    $scope.metricTone = function (ucId, i, m) {
      var c = $scope.overview.counts[$scope.metricKey(ucId, i)];
      return m.tone === "ok" || c > 0 ? m.tone : "";
    };
    $scope.metricKey = function (ucId, i) { return ucId + ":" + i; };
    $scope.metricText = function (ucId, i) {
      var c = $scope.overview.counts[$scope.metricKey(ucId, i)];
      if (c === undefined) return "...";
      return c === null ? "n/a" : String(c);
    };
    $scope.loadOverview = function () {
      var O = $scope.overview;
      var jobs = [];
      $scope.overviewCards().forEach(function (u) {
        u.overview.metrics.forEach(function (m, i) { jobs.push({ key: $scope.metricKey(u.id, i), metric: m }); });
      });
      if (!jobs.length) return $q.when();
      O.loading = true;
      return mapLimit(jobs, function (j) {
        return post("/api/query/" + encodeURIComponent(j.metric.module) + "?$limit=1", pcp.metricQuery(j.metric))
          .then(function (r) { O.counts[j.key] = (r && r["hydra:totalItems"] !== undefined) ? r["hydra:totalItems"] : members(r).length; },
            function () { O.counts[j.key] = null; });
      }).then(function () { O.at = Date.now(); }).finally(function () { O.loading = false; });
    };
    function playbookUuid(name) {
      var R = $scope.readiness;
      var known = R.activation && R.activation.playbooks && R.activation.playbooks[name];
      if (known) return $q.when(known);
      return post("/api/query/workflows?$limit=5", { logic: "AND", filters: [{ field: "name", operator: "eq", value: name }],
        __selectFields: ["uuid", "name", "isActive"] }).then(function (resp) {
        var w = members(resp).filter(function (x) { return x.name === name; })[0];
        return w ? { uuid: w.uuid || pcp.uuidOfIri(w["@id"]), active: !!w.isActive } : null;
      });
    }
    $scope.overviewRun = function (a) {
      var O = $scope.overview;
      if (O.run[a.playbook] && O.run[a.playbook].busy) return $q.when();
      O.run[a.playbook] = { busy: true, ok: null, message: "" };
      return playbookUuid(a.playbook).then(function (pb) {
        if (!pb) throw new Error("the playbook was not found on this box");
        if (!pb.active) throw new Error("the playbook is off; turn its use case on first");
        return post("/api/triggers/1/notrigger/" + pb.uuid, pcp.runBody({}));
      }).then(function () {
        O.run[a.playbook] = { busy: false, ok: true, message: "Started. Follow it on the Runs tab." };
        $scope.runs.filter.playbook = "all";
      }, function (e) {
        O.run[a.playbook] = { busy: false, ok: false, message: "Could not start: " + describe(e) };
      });
    };

    // ------------------------------------------------------------- bulk run
    // The selected records, planned against the manual playbook chosen for each module.
    // Inputs are re-derived from the plan; a field the user already typed keeps its value.
    function bulkTargets() {
      return $scope.records.rows.filter(function (r) { return $scope.records.selected[r.iri]; })
        .map(function (r) { return { iri: r.iri, module: r.module, name: r.name || r.label }; });
    }
    function bulkChoicesFor(targets) {
      var out = {};
      targets.forEach(function (t) {
        if (out[t.module]) return;
        out[t.module] = $scope.actions.rows.filter(function (a) { return a.module === t.module; });
      });
      return out;
    }
    $scope.refreshBulk = function () {
      var targets = bulkTargets();
      $scope.bulk.choices = bulkChoicesFor(targets);
      Object.keys($scope.bulk.choices).forEach(function (m) {
        var list = $scope.bulk.choices[m];
        if (!list.length) return;
        if (!list.some(function (a) { return a.uuid === $scope.bulk.choice[m]; })) $scope.bulk.choice[m] = list[0].uuid;
      });
      var plan = pcp.bulkPlan(targets, function (module) {
        var uuid = $scope.bulk.choice[module];
        var list = $scope.bulk.choices[module] || [];
        var row = list.filter(function (a) { return a.uuid === uuid; })[0] || list[0];
        return row ? { uuid: row.uuid, name: row.name, fields: row.fields } : null;
      });
      var prior = {};
      ($scope.bulk.shared || []).forEach(function (f) { prior[f.name] = f.value; });
      ($scope.bulk.groups || []).forEach(function (g) { g.fields.forEach(function (f) { prior[g.key + "|" + f.name] = f.value; }); });
      var fieldFor = function (spec, key) {
        var f = angular.extend({}, spec, { evaluateRequired: noop, evaluateVisible: noop });
        var was = key in prior ? prior[key] : undefined;
        f.value = was !== undefined ? was : pcp.actionDefault(spec);
        return f;
      };
      $scope.bulk.plan = plan;
      $scope.bulk.shared = plan.shared.map(function (s) { return fieldFor(s, s.name); });
      $scope.bulk.groups = plan.groups.map(function (g) {
        return { key: g.key, count: g.count, label: g.label, records: g.records,
          fields: g.specs.map(function (s) { return fieldFor(s, g.key + "|" + s.name); }) };
      });
      fillPicklists($scope.bulk.shared);
      $scope.bulk.groups.forEach(function (g) { fillPicklists(g.fields); });
      $scope.bulkValueChanged();
    };
    function noop() { return null; }
    function bulkValues() {
      var shared = {};
      $scope.bulk.shared.forEach(function (f) { shared[f.name] = f.value; });
      var groups = {};
      $scope.bulk.groups.forEach(function (g) {
        groups[g.key] = {};
        g.fields.forEach(function (f) { groups[g.key][f.name] = f.value; });
      });
      return { shared: shared, groups: groups };
    }
    // A bulk field changed (csField calls this): recompute every group's errors.
    $scope.bulkValueChanged = function () {
      if (!$scope.bulk.plan) return;
      $scope.bulk.errors = pcp.bulkErrors($scope.bulk.plan, bulkValues());
    };
    $scope.bulkBlocked = function () {
      var plan = $scope.bulk.plan;
      return $scope.bulk.busy || !plan || !plan.items.length || Object.keys($scope.bulk.errors).length > 0;
    };
    // The one confirm box before anything starts: how many records, which playbook, which inputs.
    $scope.previewBulkRun = function () {
      var plan = $scope.bulk.plan;
      if (!plan || !plan.items.length || $scope.bulkBlocked()) return $q.when();
      var values = bulkValues();
      var rows = [{ name: "records", label: "Records", from: "", to: plan.items.length + " record(s)" }];
      Object.keys($scope.bulk.choices).forEach(function (m) {
        var uuid = $scope.bulk.choice[m];
        var row = ($scope.bulk.choices[m] || []).filter(function (a) { return a.uuid === uuid; })[0];
        var n = plan.items.filter(function (i) { return i.target.module === m; }).length;
        if (row) rows.push({ name: "pb-" + m, label: "Playbook on " + m, from: "", to: row.name + " (" + n + ")" });
      });
      var show = function (v) { return v === "" || v === null || v === undefined ? "(empty)" : String(v); };
      plan.shared.forEach(function (s) { rows.push({ name: s.name, label: s.label || s.name, from: "", to: show(values.shared[s.name]) }); });
      plan.groups.forEach(function (g) {
        g.specs.forEach(function (s) { rows.push({ name: g.key + "-" + s.name, label: (s.label || s.name) + " (" + g.count + " record(s))", from: "", to: show(values.groups[g.key][s.name]) }); });
      });
      if (plan.skipped.length) rows.push({ name: "skipped", label: "Skipped (no playbook)", from: "", to: plan.skipped.length + " record(s)" });
      return confirmChanges(rows, { title: "Run on " + plan.items.length + " record(s)?", okLabel: "Run",
        headName: "Item", headFrom: "", headTo: "Value",
        note: "One run starts per record with the values shown. Nothing starts until you confirm." }).then(function () {
        return $scope.runBulk();
      }, function () { return null; });
    };
    $scope.runBulk = function () {
      var plan = $scope.bulk.plan;
      var values = bulkValues();
      $scope.bulk.busy = true;
      $scope.bulk.result = null;
      return mapLimit(plan.items, function (item) {
        return post("/api/triggers/1/notrigger/" + item.pb.uuid, pcp.bulkBody(plan, item, values)).then(function (r) {
          return { iri: item.target.iri, ok: true, task: r && r.task_id ? r.task_id : null };
        });
      }).then(function (results) {
        var rows = results.map(function (r, i) {
          if (r && r.ok) return r;
          return { iri: plan.items[i].target.iri, ok: false, error: describe(r && r.error) };
        });
        $scope.bulk.result = { rows: rows, ok: rows.filter(function (r) { return r.ok; }).length, failed: rows.filter(function (r) { return !r.ok; }).length };
        $scope.runs.filter.playbook = "all";
        return null;
      }).finally(function () { $scope.bulk.busy = false; });
    };

    // -------------------------------------------------------------- run history
    // Enabled periodic tasks by playbook uuid, so a run started by a schedule reads "Schedule".
    function loadSchedules() {
      return get("/api/wf/api/scheduled/?format=json&limit=500").then(function (resp) {
        return pcp.scheduleFor(members(resp));
      }).catch(function () { return {}; });
    }

    function runsFor(pb, page, source, crontab) {
      var limit = RUN_PAGE * page;
      var qs = "?format=json&limit=" + limit + "&ordering=-modified&template_iri=" + encodeURIComponent("/api/3/workflows/" + pb.uuid);
      if ($scope.runs.filter.status) qs += "&status=" + encodeURIComponent($scope.runs.filter.status);
      var base = source === "live" ? "/api/wf/api/workflows/log_list/" : "/api/wf/api/historical-workflows/";
      var req = source === "live" ? post(base + qs, {}) : get(base + qs);
      return req.then(function (resp) {
        // The server does not always apply the status parameter, so the list is
        // narrowed here as well.
        var want = $scope.runs.filter.status;
        return members(resp).map(function (r) {
          return pcp.normalizeRun(r, { playbookUuid: pb.uuid, playbookName: pb.name, source: source, trigger: pb.kind, crontab: crontab || null });
        }).filter(function (r) { return !want || r.status === want; });
      }).catch(function () { return []; });
    }

    var runsSeq = 0;
    $scope.loadRuns = function () {
      var seq = ++runsSeq;
      var targets = $scope.runs.filter.playbook === "all" ? scoped() : scoped().filter(function (p) { return p.uuid === $scope.runs.filter.playbook; });
      $scope.runs.busy = true;
      var page = $scope.runs.page;
      return loadSchedules().then(function (sched) {
        return mapLimit(targets, function (pb) {
          var cron = sched[pb.uuid];
          return $q.all([runsFor(pb, page, "live", cron), runsFor(pb, page, "historical", cron)]).then(function (both) {
            return both[0].concat(both[1]);
          });
        });
      }).then(function (lists) {
        var all = [];
        lists.forEach(function (l) { if (l && !l.error) all = all.concat(l); });
        // A newer load (another filter) has started since: its rows win.
        if (seq !== runsSeq) return null;
        all = pcp.sortRunsNewestFirst(pcp.dedupeRuns(all));
        var days = Number($scope.runs.filter.days) || 0;
        var cutoff = days ? Date.now() - days * 86400000 : 0;
        if (cutoff) all = all.filter(function (r) { return Date.parse(r.modified || r.created || 0) >= cutoff; });
        $scope.runs.checkedAt = Date.now();
        $scope.runs.rows = all.slice(0, RUN_PAGE * page);
        $scope.runs.hasMore = all.length > RUN_PAGE * page;
        return enrichRuns($scope.runs.rows);
      }).finally(function () { $scope.runs.busy = false; });
    };

    // Child runs: time them from their own steps (the row's modified can be touched
    // later by the parent), and name the parent run instead of showing its path.
    function enrichRuns(rows) {
      var parentNames = {};
      rows.forEach(function (r) { if (r.parentPk) parentNames[r.parentPk] = null; });
      var children = rows.filter(function (r) { return r.parentPk; });
      return mapLimit(children, function (r) {
        return runDetail(r.pk).then(function (d) {
          var span = pcp.spanFromSteps(d);
          if (span) { r.created = span.start; r.modified = span.end; r.durationMs = span.ms; }
        }).catch(function () { return null; });
      }).then(function () {
        var known = {};
        rows.forEach(function (r) { known[r.pk] = r.name; });
        return mapLimit(Object.keys(parentNames), function (pk) {
          if (known[pk]) { parentNames[pk] = known[pk]; return null; }
          return runDetail(pk).then(function (d) { parentNames[pk] = (d && d.name) || "a playbook run"; })
            .catch(function () { parentNames[pk] = "a playbook run"; });
        });
      }).then(function () {
        rows.forEach(function (r) { if (r.parentPk) r.parentName = parentNames[r.parentPk]; });
      }).then(function () {
        return resolvePeople(rows);
      }).then(function () {
        rows.forEach(function (r) { r.triggerLabel = pcp.runTriggerLabel(r); });
      });
    }

    // A run started by a person shows "Button · <name>": look each person up once.
    function resolvePeople(rows) {
      var names = {};
      rows.forEach(function (r) { if (r.triggerUser) names[r.triggerUser] = null; });
      return mapLimit(Object.keys(names), function (id) {
        return get("/api/3/people/" + encodeURIComponent(id)).then(function (p) {
          names[id] = [p && p.firstname, p && p.lastname].filter(Boolean).join(" ") || (p && p.username) || "";
        }).catch(function () { names[id] = ""; });
      }).then(function () {
        rows.forEach(function (r) { if (r.triggerUser) r.triggerName = names[r.triggerUser] || null; });
      });
    }

    $scope.openParent = function (r) {
      var parent = $scope.runs.rows.filter(function (x) { return x.pk === r.parentPk; })[0];
      return $scope.openRun(parent || { pk: r.parentPk, name: r.parentName || "" });
    };
    $scope.moreRuns = function () { $scope.runs.page += 1; return $scope.loadRuns(); };
    $scope.setRunFilter = function () { $scope.runs.page = 1; return $scope.loadRuns(); };

    // Open one run: its steps, env input records and output records, plus children.
    $scope.openRun = function (run) {
      $scope.runs.open = { run: run, loading: true, steps: [], failedStep: null, failedError: null, inputRecords: [], outputRecords: [] };
      var pk = run.pk;
      var pbDef = scoped().filter(function (p) { return p.uuid === run.playbookUuid; })[0];
      return runDetail(pk).then(function (d) {
        var sum = pcp.summarizeSteps(d);
        var kinds = pbDef ? pcp.stepKindsFromDefinitions(pbDef.steps) : {};
        $scope.runs.open = angular.extend($scope.runs.open, {
          loading: false, steps: sum.steps, failedStep: sum.failedStep, failedError: sum.failedError,
          inputRecords: pcp.inputRecordRefs(d), outputRecords: pcp.outputRecordRefs(d, kinds)
        });
        return get("/api/wf/api/workflows/?format=json&limit=50&parent_wf=" + pk).catch(function () { return { "hydra:member": [] }; });
      }).then(function (kids) {
        $scope.runs.open.children = members(kids).map(function (k) { return pcp.normalizeRun(k, { playbookUuid: null, source: "live" }); });
      }).catch(function (e) {
        $scope.runs.open = angular.extend($scope.runs.open, { loading: false, error: describe(e) });
      });
    };
    $scope.nativeLogUrl = function (run) {
      // Dashboard deep link that opens the Executed Playbook Logs panel for one run
      // (csOpenExecutionLog / ?runningpb in the FortiSOAR shell).
      return "#/?runningpb=" + encodeURIComponent(run.pk || "");
    };

    // ------------------------------------------------------------ records
    // Records the collection's runs touched: the newest RECORD_RUNS_PER_PLAYBOOK
    // runs of EACH playbook (bounded: each run's detail is one GET, four at a
    // time). Sampling per playbook keeps a frequently scheduled playbook from
    // pushing the others' records out of the sample. It does not depend on the
    // Runs panel's filters.
    // Template helpers: a relative time (absolute goes in the title) and the tone of a status.
    $scope.ago = function (value) { return pcp.relativeTime(value); };
    $scope.fmtDuration = function (ms) { return pcp.formatDuration(ms); };
    $scope.tone = function (status) { return pcp.statusTone(status); };

    $scope.loadRecords = function () {
      $scope.records.busy = true;
      $scope.records.done = 0;
      $scope.records.total = 0;
      var read = [];
      return loadRunSample().then(function (sample) {
        $scope.records.total = sample.length;
        return mapLimit(sample, function (run) {
          return openRunDetail(run).then(function (d) {
            var pbDef = scoped().filter(function (p) { return p.uuid === run.playbookUuid; })[0];
            var kinds = pbDef ? pcp.stepKindsFromDefinitions(pbDef.steps) : {};
            run.records = pcp.inputRecordRefs(d).concat(pcp.outputRecordRefs(d, kinds));
            // Records show as their runs are read; the names are looked up once, at the end.
            read.push(run);
            $scope.records.done = read.length;
            if (run.records.length && !$scope.records.loaded) $scope.records.rows = pcp.aggregateRecords(read);
            return run;
          });
        }, DETAIL_CONCURRENCY);
      }).then(function (runs) {
        var perRun = runs.filter(function (r) { return r && !r.error; });
        $scope.records.sample = perRun.length;
        $scope.records.rows = pcp.aggregateRecords(perRun);
        $scope.records.selected = {};
        return resolveRecordNames($scope.records.rows);
      }).finally(function () { $scope.records.busy = false; $scope.records.loaded = true; });
    };

    // Fills each { module, uuid } row with its record's display name, one
    // batched query per module (uuid in [...]). A record that cannot be read
    // keeps an empty name and the UI shows the module label alone.
    function resolveRecordNames(rows) {
      var byModule = {};
      (rows || []).forEach(function (r) {
        if (!r.module || !r.uuid) return;
        (byModule[r.module] = byModule[r.module] || []).push(r);
      });
      return mapLimit(Object.keys(byModule), function (module) {
        var list = byModule[module];
        var uuids = list.map(function (r) { return r.uuid; });
        return post("/api/query/" + module + "?$limit=" + Math.max(uuids.length, 1), {
          logic: "AND",
          filters: [{ field: "uuid", operator: "in", value: uuids }],
          __selectFields: pcp.NAME_FIELDS
        }).then(members).catch(function () { return []; }).then(function (recs) {
          var byUuid = {};
          recs.forEach(function (rec) { byUuid[rec.uuid] = rec; });
          list.forEach(function (r) {
            r.name = pcp.displayNameOf(byUuid[r.uuid]);
            r.label = pcp.moduleLabel(module);
          });
        });
      });
    }

    function loadRunSample() {
      return mapLimit(scoped(), function (pb) {
        return $q.all([runsFor(pb, 1, "live"), runsFor(pb, 1, "historical")]).then(function (b) {
          var own = pcp.sortRunsNewestFirst(pcp.dedupeRuns(b[0].concat(b[1])));
          return own.slice(0, RECORD_RUNS_PER_PLAYBOOK);
        });
      }).then(function (lists) {
        // One run of each playbook in turn, newest first, so the first records to show are the latest of every playbook.
        var all = [], ok = lists.filter(function (l) { return l && !l.error; });
        for (var i = 0; i < RECORD_RUNS_PER_PLAYBOOK; i++) {
          ok.forEach(function (l) { if (l[i]) all.push(l[i]); });
        }
        return all;
      });
    }

    function openRunDetail(run) {
      return runDetail(run.pk, run.source === "historical").catch(function (e) { return { error: e }; });
    }

    // One run's step detail. A finished run's LIVE detail can come back with no
    // step results (the platform keeps them on the archived run), so when the
    // live detail has no step data the archived (historical) detail is read.
    // Falls back to whichever detail answered.
    // An archived run (archivedFirst) is asked for in the archive first, which saves a call per run.
    function runDetail(pk, archivedFirst) {
      var live = "/api/wf/api/workflows/" + pk + "/?format=json&step_detail=true";
      var hist = "/api/wf/api/historical-workflows/" + pk + "/?format=json&step_detail=true";
      var first = archivedFirst ? hist : live, second = archivedFirst ? live : hist;
      return get(first).catch(function () { return null; }).then(function (liveDetail) {
        if (liveDetail && pcp.hasStepData(liveDetail)) return liveDetail;
        return get(second).catch(function () { return null; }).then(function (histDetail) {
          if (histDetail && pcp.hasStepData(histDetail)) return histDetail;
          if (liveDetail || histDetail) return liveDetail || histDetail;
          throw new Error("run " + pk + " has no detail");
        });
      });
    }

    // Bulk field update over the selected record rows, one PUT per module.
    $scope.previewBulk = function () {
      return $scope.bulkUpdateRecords($scope.records.field, $scope.records.value, false).then(function (r) {
        $scope.records.confirm = r && r.needsConfirm ? r : null;
      });
    };

    $scope.bulkUpdateRecords = function (field, value, confirmed) {
      // Only records the runs created or updated are eligible; input-only rows are read-only here.
      var picked = $scope.records.rows.filter(function (r) {
        return $scope.records.selected[r.iri] && (r.actions || []).some(function (x) { return x !== "input"; });
      });
      if (!picked.length || !field) return $q.when();
      if (!confirmed) return $q.when({ needsConfirm: true, count: picked.length });
      // One PUT per record: PUT /api/3/<module>/<uuid>. The bulk route
      // (PUT /api/3/update/<module>) returns HTTP 500 on the lab box even with
      // a user login, so the widget does not use it. Each record gets its own
      // result; a failed row never hides the others.
      $scope.records.busy = true;
      return mapLimit(picked, function (r) {
        var body = {};
        body[field] = value;
        return put("/api/3/" + r.module + "/" + r.uuid, body)
          .then(function () { return { iri: r.iri, ok: true }; })
          .catch(function (e) { return { iri: r.iri, ok: false, error: describe(e) }; });
      }).then(function (rows) {
        $scope.records.result = { rows: rows, ok: rows.every(function (r) { return r.ok; }) };
      }).finally(function () { $scope.records.busy = false; });
    };

    // ------------------------------------------------------------ manual inputs
    // Inbox: list_wfinput with both unauthenticated_input flags, merged on id.
    // Rows are kept only when their run belongs to this collection.
    $scope.loadInputs = function () {
      $scope.inputs.busy = true;
      var pbUuids = {};
      scoped().forEach(function (p) { pbUuids[p.uuid] = p; });
      function list(flag) {
        return post("/api/wf/api/manual-wf-input/list_wfinput/?limit=200&offset=0", { assigned_to: "all", is_approval: false, unauthenticated_input: flag }).then(function (r) {
          return { unauthenticated: flag, rows: members(r) };
        }).catch(function () { return { unauthenticated: flag, rows: [] }; });
      }
      return $q.all([list(false), list(true)]).then(function (lists) {
        var merged = pcp.mergeInbox(lists);
        return mapLimit(merged, function (entry) {
          return post("/api/wf/api/manual-wf-input/" + entry.id + "/retrieve_wfinput/?unauthenticated_input=" + openFlag(entry), {}).then(function (full) {
            return { entry: entry, full: full };
          });
        });
      }).then(function (opened) {
        var rows = [];
        return mapLimit(opened.filter(function (o) { return o && o.full; }), function (o) {
          var runPk = o.full.workflow;
          return openRunDetail({ pk: runPk }).then(function (d) {
            var tmpl = (d && d.template_iri) || "";
            var uuid = pcp.uuidOfIri(tmpl);
            if (pbUuids[uuid]) {
              rows.push({
                id: o.entry.id, flag: openFlag(o.entry), listedUnder: o.entry.listedUnder,
                run: runPk, playbook: pbUuids[uuid].name, title: pcp.inputTitle(o.full),
                record: o.full.record || "", stepId: o.full.step_id, stepIri: null,
                options: pcp.inputOptions(o.full), full: o.full, selected: false,
                description: pcp.inputDescription(o.full), fields: pcp.inputFieldList(o.full), values: null, created: o.full.created || "", message: null, busy: false
              });
            }
          });
        }).then(function () {
          var refs = rows.map(function (r) {
            return { module: pcp.moduleOfIri(r.record), uuid: pcp.uuidOfIri(r.record) };
          });
          return resolveRecordNames(refs).then(function () {
            rows.forEach(function (r, i) {
              r.recordName = refs[i].name || "";
              r.recordLabel = refs[i].label || "";
              r.recordModule = refs[i].module || "";
              r.recordUuid = refs[i].uuid || "";
            });
            var old = {};
            ($scope.inputs.rows || []).forEach(function (r) { old[r.id] = r; });
            rows.forEach(function (r) {
              r.values = old[r.id] && old[r.id].values ? old[r.id].values : pcp.answerDefaults(r.fields);
              if (old[r.id]) r.message = old[r.id].message || null;
              fillPicklists(r.fields);
            });
            $scope.inputs.rows = rows.sort(function (a, b) { return a.id - b.id; });
            // A refresh keeps the rows the operator has already ticked, for answers that still wait.
            var keep = {};
            rows.forEach(function (r) { if ($scope.inputs.selected && $scope.inputs.selected[r.id]) keep[r.id] = true; });
            $scope.inputs.selected = keep;
          });
        });
      }).finally(function () { $scope.inputs.busy = false; $scope.inputs.checkedAt = Date.now(); });
    };
    function openFlag(entry) { return pcp.openFlag(entry); }

    $scope.selectedInputs = function () { return $scope.inputs.rows.filter(function (r) { return $scope.inputs.selected[r.id]; }); };

    // Bulk answer: one option (by label) and the shared field values, submitted
    // to every selected input with the flag it was listed under.
    // One input answered from its own row: the row's option and the values typed on that row.
    $scope.inputBlocked = function (row) {
      if (row.busy) return true;
      return Object.keys(pcp.answerErrors(row.fields, row.values)).length > 0;
    };
    $scope.fieldVisible = function (f, values) { return pcp.fieldVisible(f, values); };
    $scope.answerErrorsOf = function (row) { return pcp.answerErrors(row.fields, row.values); };
    $scope.bulkBlocked = function () { return Object.keys($scope.bulkErrors()).length > 0; };
    $scope.bulkErrors = function () { return pcp.answerErrors($scope.inputs.fields, $scope.inputs.values); };
    $scope.answerInput = function (row, optionLabel) {
      var opt = (row.options || []).filter(function (o) { return o.label === optionLabel; })[0];
      if (!opt || $scope.inputBlocked(row)) return $q.when();
      row.busy = true;
      row.message = null;
      return post("/api/wf/api/workflows/" + row.run + "/wfinput_resume/?format=json", {
        input: pcp.answerValues(row.fields, row.values), step_iri: opt.stepIri, step_id: row.stepId, manual_input_id: Number(row.id), user: $scope.currentUserIri
      }).then(function () {
        row.message = { ok: true, text: "Answered: " + optionLabel };
        return $scope.loadInputs();
      }).catch(function (e) {
        row.message = { ok: false, text: describe(e) };
      }).finally(function () { row.busy = false; });
    };
    $scope.bulkAnswer = function (optionLabel) {
      var picked = $scope.selectedInputs();
      if (!picked.length || !optionLabel || Object.keys($scope.bulkErrors()).length) return $q.when();
      $scope.inputs.busy = true;
      $scope.inputs.result = null;
      return $q.when().then(function () {
        return mapLimit(picked, function (row) {
          var opt = row.options.filter(function (o) { return o.label === optionLabel; })[0];
          if (!opt) return { id: row.id, ok: false, message: "No option \"" + optionLabel + "\" on this input." };
          return post("/api/wf/api/workflows/" + row.run + "/wfinput_resume/?format=json", {
            input: pcp.answerValues($scope.inputs.fields, $scope.inputs.values),
            step_iri: opt.stepIri,
            step_id: row.stepId,
            manual_input_id: Number(row.id),
            user: $scope.currentUserIri
          }).then(function () { return { id: row.id, ok: true }; }).catch(function (e) {
            return { id: row.id, ok: false, message: describe(e) };
          });
        });
      }).then(function (results) {
        $scope.inputs.result = results.filter(Boolean);
      }).finally(function () { $scope.inputs.busy = false; });
    };

    // Answer options and fields shown are the ones every picked input shares.
    // The bulk plan follows the selected records and the playbook chosen for each module.
    $scope.$watch("records.selected", function () { $scope.refreshBulk(); }, true);
    $scope.$watch("bulk.choice", function () { $scope.refreshBulk(); }, true);
    $scope.$watch("inputs.selected", function () {
      var picked = $scope.selectedInputs();
      if (!picked.length) { $scope.inputs.options = []; $scope.inputs.fields = []; return; }
      var common = picked[0].options.map(function (o) { return o.label; }).filter(function (label) {
        return picked.every(function (r) { return r.options.some(function (o) { return o.label === label; }); });
      });
      $scope.inputs.options = common;
      var shared = pcp.sharedInputFields(picked.map(function (r) { return r.full; }));
      fillPicklists(shared);
      $scope.inputs.fields = shared;
      shared.forEach(function (f) { if ($scope.inputs.values[f.name] === undefined) $scope.inputs.values[f.name] = pcp.actionDefault(f); });
    }, true);

    // ------------------------------------------------------------ history
    // Platform audit log, one query per Configuration step of the collection.
    // Each save is an Update of that step; the row carries oldData/newData.
    $scope.loadHistory = function () {
      $scope.history.busy = true;
      var byStep = {};
      var targets = [];
      $scope.playbooks.forEach(function (pb) {
        (pb.steps || []).forEach(function (st) {
          if (st.name === "Configuration") { byStep[st.uuid] = pb.name; targets.push(st.uuid); }
        });
      });
      return mapLimit(targets, function (uuid) {
        return post("/api/gateway/audit/activities", { entityUuid: uuid, page: 0, limit: HISTORY_PER_STEP }).then(function (r) {
          return (r && r.content) || [];
        }).catch(function (e) { return { error: describe(e) }; });
      }).then(function (lists) {
        var items = [], errors = [];
        lists.forEach(function (l) {
          if (l && l.error) errors.push(l.error);
          else if (Array.isArray(l)) items = items.concat(l);
        });
        $scope.history.entries = pcp.historyFromAudit(items, byStep);
        $scope.history.error = errors.length ? errors[0] : null;
      }).finally(function () { $scope.history.busy = false; });
    };

    // ----------------------------------------------------------- readiness
    // What must be true before the collection works. Cheap checks come from one
    // batch (the installed connectors, the system settings, one count per record
    // check) and show at once. Healthchecks and connector actions run after first
    // paint, with a spinner per row, and are cached for the session.
    $scope.readiness = { items: [], results: {}, state: {}, ctx: null, connectors: {}, merged: null,
      loading: false, slowBusy: false, busy: {}, notes: {}, error: null, cheapAt: null, slowAt: null,
      groups: [], open: {}, toggled: {},
      // Use cases: the declared list, the choice in effect (chosen, a map), whether it is
      // unsaved (dirty), the saved state, the playbook refs resolved, the activation state on the box.
      useCases: [], chosen: {}, dirty: false, saved: null, useCaseHome: null, resolved: null, activation: null, allItems: [] };
    // seen: checks the operator has stood on (a stepper node that can be clicked back to); skipped: checks skipped for now.
    $scope.wizard = { open: false, index: 0, list: [], groups: [], groupOf: [], busy: false, message: "", seen: {}, skipped: {}, moved: false };
    // Details toggles (check id -> open): the platform's own text for a failed check, behind a "Details" link.
    $scope.rawOpen = {};
    $scope.toggleRaw = function (id) { $scope.rawOpen[id] = !$scope.rawOpen[id]; };
    $scope.canFixConnectors = canUpdate("connectors");
    $scope.readinessActor = "someone";

    function readinessInputs() {
      return $scope.playbooks.map(function (pb) {
        var cfgStep = (pb.steps || []).filter(function (s) { return s.name === "Configuration"; })[0];
        if (!cfgStep) return null;
        return {
          playbook: { uuid: pb.uuid, name: pb.name, stepUuid: cfgStep.uuid },
          decl: pcp.readReadinessDecl(cfgStep.arguments),
          state: pcp.readReadinessState(cfgStep.arguments),
          useCaseState: pcp.readUseCaseState(cfgStep.arguments)
        };
      }).filter(function (p) { return p && p.decl; });
    }

    function rowsOf(resp) {
      if (Array.isArray(resp)) return resp;
      return (resp && (resp.data || resp["hydra:member"])) || [];
    }

    // Every installed connector with its configurations: the connectors list pages
    // at 30 by default and ignores $limit, so walk the pages at 100.
    function loadInstalled() {
      var rows = [];
      function page(p) {
        return get("/api/integration/connectors/?page=" + p + "&page_size=100").then(function (resp) {
          var list = rowsOf(resp);
          rows = rows.concat(list);
          if (list.length >= 100 && p < 50) return page(p + 1);
          return rows;
        });
      }
      return page(1);
    }

    // Content Hub ids of the installed connectors named, so "Open connector" opens the
    // connector's own page. A failed read only costs the deep link.
    function loadHubIds(names) {
      if (!names.length) return $q.when({});
      return post("/api/query/solutionpacks?$limit=" + Math.max(names.length, 1), {
        logic: "AND",
        filters: [
          { field: "type", operator: "in", value: ["connector"] },
          { field: "installed", operator: "eq", value: true },
          { field: "name", operator: "in", value: names }
        ],
        __selectFields: ["uuid", "name"]
      }).then(function (resp) {
        var out = {};
        members(resp).forEach(function (r) { if (r && r.name && r.uuid) out[r.name] = r.uuid; });
        return out;
      }).catch(function () { return {}; });
    }

    function countRecords(item) {
      var where = item.where || {};
      var filters = Object.keys(where).map(function (f) { return { field: f, operator: "eq", value: where[f] }; });
      return post("/api/query/" + encodeURIComponent(item.module) + "?$limit=1", { logic: "AND", filters: filters })
        .then(function (resp) {
          var total = resp && resp["hydra:totalItems"];
          return { count: typeof total === "number" ? total : members(resp).length };
        }).catch(function (e) { return { error: rawOf(e) }; });
    }

    function fieldsByName() {
      var m = {};
      ($scope.settings.fields || []).forEach(function (f) { m[f.name] = f; });
      return m;
    }

    function readCache(key) {
      try { return JSON.parse($window.sessionStorage.getItem(key)) || null; } catch (e) { return null; }
    }
    function writeCache(key, value) {
      try { $window.sessionStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage off: checks run again next time */ }
    }

    // A check that passed is not asked again for a few minutes (READINESS_TTL_MS), so moving between
    // dashboards is quick. After that it is read from the box again: an old pass must never stand in
    // for a connector that has since broken. Re-check asks at once. Kept per collection.
    function provenKey() { return "pcp.proven." + $scope.collection.uuid; }
    function readProven() {
      try { return JSON.parse($window.localStorage.getItem(provenKey())) || {}; } catch (e) { return {}; }
    }
    function writeProven(v) {
      try { $window.localStorage.setItem(provenKey(), JSON.stringify(v)); } catch (e) { /* storage off: checks run again */ }
    }
    function rememberPass(it, res) {
      if (!pcp.isProvable(it) || !res || res.state !== "pass") return;
      var v = readProven();
      v[it.id] = { at: Date.now(), result: { state: "pass", detail: res.detail || "" } };
      writeProven(v);
    }
    function loadRoles(names) {
      var out = {};
      return mapLimit(names, function (n) {
        return get("/api/3/roles?$relationships=true&$limit=1&name=" + encodeURIComponent(n)).then(function (resp) {
          var r = members(resp)[0];
          if (!r) return;
          var perms = {};
          (r.modulePermissions || []).forEach(function (mp) {
            var m = mp && mp.module;
            var slug = m && typeof m === "object" ? m.type : null;
            if (!slug) return;
            perms[slug] = { create: !!mp.canCreate, read: !!mp.canRead, update: !!mp.canUpdate, "delete": !!mp.canDelete, execute: !!mp.canExecute };
          });
          out[n] = { perms: perms };
        });
      }).then(function () { return out; });
    }

    // Load the declared checks. opts: { force, only: [ids] }. Cheap checks always
    // re-read the box; slow ones re-run when the cache is stale, forced, or named.
    $scope.loadReadiness = function (opts) {
      var R = $scope.readiness;
      var o = opts || {};
      var merged = pcp.mergeReadiness(readinessInputs());
      R.merged = merged;
      R.state = merged.state || {};
      R.error = null;
      R.useCases = merged.useCases || [];
      R.useCaseHome = merged.useCaseHome;
      R.saved = merged.useCaseSaved;
      // The choice in effect: the operator's unsaved draft, else the saved one (or the defaults).
      if (!R.dirty) R.chosen = pcp.chosenFrom(R.useCases, R.saved ? R.saved.chosen : (R.running || null));
      R.items = pcp.visibleItems(pcp.orderReadiness(pcp.expandReadiness(merged)), R.useCases, R.chosen);
      if (!R.items.length && !R.useCases.length) {
        R.results = {}; R.ctx = null; R.connectors = {}; R.cheapAt = null; R.slowAt = null;
        return $q.when();
      }
      R.loading = true;
      var failed = {};
      // Checks that passed in the last few minutes are kept; the rest are read from the box.
      if (o.force && !o.only) writeProven({});
      var proven = o.force ? {} : readProven();
      var provenNow = Date.now();
      var named = function (it) { return !!(o.only && o.only.indexOf(it.id) >= 0); };
      R.isProven = function (it) { return pcp.isProvable(it) && pcp.cacheFresh(proven[it.id], provenNow) && !named(it); };
      var todo = R.items.filter(function (it) { return !R.isProven(it); });
      var wantConnectors = todo.some(function (it) { return !!it.connector; });
      var wantSettings = todo.some(function (it) { return it.kind === "system_setting"; });
      var wantGlobals = todo.some(function (it) { return it.kind === "global_variable"; });
      var roleNames = todo.reduce(function (acc, it) {
        if (it.kind === "role_permission" && it.role && acc.indexOf(it.role) < 0) acc.push(it.role);
        return acc;
      }, []);
      var records = todo.filter(function (it) { return it.kind === "record_exists"; });
      return $q.all({
        connectors: wantConnectors ? loadInstalled().catch(function (e) { failed.connectors = rawOf(e); return []; }) : $q.when([]),
        hubIds: loadHubIds(R.items.reduce(function (acc, it) {
          if (it.connector && acc.indexOf(it.connector) < 0) acc.push(it.connector);
          return acc;
        }, [])),
        settings: wantSettings ? get("/api/3/system_settings?$relationships=true").then(members).catch(function (e) {
          failed.settings = rawOf(e); return [];
        }) : $q.when([]),
        roles: roleNames.length ? loadRoles(roleNames).catch(function (e) { failed.roles = rawOf(e); return {}; }) : $q.when({}),
        globals: wantGlobals ? loadGlobals().catch(function (e) { failed.globals = rawOf(e); return {}; }) : $q.when({}),
        counts: mapLimit(records, function (it) {
          return countRecords(it).then(function (r) { return [it.id, r]; });
        }),
        activation: R.useCases.length ? loadActivation(R.useCases).catch(function (e) {
          failed.activation = rawOf(e); return { playbooks: {}, schedules: {}, collections: {} };
        }) : $q.when(null)
      }).then(function (parts) {
        var counts = {};
        (parts.counts || []).forEach(function (pair) { if (pair && pair[0]) counts[pair[0]] = pair[1]; });
        // The use cases' playbook references resolved, the activation items built from them,
        // and the visible list recomputed with them.
        var act = parts.activation || { playbooks: {}, schedules: {}, collections: {} };
        R.activation = act;
        R.resolved = pcp.resolveCollectionRefs(R.useCases, act.collections);
        // Nothing saved: start from what is on, not from the defaults. The checks depend on the choice, so read them again.
        var running = pcp.runningUseCases(R.resolved, act);
        if (!R.saved && !R.dirty && !failed.activation) {
          R.running = running;
          var start = pcp.chosenFrom(R.useCases, running);
          if (pcp.chosenIds(R.useCases, start).join() !== pcp.chosenIds(R.useCases, R.chosen).join()) return $scope.loadReadiness(o);
        }
        R.allItems = pcp.orderReadiness(pcp.activationItems(R.resolved).concat(pcp.expandReadiness(merged)));
        R.items = pcp.visibleItems(R.allItems, R.useCases, R.chosen);
        var ctx = {
          connectors: pcp.indexConnectors(parts.connectors), records: counts, settings: parts.settings,
          fields: fieldsByName(), globals: parts.globals || {}, roles: parts.roles || {}, state: R.state, failed: failed, activation: act
        };
        R.ctx = ctx;
        R.connectors = ctx.connectors;
        pcp.applyHubLinks(R.items, parts.hubIds);
        R.provenCount = 0;
        R.items.forEach(function (it) {
          if (R.isProven(it)) { R.results[it.id] = proven[it.id].result; R.provenCount += 1; return; }
          var kept = pcp.isSlowItem(it) && R.results[it.id] && R.results[it.id].state !== "pending";
          if (!kept) R.results[it.id] = pcp.evaluateCheap(it, ctx);
          if (!pcp.isSlowItem(it)) rememberPass(it, R.results[it.id]);
        });
        R.groups = pcp.groupReadiness(R.items, ctx.connectors);
        openFailingGroups();
        gateSetup();
        R.cheapAt = Date.now();
        if ($scope.isPanel("overview")) { $scope.loadOverview(); $scope.loadDash(); }
        if (R.useCases.length) adoptUseCasePlaybooks().catch(function () { /* the collection's own playbooks still show */ });
        R.loading = false;
        return runSlow(o).then(function () { openFailingGroups(); gateSetup(); });
      }).catch(function (e) {
        R.error = "Could not read the box: " + describe(e);
      }).finally(function () { R.loading = false; });
    };

    // Adopt the playbooks the chosen use cases name, wherever their collections are, so the
    // other tabs cover the whole use case. A use case left off adds nothing.
    function adoptUseCasePlaybooks() {
      var R = $scope.readiness;
      var det = (R.activation && R.activation.details) || {};
      var own = {};
      $scope.playbooks.forEach(function (p) { own[p.name] = true; });
      var want = [];
      (R.resolved || []).forEach(function (u) {
        if (!R.chosen[u.id]) return;
        u.playbooks.forEach(function (n) { if (!own[n] && want.indexOf(n) < 0 && det[n]) want.push(n); });
      });
      var keep = {};
      $scope.adopted.forEach(function (p) { keep[p.uuid] = p; });
      var next = want.map(function (n) {
        var d = det[n];
        var old = keep[d.uuid];
        if (old) { old.active = d.active; old.description = d.description || ""; return old; }
        var colName = "";
        var cols = (R.activation && R.activation.collections) || {};
        Object.keys(cols).forEach(function (cn) { if (!colName && cols[cn].indexOf(n) >= 0) colName = cn; });
        return { uuid: d.uuid, name: d.name, description: d.description || "", active: d.active, triggerStep: d.triggerStep, kind: null, steps: null, own: false, collectionName: colName };
      }).sort(function (a, b) { return a.name.localeCompare(b.name); });
      var fresh = next.filter(function (p) { return !p.kind; });
      return mapLimit(fresh, function (pb) {
        if (!pb.triggerStep) { pb.kind = "unknown"; return null; }
        return get(pb.triggerStep).then(function (st) {
          pb.kind = pcp.triggerKind(st.stepType && st.stepType.name, null);
          pb.triggerTitle = (st.stepType && st.stepType.displayName) || "";
          pb.triggerArgs = st.arguments || {};
        });
      }).then(function () {
        $scope.adopted = next;
        loadActions();
      });
    }

    // The playbooks and schedules the use cases name, as found on the box. A playbook named
    // in this collection is read from it; a "collection:<name>" reference reads that
    // collection's playbooks; any other name missing here is looked up across the box.
    // Playbook: {uuid, active}. Schedule: {id, enabled}. collections: {name: [playbook names]}.
    function loadActivation(useCases) {
      var state = { playbooks: {}, schedules: {}, collections: {}, details: {} };
      var refs = pcp.collectionRefNames(useCases);
      var wanted = [], schedNames = [];
      $scope.playbooks.forEach(function (p) {
        if (p.name && !state.playbooks[p.name]) state.playbooks[p.name] = { uuid: p.uuid, active: !!p.active };
      });
      useCases.forEach(function (u) {
        u.playbooks.forEach(function (n) { if (!/^collection:/.test(n) && wanted.indexOf(n) < 0) wanted.push(n); });
        u.schedules.forEach(function (n) { if (schedNames.indexOf(n) < 0) schedNames.push(n); });
      });
      var collectionsP = refs.length ? get("/api/3/workflow_collections?$limit=500").then(function (resp) {
        var cols = members(resp).filter(function (c) { return refs.indexOf(c.name) >= 0; });
        return mapLimit(cols, function (c) {
          var iri = "/api/3/workflow_collections/" + (c.uuid || pcp.uuidOfIri(c["@id"]));
          return get("/api/3/workflows?collection=" + encodeURIComponent(iri) + "&$limit=500").then(function (wr) {
            var names = [];
            members(wr).forEach(function (w) {
              if (!w.name) return;
              names.push(w.name);
              state.details[w.name] = { uuid: w.uuid || pcp.uuidOfIri(w["@id"]), name: w.name, active: !!w.isActive, triggerStep: w.triggerStep || null, description: w.description || "" };
              if (!state.playbooks[w.name]) state.playbooks[w.name] = { uuid: w.uuid || pcp.uuidOfIri(w["@id"]), active: !!w.isActive };
            });
            state.collections[c.name] = names;
          });
        });
      }) : $q.when();
      return collectionsP.then(function () {
        var missing = wanted.filter(function (n) { return !state.playbooks[n]; });
        var boxP = missing.length ? post("/api/query/workflows?$limit=500", {
          logic: "AND", filters: [{ field: "name", operator: "in", value: missing }], __selectFields: ["uuid", "name", "isActive", "triggerStep", "description"]
        }).then(function (resp) {
          members(resp).forEach(function (w) {
            if (w && w.name) state.details[w.name] = { uuid: w.uuid || pcp.uuidOfIri(w["@id"]), name: w.name, active: !!w.isActive, triggerStep: w.triggerStep || null, description: w.description || "" };
            if (w && w.name && !state.playbooks[w.name]) {
              state.playbooks[w.name] = { uuid: w.uuid || pcp.uuidOfIri(w["@id"]), active: !!w.isActive };
            }
          });
        }) : $q.when();
        var schedP = schedNames.length ? get("/api/wf/api/scheduled/?format=json&limit=500").then(function (resp) {
          members(resp).forEach(function (r) {
            if (r && r.name && !state.schedules[r.name]) state.schedules[r.name] = { id: r.id, enabled: !!r.enabled };
          });
        }) : $q.when();
        return $q.all([boxP, schedP]).then(function () {
          // A schedule the box does not have, but the pack describes: off, and created when it is turned on. The pack leaves
          // it out of its zip, because an upgrade puts a packed schedule (off, default time) over the operator's own.
          useCases.forEach(function (u) {
            u.createSchedules.forEach(function (sp) {
              var pb = state.playbooks[sp.playbook];
              if (state.schedules[sp.name] || !pb) return;
              state.schedules[sp.name] = { id: null, enabled: false, create: { uuid: pb.uuid, cron: sp.cron, timezone: sp.timezone } };
            });
          });
          return state;
        });
      });
    }

    // The slow checks, through the session cache. A full run stamps the cache; a
    // named re-check only merges its own results into it.
    function runSlow(o) {
      var R = $scope.readiness;
      var slow = R.items.filter(pcp.isSlowItem).filter(function (it) { return !o.only || o.only.indexOf(it.id) >= 0; })
        .filter(function (it) { return !(R.isProven && R.isProven(it)); });
      if (!slow.length) return $q.when();
      var key = pcp.readinessCacheKey($scope.collection.uuid);
      if (!o.force && !o.only) {
        var cached = readCache(key);
        if (cached && pcp.cacheFresh(cached, Date.now())) {
          slow.forEach(function (it) { if (cached.results && cached.results[it.id]) R.results[it.id] = cached.results[it.id]; });
          R.slowAt = cached.at;
          return $q.when();
        }
      }
      R.slowBusy = true;
      slow.forEach(function (it) { R.results[it.id] = { state: "pending", detail: "" }; });
      var at = Date.now();
      return mapLimit(slow, function (it) {
        return checkSlow(it).then(function (res) { R.results[it.id] = res; });
      }).then(function () {
        var prev = readCache(key);
        var results = (prev && prev.results) || {};
        slow.forEach(function (it) { results[it.id] = R.results[it.id]; rememberPass(it, R.results[it.id]); });
        var stamp = (o.only && prev && prev.at) ? prev.at : at;
        writeCache(key, { at: stamp, results: results });
        R.slowAt = stamp;
      }).finally(function () { R.slowBusy = false; });
    }

    function checkSlow(it) {
      var R = $scope.readiness;
      var conn = R.connectors[it.connector];
      if (!conn) return $q.when({ state: "fail", detail: "Not installed on this box" });
      // Installed version first: a version recorded when the playbooks were pushed goes stale after a connector upgrade.
      var version = conn.version || it.version;
      if (it.kind === pcp.HEALTH) {
        if (!version) return $q.when({ state: "fail", detail: "Version unknown" });
        var title = pcp.connectorTitle(it.connector, conn.label);
        var product = pcp.productName(it.connector, conn.label);
        var targets = pcp.healthTargets(it, conn);
        if (!targets.length) return $q.when({ state: "fail", detail: pcp.noConfigDetail(title) });
        return mapLimit(targets, function (t) {
          var url = "/api/integration/connectors/healthcheck/" + encodeURIComponent(it.connector) + "/" +
            encodeURIComponent(version) + "/" + (t.configId ? "?config=" + encodeURIComponent(t.configId) : "");
          return get(url).then(function (r) {
            return { name: t.name || "default configuration", status: r && r.status, message: r && r.message };
          }).catch(function (e) {
            return { name: t.name || "default configuration", status: e && e.status === 404 ? "no-config" : "error", message: rawOf(e) };
          });
        }).then(function (replies) { return pcp.healthVerdict(replies, title, product); });
      }
      var actionTitle = pcp.connectorTitle(it.connector, conn.label);
      var actionProduct = pcp.productName(it.connector, conn.label);
      if (!(conn.configs || []).length) return $q.when({ state: "fail", detail: pcp.noConfigDetail(actionTitle) });
      return post("/api/integration/execute/", {
        connector: it.connector, operation: it.operation, version: version || "", config: "", params: it.params || {}
      }).then(function (resp) { return pcp.actionVerdict(it, resp, actionTitle, actionProduct); })
        .catch(function (e) { return pcp.failureVerdict(rawOf(e), actionTitle, actionProduct); });
    }

    // A group starts open when something in it is not passing; once the operator
    // opens or closes a group, that choice stays for the session.
    function openFailingGroups() {
      var R = $scope.readiness;
      R.groups.forEach(function (g) {
        if (R.toggled[g.name]) return;
        var sum = pcp.summarizeReadiness(g.items, R.results);
        R.open[g.name] = sum.failing > 0;
      });
    }
    // ------------------------------------------------------- setup gate
    // A collection whose checks are not all ready opens on the setup wizard, with the
    // other tabs hidden. The operator may skip it after a warning; the skip lasts for
    // the browser session, per collection. Every check passing lifts the gate.
    // Once setup has been finished in this browser, a check that fails later shows a banner instead:
    // an outage must not hide Runs and Inputs from the people working in them.
    $scope.gate = { on: false, confirm: false, skipped: false, shown: false, finished: false };
    // The widget config holds the collection as an object ({uuid, name}) or a bare uuid.
    function gateKey() {
      var c = $scope.collection;
      return "pcp.setupSkipped." + ((c && typeof c === "object") ? (c.uuid || c["@id"] || c.name || "") : (c || ""));
    }
    function gateSkipped() {
      try { return $window.sessionStorage.getItem(gateKey()) === "1"; } catch (e) { return false; }
    }
    function finishedKey() { return "pcp.setupFinished." + gateKey().slice("pcp.setupSkipped.".length); }
    function gateFinished() {
      try { return $window.localStorage.getItem(finishedKey()) === "1"; } catch (e) { return false; }
    }
    function gateSetup() {
      var G = $scope.gate;
      var R = $scope.readiness;
      if (!R.items.length || $scope.panels.indexOf("readiness") < 0) { G.on = false; return; }
      var s = pcp.summarizeReadiness(R.items, R.results);
      G.skipped = gateSkipped();
      if (s.failing === 0 && s.pending === 0) {
        try { $window.localStorage.setItem(finishedKey(), "1"); } catch (e) { /* storage off: setup opens again if a check fails */ }
      }
      G.finished = gateFinished();
      if (G.on && s.failing === 0 && s.pending === 0) { G.on = false; G.confirm = false; return; }
      // Checks that were still pending when the wizard opened may have passed since:
      // until the operator moves, keep the wizard on the first check that is not ready.
      var W = $scope.wizard;
      if (G.on && W.open && !W.moved) {
        W.index = firstOpenIndex(W.list);
        if (W.list[W.index]) W.seen[W.list[W.index].id] = true;
      }
      if (G.shown || G.skipped || G.finished || s.failing === 0) return;
      G.shown = true;
      G.on = true;
      $scope.setActive("readiness");
      $scope.openWizard();
    }
    $scope.gateSkip = function () { $scope.gate.confirm = true; };
    $scope.gateStay = function () { $scope.gate.confirm = false; };
    $scope.gateSkipAnyway = function () {
      var G = $scope.gate;
      try { $window.sessionStorage.setItem(gateKey(), "1"); } catch (e) { /* storage off: skipped for this view only */ }
      G.on = false; G.confirm = false; G.skipped = true;
      $scope.wizard.open = false;
    };
    $scope.gateResume = function () {
      var G = $scope.gate;
      try { $window.sessionStorage.removeItem(gateKey()); } catch (e) { /* nothing to clear */ }
      // Shown now, so a later re-check leaves the operator on the check they are at.
      G.skipped = false; G.on = true; G.confirm = false; G.shown = true;
      $scope.setActive("readiness");
      $scope.openWizard();
    };
    $scope.gateOpenChecks = function () {
      var R = $scope.readiness;
      return R.items.filter(function (it) { var r = R.results[it.id]; return r && r.state !== "pass" && r.state !== "pending"; });
    };

    $scope.readinessGroupSummary = function (g) {
      return pcp.summarizeReadiness(g.items, $scope.readiness.results);
    };
    $scope.readinessGroupTone = function (g) {
      var sum = $scope.readinessGroupSummary(g);
      if (sum.failing) return "bad";
      return sum.pending ? "info" : "ok";
    };
    $scope.readinessToggleGroup = function (g) {
      var R = $scope.readiness;
      R.toggled[g.name] = true;
      R.open[g.name] = !R.open[g.name];
    };
    $scope.readinessSummary = function () {
      return pcp.summarizeReadiness($scope.readiness.items, $scope.readiness.results);
    };
    $scope.readinessResult = function (it) {
      return $scope.readiness.results[it.id] || { state: "pending", detail: "" };
    };
    $scope.readinessPassing = function (it) { return $scope.readinessResult(it).state === "pass"; };
    $scope.readinessPending = function (it) { return $scope.readinessResult(it).state === "pending"; };
    $scope.readinessWord = function (it) {
      var st = $scope.readinessResult(it).state;
      if (st === "pass") return "Ready";
      if (st === "pending") return "Checking";
      if (st === "error") return "Unknown";
      return it.kind === "manual" ? "To confirm" : "Not ready";
    };
    $scope.readinessTone = function (it) {
      var st = $scope.readinessResult(it).state;
      if (st === "pass") return "ok";
      if (st === "pending") return "info";
      if (st === "error" || (it.kind === "manual")) return "warn";
      return "bad";
    };
    // A fix button is shown while the check fails and the fix is one this widget does.
    $scope.readinessCanFix = function (it) {
      var t = it.fix && it.fix.type;
      var r = $scope.readinessResult(it);
      if (r.state !== "fail") return false;
      if (t === "set-default") return pcp.canPromote($scope.readiness.connectors[it.connector], r);
      return t === "run";
    };
    // The reason a control is off, shown as its tooltip; empty when it may be used.
    $scope.readinessBlocked = function (it) {
      if (it.kind === "manual" && !$scope.canSave) return "You need permission to update playbooks to confirm this.";
      if (it.kind === "global_variable" && !$scope.canSave) return "You need permission to change global variables.";
      var t = it.fix && it.fix.type;
      if (t === "set-default" && !$scope.canFixConnectors) return "You need permission to change connector configurations.";
      if (t === "run" && !$scope.canSave) return "You need permission to update playbooks to run this step.";
      return "";
    };
    $scope.readinessAgo = function () {
      var t = $scope.readiness.slowAt || $scope.readiness.cheapAt;
      return t ? pcp.relativeTime(t) : "";
    };
    $scope.readinessAgoTitle = function () {
      var t = $scope.readiness.slowAt || $scope.readiness.cheapAt;
      return t ? new Date(t).toISOString() : "";
    };

    // "Take me there": a settings field, or a link (the connector page, the settings page).
    $scope.readinessGo = function (it) {
      if (it.target === "settings") { $scope.setActive("settings"); return; }
      if (it.target === "usecases") { $scope.openUseCases(); return; }
      if (!it.linkUrl) return;
      var path = pcp.appPath(it.linkUrl);
      var loc = $injector.has("$location") ? $injector.get("$location") : null;
      if (loc) loc.url(path); else $window.location.href = path;
    };

    $scope.readinessFix = function (it) {
      if ($scope.readinessBlocked(it) || !$scope.readinessCanFix(it)) return $q.when();
      if (it.fix.type === "set-default") return setConnectorDefault(it);
      return runSetupStep(it);
    };

    // Mark a configuration the default. The record is read, changed in its default
    // flag only, written back, then the connector is checked again.
    function setConnectorDefault(it) {
      var R = $scope.readiness;
      var target = (R.results[it.id] || {}).target;
      var conn = R.connectors[it.connector];
      if (!target) { R.notes[it.id] = "No configuration to make the default."; return $q.when(); }
      var url = "/api/integration/configuration/" + encodeURIComponent(target) + "/";
      R.busy[it.id] = true;
      R.notes[it.id] = "";
      return get(url).then(function (cur) {
        var built = pcp.promoteBody(cur, it.connector, conn && conn.version);
        if (built.error) { R.notes[it.id] = built.error; return null; }
        return put(url, built.body).then(function () {
          return $scope.loadReadiness({ only: [it.id] });
        }).then(function () {
          var ok = $scope.readinessPassing(it);
          R.notes[it.id] = ok ? "Set as default." : "The box did not keep the default. Check the connector page.";
        });
      }).catch(function (e) {
        R.notes[it.id] = "Not changed: " + describe(e);
      }).finally(function () { R.busy[it.id] = false; });
    }

    // Run the collection's own setup playbook (a manual action), then check again.
    // A start form with required fields is filled on the Actions tab instead.
    function runSetupStep(it) {
      var R = $scope.readiness;
      var row = $scope.actions.rows.filter(function (r) { return r.name === it.fix.playbook; })[0];
      if (!row) { R.notes[it.id] = "No active manual playbook named " + it.fix.playbook + " in this collection."; return $q.when(); }
      if (Object.keys(pcp.actionErrors(row.fields, actionValues(row))).length) {
        row.form = true;
        $scope.setActive("actions");
        R.notes[it.id] = "Fill in the start form on Actions, then Re-check.";
        return $q.when();
      }
      R.busy[it.id] = true;
      R.notes[it.id] = "";
      return $scope.runAction(row).then(function () {
        return $scope.loadReadiness({ force: true, only: [it.id] });
      }).then(function () {
        if (!$scope.readinessPassing(it)) R.notes[it.id] = "Started. Re-check when the run finishes.";
      }).finally(function () { R.busy[it.id] = false; });
    }

    $scope.readinessRecheck = function (it) {
      return $scope.loadReadiness({ force: true, only: [it.id] });
    };

    // A manual check: tick it or untick it. The tick is written on the Configuration
    // step of the playbook that declares it, then read back.
    // Global variables: read once per check, written from the readiness row.
    var GLOBALS_URL = "/api/wf/api/dynamic-variable/";
    function loadGlobals() {
      return get(GLOBALS_URL + "?offset=0&limit=2147483647").then(function (resp) {
        var out = {};
        members(resp).forEach(function (v) { if (v && v.name) out[v.name] = { id: v.id, value: v.value }; });
        return out;
      });
    }
    $scope.globalDraft = {};
    $scope.globalDraftValue = function (it) {
      if ($scope.globalDraft[it.id] !== undefined) return $scope.globalDraft[it.id];
      var g = (($scope.readiness.ctx || {}).globals || {})[it.variable];
      return g && g.value !== undefined && g.value !== null ? String(g.value) : "";
    };
    // Save waits for a running re-check: its answer was read before the save and would show the old value again.
    $scope.globalSaveBlocked = function (it) {
      var R = $scope.readiness;
      return !it || !!$scope.readinessBlocked(it) || !!R.busy[it.id] || !!$scope.wizard.busy || !$scope.globalDraft[it.id];
    };
    $scope.globalSave = function (it) {
      var R = $scope.readiness;
      var val = String($scope.globalDraft[it.id] === undefined ? "" : $scope.globalDraft[it.id]).trim();
      if (!val) { R.notes[it.id] = "Type a value first."; return $q.when(); }
      var cur = ((R.ctx || {}).globals || {})[it.variable];
      R.busy[it.id] = true; R.notes[it.id] = "";
      var call = cur ? put(GLOBALS_URL + cur.id + "/", { name: it.variable, value: val }) : post(GLOBALS_URL, { name: it.variable, value: val });
      return call.then(function () { return loadGlobals(); }).then(function (g) {
        R.ctx.globals = g;
        if (!g[it.variable] || String(g[it.variable].value) !== val) { R.notes[it.id] = "The box did not keep the value."; return; }
        delete $scope.globalDraft[it.id];
        R.items.forEach(function (x) {
          if (x.kind !== "global_variable") return;
          R.results[x.id] = pcp.evaluateCheap(x, R.ctx);
          rememberPass(x, R.results[x.id]);
        });
      }).catch(function (e) {
        R.notes[it.id] = "Not saved: " + describe(e);
      }).finally(function () { R.busy[it.id] = false; });
    };
    $scope.readinessTick = function (it) {
      var R = $scope.readiness;
      if (it.kind !== "manual" || !it.home || $scope.readinessBlocked(it)) return $q.when();
      var on = !R.state[it.id];
      var stamp = new Date().toISOString();
      var url = "/api/3/workflow_steps/" + it.home.stepUuid;
      R.busy[it.id] = true;
      R.notes[it.id] = "";
      return get(url).then(function (step) {
        var args = pcp.argsWithReadinessState(step.arguments, it.id, on ? { by: $scope.readinessActor, at: stamp } : null);
        return put(url, { arguments: args }).then(function () { return get(url); }).then(function (back) {
          var got = pcp.readReadinessState(back.arguments)[it.id];
          if (!!got !== on) { R.notes[it.id] = "The box did not keep the tick."; return; }
          if (on) R.state[it.id] = got; else delete R.state[it.id];
          // The loaded step keeps the new arguments too: the next re-check reads the ticks from it.
          $scope.playbooks.forEach(function (pb) {
            (pb.steps || []).forEach(function (st) { if (st.uuid === it.home.stepUuid) st.arguments = back.arguments; });
          });
          if (R.ctx) R.ctx.state = R.state;
          R.results[it.id] = pcp.evaluateCheap(it, R.ctx || { state: R.state });
        });
      }).catch(function (e) {
        R.notes[it.id] = "Not saved: " + describe(e);
      }).finally(function () { R.busy[it.id] = false; });
    };

    // ------------------------------------------------------------ use cases
    // What the operator sets up. The choice is a draft until Save; the playbooks and
    // schedules of the chosen use cases go on and those of the others go off (apply).
    // Playbooks: PUT /api/3/workflows/<uuid> {isActive}. Schedules: a full-record PUT on
    // the scheduled task (the wf API has no PATCH). On: playbooks, then schedules. Off:
    // schedules, then playbooks. Every change is read back before the result is shown.
    $scope.useCaseRun = { busy: false, result: null };
    $scope.useCaseMode = function () { return $scope.readiness.useCases.length > 0; };
    $scope.useCaseChosen = function (id) { return !!$scope.readiness.chosen[id]; };
    $scope.useCaseDirty = function () { return !!$scope.readiness.dirty; };
    $scope.useCaseToggle = function (id) {
      var R = $scope.readiness;
      if (!R.useCases.length || $scope.useCaseRun.busy) return;
      R.chosen = pcp.setUseCase(R.useCases, R.chosen, id, !R.chosen[id]);
      R.dirty = true;
      $scope.useCaseRun.result = null;
    };
    $scope.useCasePlan = function () {
      var R = $scope.readiness;
      return pcp.activationPlan(R.resolved || R.useCases, R.chosen, R.activation || {});
    };
    $scope.useCaseStatus = function () {
      var R = $scope.readiness;
      return pcp.useCaseStatus(R.resolved || R.useCases, R.chosen, R.items, R.results);
    };
    // Open the wizard on the use-case step (from the Readiness tab or a use-case check).
    $scope.openUseCases = function () {
      $scope.setActive("readiness");
      $scope.openWizard();
      $scope.wizardToChoose();
    };
    $scope.useCasePlanEmpty = function () { return pcp.planIsEmpty($scope.useCasePlan()); };
    $scope.useCaseMissingText = function () {
      var m = $scope.useCasePlan().missing;
      var all = m.playbooks.concat(m.schedules);
      return all.length ? "Not on this box: " + all.join(", ") + "." : "";
    };
    $scope.useCaseCardStatus = function (c) {
      if (!c.on) return "Off";
      return $scope.useCaseStatus().ready.indexOf(c.id) >= 0 ? "Ready" : "Not ready";
    };
    $scope.useCaseLabel = function (id) { return pcp.useCaseLabel($scope.readiness.useCases, id); };
    $scope.useCaseNames = function (ids) { return (ids || []).map($scope.useCaseLabel).join(", "); };
    $scope.useCaseStatusText = function () { return $scope.readiness.useCases.length ? $scope.useCaseStatus().text : ""; };
    // The cards: what each use case is, and what it needs, in plain words.
    $scope.useCaseCards = steady(function () {
      var R = $scope.readiness;
      return (R.useCases || []).map(function (u) {
        var res = (R.resolved || []).filter(function (x) { return x.id === u.id; })[0] || u;
        return { id: u.id, label: u.label, summary: u.summary, on: !!R.chosen[u.id], needs: useCaseNeeds(u),
          requires: u.requires, defaultOn: u.defaultOn, playbooks: res.playbooks || [], schedules: res.schedules || [] };
      });
    });
    // Which card's playbook list is open. Clicking a card opens it; the switch still turns it on or off.
    $scope.ucOpen = {};
    $scope.ucToggleOpen = function (id, ev) {
      if (ev && ev.target && /^(input|label|button|a)$/i.test(ev.target.tagName || "")) return;
      $scope.ucOpen[id] = !$scope.ucOpen[id];
    };
    function useCaseNeeds(u) {
      var R = $scope.readiness, out = [];
      var mine = (R.allItems || []).filter(function (it) { return (it.ucs || []).indexOf(u.id) >= 0; });
      var conns = [];
      mine.forEach(function (it) { if (it.connector && conns.indexOf(it.connector) < 0) conns.push(it.connector); });
      if (conns.length) out.push("Connectors: " + pcp.connectorNames(conns, R.connectors).join(", "));
      mine.forEach(function (it) { if (it.kind === "system_setting") out.push("Setting: " + it.label); });
      var resolved = (R.resolved || []).filter(function (x) { return x.id === u.id; })[0] || u;
      var pbs = resolved.playbooks.length, scs = resolved.schedules.length;
      if (pbs || scs) out.push("Playbooks and schedules: " + pcp.countsText(pbs, scs));
      return out;
    }

    // Write the chosen use cases to the home Configuration step, then read them back.
    function saveUseCaseChoice() {
      var R = $scope.readiness;
      if (!R.useCaseHome || !R.useCaseHome.stepUuid) return $q.when();
      var url = "/api/3/workflow_steps/" + R.useCaseHome.stepUuid;
      var ids = pcp.chosenIds(R.useCases, R.chosen);
      var stamp = new Date().toISOString();
      return get(url).then(function (step) {
        var args = pcp.argsWithUseCaseState(step.arguments, { chosen: ids, by: $scope.readinessActor, at: stamp });
        return put(url, { arguments: args }).then(function () { return get(url); }).then(function (back) {
          var got = pcp.readUseCaseState(back.arguments);
          if (!got || got.chosen.join(",") !== ids.join(",")) throw new Error("the box did not keep the choice");
          R.saved = got;
          R.dirty = false;
          // The loaded copy of the home step holds the saved choice now, so a reload reads it.
          $scope.playbooks.forEach(function (pb) {
            if (pb.uuid !== R.useCaseHome.uuid) return;
            (pb.steps || []).forEach(function (st) { if (st.uuid === R.useCaseHome.stepUuid) st.arguments = back.arguments; });
          });
          return got;
        });
      });
    }
    $scope.useCaseSave = function () {
      var run = $scope.useCaseRun;
      run.busy = true; run.result = null;
      return saveUseCaseChoice().then(function () {
        run.result = { ok: true, text: "Saved. " + $scope.useCaseStatus().text + "." };
        return $scope.loadReadiness({});
      }).catch(function (e) {
        run.result = { ok: false, text: "Not saved: " + describe(e) };
      }).finally(function () { run.busy = false; });
    };

    function seqRun(list, fn) {
      return (list || []).reduce(function (p, item) { return p.then(function () { return fn(item); }); }, $q.when());
    }
    function setPlaybook(p, on) {
      return put("/api/3/workflows/" + p.uuid, { isActive: on }).then(function () {
        $scope.playbooks.forEach(function (x) { if (x.uuid === p.uuid) x.active = on; });
      });
    }
    // The scheduled task as the box holds it, with enabled set. The list is read first, so the PUT carries the whole row.
    function setSchedule(s, on) {
      return get("/api/wf/api/scheduled/?format=json&limit=500").then(function (resp) {
        // The row is found by name: its id is an encrypted token that is different on every read.
        var row = members(resp).filter(function (r) { return r && r.name === s.name; })[0];
        if (!row && on && s.create) return post("/api/wf/api/scheduled/?format=json", pcp.newScheduleBody(s.name, s.create));
        if (!row) throw new Error("the scheduled task " + s.name + " is no longer on the box");
        var body = JSON.parse(JSON.stringify(row));
        body.enabled = on;
        return put("/api/wf/api/scheduled/" + row.id + "/?format=json", body);
      });
    }
    // Every planned change, read back: the playbook's isActive, the task's enabled. Returns the names that did not change.
    function readBackPlan(plan) {
      var bad = [];
      var todo = [];
      plan.turnOn.playbooks.forEach(function (p) { todo.push({ pb: p, on: true }); });
      plan.turnOff.playbooks.forEach(function (p) { todo.push({ pb: p, on: false }); });
      var pbChecks = seqRun(todo, function (t) {
        return get("/api/3/workflows/" + t.pb.uuid).then(function (w) {
          if (!!w.isActive !== t.on) bad.push(t.pb.name);
        });
      });
      var scheds = plan.turnOn.schedules.map(function (s) { return { s: s, on: true }; })
        .concat(plan.turnOff.schedules.map(function (s) { return { s: s, on: false }; }));
      var schedChecks = scheds.length ? get("/api/wf/api/scheduled/?format=json&limit=500").then(function (resp) {
        scheds.forEach(function (t) {
          var row = members(resp).filter(function (r) { return r && r.name === t.s.name; })[0];
          if (!row || !!row.enabled !== t.on) bad.push(t.s.name);
        });
      }) : $q.when();
      return pbChecks.then(function () { return schedChecks; }).then(function () { return bad; });
    }
    // Turn the plan on: save the choice if it changed, then switch each playbook and schedule, then read back.
    $scope.useCaseApply = function () {
      var run = $scope.useCaseRun;
      var plan = $scope.useCasePlan();
      if (run.busy || !$scope.canSave || pcp.planIsEmpty(plan)) return $q.when();
      run.busy = true; run.result = null;
      var chain = (($scope.readiness.dirty) ? saveUseCaseChoice() : $q.when())
        .then(function () { return seqRun(plan.turnOff.schedules, function (s) { return setSchedule(s, false); }); })
        .then(function () { return seqRun(plan.turnOff.playbooks, function (p) { return setPlaybook(p, false); }); })
        .then(function () { return seqRun(plan.turnOn.playbooks, function (p) { return setPlaybook(p, true); }); })
        .then(function () { return seqRun(plan.turnOn.schedules, function (s) { return setSchedule(s, true); }); })
        .then(function () { return readBackPlan(plan); });
      return chain.then(function (bad) {
        if (bad.length) {
          run.result = { ok: false, text: "The box did not keep " + bad.join(", ") + ". Check it on the Collections page." };
        } else {
          var on = pcp.countsText(plan.turnOn.playbooks.length, plan.turnOn.schedules.length);
          var off = pcp.countsText(plan.turnOff.playbooks.length, plan.turnOff.schedules.length);
          run.result = { ok: true, text: (on ? "Turned on " + on + ". " : "") + (off ? "Turned off " + off + ". " : "") + "Read back: as planned." };
        }
      }, function (e) {
        run.result = { ok: false, text: "Not all changes were made: " + describe(e) };
      }).then(function () {
        // Stay busy until the checks are read again: Continue would otherwise open the first step on its old "Not ready".
        return $scope.loadReadiness({ force: true });
      }).finally(function () { run.busy = false; });
    };

    // The summary's "what each person must do now": every check that is not passing, with its owner.
    $scope.summaryTodo = function () {
      var R = $scope.readiness;
      return R.items.filter(function (it) {
        var r = R.results[it.id];
        return !r || r.state !== "pass";
      }).map(function (it) {
        var t = pcp.todoFor(it);
        return { id: it.id, who: t.who, text: t.text };
      });
    };

    // The readiness tab is called "Use case health"; it carries the count of checks that are not ready.
    $scope.tabLabel = function (p) {
      if (p === "overview") return "Overview";
      if (p === "readiness") return "Use case health";
      if (p === "records") return "Affected records";
      return p.charAt(0).toUpperCase() + p.slice(1);
    };
    $scope.tabBadge = function (p) {
      if (p !== "readiness") return "";
      var s = $scope.readinessSummary();
      return s.failing ? s.failing + " not ready" : "";
    };
    // Hover text for the Settings badge: which checks are failing.
    $scope.tabBadgeTitle = function () {
      var names = ($scope.readiness.items || []).filter(function (it) {
        var r = $scope.readiness.results[it.id];
        return r && r.state !== "pass" && r.state !== "pending";
      }).map(function (it) { return it.label || it.id; });
      return names.length ? "Setup checks that are not ready: " + names.join("; ") : "";
    };

    // ------------------------------------------------------- setup wizard
    // One check per screen, in `after` order. Next re-checks the screen's check
    // before it moves on; Skip moves on without a re-check.
    function passingId(id) {
      var r = $scope.readiness.results[id];
      return !!r && r.state === "pass";
    }
    function firstOpenIndex(list) {
      for (var i = 0; i < list.length; i++) { if (!passingId(list[i].id)) return i; }
      return list.length;
    }
    // Moves the wizard to a step and records that the operator has stood on it.
    function wizardStep(i) {
      var W = $scope.wizard;
      W.index = i;
      W.message = "";
      W.moved = true;
      var it = W.list[i];
      if (it) W.seen[it.id] = true;
    }
    $scope.openWizard = function () {
      var W = $scope.wizard;
      W.list = $scope.readiness.items.slice();
      // A collection with use cases starts on the choice until one is saved; then it starts on the checks.
      W.stage = ($scope.readiness.useCases.length && !$scope.readiness.saved && !$scope.readiness.running) ? "choose" : "check";
      // The stepper's nodes are the Readiness tab's groups; groupOf maps each check to its node.
      W.groups = pcp.wizardGroups(W.list, $scope.readiness.connectors);
      W.groupOf = [];
      W.groups.forEach(function (g, gi) { g.indexes.forEach(function (i) { W.groupOf[i] = gi; }); });
      W.seen = {};
      W.skipped = {};
      W.moved = false;
      W.index = firstOpenIndex(W.list);
      if (W.list[W.index]) W.seen[W.list[W.index].id] = true;
      W.message = "";
      W.open = true;
    };
    $scope.closeWizard = function () { $scope.wizard.open = false; };
    $scope.wizardItem = function () { return $scope.wizard.list[$scope.wizard.index] || null; };
    $scope.wizardOpenItems = function () {
      return $scope.wizard.list.filter(function (it) { return !passingId(it.id); });
    };
    $scope.wizardDone = function () { return $scope.wizard.index >= $scope.wizard.list.length; };
    $scope.wizardIsLast = function () { return $scope.wizard.index === $scope.wizard.list.length - 1; };
    // A stepper node's state: done (passing), current, skipped, not ready (visited and failing), or not yet visited.
    $scope.wizardNodeState = function (i) {
      var W = $scope.wizard;
      var it = W.list[i];
      if (!it) return "pending";
      if (passingId(it.id)) return "done";
      if (i === W.index) return "current";
      if (W.skipped[it.id]) return "skipped";
      if (W.seen[it.id]) return it.kind === "manual" ? "warn" : "bad";
      return "pending";
    };
    // A node can be clicked when the operator has stood on that check (so going back is always allowed).
    $scope.wizardNodeClickable = function (i) {
      var it = $scope.wizard.list[i];
      return !!it && i !== $scope.wizard.index && !!$scope.wizard.seen[it.id];
    };
    $scope.wizardGoto = function (i) {
      if ($scope.wizardNodeClickable(i)) wizardStep(i);
    };
    // Stepper nodes are groups. A group's state: done when all its checks pass, current when the wizard
    // is on one of its checks, else the worst of its visited checks (not ready, or skipped).
    $scope.wizardGroupCurrent = function () {
      var W = $scope.wizard;
      if (W.stage && W.stage !== "check") return -1;
      return W.groupOf && W.groupOf[W.index] !== undefined ? W.groupOf[W.index] : -1;
    };
    // The wizard's stage: "choose" (what to set up), "check" (the checks, one per screen), "summary".
    $scope.wizardStage = function () { return $scope.wizard.stage || "check"; };
    $scope.wizardToChoose = function () {
      $scope.wizard.stage = "choose";
      $scope.wizard.message = "";
      $scope.useCaseRun.result = null;
    };
    $scope.wizardToSummary = function () {
      $scope.wizard.stage = "summary";
      $scope.wizard.message = "";
    };
    // Save the choice (when changed), recompute the checks it leaves, and start on the first open check.
    $scope.wizardContinue = function () {
      var W = $scope.wizard;
      W.busy = true;
      W.message = "";
      return (($scope.readiness.dirty) ? saveUseCaseChoice() : $q.when()).then(function () {
        return $scope.loadReadiness({});
      }).then(function () {
        $scope.useCaseRun.result = null;
        $scope.openWizard();
      }).catch(function (e) {
        W.message = "Not saved: " + describe(e);
      }).finally(function () { W.busy = false; });
    };
    // The "Use cases" and "Summary" nodes of the stepper.
    $scope.wizardChooseState = function () {
      if ($scope.wizardStage() === "choose") return "current";
      return $scope.readiness.saved ? "done" : "pending";
    };
    $scope.wizardSummaryState = function () {
      return $scope.wizardStage() === "summary" ? "current" : "pending";
    };
    $scope.wizardGroupCount = function (g) {
      var grp = $scope.wizard.groups[g];
      return grp ? pcp.groupCount(grp.indexes, $scope.wizard.list, $scope.readiness.results) : { passing: 0, total: 0 };
    };
    $scope.wizardGroupState = function (g) {
      var W = $scope.wizard;
      var grp = W.groups[g];
      if (!grp) return "pending";
      var c = $scope.wizardGroupCount(g);
      if (c.total && c.passing === c.total) return "done";
      if ($scope.wizardGroupCurrent() === g) return "current";
      var states = grp.indexes.map(function (i) { return $scope.wizardNodeState(i); });
      if (states.indexOf("bad") >= 0) return "bad";
      if (states.indexOf("warn") >= 0) return "warn";
      if (states.indexOf("skipped") >= 0) return "skipped";
      return "pending";
    };
    // A group node can be opened when one of its checks has been visited: it opens at the first such check.
    $scope.wizardGroupGoto = function (g) {
      var grp = $scope.wizard.groups[g];
      if (!grp || $scope.wizardGroupCurrent() === g) return;
      var seen = grp.indexes.filter(function (i) { return $scope.wizard.seen[$scope.wizard.list[i].id]; })[0];
      if (seen !== undefined) { $scope.wizard.stage = "check"; wizardStep(seen); }
    };
    $scope.wizardGroupClickable = function (g) {
      var grp = $scope.wizard.groups[g];
      return !!grp && $scope.wizardGroupCurrent() !== g && grp.indexes.some(function (i) { return $scope.wizard.seen[$scope.wizard.list[i].id]; });
    };
    // A check's state word in the sub-list.
    $scope.wizardCheckWord = function (i) {
      var s = $scope.wizardNodeState(i);
      if (s === "skipped") return "Skipped";
      if (s === "pending") return "Not reached yet";
      return $scope.readinessWord($scope.wizard.list[i]);
    };
    // The current group's checks, as the sub-list under the stepper (their positions in the list).
    $scope.wizardGroupItems = function () {
      var g = $scope.wizardGroupCurrent();
      return g >= 0 ? $scope.wizard.groups[g].indexes : [];
    };
    // What the panel says about the current check: the dependency on the check before it, else its own message.
    $scope.wizardDetail = function () {
      var W = $scope.wizard;
      var it = $scope.wizardItem();
      if (!it) return "";
      var pre = pcp.dependsOn(it, $scope.readiness.results, W.list);
      if (pre) return pcp.dependencyText(pre, W.list.indexOf(pre) + 1);
      return $scope.readinessResult(it).detail;
    };
    $scope.wizardBack = function () {
      if ($scope.wizard.index > 0) wizardStep($scope.wizard.index - 1);
    };
    $scope.wizardNext = function (skip) {
      var W = $scope.wizard;
      var it = $scope.wizardItem();
      if (!it) return $q.when();
      if (skip) { W.skipped[it.id] = true; wizardStep(W.index + 1); return $q.when(); }
      // The operator is moving now: the re-check must not move the wizard as well, or the next open check is passed over.
      W.moved = true;
      W.busy = true;
      return $scope.loadReadiness({ force: true, only: [it.id] }).then(function () {
        if (passingId(it.id)) wizardStep(W.index + 1);
        else W.message = "Still not set. Fix it, or skip for now.";
      }).finally(function () { W.busy = false; });
    };
    // The collection's test action (a manual playbook whose name says "test"), if it has one.
    $scope.readinessTestAction = function () {
      return ($scope.actions.rows || []).filter(function (r) { return /\btest\b/i.test(r.name || ""); })[0] || null;
    };
    $scope.runTestAction = function () {
      var row = $scope.readinessTestAction();
      if (!row) return $q.when();
      if (Object.keys(pcp.actionErrors(row.fields, actionValues(row))).length) { row.form = true; $scope.setActive("actions"); return $q.when(); }
      return $scope.runAction(row);
    };

    // ------------------------------------------------------------ live refresh
    // Inputs and Runs update by themselves while their tab is showing and the page is visible, so there is no
    // refresh button to remember. Each load stamps checkedAt; the tab shows how fresh it is.
    var LIVE_MS = { inputs: 10000, runs: 20000, dash: 60000 };
    var liveTimer = null;
    function liveTick() {
      var p = $scope.active;
      if (p === "overview" && $scope.booted && !($window.document && $window.document.hidden) && !$scope.dash.busy && Date.now() - ($scope.dash.checkedAt || 0) >= LIVE_MS.dash) $scope.loadDash();
      var every = LIVE_MS[p];
      var hidden = $window.document && $window.document.hidden;
      if (every && $scope.booted && !hidden && $scope.playbooks.length && !$scope[p].busy) {
        var at = $scope[p].checkedAt || 0;
        if (Date.now() - at >= every) { if (p === "inputs") $scope.loadInputs(); else $scope.loadRuns(); }
      }
      liveTimer = $timeout(liveTick, 5000);
    }
    liveTimer = $timeout(liveTick, 5000);
    $scope.$on("$destroy", function () { if (liveTimer) $timeout.cancel(liveTimer); });

    // ------------------------------------------------------------ boot
    // What a tab shows is loaded when it opens, and once more when the first load of the playbooks finishes (a tile
    // that starts on Runs, Inputs or Overview opens its tab before there are any playbooks to read runs for).
    function loadPanelData(p) {
      if (p === "overview" && $scope.playbooks.length && Date.now() - ($scope.dash.checkedAt || 0) > 15000) $scope.loadDash();
      if (p === "runs" && $scope.playbooks.length && (!$scope.runs.rows.length || Date.now() - ($scope.runs.checkedAt || 0) > 5000)) $scope.loadRuns();
      if (p === "records" && !$scope.records.rows.length && $scope.playbooks.length) $scope.loadRecords();
      if (p === "inputs" && $scope.playbooks.length && (!$scope.inputs.rows.length || Date.now() - ($scope.inputs.checkedAt || 0) > 5000)) $scope.loadInputs();
      if (p === "history" && $scope.collection) $scope.loadHistory();
    }
    $scope.$watch("active", loadPanelData);
    $scope.$watch("booted", function (b) { if (b) loadPanelData($scope.active); });

    actor().then(function (who) { $scope.currentUserIri = who; });
    get("/api/3/actors/current").then(function (me) {
      if (me && me.username) $scope.readinessActor = me.username;
    }).catch(function () { /* keep "someone" */ });
    $timeout(function () { $scope.load(); }, 0);
  }
})();
