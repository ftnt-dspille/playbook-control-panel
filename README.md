# Playbook Control Panel (FortiSOAR widget)

A dashboard widget that turns a playbook collection into an operator page, so people can tune and
run a use case without opening the playbook designer. Point it at a collection; it builds the page
from the playbooks themselves.

## What it does

**Set up a pack.** A wizard asks which use cases to switch on, turns on their playbooks and schedules, then walks through
everything they need, one check per screen, with a fix button or a link on each.

**Keep it healthy.** The same checks stay on a tab, and are read from the box again when the page opens.

**Run it.** Start playbooks from forms, answer approvals, follow runs and act on the records they touched.

![Overview](docs/images/station/04-overview.png)

## Tabs

| Tab | What people do there |
|---|---|
| **Use case health** | See every check and its state, re-check one or all, reopen the setup wizard, change the use cases. |
| **Overview** | Runs, success rate, failures, typical duration and waiting approvals for 7 or 14 days, run outcomes by day, what needs attention, schedules and an activity heatmap. A pack can add its own counts, buttons and next steps per use case. |
| **Settings** | Change the values of each playbook's `Configuration` step in a form. Saving asks first, writes only those values and reads them back. A setting shared by several playbooks is one field. |
| **Actions** | Start the collection's active manual playbooks, with their start forms. |
| **Runs** | Status, trigger, duration, failed step and error of each run. Filter, open a run's steps and child runs, open the native log. |
| **Affected records** | The records each run worked on. Update a field on many, or run a playbook on many, with a result per row. Needs the playbook's debug option. |
| **Inputs** | Waiting manual inputs and approvals, including unassigned ones sent by email. Answer one or several together. |
| **History** | Who changed which setting, when, from what to what (FortiSOAR audit log). |

While they are open, Inputs refreshes every 10 seconds, Runs every 20 and Overview every 60.

## Health checks

Four kinds are made for you, the rest are declared by the pack ([fields and examples](docs/reference.md#checks)).

| Check | Passes when | What the widget offers when it fails |
|---|---|---|
| Connector has a configuration (automatic) | the connector is installed and has at least one | a link to the connector |
| Connector has a default (automatic) | exactly one configuration is the default, or the playbooks name theirs | **Set as default** |
| Connector healthcheck (automatic) | the connector reaches its service | a link to the connector |
| Use case is on (automatic) | all its playbooks and schedules are on | switching them on, with the plan shown first |
| `system_setting` | a system setting has the expected value | a link to the settings page |
| `record_exists` | enough records match | the declared fix |
| `setting_changed` | a playbook setting is no longer the example value | a jump to the field |
| `global_variable` | a global variable is set, or starts with a status such as `READY` | a field to type the value in, or the declared fix |
| `role_permission` | a role has the listed rights on a module | the declared fix |
| `connector_action` | a connector operation succeeds, or is refused when that is expected | the declared fix |
| `manual` | a person confirms it; name and time are saved | **I did it** |

A declared fix is a link or a setup playbook to run. A pass is trusted for five minutes in the same browser and then read
again; **Re-check** asks at once. The checks cover what the pack needs. They do not watch FortiSOAR itself (disk, services,
licence, queues).

The widget never creates credentials or connector configurations. It refuses to change a connector's default when a
secret came back masked.

## Setup wizard

1. It opens by itself while a check is failing, and hides the other tabs until setup is done. **Skip setup** warns, then
   opens them for that browser session.
2. **What do you want to set up?** A card and a switch per use case. Turning one on turns on what it requires.
3. **The plan**: how many playbooks and schedules go on or off. After **Turn these on**, every change is read back.
4. **One check per screen**, grouped by product, each with its fix. Any check can be skipped for now.
5. **Summary**: what is on, what is off, and what the connector administrator, box administrator, playbook editor and
   operator each still have to do.

Once setup has been finished in a browser, a check that fails later shows a banner and leaves the other tabs open.
A pack with no use cases goes straight to the checks and ends at **Ready**, which offers to run a manual playbook with the
word "test" in its name.

## Give your own pack a panel

1. Point the widget at one or more playbook collections. Actions, Runs, Inputs and History need nothing else.
2. Declare what the pack needs in a [`_readiness` declaration](docs/reference.md), starting from
   [examples/starter.readiness.json](examples/starter.readiness.json).
3. Follow the [tutorial](docs/tutorial-space-station.md), which tours a sample pack with pictures.

Working with an AI agent? Give it [skills/playbook-control-panel/SKILL.md](skills/playbook-control-panel/SKILL.md).

## Typed settings

Any playbook with a `set_variable` step named `Configuration` works; its values show as text
fields. Playbooks built with [fsr-playbook-framework](https://github.com/ftnt-dspille/fsr-playbook-framework)
can declare a `settings:` block (kinds, ranges, options, help text, `visible_when`). The compiler
stores it on the box as a `_settings_schema` variable, which this widget reads. Jinja-valued
settings are shown read-only. Keys starting with `_` are never shown or written.

When a playbook is also kept as YAML, `fsrpb push` refuses to overwrite values changed from this
page and `fsrpb pull-settings` brings them back into the YAML.

## Permissions

Saving settings, confirming a check, typing a global variable and switching use cases need permission to update playbooks.
Setting a connector's default needs permission to update connectors. Bulk record updates and input answers run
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
