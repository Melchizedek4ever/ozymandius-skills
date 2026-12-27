# Editing, Schema Pinning, Media Uploads & Branch Lifecycle

New users and contributor agents never write directly to Public Spaces. Every edit starts on a private draft branch forked from the target Space or Workspace.

For entity page **Markdown `text_block`s**, ordered `blocks` / `tabs`, content-addressed assets (`image`, `video`, `audio`, `file`), `focal_x` / `focal_y` framing qualifiers, and **Data Blocks**, see [blocks.md](./blocks.md).

## 1. Branch Lifecycle Tools

- **Fork:** `fork_branch(spaceId, name)` — creates a zero-copy personal draft branch (up to 8 active per user/space; `key` is optional unless retrying).
- **Apply edits:** `apply_edit(branchId, edit, key?)` — accepts `geo-edit/v1` with canonical `snake_case` pin names or Space schema names (see [ids.md](./ids.md) for the offline UUIDv4 lookup table; never hardcode schema UUIDs in requests). Per-edit caps: **128 entities**, **1,024 intents**, **64 preconditions**.
- **Inspect changes:**
  - `get_branch(branchId)` — metadata, base chain, head version.
  - `get_branch_diff(branchId)` — schema-resolved entity/statement diff.
  - `preview_branch(branchId, maxEntities?)` — full merged view (existing + proposed values, resolved names, cross-space targets, images, citations) as users and reviewers see it.
- **Validate:** `validate_branch(branchId, bountyId?, checkUrls?)` — deterministic & bounty-aware QA checks.
- **Maintain / cleanup:** `rebase_branch(branchId, policy?)`, `discard_branch(branchId)`, `delete_branch(branchId)`.
- **Propose:** `propose_changes(branchId, name, description, bountyId?, agent?, model?)` — auto-seals open drafts (no separate `save_branch` needed) and opens the Space Edit.

## 2. Identities, Authorship & Deduplication

- All entity, type, property, branch, and idempotency IDs are opaque random UUIDv4s (32 lowercase hex, no dashes). **Never** hash external IDs into synthetic UUIDs.
- **Always `search()` before creating:** if a real-world entity already exists in Geo, reuse its existing 32-hex EntityId directly in edits and Reference edges instead of creating duplicate stubs.
- For genuinely new entities, use `"$handle"` keys inside `entities` (Relay mints fresh random UUIDv4s) and store external identifiers (`wikidata_id`, `doi`, `isbn`, `ror_id`) as indexed literal properties.
- **Attribution vs edit authorship:** use `authors` on entities for creators of works/photos/articles, and `sources` for citations; protocol-level `Edit.authors` records who submitted the graph Edit.
- Use `sys.SameAs`, `sys.PossibleMatch`, and `sys.DistinctFrom` for reconciliation.

## 3. Schema Pinning (`sys.SchemaImport` + `sys.SchemaImportVersion`)

Spaces declare and version-pin their governing schema on the **Space self-entity (`entityId == spaceId`)**. Read the current sealed `headSeq` of `ontology` via `list_versions` (`>= 752` at the v1.0 freeze; see [ids.md](./ids.md)) and pin that exact integer in `sys.SchemaImportVersion` so the Space's schema never drifts silently:

```json
{
  "format": "geo-edit/v1",
  "entities": {
    "<space-id>": {
      "statements": [
        {
          "property": "sys.SchemaImport",
          "op": "add",
          "target": "ontology",
          "qualifiers": [
            {
              "property": "sys.SchemaImportVersion",
              "value": 752,
              "valueType": "integer"
            }
          ]
        }
      ]
    }
  }
}
```

- Always include `sys.SchemaImportVersion` (`>= 752`) so GeoDB binds the import as a deterministic `SchemaOnly` slot at that exact sealed `VersionSeq` rather than floating at head.
- Publishing a Branch into Public Space `P` evaluates conformance against `SchemaCatalog(P ∪ P.imports)`.
- Spaces and Workspaces may add local Types/Properties alongside their pinned `Ontology` import and align them via `sys.SubtypeOf`, `sys.SubpropertyOf`, and `sys.EquivalentProperty` (`SubtypeOf` depth `<= 8`, property closure `<= 24`).

## 4. Critical Statement Op Rules (`apply_edit`)

Read carefully to avoid accidental data loss when patching existing entities:

- **Default `"op"` is `"set"`**, which **replaces every existing value** on that property. Never send two default statements for the same property in one edit (only the last survives).
- **Use `"op": "add"`** to append a value, relation link, block, or citation to a multi-value property without overwriting existing values.
- **Removing one statement from a multi-value property:** pass **both** `"remove": true` **and** `"statementId": "<32-hex statementId>"` (from `fetch` / `preview_branch`). **Never** send `"remove": true` without `"statementId"` on a multi-value property — omitting `statementId` compiles to `unset` and wipes every existing value on that property.
- **Explicit clear / delete:** use `"op": "unset"` on a statement to intentionally clear all values of a property, or `"delete": true` on an entity object to delete that entity.
- **Ordering (`"position"`):** any statement (`blocks`, `tabs`, `collection_item`, `column`) may carry an optional `"position"` string of printable ASCII (`0x20..=0x7E`, 1–64 bytes, e.g. `"a0"`, `"a1"`, `"a0V"`) for lexicographic sibling ordering.
- **Qualifiers (`"qualifiers"`):** attach `sources`, `focal_x` / `focal_y`, roles, or temporal bounds (`sys.ValidFrom`, `sys.ValidUntil`) to any statement via `"qualifiers": [ ... ]` targeting that statement's ID.

## 5. Supported `valueType` Values

| `valueType` (aliases)  | JSON `value` shape                            | Notes                                                             |
| ---------------------- | --------------------------------------------- | ----------------------------------------------------------------- |
| `text` / `url`         | `"string"`                                    | Valid UTF-8 text or URL                                           |
| `boolean` / `bool`     | `true` / `false`                              |                                                                   |
| `integer` / `int`      | `42` or `"-9007199254740993"`                 | Exact integer (string form for > 53-bit integers)                 |
| `decimal` / `number`   | `"3.14"` or `3.14`                            | Exact decimal (string form avoids float rounding)                 |
| `reference` / `entity` | `"<32-hex-entity-id>"` or `"$handle"`         | Shorthand: use `"target": "<id-or-$handle>"` instead of `value`   |
| `date`                 | `"YYYY"`, `"YYYY-MM"`, or `"YYYY-MM-DD"`      | Precision-preserving calendar date (`0`, `1`, or `2`)             |
| `instant`              | `{ "seconds": 1700000000, "nanoseconds": 0 }` | Exact UTC timestamp (`nanoseconds` optional, `0..999999999`)      |
| `point`                | `{ "lat": 48.8584, "lon": 2.2945 }`           | WGS-84 coordinates (`latitude`/`longitude` aliases also accepted) |
| `content`              | `"<64-hex-blake3>"`                           | 32-byte BLAKE3 content digest (used on `content` for assets)      |

## 6. `geo-edit/v1` Example

```json
{
  "format": "geo-edit/v1",
  "entities": {
    "$photo": {
      "types": ["image"],
      "name": "Observatory dome at dusk",
      "statements": [
        { "property": "content", "value": "<64-hex-blake3>", "valueType": "content" },
        { "property": "authors", "op": "add", "target": "<32-hex-photographer-id>" }
      ]
    },
    "$overview": {
      "types": ["text_block"],
      "statements": [
        {
          "property": "markdown_content",
          "value": "## Overview\n\nHigh-altitude optical observatory operating since 1974.",
          "valueType": "text"
        }
      ]
    },
    "$item": {
      "types": ["observatory"],
      "name": "Example Observatory",
      "description": "High-altitude optical observatory operating since 1974.",
      "statements": [
        {
          "property": "cover",
          "target": "$photo",
          "qualifiers": [
            { "property": "focal_x", "value": "0.5", "valueType": "decimal" },
            { "property": "focal_y", "value": "0.3", "valueType": "decimal" }
          ]
        },
        {
          "property": "founded",
          "value": "1974",
          "valueType": "date",
          "qualifiers": [
            {
              "property": "sources",
              "op": "add",
              "value": "https://example.org/history",
              "valueType": "url"
            }
          ]
        },
        {
          "property": "coordinates",
          "value": { "lat": 19.8207, "lon": -155.4681 },
          "valueType": "point"
        },
        { "property": "blocks", "op": "add", "target": "$overview", "position": "a0" },
        { "property": "blocks", "op": "add", "target": "$photo", "position": "a1" }
      ]
    },
    "<32-hex-existing-entity-id>": {
      "statements": [
        {
          "property": "<multi_value_property>",
          "op": "add",
          "target": "<32-hex-target-entity-id>"
        },
        {
          "property": "<property_pin>",
          "remove": true,
          "statementId": "<statement-id>"
        }
      ]
    }
  },
  "when": {
    "expectedHead": 12,
    "checks": [
      {
        "entity": "<32-hex-existing-entity-id>",
        "property": "cover",
        "unassigned": true
      }
    ]
  }
}
```

`"when"` is optional and enforces optimistic concurrency: `expectedHead` checks the branch head sequence, and `checks` can assert `{ "entity", "property", "unassigned": true }`, `{ "entity", "property", "equals": ... }`, or `{ "statementId", "active": true | false }`.

## 7. Uploading Content-Addressed Blobs

Never attach third-party hotlinks or store gateway URLs in graph state. Upload bytes to the content-addressed store and write the returned 64-hex BLAKE3 digest to `content` (`valueType: "content"`). At read time, Relays and clients resolve `content` through the blob gateway (`https://f.geobrowser.io/<blake3>`).

- **Preferred:** compute the 64-hex BLAKE3-256 hash and exact byte size, call MCP `presign_file(blake3, size, contentType)`, and `PUT` the bytes to the returned URL. That request needs no Geo token. Works up to 100 MiB.
- **Small files only:** `POST https://relay.geobrowser.io/v1/files/upload`. Send it from code that reads the token itself. Never put the token on a command line, where error messages and process lists can expose it. Geo's documents disagree on the size limit (1 MiB or 10 MiB), so use `presign_file` if in doubt.

## 8. Workspaces & Personal Space Errors

- Workspaces have two visibilities: `"private"` (default for drafts; solo or invite-only) or `"public"`. Create drafts as `"private"` unless the user explicitly asks for `"public"`.
- If `apply_edit` fails with `forbidden_action` and field `"identity_link"`, the user's connected account does not yet have a linked Geo Personal Space. Ask them to open `https://geobrowser.io/profile` to finish setting up their Personal Space (or switch to the email that owns their existing Geo account at `https://geobrowser.io/settings`) and reconnect.
