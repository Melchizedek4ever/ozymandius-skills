# Content-Addressed Assets, Page Blocks, Markdown & Views (GRC-20)

Geo entity pages, tabs, and visual assets share one canonical GRC-20 vocabulary. Always use canonical `snake_case` pin names in `geo-edit/v1` requests (`apply_edit` resolves every pin below automatically). For the offline 32-hex UUIDv4 lookup table, see [ids.md](./ids.md).

## 1. Ordering Blocks with `blocks` + `position`

Attach blocks to any entity or `tab` using the `blocks` property:

- **Always use `"op": "add"`** when appending a block to an existing entity. The default `"set"` wipes every existing block on the page.
- **Set `"position"`** to order sibling blocks lexicographically (printable ASCII `0x20..=0x7E`, 1–64 bytes, e.g. `"a0"`, `"a1"`, `"a2"`). To insert between `"a0"` and `"a1"`, use a midpoint such as `"a0V"`.

## 2. Page, Tab & Prose Blocks

Use a `text_block` with `markdown_content` for portable Markdown prose, headings, lists, quotes, and code fences:

```json
{
  "format": "geo-edit/v1",
  "entities": {
    "$overview": {
      "types": ["text_block"],
      "statements": [
        {
          "property": "markdown_content",
          "value": "## Overview\n\nFounded in 1995, this research center publishes open climate datasets.",
          "valueType": "text"
        },
        {
          "property": "mentions",
          "op": "add",
          "target": "<mentioned-entity-id>"
        }
      ]
    },
    "$milestones": {
      "types": ["text_block"],
      "statements": [
        {
          "property": "markdown_content",
          "value": "### Key Milestones\n\n- **2018:** Released global ocean temperature series.\n- **2024:** Published records on Geo.",
          "valueType": "text"
        }
      ]
    },
    "<parent-entity-id>": {
      "statements": [
        { "property": "blocks", "op": "add", "target": "$overview", "position": "a0" },
        { "property": "blocks", "op": "add", "target": "$milestones", "position": "a1" }
      ]
    }
  }
}
```

| Pin                | Kind      | Role                                                                 |
| ------------------ | --------- | -------------------------------------------------------------------- |
| `blocks`           | Reference | Positioned reference from an entity or tab to ordered block entities |
| `tabs`             | Reference | Positioned reference from an entity to ordered tab page entities     |
| `page`             | Type      | Standalone page or tab page entity class                             |
| `tab`              | Type      | Tab entity class attached via `tabs`                                 |
| `template`         | Reference | Reference from a type or entity to a template page entity            |
| `text_block`       | Type      | Portable Markdown text block entity class                            |
| `markdown_content` | `text`    | Portable Markdown body on a `text_block`                             |
| `mentions`         | Reference | Inline entity mention references (indexed backlinks)                 |

## 3. Content-Addressed Assets (`image`, `video`, `audio`, `file`)

Every visual or downloadable asset is a first-class entity addressed strictly by its **32-byte BLAKE3 `content` digest** (`valueType: "content"`). Never store CDN URLs (such as `https://f.geobrowser.io/<blake3>`) in graph state — Relays and clients construct fetch URLs at read time from their configured blob origin (`https://f.geobrowser.io/<blake3>`) and verify bytes against the digest.

- **Presentation slots:** use `cover` for hero banners, card visuals, and `video` / `audio` posters; use `avatar` for 1:1 portraits and emblems.
- **Inline media:** link `image`, `video`, `audio`, or `file` entities directly via `blocks` + `position`.
- **Framing (`focal_x`, `focal_y`):** normalized `decimal` coordinates in `[0, 1]` with top-left origin (`0.5`, `0.5` default). Set the default on the `image` entity and override per viewport as **statement qualifiers** on `cover`, `avatar`, or `blocks` (`qualifier ?? image ?? 0.5`). Maps directly to CSS `object-position: (focal_x*100)% (focal_y*100)%`.
- **Intrinsic metadata:** `mime_type`, `byte_size`, `width`, `height`, and `duration_ms` are auto-populated by the upload/ingest pipeline and optional in manual edits.
- **Attribution & captions:** use `authors` for creators, `sources` for provenance, `name` for alt text/title, and `description` for captions.

```json
{
  "format": "geo-edit/v1",
  "entities": {
    "$photo": {
      "types": ["image"],
      "name": "Observatory dome at dusk",
      "statements": [
        { "property": "content", "value": "<64-hex-blake3>", "valueType": "content" },
        { "property": "authors", "op": "add", "target": "<photographer-entity-id>" }
      ]
    },
    "<entity-id>": {
      "statements": [
        {
          "property": "cover",
          "target": "$photo",
          "qualifiers": [
            { "property": "focal_x", "value": "0.5", "valueType": "decimal" },
            { "property": "focal_y", "value": "0.3", "valueType": "decimal" }
          ]
        },
        { "property": "blocks", "op": "add", "target": "$photo", "position": "a1" }
      ]
    }
  }
}
```

| Pin           | Kind      | Role                                                              |
| ------------- | --------- | ----------------------------------------------------------------- |
| `image`       | Type      | Raster or vector image class                                      |
| `video`       | Type      | Video asset class (poster via `cover`)                            |
| `audio`       | Type      | Audio recording class (artwork via `cover`)                       |
| `file`        | Type      | PDF, dataset, archive, or file attachment class                   |
| `content`     | `content` | 32-byte BLAKE3 digest of the immutable blob bytes                 |
| `mime_type`   | `text`    | IANA MIME type (optional; auto-populated on upload)               |
| `byte_size`   | `integer` | Exact payload byte length (optional; auto-populated on upload)    |
| `width`       | `integer` | Pixel width for `image` / `video` (optional)                      |
| `height`      | `integer` | Pixel height for `image` / `video` (optional)                     |
| `duration_ms` | `integer` | Duration in milliseconds for `video` / `audio` (optional)         |
| `focal_x`     | `decimal` | Horizontal subject center in `[0, 1]` on `image` or qualifier     |
| `focal_y`     | `decimal` | Vertical subject center in `[0, 1]` on `image` or qualifier       |
| `cover`       | Reference | Wide hero/banner, card visual, and `video` / `audio` poster       |
| `avatar`      | Reference | 1:1 portrait or emblem (`person`, `organization`, `space`)        |
| `authors`     | Reference | Creator(s) of a work, article, photo, video, or recording         |
| `sources`     | Reference | Citations & provenance (on entities or as statement `qualifiers`) |

## 4. Layout, Embeds, Bookmarks & Transclusion

| Pin                  | Kind | Role                                                                                                                                      |
| -------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `columns_block`      | Type | Multi-column container holding `column_slot` children via `blocks`                                                                        |
| `column_slot`        | Type | One column inside `columns_block` (optional `width_ratio` decimal in `(0, 1]`)                                                            |
| `entity_embed_block` | Type | Embedded entity card (`target_entity`, optional `target_space`, `display_mode` = `link\|card\|preview\|properties\|expanded`)             |
| `bookmark_block`     | Type | Web bookmark/embed (`bookmark_url`, optional `bookmark_site_name`, `bookmark_favicon_url`, `embed_mode` = `card\|iframe`)                 |
| `block_ref`          | Type | Reorder-safe transclusion wrapper (`source_block`, optional `active_view_override`, `page_size_override`, `read_only`, `canonical_owner`) |

## 5. Data Blocks, Collections, Views & Layouts

A `data_block` embeds a curated collection, live typed query, relation traversal, search, ranking, or ISO GQL result inside a page, paired with one or more switchable `view_class` entities.

| Pin                  | Kind      | Role                                                               |
| -------------------- | --------- | ------------------------------------------------------------------ |
| `data_block`         | Type      | Unified queryable/curated Data Block class                         |
| `collection_class`   | Type      | Curated manually ordered Collection class                          |
| `collection_item`    | Reference | Positioned reference to each member entity                         |
| `semantic_type`      | Reference | Target semantic Type of Collection / Query DataBlock members       |
| `data_source_kind`   | Reference | Reference to one of the 6 source kinds below                       |
| `view_class`         | Type      | View entity class                                                  |
| `view`               | Reference | Positioned reference from a DataBlock/Collection to each View      |
| `default_view`       | Reference | Reference to the initial default View                              |
| `view_layout`        | Reference | Reference from a View to its Layout descriptor (`layout_*`)        |
| `column`             | Reference | Positioned reference from a View to each displayed column Property |
| `dropdown`           | Reference | Positioned reference from a View to each filter dropdown Property  |
| `filter`             | `text`    | View `FilterGroup` JSON AST                                        |
| `sort`               | `text`    | View `SortSpec[]` JSON                                             |
| `presentation`       | `text`    | Layout-specific presentation JSON                                  |
| `page_size`          | `integer` | Default page size (`1..100`)                                       |
| `source_mode`        | `text`    | Scope mode (`local`, `explicit_spaces`, `topic`, etc.)             |
| `source_space`       | `text`    | Positioned SpaceId list for `explicit_spaces`                      |
| `source_composition` | `text`    | `"union"`, `"override"`, or `"intersect"`                          |

- **6 Source Kinds (`data_source_kind` `target` pins):**
  - `source_collection` (`collection_item` or `source_collection_ref`)
  - `source_query` (`semantic_type`, optional `include_subtypes`, `base_filter`)
  - `source_relation` (`relation_property`, `relation_direction`, `anchor_mode`, optional `anchor_entity`, `max_hops`, `include_edge_statements`)
  - `source_search` (`search_config`)
  - `source_ranking` (`ranking_config`)
  - `source_gql` (`gql_query`, optional `gql_params`)
- **13 View Layouts (`view_layout` `target` pins):** `layout_table`, `layout_list`, `layout_gallery`, `layout_bulleted_list`, `layout_explore`, `layout_pill`, `layout_board`, `layout_calendar`, `layout_timeline`, `layout_map`, `layout_chart`, `layout_metric`, `layout_graph`.
