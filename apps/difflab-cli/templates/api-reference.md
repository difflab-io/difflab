# [Package, service, or CLI]: API reference

[State what this API covers, authentication or exit-code conventions, and stability guarantees in one or two sentences.]

```sh
# [Install, import, or base invocation snippet.]
```

## Quick index

- [Group 1]: [`entryA`](#entrya), [`entryB`](#entryb)
- [Group 2]: [`entryC`](#entryc)
- [Shared types and schemas](#shared-types-and-schemas)

---

## [Group 1]

### [`entryA`]

[State what this command, function, or endpoint does in one active sentence. Keep method and function signatures in syntax-highlighted code blocks, separate from parameter, flag, or field tables.]

```ts
// [Exact typed signature, CLI syntax, or HTTP method and route.]
```

| Parameter | Type     | Required / Default | Description                                    |
| --------- | -------- | ------------------ | ---------------------------------------------- |
| `paramA`  | `string` | Required           | [What it controls and any format constraints.] |
| `paramB`  | `number` | `30`               | [Optional setting and default behavior.]       |

Returns:

- [Concise return type, response payload shape, or stdout format.]

Example:

```console
$ [minimal realistic invocation]
[realistic trimmed output]
```

Errors:

- [Condition 1]: [Error class, HTTP status, or non-zero exit behavior and how to recover.]
- [Condition 2]: [Additional concrete failure boundary.]

---

## Shared types and schemas

[Group each struct, DTO, or manifest section under its own subheading. Show a minimal syntax-highlighted type or YAML example when helpful, followed by a clean field table.]

### `[TypeName]`

| Field    | Type      | Required / Default | Description                     |
| -------- | --------- | ------------------ | ------------------------------- |
| `fieldA` | `string`  | Required           | [Meaning and constraints.]      |
| `fieldB` | `boolean` | `false`            | [Meaning and default behavior.] |

## References

- [Architecture or module design document.]
- [Getting started or user guide.]
- [Related ADR or specification.]
