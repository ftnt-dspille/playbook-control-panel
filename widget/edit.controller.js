/* Copyright start
   MIT License
   Copyright (c) 2026 Dylan Spille
   Copyright end */
"use strict";
// EDIT controller: widget settings. Pick the playbook collection and the panels
// to show. Saved config: { collection: { uuid, name }, panels: [...] }.
(function () {
  angular
    .module("cybersponse")
    .controller("editPlaybookControlPanel1023DevCtrl", editPlaybookControlPanel1023DevCtrl);

  editPlaybookControlPanel1023DevCtrl.$inject = ["$scope", "$uibModalInstance", "config", "$http"];

  var ALL_PANELS = [
    { id: "readiness", label: "Use case health" },
    { id: "settings", label: "Settings" },
    { id: "actions", label: "Actions" },
    { id: "runs", label: "Runs" },
    { id: "records", label: "Records" },
    { id: "inputs", label: "Manual inputs" },
    { id: "history", label: "History" }
  ];

  function editPlaybookControlPanel1023DevCtrl($scope, $uibModalInstance, config, $http) {
    var cfg = config || {};
    $scope.panelOptions = ALL_PANELS;
    var DASH_BLOCKS = [
      { id: "kpis", label: "Key numbers with trends" }, { id: "outcomes", label: "Run outcomes by day" },
      { id: "attention", label: "Needs attention (failing, slowest, oldest approval)" }, { id: "feed", label: "Recent runs" },
      { id: "ring", label: "Setup progress" }, { id: "schedules", label: "Schedules" }, { id: "heatmap", label: "Playbook activity heatmap" }
    ];
    $scope.dashBlockOptions = DASH_BLOCKS;
    $scope.tabStyles = [{ id: "pills", label: "Pills" }, { id: "underline", label: "Underline" }, { id: "rail", label: "Side rail" }];
    $scope.wizardStyles = [{ id: "top", label: "Steps on top" }, { id: "side", label: "Steps on the side" }, { id: "bar", label: "Progress bar" }];
    var TV = [{ id: "table", label: "Table" }, { id: "compact", label: "Compact table" }, { id: "cards", label: "Cards" }];
    $scope.viewOptions = [
      { id: "overview", label: "Overview", views: [{ id: "tiles", label: "Tiles" }, { id: "cards", label: "Cards" }, { id: "compact", label: "Compact" }] },
      { id: "readiness", label: "Use case health", views: TV },
      { id: "settings", label: "Settings", views: TV },
      { id: "actions", label: "Actions", views: [{ id: "grid", label: "Grid of cards" }, { id: "list", label: "List" }, { id: "compact", label: "Compact" }] },
      { id: "runs", label: "Runs", views: TV },
      { id: "records", label: "Affected records", views: TV },
      { id: "inputs", label: "Manual inputs", views: [{ id: "cards", label: "Cards" }, { id: "compact", label: "Compact" }] },
      { id: "history", label: "History", views: TV }
    ];
    var styles = {};
    $scope.viewOptions.forEach(function (v) { styles[v.id] = (cfg.panelStyles && cfg.panelStyles[v.id]) || v.views[0].id; });
    $scope.config = {
      panelTitle: typeof cfg.panelTitle === "string" ? cfg.panelTitle : "",
      panelStyles: styles,
      tabStyle: cfg.tabStyle || "pills",
      wizardStyle: cfg.wizardStyle || "top",
      layoutPicker: cfg.layoutPicker === true,
      dashboardBlocks: Array.isArray(cfg.dashboardBlocks) ? cfg.dashboardBlocks.slice() : DASH_BLOCKS.map(function (b) { return b.id; }),
      collections: (cfg.collections && cfg.collections.length ? cfg.collections : (cfg.collection ? [cfg.collection] : [])).map(function (c) { return { uuid: c.uuid, name: c.name }; }),
      panels: (cfg.panels && cfg.panels.length) ? cfg.panels.slice() : ALL_PANELS.map(function (p) { return p.id; })
    };
    $scope.collections = [];
    $scope.loadError = null;
    $scope.isOn = function (id) { return $scope.config.panels.indexOf(id) >= 0; };
    $scope.toggle = function (id) {
      var i = $scope.config.panels.indexOf(id);
      if (i >= 0) $scope.config.panels.splice(i, 1); else $scope.config.panels.push(id);
    };
    $scope.isPicked = function (c) {
      return $scope.config.collections.some(function (x) { return x.uuid === c.uuid; });
    };
    $scope.pickCollection = function (c) {
      var list = $scope.config.collections;
      var i = -1;
      list.forEach(function (x, n) { if (x.uuid === c.uuid) i = n; });
      if (i >= 0) list.splice(i, 1); else list.push({ uuid: c.uuid, name: c.name });
    };

    $http.get("/api/3/workflow_collections?$limit=500").then(function (r) {
      var rows = (r.data && r.data["hydra:member"]) || [];
      // Ticked collections first (so the choice is visible without scrolling), then by name.
      $scope.collections = rows.map(function (c) { return { uuid: c.uuid, name: c.name }; })
        .sort(function (a, b) { return ($scope.isPicked(a) ? 0 : 1) - ($scope.isPicked(b) ? 0 : 1) || a.name.localeCompare(b.name); });
    }).catch(function (e) {
      $scope.loadError = "Could not list collections (HTTP " + (e.status || "error") + ").";
    });

    $scope.canSave = function () { return !!($scope.config.collections.length && $scope.config.panels.length); };
    $scope.save = function () {
      if (!$scope.canSave()) return;
      var panels = ALL_PANELS.map(function (p) { return p.id; }).filter(function (id) { return $scope.isOn(id); });
      $uibModalInstance.close(angular.extend({}, config, { collections: $scope.config.collections.slice(), collection: $scope.config.collections[0], panels: panels,
        panelTitle: String($scope.config.panelTitle || "").trim(),
        tabStyle: $scope.config.tabStyle, panelStyles: $scope.config.panelStyles, wizardStyle: $scope.config.wizardStyle, layoutPicker: $scope.config.layoutPicker,
        dashboardBlocks: DASH_BLOCKS.map(function (b) { return b.id; }).filter(function (id) { return $scope.config.dashboardBlocks.indexOf(id) >= 0; }) }));
    };
    $scope.dashOn = function (id) { return $scope.config.dashboardBlocks.indexOf(id) >= 0; };
    $scope.dashToggle = function (id) {
      var i = $scope.config.dashboardBlocks.indexOf(id);
      if (i >= 0) $scope.config.dashboardBlocks.splice(i, 1); else $scope.config.dashboardBlocks.push(id);
    };
    $scope.cancel = function () { $uibModalInstance.dismiss("cancel"); };
  }
})();
