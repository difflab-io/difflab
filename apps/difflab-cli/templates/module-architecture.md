# [Module name]: module architecture

## Overview

[State the module purpose, owned responsibility, boundary, and explicit non-goals.]

## Usage

[Show how callers invoke or configure this module using minimal CLI or code examples. State key defaults and entry points concisely.]

```sh
# [Minimal runnable example or caller invocation.]
```

## Design

### Components and Responsibilities

[Draw a Mermaid component diagram showing three explicit groups: module clients (upstream callers), this module (internal subcomponents), and module callees or core dependencies (downstream modules, providers, or external tools). Follow with terse bullets explaining each relationship.]

> @agent: replace placeholders with real callers, subcomponents, and callees

```mermaid
flowchart LR
    subgraph Clients["Module clients"]
        Caller["[Upstream CLI, handler, or sibling module]"]
    end

    subgraph Module["[Module name] ([source path])"]
        Core["[Primary responsibility or subcomponent]"]
    end

    subgraph Deps["Callees and core deps"]
        Dep["[Downstream module, provider, or external tool]"]
    end

    Caller --> Core
    Core --> Dep
```

- [Client A calls this module for this capability.]
- [Subcomponent B owns this responsibility.]
- [This module delegates this work to Dependency C.]

### Data and Control Flow (optional)

[Omit this subsection for thin single-step modules. Include a Mermaid flowchart or sequence diagram only when this module owns a multi-step pipeline, state transition, or rollback sequence.]

### Interfaces and Contracts

[Present public interfaces, function signatures, types, or schemas as syntax-highlighted code snippets, not Markdown tables. State key invariants concisely beneath the code block.]

```ts
// [Public interface, exported function signatures, or schema contract.]
```

## Implementation

[List owned source files, dependency direction, internal invariants, and extension points. Split into short subsections when multiple topics need separation.]

## References

- [Dedicated API reference for this module.]
- [Related module or system architecture document.]
- [Relevant ADR or user guide.]
