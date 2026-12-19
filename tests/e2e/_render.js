'use strict';
// Shared setup for the browser tests. The harness boots Monaco for the Jinja editor, which needs a FortiSOAR
// box; this widget does not use it, so a stub satisfies the harness's own guard (window.monaco is already there).
const path = require('path');
const base = require('@playwright/test');

const MONACO_STUB = `(function () {
  var ed = function () { return { getValue: function () { return ''; }, setValue: function () {}, getModel: function () { return { getLanguageId: function () { return 'text'; } }; },
    onDidChangeModelContent: function () { return { dispose: function () {} }; }, layout: function () {}, dispose: function () {}, focus: function () {}, getContribution: function () { return null; } }; };
  window.monaco = { editor: { create: ed, defineTheme: function () {}, setTheme: function () {} },
    languages: { register: function () {}, setMonarchTokensProvider: function () {}, registerCompletionItemProvider: function () {}, registerHoverProvider: function () {}, CompletionItemKind: {} } };
  window.__harnessMonacoPromise = Promise.resolve(window.monaco);
})();`;

// The harness has no angular-ui-bootstrap. This stand-in renders what the widget passes to $uibModal.open
// (template, controller, resolve) into the page, so the specs click the real confirm box.
const UIB_STUB = `
;(function () {
  var app = angular.module('cybersponse');
  // The harness captures the config value when this file loads, before it has read the saved one; read it at boot instead.
  app.factory('config', ['$window', function ($window) { return $window.__HARNESS_CONFIG || {}; }]);
  // The platform's field control (cs-field): a plain input, readonly when the widget says disabled, reporting changes the same way.
  app.directive('csField', ['$parse', function ($parse) { return { restrict: 'A', require: 'ngModel', link: function (scope, el, attrs, ngModel) {
    var spec = $parse(attrs.csField)(scope) || {}, kind = spec.formType || spec.type || 'text', disabled = scope.$eval(attrs.disabled), input;
    if (kind === 'select' || (spec.options && spec.options.length && kind !== 'checkbox')) {
      input = angular.element('<select class="form-control"></select>');
      // The platform control redraws when the options arrive later (a picklist is read after the form is built).
      scope.$watchCollection(function () { return spec.options; }, function (opts) {
        var keep = input.val();
        input.empty().append('<option value=""></option>');
        (opts || []).forEach(function (o) { input.append(angular.element('<option></option>').attr('value', o).text(o)); });
        input.val(ngModel.$viewValue == null ? keep : ngModel.$viewValue);
      });
    } else if (kind === 'checkbox') input = angular.element('<input type="checkbox" />');
    else input = angular.element('<input class="form-control" />');
    el.append(input);
    ngModel.$render = function () {
      if (kind === 'checkbox') input.prop('checked', !!ngModel.$viewValue); else input.val(ngModel.$viewValue == null ? '' : ngModel.$viewValue);
    };
    if (disabled) input.attr(kind === 'checkbox' || kind === 'select' ? 'disabled' : 'readonly', kind === 'checkbox' || kind === 'select' ? 'disabled' : 'readonly');
    input.on(kind === 'select' || kind === 'checkbox' ? 'change' : 'input', function () {
      var v = kind === 'checkbox' ? input.prop('checked') : input.val();
      if ((kind === 'integer' || kind === 'decimal') && v !== '') v = Number(v);
      scope.$apply(function () { ngModel.$setViewValue(v); var fn = scope[attrs.changeMethod]; if (fn) fn(v, spec); });
    });
  } }; }]);
  // The edit form closes its modal with the saved config; keep it where a spec can read it.
  app.factory('$uibModalInstance', function () { return { close: function (v) { window.__modalClosed = v; }, dismiss: function (r) { window.__modalDismissed = r || true; }, result: { then: function () {}, catch: function () {} } }; });
  app.factory('$uibModal', ['$q', '$compile', '$controller', '$rootScope', '$document', '$injector', function ($q, $compile, $controller, $rootScope, $document, $injector) {
    return { open: function (o) {
      var d = $q.defer(), scope = (o.scope || $rootScope).$new(), root = angular.element('<div class="modal-dialog"><div class="modal-content">' + (o.template || '') + '</div></div>');
      function done() { scope.$destroy(); root.remove(); }
      var inst = { result: d.promise, close: function (v) { done(); d.resolve(v); }, dismiss: function (r) { done(); d.reject(r); } };
      var locals = { $scope: scope, $uibModalInstance: inst };
      Object.keys(o.resolve || {}).forEach(function (k) { var r = o.resolve[k]; locals[k] = (angular.isFunction(r) || angular.isArray(r)) ? $injector.invoke(r) : r; });
      if (o.controller) { var c = $controller(o.controller, locals); if (o.controllerAs) scope[o.controllerAs] = c; }
      $document.find('body').append(root); $compile(root)(scope);
      return inst;
    } };
  }]);
})();`;

const test = base.test.extend({
  page: async ({ page }, use, testInfo) => {
    if (process.env.E2E_DEBUG) {
      page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('console', m.type(), m.text().slice(0, 300)); });
      page.on('response', (r) => { if (r.status() >= 400) console.log('http', r.status(), r.url()); });
      page.on('pageerror', (e) => console.log('pageerror', e.message.slice(0, 300)));
    }
    await page.addInitScript(MONACO_STUB);
    // view.html loads pcp.js with a <script> tag, which the box runs and the harness does not.
    await page.addInitScript({ path: path.resolve(__dirname, '../../widget/widgetAssets/js/pcp.js') });
    await page.route('**/harness.module.js', async (route) => {
      const resp = await route.fetch();
      await route.fulfill({ response: resp, body: (await resp.text()) + UIB_STUB });
    });
    await use(page);
    if (testInfo.status !== testInfo.expectedStatus) {
      const text = await page.locator('[data-testid="pcp-root"]').innerText().catch(() => '(widget root not on the page)');
      console.log('--- widget text at failure ---\n' + text.slice(0, 1500));
    }
  }
});

// Waits until the widget under test has drawn: its root is present and no loading line is left.
async function waitForRender(page) {
  await page.getByTestId('pcp-root').waitFor({ state: 'visible', timeout: 30000 });
  await page.locator('.pcp-rd-spin, [data-testid="pcp-loading"]').first().waitFor({ state: 'detached', timeout: 30000 }).catch(() => undefined);
}
module.exports = { test, expect: base.expect, waitForRender };
