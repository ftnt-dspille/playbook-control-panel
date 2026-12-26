# Tutorial: the Space Station sample pack

This tutorial uses a small, made-up solution pack to show every part of the Playbook Control Panel, then shows how to
give your own solution pack and playbooks the same control panel. The pack needs no connector and no outside system.

The pack holds two playbook collections:

- **Station Ops**: pack setup, raise a fault alert, a self-test that fails on purpose, acknowledge fault, reset demo.
- **Station Crew Desk**: spacewalk request, oxygen ration, hatch release (each waits for a person) and a scheduled oxygen check.

## Install the sample

You need FortiSOAR 8.0.1 and permission to install widgets and solution packs. The sample needs no connector
and no module and adds alerts whose names start with `Station:`, so use a lab box.

1. Install the widget: download the newest `playbookControlPanel-<version>.tgz` from the
   [latest release](https://github.com/ftnt-dspille/playbook-control-panel/releases/latest) and upload it
   in **Content Hub**, **Manage**, **Widgets** (or install the widget from soarshelf).
2. Download [`space-station-control-room-sample-1.0.3.zip`](../examples/space-station-control-room-sample-1.0.3.zip)
   and import it as a solution pack (**Content Hub**, **Manage**, import a pack). From a script,
   `fsr.solution_packs.install_from_file("<zip>", wait=True)` in pyfsr does the same.
3. Open **Dashboards** and choose **Station Control Room**. The setup wizard opens first. Choose the use cases and
   press **Turn these on**; the oxygen-check schedule stays off until then.
4. When you are done, run **Reset the demo** from Actions to delete the `Station:` alerts, and turn the use cases off
   in the wizard.

The pack is also listed on soarshelf as *Space Station Control Room sample*.

## Part 1: Tour of the panel

### 1. The setup wizard

The wizard opens on **What do you want to set up?**: one card per use case, a switch on each. Station operations is
on by default, Crew desk needs it, and the Telemetry link is off.

![Choosing use cases](images/station/01-choose.png)

Before anything changes, the wizard shows its plan: which playbooks and schedules it will turn on.

![The plan](images/station/01b-plan.png)

After **Turn these on** it reads every change back from the box. The oxygen check schedule is now enabled.

![The result](images/station/01c-turned-on.png)

The last screen lists what is on, what is off, and what a person still has to do.

![Summary](images/station/03-summary.png)

### 2. Overview

Counters come from record filters the pack declares (here, alerts whose name starts with `Station:`). Each use case
adds a short list of next steps that jump to a tab.

![Overview](images/station/04-overview.png)

### 3. Actions

Every playbook with a manual trigger on a module becomes a button. The start form is built from the playbook's own
inputs: here a dropdown, an IP address, text and a checkbox.

![Actions](images/station/05-actions.png)

Try: run **Raise a fault alert** with subsystem Airlock and a sensor address.

### 4. Runs

Run history from FortiSOAR's own log. The self-test fails on purpose, so there is a failed run to open and read: the
failed step and its error are on the row.

![Runs](images/station/06-runs.png)

### 5. Affected records

The records each run created or changed. Select several alerts and run **Acknowledge fault** on all of them at once.

![Records](images/station/07-records.png)

This tab reads results from the run log, so each playbook needs **debug mode on** (see Part 2).

### 6. Inputs

Playbooks that wait for a person land here. Each field is drawn from the manual input's own definition: dropdowns,
pick lists, record lookups, checkboxes, numbers, IP addresses. A required field blocks the answer until it is filled,
and a field with a visibility rule stays hidden until its condition holds. In **Ration oxygen** the message box
appears only when Level is Emergency; a hidden field is never sent.

![Inputs](images/station/08-inputs.png)
![A dropdown and a required field](images/station/08b-inputs-select-closed.png)

Tick several waiting rows (for example three **Hatch release** requests) to approve or deny them together; fields
the rows share appear once.

### 7. History

Who changed which setting, when, and from what to what, from FortiSOAR's audit log.

![History](images/station/09-history.png)

## Part 2: Use it on your own pack

### Step 1: put your playbooks in collections

The panel is pointed at one or more collections in its configuration. It reads the playbooks from FortiSOAR, so you
build them in the designer or from YAML as usual. Four things make a playbook show up well:

| You want | Do this in the playbook |
|---|---|
| A button on **Actions** | A manual start step on a module, with a button label. |
| A start form | Declare inputs on the start step; they become the form fields. |
| Values on **Settings** | A `set_variable` step named `Configuration`. Its values become a settings form. |
| Results on **Affected records** | Turn on the playbook's **debug** option. |

A start step with every kind of form field (from this pack):

```yaml
- name: Station - Raise a fault alert
  debug: true
  parameters: [subsystem, source_ip, note, drill]
  steps:
  - name: Start
    type: start
    module: alerts
    button_label: Raise a fault alert
    inputs:
    - {name: subsystem, kind: select, label: Subsystem, options: [Airlock, Oxygen, Docking, Reactor], required: true}
    - {name: source_ip, kind: ipv4, label: Sensor address, required: true}
    - {name: note, kind: text, label: Note for the crew}
    - {name: drill, kind: checkbox, label: This is a drill}
    next: Raise
```

A manual input that asks an extra question only when needed:

```yaml
- name: Ration
  type: manual_input
  title: "Ration oxygen"
  inputs:
  - {name: level, kind: select, label: Level, options: [Normal, Reduced, Emergency], required: true}
  - name: broadcast
    kind: textarea
    label: Message to the crew
    visible_when: {field: level, eq: Emergency}
  options:
  - {display: Apply, primary: true, next: Log}
  - {display: Postpone, next: End}
```

### Step 2: declare what the pack needs (`_readiness`)

Every field, check kind and overview block is listed in the [reference](reference.md).

The setup wizard, health checks and overview all come from one JSON declaration kept on the `Configuration` step of
one "home" playbook (here **Station - Pack setup**). Start from `examples/noc-policy-request.readiness.json` or this
shape:

```json
{
  "v": 1,
  "useCases": [
    {"id": "A", "label": "Station operations", "summary": "One sentence a person understands.",
     "default": "on", "requires": [],
     "playbooks": ["collection:Station Ops"], "schedules": [],
     "overview": {"metrics": [{"label": "Station alerts", "module": "alerts",
                  "filters": [{"field": "name", "operator": "like", "value": "Station:%"}]}],
                  "steps": [{"title": "Raise a fault", "text": "Run it from Actions.", "tab": "actions"}]}},
    {"id": "B", "label": "Crew desk", "default": "on", "requires": ["A"],
     "playbooks": ["collection:Station Crew Desk"],
     "schedules": ["Station oxygen check (every 15 min)"]}
  ],
  "checks": [
    {"id": "full-app", "kind": "role_permission", "role": "Full App Permissions", "module": "alerts",
     "grants": ["create", "read", "update", "delete", "execute"], "useCase": ["A", "B"],
     "label": "Full App Permissions can work Alerts"},
    {"id": "crew", "kind": "manual", "label": "The crew roster is reviewed", "useCase": "B"}
  ]
}
```

Rules worth knowing:

- `playbooks` takes a playbook name or `collection:<name>`; turning a use case on or off switches those playbooks and
  schedules, always after showing the plan and reading the result back.
- `requires` is enforced both ways: turning B on turns A on, turning A off turns B off.
- A check or connector with `useCase` counts only when that use case is chosen. One with no tag always counts.
- Check kinds include `connector_action`, `global_variable`, `role_permission`, `record_exists`, `system_setting`,
  `setting_changed` and `manual`. The widget never creates credentials; it can only mark an existing connector
  configuration as default or run a setup playbook you named.
- If you write the pack in fsr-playbook-framework YAML, use the compiler's `readiness:` block. Use cases, `global_variable`
  and `role_permission` need `fsr-playbooks` 0.14.14 or later.

With the `readiness:` block, `fsrpb push` puts the declaration on the box for you, every time. Without it, write the JSON
onto the home playbook's `Configuration` step as the `_readiness` variable. Republishing the collection overwrites it, so
keep the JSON in your repo, write it again after each publish and read it back.

### Step 3: add the widget to a dashboard

1. Install the widget (Content Hub, or deploy the package).
2. Edit a dashboard, add **Playbook Control Panel**, and in its settings tick your collection(s). The panel finds the declaration on
   whichever playbook's `Configuration` step carries it.
3. Open the dashboard. The panel shows readiness first; run the wizard once.

### Step 4: check it like a user would

- Run each action once and read the Runs and Affected records tabs.
- Leave a playbook waiting and answer it from Inputs, including a required field and a conditional one.
- Turn a use case off and on, and confirm the plan and read-back match what you expected.
- Run a negative case: a playbook that fails on purpose (like the self-test) shows the failure where operators will
  look for it.

## Appendix: the pack's playbooks

| Collection | Playbook | Shows |
|---|---|---|
| Station Ops | Pack setup | Home playbook that carries `_readiness` and the Configuration step |
| Station Ops | Raise a fault alert | Every start-form field type |
| Station Ops | Self-test (fails on purpose) | A failed run on the Runs tab |
| Station Ops | Acknowledge fault | Bulk action from Affected records |
| Station Ops | Reset demo | Cleans up every `Station:` alert |
| Station Crew Desk | Spacewalk request | Approval with a required reason |
| Station Crew Desk | Oxygen ration | Conditional field |
| Station Crew Desk | Hatch release | Several waiting inputs answered together |
| Station Crew Desk | Oxygen check | Scheduled playbook that raises an alert on a decision |
