---
name: playbook-control-panel
description: Give a FortiSOAR playbook collection or solution pack a polished operator page with the Playbook Control Panel widget - a setup wizard, health checks, an Overview, start forms, runs and approvals. Use when asked to make a pack or collection look good, easy to set up or easy to run, to add a setup wizard or health checks, or when a Playbook Control Panel tile is empty or shows "No readiness checks are declared".
---

# Playbook Control Panel

The widget builds the page from the playbooks. Your work is the playbooks' own wording and one JSON declaration.
Fields and values: `docs/reference.md` in the widget repository (github.com/ftnt-dspille/playbook-control-panel).

## Steps

1. **Tidy the playbooks.** The page shows them as they are, so for every active manual playbook:
   - a name that reads as an action, with no numbering or "v2"
   - a start button label that says what happens ("Release a hatch"): it is the heading of the card
   - a one-sentence description
   - labels, help and defaults on the start inputs
   - debug on, if its records should show under Affected records
   - playbooks nobody should start by hand: not active, or not on a manual trigger, because every active manual one gets a card
2. **Write the declaration.** Start from `examples/starter.readiness.json`.
   - One use case per outcome a person would choose, two to five in all. `label` is the outcome, `summary` one sentence.
   - Give every use case an `overview` with two or three next steps that open a tab, and two to five counts of the records its playbooks
     create or change. If they touch no records, leave `metrics` out and give the playbooks as `actions` buttons. Do not invent a count.
   - Use tone `warn` or `bad` only for counts that should be zero. At 0 the number stays plain.
   - Use one-letter ids (`A`, `B`): the card shows the id in a small round badge, so a word does not fit.
   - Tag checks and connectors with `useCase`, so people are asked only for what they chose.
3. **Pick the cheapest check that proves the point.** Connector checks are automatic for each listed connector. Use
   `manual` only for what cannot be read. Give each check a `help` that says where to click, and a `fix` where one exists.
4. **Put it on the box.** With fsrpb 0.14.14 or later (`pip show fsr-playbooks`), put the declaration in the YAML's
   `readiness:` block, without `v`. It names mistakes and survives a republish. Upgrade an older version first. It takes the
   same fields as the JSON, with two exceptions in 0.14.14: a connector takes only `name` and `useCase` (the compiler reads
   its version and configurations from the steps), and a use case's `createSchedules` is rejected, so a pack that needs it
   writes the JSON instead. The collection needs a `Configuration` step to carry the block.
   Without fsrpb, write the JSON as the `_readiness` variable on one `Configuration` step,
   read it back, and do it again after every republish.
5. **Place the tile.** Give it a full-width row at the top of its own dashboard. `widget_config_fields` reports no required
   settings, but a tile without `collections` is empty. Set `collections`, `panelTitle`, `panels` and `dashboardBlocks` as in the
   reference, section 6.
6. **Check it as a first-time user.** Open the dashboard in a fresh browser profile.
   - The number of checks equals your list. A misspelled `kind` disappears without a message.
   - Walk the wizard to the Summary, run one action, and open every tab.
   - Make one check fail on purpose and confirm that it says what to do.

## Do not

- Do not rely on a solution pack to bring the widget: Content Hub leaves a bundled widget out. Say to install it first.
- Do not invent connector configurations or credentials. The widget links to the page where a person adds them.
- Do not turn use cases, playbooks or schedules on for someone on a shared box without their yes.
- Do not call it done from the saved tile. Look at the rendered page.
