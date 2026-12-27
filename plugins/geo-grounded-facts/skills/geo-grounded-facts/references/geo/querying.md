# Querying the Geo Knowledge Graph

All read tools run through the Geo Relay MCP gateway (`https://relay.geobrowser.io/v1/mcp`) and resolve human-readable Type, Property, and Relation names automatically against cached Space schemas and the canonical Geo Ontology.

## Optimal 2-Turn Read Pattern

For domain exploration, avoid dumping full ontologies or paginating raw rows:

1. **Locate spaces and schemas in one call:**

   ```json
   {
     "name": "find_spaces",
     "arguments": {
       "query": "climate policy",
       "includeSchema": true,
       "schemaLimit": 3
     }
   }
   ```

   `find_spaces` returns matching public spaces along with their ranked observed types (with `entityCount`) and properties inline.

2. **Query directly with readable names via `query_gql`:**
   ```json
   {
     "name": "query_gql",
     "arguments": {
       "spaceId": "<32-hex-space-id>",
       "query": "MATCH (n:`Policy framework`) WHERE toLower(n.Name) CONTAINS $q RETURN n, n.Name AS name LIMIT 25",
       "params": { "q": "carbon" }
     }
   }
   ```

## Tool Selection Guide

| Need                                 | Tool                   | Key Arguments                                                                                              |
| ------------------------------------ | ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| Fast entity / topic lookup           | `search`               | `query`, optional `spaceId`, `limit` (1–50). Defaults to hybrid (lexical + vector) with hydrated cards.    |
| Find relevant spaces (+ schemas)     | `find_spaces`          | `query`, `includeSchema: true`, `limit` (1–100), `schemaLimit` (1–5).                                      |
| List workspaces or public spaces     | `list_spaces`          | `scope`: `"public"`, `"workspace"`, or `"all"`.                                                            |
| Inspect a space or one type's schema | `get_space_schema`     | `spaceId`, optional `typeId` (32-hex ID **or** type name), optional `full: true`.                          |
| Filter, sort, join, or aggregate     | `query_gql`            | `spaceId` or `spaceIds` (1–16), `query`, optional `params`.                                                |
| Nested 1:N entity + relation dossier | `query_geoql`          | `spaceId` or `spaceIds` (1–16), `doc`, optional `params`.                                                  |
| Hydrate 1–10 entities in one space   | `fetch`                | `spaceId`, `entityId` or `entityIds` (1–10). Returns structured statements + backlinks.                    |
| Hydrate 1–50 entities across spaces  | `fetch_entities_batch` | `entityIds` (1–50), `spaceId` or `spaceIds` (1–16) in 1 federated RTT.                                     |
| Unfiltered paging of one type        | `query_rows`           | `spaceId`, `typeId`, `limit` (1–50), `cursor`, `select`. Prefer `query_gql` whenever filtering or sorting. |
| Canonical Ontology directory         | `get_ontology`         | Optional `query`, `type` / `typeId`, `offset`, `limit` (up to 600). Call only on demand.                   |

## ISO GQL Tips (`query_gql`)

- **Case-insensitive matching:** always use `toLower(...)`, **not** `LOWER(...)`.
- **Spaced names:** wrap multi-word type, edge, and property names in backticks:
  - Node label: ``(n:`Relationship framework`)``
  - Property: `` n.`Best for` ``
  - Edge / relation: `[:Developer]` or ``[:`Related to`]``
- **Federated queries:** pass `spaceIds: ["<spaceA>", "<spaceB>"]` (up to 16 spaces) to query across a unified graph union in one call.
- **Supported clauses:** `MATCH`, `OPTIONAL MATCH`, `WHERE`, `ORDER BY`, `LIMIT`, and aggregations `count`, `sum`, `avg`, `min`, `max`, `collect`.
- **Parameters:** bind untrusted user input via `$param` in `params` instead of interpolating strings into `query`.

## Schema & Provenance Inspection

- Call `get_space_schema(spaceId, typeId: "Restaurant")` before writing or querying unfamiliar properties — it returns declared, Ontology-inherited, and observed properties along with canonical IDs, `valueType`s, and permitted `targetTypes`.
- Use `list_versions(spaceId)` and `get_version_diff(spaceId, versionSeq)` to inspect sealed history of a space or entity.
