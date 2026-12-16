# Core concepts

- Status: draft
- Owner: Difflab
- Date: 2026-12-03
- Related ADRs: [links, if any]

## Summary

Difflab supports agent-friendly human-first SWE. Everything must allow leveraging agents, without sacrificing UX, comprehensibility, editability or document/code native workflows.

## Problem and Evidence

There's a wide variety of processes and knowledge work essential to software development. Most platforms address this in a piecemeal fashion:

- Issue trackers are only concerned with issues
- VCS is only concerned with git repos
- Wikis are only concerned with documentation

Over time, platforms try to absorb each others functionalities, but the taxonomy or existing product can stand in the way. For instance, GitLab issues are incredibly clunky as are GitHub wikis. Linear is incorporating code review, but its limited, and the wiki story is weak and cos exist on ephemeral projects which are primarily for task management.

In the long term, Difflab needs to do all the above, but in the short term, establishing the right conceptual foundation/taxonomy is vital. It's possible this demands mulitple product surfaces which integrate with each other, but even this doesn't sidestep the taxonomy issue.

## Users and Use Cases

- Engineers
  - Manage work while communicating progress to stakeholders
  - Orchestrate agents
  - See project status over time and project completion dates
  - Maintain knowledge-bases for effective collaboration
- Product/Designers
  - Communicate product specifications and PRDs
  - Track defects, experiments, etc.
  - Plan and track product release

## Goals

- Enable a unified workspace that brings together issue management, knowledge management and eventually code management
- Enable agentic workflows and autonomous loops, with high observability
- Incorporate product management or integrate with complimentary surfaces which do
- Offer agent orchestration or integration with BYO agent capacities

## Non-Goals

- Infrastructure, gitops
- Experimentation support

## Proposed Experience

### Taxonomy

```mermaid
flowchart TD
  Org["Organization (unique handle, SSO, top-level boundary)"]
  Org --> Team["Team (default org team + custom teams)"]
  Org --> WS["Workspace (groups repos, docs, wikis, plans, reviews, flows)"]
  User["User (auth identity)"] --> Org
  User --> Team
  WS --> Repo["Repository (apps, libs, docs, wikis)"]
  WS --> Knowledge["Docs, Wikis, Designs"]
  WS --> Workflows["Plans, Reviews, Flows"]
  WS -.->|"future"| Proj["Project (Linear-style task grouping)"]
  Proj -.-> Task["Task"]
```

- **Organization** - Top-level ownership, billing, and SSO boundary that groups all of an organization's work. Every user who signs up gets an organization and defines a unique organization name and handle (slug).
- **User** - An authenticated person who belongs to one or more organizations and teams.
- **Agent (Executor)** - A first-class non-human principal scoped to an organization or team (`difflab-bot` / `difflab-io` for Difflab-hosted event-driven remote and local-sandbox flows, plus managed cloud agents such as Grok Build, Claude Code, Antigravity / Jules, Codex, and Cursor), with distinct credentials, audit identity, and permissions rather than impersonating a human user.
- **Harness** - The coding-agent runtime executing steps on a workstation or sandbox (such as `agy`, `claude-code`, `codex`, `cursor`, `opencode`, `pi`, or `grok-build`). Harnesses and models are execution tooling—never flow owners; flows are owned either by the individual user who planned, copiloted, or steered them, or by the team that owns the flow when autonomously launched.
- **Team** - A group of users (and in the future, agents) inside an organization. Every organization starts with an org-level default team and can add more teams to drive future work assignments and visibility.
- **Workspace** - The core grouping unit inside an organization (formerly called Project). A workspace groups repositories, docs, wikis, plans, reviews, and Difflab flow runs. In the future, workspaces also host project management.
- **Repository** - A Git repository inside a workspace containing one or more apps, libraries, docs, or wikis. Most Difflab artifacts are Git-backed.
- **App** - A web app, desktop app, or CLI inside a repository.
- **Library** - A shared code package inside a repository.
- **Wiki** - A workspace- or team-scoped knowledge base of practices, guides, and runbooks.
- **Doc** - App- or library-scoped documentation partitioned for private or public audiences.
- **Design** - A workspace-scoped prototype or design note with linked visual assets.
- **Project (Future)** - A Linear-style unit of project management inside a workspace that groups tasks and deliverables for estimation and burndowns. Reserving "Project" for task grouping is why the top-level work container is named **Workspace**.
- **Initiative (Future)** - Groups projects across one or more workspaces and teams, and may nest other initiatives at the team or organization level.
- **Task (Future)** - A single work item with statuses shown on Kanban boards. May have sub-tasks.

### Online & Offline

Difflab users can run `difflab` as a standalone local-first tool backed by local SQLite (`$DIFFLAB_HOME/local.sqlite`), or sign into a Difflab organization on a hosted or self-hosted server backed by PostgreSQL.

When operating offline, a local database stores workspaces and Git remote links under an implicit `local` organization alongside `~/.difflab/workspaces/<WORKSPACE_KEY>/<repo-slug>`. Local-only users never need to define an organization or team, and local mode hides all organization and team UI. Users create workspaces with the CLI, MCP, or local web UI, and link repositories via `difflab.yaml` (`schemaVersion: 2`). Because `difflab.yaml` and `~/.difflab/workspaces/<WORKSPACE_KEY>/<repo-slug>` are org-agnostic, a local user who later signs in and creates an organization can import their existing local workspaces and Git remote links into that organization without losing local data or re-initializing checkouts. Online mode replaces the local SQLite database with a remote PostgreSQL database and organization-scoped authentication so multiple users and agents collaborate safely.

### Knowledge management

In-repo docs and wikis power workspace knowledge management through peer `diffwiki` and `diffbook` apps. `diffwiki` maintains evolving, agent-updatable knowledge bases. Beyond documentation, Difflab aims to enforce workspace and app/lib ontologies (for example, shared architectural rules and module contracts). This capability is not yet designed.

### Planning, Review & workflows

Difflab provides iterative planning with annotation and revision history so teams and agents capture preferences over time. The same annotation workflow extends to local and remote code reviews. Organization-, team-, and workspace-scoped flows orchestrate repeatable agent and human steps tied to workspace standards.

The long-term goal is deep IDE integration so planning, review, and flows sit directly beside code editing.

### Project Management Needs To Work Without Native-Difflab Capabilities local-first

Project management is often entrenched in tools like Linear and Jira. Initially, Difflab links workspaces to external Linear projects or Jira epics before adding native Difflab projects and tasks inside workspaces.

## Requirements

## layout

These low-fidelity screens show the proposed layout, not final visual design.

- A top toolbar holds the workspace selector (plus organization selector in cloud mode; omitted in local mode), breadcrumbs, search, and contextual actions.
- An icon-only app bar on the far left switches between Home, Wikis, Tasks, Plans, Reviews, and Flows.
- App status appears beside the page title, below the toolbar.
- Apps with nested navigation have a contextual sidebar; Home and Tasks use that space for content instead.

### Wikis

The Wikis app has its own sidebar for navigating workspace and team wiki pages; search lives in the top toolbar. Selecting a page opens a readable document without losing the app bar or page tree. The page header can open a right sidebar for annotation threads.

![Wiki page and navigation](../../designs/prototypes/difflab-v0/snapshots/wikis.png)

### Workspace home

Every workspace has a full-width landing page, without a contextual sidebar. It links to wikis, tasks, active plans, reviews, and flows. A small graph maps repositories to the workspace's apps and libraries, with links to their docs. A workspace can have several components and repositories; the home page is not a second place to edit them.

![Workspace home](../../designs/prototypes/difflab-v0/snapshots/home.png)

### Plans

Within a workspace, the Plans app's contextual sidebar lists active plans first and completed plans below. Selecting a plan opens its content and revision context. The page header has Chat and Threads buttons that open a right sidebar for an agent conversation or anchored annotations. Users can annotate the plan without editing its source text just to leave feedback.

![Plans with annotation rail](../../designs/prototypes/difflab-v0/snapshots/plans.png)

### Reviews

Reviews use the same active-then-completed contextual sidebar pattern as Plans. A selected review shows code files in tabs and a diff for the selected file. Chat and Threads buttons in the page header open the agent conversation or code-line annotations in a right sidebar. Users can switch files without leaving the review.

![Code review with file tabs and annotations](../../designs/prototypes/difflab-v0/snapshots/reviews.png)

### Flows

Flows also separate active and completed runs in their contextual sidebar. The selected run's status appears beside its name in the page header. A flow shows a directed acyclic graph of tasks with live status per step and a log for the selected step. The diagram updates as work progresses; the log remains readable after completion.

![Flow with task graph and logs](../../designs/prototypes/difflab-v0/snapshots/flows.png)

### Tasks

Tasks show the current user's work for the selected workspace in a full-width Kanban board without a contextual sidebar. For now, each card links to its record in an external tracker such as Linear or Jira; the board does not claim to replace that tracker.

![My tasks in a Kanban board](../../designs/prototypes/difflab-v0/snapshots/tasks.png)

### CLI

All functionality shown above should be accessible via CLI and MCP. A user working in Claude, Codex, Cursor, or Pi should have their agents understand the Difflab workspace context and active plans, reviews, and flows. Some functionality like code review may also use a TUI or web/desktop app.

### AG UI / Chat (Reach)

Ideally the inverse relationship can be powered through AG UI.

### Agent Skills

Agent skills will be needed to enable working with Difflab MCP from various harnesses.

### Opt-Out Capable Product Metrics

This would allow knowing adoption, bugs, etc.

## Success Measures

### [User outcome or signal]

- Users can use all the flows above without issue
- Users can run multiple flows concurrently

### Metrics

- GitHub stars
- Github bugs/issues
- Product analytics

## Risks and Dependencies

- WIP

## Open Questions

- WIP

## Rollout

NA
