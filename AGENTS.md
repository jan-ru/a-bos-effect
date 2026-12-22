# AGENTS.md

<!-- shared: generated from jan-ru/control-tower docs/policies/agents.md; edit it there, not here -->
These rules hold in every jan-ru repository. They are a floor: this repository's own rules, below this block, may be
stricter but never weaker. Where a rule has a source, it cites it; read it there when a case is unclear.

1. **Changes follow the [change procedure](https://github.com/jan-ru/control-tower/blob/main/docs/procedures/change.md).**
   Working documents (designs and plans) go in `docs/designs/`, never `docs/superpowers/`, and are removed in the build
   pull request before it is merged.
2. **Plans run subagent-driven.** Once an implementation plan is written and committed, start it with
   superpowers:subagent-driven-development; do not offer the "subagent-driven or inline" choice. Run a plan inline
   only when the owner asks. An agent without those skills skips this rule.
3. **Work on a branch and open a pull request; only the owner merges.** The only approvals given in advance are the
   [delegations](https://github.com/jan-ru/control-tower/blob/main/docs/policies/delegations.md). `gh pr merge --auto`
   is never used.
4. **Runtimes.** Node: LTS only, on the line the repository pins (`engines`, `.nvmrc`, CI, `@types/node`), and never a
   Dependabot major bump of `@types/node` on its own. Python: 3.14 or newer, and never a pin lowered below 3.14.
   Changing a line is one pull request that moves every pin together. A repository still on an older version is
   reported, not worked around.
5. **Every tracked file belongs to a feature in `features.toml`, and a spec says what the code does now:** present
   tense, each statement ending in the tests that prove it, or `untested`
   ([ADR-0016](https://github.com/jan-ru/control-tower/blob/main/docs/adr/0016-feature-registry.md)).
6. **A new convention binds new code only.** Existing code is brought under it when it is changed for another reason;
   a pull request whose only motive is conformance is not opened
   ([ADR-0045](https://github.com/jan-ru/control-tower/blob/main/docs/adr/0045-every-agents-md-carries-the-shared-rules.md)).
7. **A changed decision is a new ADR that supersedes the old one,** never an edit to it; the superseded ADR is kept
   for its reasoning ([ADR-0045](https://github.com/jan-ru/control-tower/blob/main/docs/adr/0045-every-agents-md-carries-the-shared-rules.md)).
8. **Every suppression or allowlist entry carries its reason:** a lint or type ignore, a scanner's false positive, an
   unused-dependency exception
   ([ADR-0045](https://github.com/jan-ru/control-tower/blob/main/docs/adr/0045-every-agents-md-carries-the-shared-rules.md)).
9. **Confidential and Secret information never enters a repository, a log or a printout**
   ([Information Protection Policy](https://github.com/jan-ru/control-tower/blob/main/docs/policies/information-protection.md)
   §4–5): personal data (names, email addresses, IBANs, students' and clients' data) as much as secrets. That holds for
   commits, branches, pull request and issue text, test fixtures (use made-up data) and allowlists, where a false
   positive's entry never contains a real value. A log shows a person only as a keyed hash. A leak is handled by §9:
   a secret is revoked at once, and the incident's issue never repeats the content.
10. **Nothing about the owner or a client goes to an outside service** unless the owner asks
    ([Information Protection Policy](https://github.com/jan-ru/control-tower/blob/main/docs/policies/information-protection.md)
    §7). Credentials come from Bitwarden through the owner: an agent never searches dotfiles, `.env` or token files for
    them, and hands the step that needs them to the owner.
11. **Read a file before overwriting it;** if it has content, edit it in place.
<!-- /shared -->

## This repository

See [README.md](README.md).
