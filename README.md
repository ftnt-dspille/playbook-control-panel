# Playbook Control Panel (FortiSOAR widget)

A dashboard widget that turns a playbook collection into an operator page, so people can tune and
run a use case without opening the playbook designer. Point it at a collection; it builds the page
from the playbooks themselves.

## Panels

| Panel | What it does |
|---|---|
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

## Permissions

Saving settings needs permission to update playbooks. Bulk record updates and input answers run
as the signed-in user and follow their role.

## Development

Built and tested with the FortiSOAR widget devkit harness:

```
make test-unit          # unit tests (tests/*.test.js)
```

`tests/e2e/playbookControlPanel.spec.js` drives the page against recorded API fixtures (no box).
