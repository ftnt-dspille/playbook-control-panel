# Reference: setting up a pack for the Playbook Control Panel

What you can declare, and what each part turns into. The [Space Station tutorial](tutorial-space-station.md) shows
all of it working.

## 1. Where things live

| Thing | Where it is stored |
|---|---|
| Tile settings (collections, panels, styles, overview charts) | The widget's own settings, set in the dashboard editor |
| Settings form | The `set_variable` step named `Configuration` in each playbook |
| Setup declaration | The `_readiness` variable on the `Configuration` step of the pack's home playbook (JSON text) |
| Manual ticks | `_readiness_state` on the same step: who ticked it and when |
| Use case choice | `_use_cases_state` on the same step. With none saved (a new install, or an upgrade that replaced the home playbook), the choice starts from the use cases whose playbooks are all on, else from the defaults |

Variables whose names start with `_` never appear on the Settings form. If several playbooks declare checks, they are
merged by id (the first one wins); the use cases come from the first playbook that has them.

## 2. Tile settings (dashboard editor)

- **Title:** the heading on the page. Left empty, it is the collection name, or the names joined with a plus sign.
- **Playbook collection(s):** one tile can cover several collections; Actions cards and heatmap rows carry a collection tag.
- **Panels to show:** Use case health, Settings, Actions, Runs, Records, Manual inputs, History.
- **Overview** is not in that list. It appears when a chosen use case declares an `overview`, or when Overview charts are
  saved in the tile.
- **Overview charts:** key numbers with trends, run outcomes by day, needs attention, recent runs, setup progress,
  schedules, playbook activity heatmap.
- **Tab style:** pills, underline or side rail. **Setup wizard style:** steps on top, steps on the side, progress bar.
- **Per-panel views**, and an optional **Layout button** that lets viewers switch styles themselves.

## 3. The setup declaration (`_readiness`)

```json
{
  "v": 1,
  "connectors": [ {"name": "...", "version": null, "configs": ["..."], "useCase": ["A"]} ],
  "useCases": [ ... ],
  "checks":   [ ... ]
}
```

### Use cases

```json
{"id": "A", "label": "Short name", "summary": "One sentence.", "default": "on",
 "requires": ["B"], "playbooks": ["collection:My Collection", "Some playbook"],
 "schedules": ["Scheduled task name"],
 "createSchedules": [{"name": "Scheduled task name", "playbook": "Some playbook", "cron": "*/5 * * * *", "timezone": "UTC"}],
 "overview": { ... }}
```

- `id` is required and unique. `label` defaults to the id. `default` is `"on"` unless you write `"off"`.
- `requires` keeps only ids that exist. Turning a use case on turns what it requires on; turning one off turns off
  everything that requires it.
- `playbooks` takes a playbook name or `collection:<name>`. `schedules` takes scheduled task names.
- Turning a use case on activates its playbooks and schedules; off deactivates them (a playbook another chosen use case
  needs stays on). The wizard shows the plan first and reads every change back.
- `createSchedules` describes a schedule named in `schedules`. When the box does not have it, turning the use case on
  creates it, switched on. An existing one is only switched on or off; its time is never changed.
- Other playbooks and schedules that a use case names but the box does not have are reported as missing.

### Connectors

Each entry in `connectors` becomes three checks: it has a configuration, one is the default, its healthcheck passes.
`version` pins a version; `configs` names accepted configuration names. The widget never creates a configuration. It
can mark an existing one as default (it refuses if the secret came back masked).

### Checks

Every check has `id`, `kind`, `label`, and optionally `help`, `after` (another check's id; this one comes later),
`useCase` (an id or list of ids; no tag means it counts for every setup), `group` (a heading in the list), `cost` and
`fix`.

| `kind` | Passes when | Kind fields |
|---|---|---|
| `system_setting` | a System Configuration value equals what you expect | `setting`, `path`, `equals` |
| `record_exists` | at least `min` records match | `module`, `where` (`{field: value}`, exact match on every field), `min` (default 1) |
| `setting_changed` | a playbook setting no longer holds its placeholder value | `setting`, `not` (list of values that count as unchanged) |
| `global_variable` | a global variable is set and not one of the placeholders. With `starts`, it passes when the value begins with that text: use it for a status a setup playbook writes, together with a `fix` that runs the playbook | `name`, `not`, `starts` |
| `role_permission` | a role holds the grants on a module | `role`, `module`, `grants` (any of create, read, update, delete, execute; default all) |
| `connector_action` | a connector operation succeeds (or errors, with `expect: "error"`) | `connector`, `operation`, `params`, `expect` |
| `manual` | a person ticks it (stored with name and time) | none |

Healthchecks and connector actions run after the first paint. A pass is trusted for five minutes in the same browser,
then read from the box again. `manual`, `setting_changed` and the use case switches are read every time.

A check with an unknown `kind` or no `id` is dropped without a message, and JSON that does not parse shows as no checks.
Use the compiler's `readiness:` block, which names each mistake, or compare the number of checks shown with your list.

`fix` is `"link"`, `{"url": "/some/path"}` or `{"run": "<setup playbook name>"}`. The widget can also set a
connector's default. It does not create credentials or connector configurations.

## 4. The Overview use-case block

Each use case may carry an `overview`, shown when that use case is chosen:

```json
"overview": {
  "metrics": [{"label": "Station alerts", "module": "alerts",
               "filters": [{"field": "name", "operator": "like", "value": "Station:%"}],
               "tone": "warn"}],
  "actions": ["Playbook name", {"playbook": "Other playbook", "label": "Button text"}],
  "steps":   [{"title": "Try this", "text": "What to do.", "tab": "actions"}]
}
```

- A **metric** is a record count. Leave `metrics` out for a use case whose playbooks touch no records. `tone` is `ok`, `warn` or `bad` and colours the number;
  a `warn` or `bad` count of 0 stays plain. A picklist field is filtered
  as `<field>.itemValue`.
- **actions** are quick-run buttons for named playbooks.
- **steps** are a short "try this" list; `tab` is one of readiness, overview, settings, actions, runs, records, inputs,
  history and the step opens that tab.

The charts (outcomes, attention, feed, heatmap) need no declaration. They come from the run log.

## 5. What a playbook gives each panel

| Panel | The playbook needs |
|---|---|
| Actions | A manual start step on a module; `button_label`; inputs on the start step become the form |
| Settings | A `set_variable` step named `Configuration` (typed settings with the fsr-playbook-framework `settings:` block) |
| Runs | Nothing |
| Affected records | The playbook's **debug** option on |
| Manual inputs | A `manual_input` or approval step. Field kinds: text types, select, picklist, multiselect, lookup, checkbox, integer, IP, datetime, email and more; `required`; `visible_when` for conditional fields |
| History | Nothing (FortiSOAR audit log) |

## 6. The tile's saved settings

An agent or script that places the tile writes these keys. Only `collections` is needed.

```json
{"panelTitle": "My Pack",
 "collections": [{"uuid": "<collection uuid>", "name": "My Collection"}],
 "panels": ["readiness", "settings", "actions", "runs", "records", "inputs", "history"],
 "dashboardBlocks": ["kpis", "outcomes", "attention", "feed", "ring", "schedules", "heatmap"],
 "tabStyle": "pills", "wizardStyle": "top", "layoutPicker": false,
 "panelStyles": {"actions": "grid", "runs": "table"}}
```

- `tabStyle`: `pills`, `underline`, `rail`. `wizardStyle`: `top`, `side`, `bar`.
- `panelStyles`: `overview` takes `tiles`, `cards`, `compact`; `actions` takes `grid`, `list`, `compact`; `inputs` takes
  `cards`, `compact`; the others take `table`, `compact`, `cards`.
- `panelTitle` is the heading. Leave it out to show the collection name.
- Leave `dashboardBlocks` out and Overview stays hidden unless a use case declares an `overview`.

## 7. Gotchas

- Uploading a solution pack in Content Hub leaves out a widget bundled inside it. Tell people to install this widget first.
- An Actions card is headed by the start button's label. The playbook name is in its tooltip and under More details.
- If you write `_readiness` by hand, republishing the collection overwrites it. Keep the JSON in your repo and write it
  again after each publish, then read it back. The compiler's `readiness:` block (`fsr-playbooks` 0.14.14 or later) is
  written with every push. In 0.14.14 that block does not take `createSchedules`, and a connector in it takes only `name`
  and `useCase`, not `version` or `configs`.
- When writing the steps list back, send the whole list; a partial list fails with a foreign key error.
- Leave scheduled tasks out of the pack's zip and describe them in `createSchedules`. A packed schedule goes over the
  operator's own on every upgrade: switched off, with the pack's time.
