# Playbook Control Panel (FortiSOAR widget)

A dashboard widget that turns a playbook collection into an operator page, so people can tune and
run a use case without opening the playbook designer. Point it at a collection; it builds the page
from the playbooks themselves.

![Overview dashboard](docs/images/station/04-overview.png)

![Actions with start forms](docs/images/station/05-actions.png)

![Inputs with typed answer fields](docs/images/station/08-inputs.png)

![Setup wizard](docs/images/station/01-choose.png)

The pictures are from the [Space Station sample pack](docs/tutorial-space-station.md).

## Panels

| Panel | What it does |
|---|---|
| **Readiness** | What must be true before the collection works, from the `_readiness` declaration each playbook's `Configuration` step carries. Connectors (a configuration exists, one is the default, the healthcheck passes), system settings, record checks, settings values and manual confirmations, with one-click fixes where the widget can make the change safely (set a connector's default, run a declared setup playbook). A setup wizard walks the same checks one per screen and ends at Ready. Checks that call the box run after first paint and are cached for five minutes. |
| **Settings** | Reads each playbook's `Configuration` step and shows its values as a form. Saving writes only that step's values and reads them back; a setting shared by several playbooks is one field that updates all of them. |
| **Actions** | Buttons for the collection's manual-trigger playbooks, with their start forms. |
| **Runs** | Run history from FortiSOAR's execution log: status, trigger, duration, failed step and error. Filter, drill into a run's steps, see child runs under their parent, open the native log. |
| **Records** | The records each run worked on (input, created, updated), per run or across the playbook, with bulk field update and a per-row result. |
| **Inputs** | Pending manual inputs and approvals for the collection's runs, including unassigned, record-linked (emailed) ones. Answer one or many at once. |
| **History** | Who changed which setting, when, from what to what (FortiSOAR audit log). |

## Typed settings

Any playbook with a `set_variable` step named `Configuration` works; its values show as text
fields. Playbooks built with [fsr-playbook-framework](https://github.com/ftnt-dspille/fsr-playbook-framework)
can declare a `settings:` block (kinds, ranges, options, help text, `visible_when`). The compiler
stores it on the box as a `_settings_schema` variable, which this widget reads. Jinja-valued
settings are shown read-only. Keys starting with `_` are never shown or written.

When a playbook is also kept as YAML, `fsrpb push` refuses to overwrite values changed from this
page and `fsrpb pull-settings` brings them back into the YAML.

## Readiness

A collection says what it needs in its fsrpb YAML (`readiness:` block). The widget never creates
credentials or connector configurations. It can mark an existing configuration the default (the record is
read, only its default flag changes, and it is refused if a secret came back masked), and it can run a
declared setup playbook. Manual confirmations are stored in the `_readiness_state` variable of the
`Configuration` step, with who and when.

## Use cases

A pack that holds several use cases declares them in the `_readiness` block of its home Configuration step
(`useCases`). The setup wizard then opens on **What do you want to set up?**: a card per use case, a switch each, and
the `requires` links enforced (turning B on turns its requirement A on; turning A off takes B off).

- `useCases: [{id, label, summary, default: "on"|"off", requires: [ids], playbooks: [name | "collection:<name>"], schedules: [task name]}]`
- A connector or check carries `useCase: "<id>"` (or a list). It is shown, counted and gates "ready" only when one of its
  use cases is chosen. An item with no tag is part of every set-up. Without `useCases` nothing changes.
- The choice is saved as `_use_cases_state` on the home Configuration step, with who and when.
- Turning a use case on switches its playbooks and schedules on, and turning one off switches them off (a playbook
  another chosen use case needs stays on). The plan is shown first ("Will turn on 14 playbooks and 1 schedule"), and
  every change is read back. Playbooks go through `PUT /api/3/workflows/<uuid>` with `isActive`; schedules through a
  full-record `PUT` on `/api/wf/api/scheduled/<id>/` with `enabled`. The widget needs playbook update permission for both.
- The summary lists what is on, what is off, and what each person must do now.

A worked declaration for the ServiceNow NOC pack is in `examples/noc-policy-request.readiness.json`.

## Tutorial

[Space Station sample pack](docs/tutorial-space-station.md): a tour of every panel with pictures, then how to give your own
solution pack and playbooks the same control panel.

## Reference

[Setting up a pack](docs/reference.md): tile settings, the `_readiness` declaration (use cases, check kinds, overview
blocks) and what a playbook must carry for each panel.

## Permissions

Saving settings needs permission to update playbooks. Bulk record updates and input answers run
as the signed-in user and follow their role.

## Development

Built and tested with the FortiSOAR widget devkit harness:

```
make test-unit          # unit tests (tests/*.test.js)
```

Browser tests (Playwright, no FortiSOAR box): the widget runs in the widget harness and every platform call is
answered by a fake in `tests/e2e/_platform.js`.

```
tests/e2e/run.sh                        # all specs
tests/e2e/run.sh -g "Failed tile"       # one test
HARNESS_DIR=/path/to/fortisoar-widget-harness tests/e2e/run.sh   # when the harness is not next to this repo
```

The specs cover settings, readiness, several collections on one tile (tags, every tab, the settings form),
the Overview dashboard (every block, schedules, the period button and each link), Actions (start forms,
validation, the run request, refusals) and Inputs (listing, answering one, answering several together).
