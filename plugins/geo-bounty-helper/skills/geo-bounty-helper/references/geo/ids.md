# Canonical IDs & Protocol Pins (GRC-20)

Authoritative 32-hex UUIDv4 lookup tables for GRC-20 system spaces, protocol atoms (`sys.*` / `geo.*`), page blocks, content-addressed assets, framing qualifiers (`focal_x`, `focal_y`), Data Blocks, source kinds, and view layouts.

> **Request / response rule:** Keep MCP requests (`apply_edit`, `get_space_schema`, `query_gql`) and user-facing responses free of raw 32-hex schema UUIDs. Write canonical `snake_case` pin names (or `sys.*` / Space schema names) in requests and let Relay resolve them against the Space's version-pinned schema (`sys.SchemaImport` + `sys.SchemaImportVersion`). Use this file strictly as a reference lookup table.

## 1. Canonical Public Spaces & Pinned Schema Version

| Pin        | Space        | 32-hex SpaceId                     | Baseline `VersionSeq` | Role                                                                                           |
| ---------- | ------------ | ---------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------- |
| `ontology` | Geo Ontology | `666b6cf365e248329359cb7393cca449` | `>= 752`              | Canonical Geo Ontology (`sys.SchemaImport` target; pin current `headSeq` from `list_versions`) |
| `root`     | Geo Root     | `a19c345ab9866679b001d7d2138d88a1` | —                     | Active public Space hierarchy root                                                             |
| `media`    | Media        | `35181ffd9c0f4283b5b1a120d5526eb2` | —                     | Shared deduplicated home for public content-addressed assets                                   |
| `bounties` | Geo Bounties | `aa04004b900b484cb095ec53614ed5f0` | —                     | Canonical Geo Bounties review workspace                                                        |

## 2. Core Protocol & Schema Atoms (`well_known` & `sys.*`)

| Pin / Symbol                       | 32-hex UUIDv4                      | Role                                                              |
| ---------------------------------- | ---------------------------------- | ----------------------------------------------------------------- |
| `types` / `sys.Type`               | `8f151ba4de204e3c9cb499ddf96f48f1` | Relation from an entity to its Type                               |
| `name` / `sys.Name`                | `a126ca530c8e48d5b88882c734c38935` | Entity display name (`Text`)                                      |
| `description` / `sys.Description`  | `9b1f76ff9711404c861e59dc3fa7d037` | Entity summary or asset caption (`Text`)                          |
| `properties` / `sys.Property`      | `01412f8381894ab1836565c7fd358cc1` | Relation from a Type to a Property it declares                    |
| `target_types` / `sys.TargetTypes` | `9eea393f17dd4971a62ea603e8bfec20` | Permitted target Type(s) of a Reference property                  |
| `value_type` / `sys.ValueType`     | `6d29d57849bb4959baf72cc696b1671a` | Declared scalar/reference data type of a Property                 |
| `type_entity` / `geo.Type`         | `e7d737c536764c609fa16aa64a8c90ad` | Meta-class that Type declarations are typed by                    |
| `property_entity` / `geo.Property` | `808a04ceb21c4d888ad12e240613e5ca` | Meta-class that Property declarations are typed by                |
| `space`                            | `362c1dbddc6444bba3c4652f38a642d7` | Canonical `Space` entity class (`entityId == spaceId`)            |
| `person` / `geo.Person`            | `7ed45f2bc48b419e8e4664d5ff680b0d` | Canonical `Person` entity class                                   |
| `sys.SchemaImport`                 | `44825dc42f944fe6bc5285ed2922e789` | Space self-entity reference to an imported schema Space           |
| `sys.SchemaImportVersion`          | `a863fb13e6194596ac001cbecb959fda` | Integer qualifier pinning the imported Space's exact `VersionSeq` |
| `sys.SubtypeOf`                    | `6a4f07e509ea42e89b297bf421caea6f` | Type specialization edge (`SubtypeOf` closure)                    |
| `sys.SubpropertyOf`                | `1d38a0e6447641b09863feebd4d9c0dd` | Property specialization edge                                      |
| `sys.EquivalentProperty`           | `ae43ed93179b4fad95589538784b4762` | Cross-space property equivalence edge                             |
| `sys.SameAs`                       | `fe53fbdccd424548919159cb73ca56c6` | Confirmed entity identity equivalence                             |
| `sys.PossibleMatch`                | `7fd14e87fcf3457ea02bd9a7b1464755` | Candidate entity duplicate awaiting curation                      |
| `sys.DistinctFrom`                 | `878b25bafa78407ab847cff17ac0c63a` | Confirmed non-duplicate entity assertion                          |
| `sys.ValidFrom`                    | `3903cc67d9454065be4220cc5cb62533` | Inclusive start temporal bound qualifier                          |
| `sys.ValidUntil`                   | `9503757cbbf94b729f588ee6cb082dbf` | Exclusive end temporal bound qualifier                            |
| `sys.LanguageTag`                  | `499fa9eda26e447c9d061227b2699d76` | BCP-47 language tag qualifier on localized text                   |
| `sys.Unit`                         | `289bdcc75dc045f7bcaf76b42d4446b7` | Measurement unit class / numeric statement unit qualifier         |
| `sys.space.Subspace`               | `2a9be1e40ceb4eccb637604c8125831d` | Parent-to-child Space hierarchy relation                          |
| `sys.SourceSpace`                  | `e8b1750fcde84d8f91fb0c0ee8bf5965` | Backing dataset Space for zero-copy entity projections            |
| `sys.SourceSpaceVersion`           | `8d441e8a7d0a402b9e55ce97fa1c8c96` | Integer qualifier pinning a `sys.SourceSpace` `VersionSeq`        |

## 3. Page, Tab & Prose Block Pins

| Pin                | 32-hex UUIDv4                      | Kind      | Role                                                                 |
| ------------------ | ---------------------------------- | --------- | -------------------------------------------------------------------- |
| `blocks`           | `beaba5cba67741a8b35377030613fc70` | Reference | Positioned reference from an entity or tab to ordered block entities |
| `tabs`             | `4d9cba1c4766469881cd3273891a018b` | Reference | Positioned reference from an entity to ordered tab page entities     |
| `page`             | `480e3fc267f3499385fbacdf4ddeaa6b` | Type      | Standalone page or tab page class                                    |
| `tab`              | `306a88ec196043288cdb77c23de2785a` | Type      | Tab entity class attached via `tabs`                                 |
| `template`         | `cf37cd59840c4daca22b9d9dde536ea7` | Reference | Reference from a Type or entity to a template page entity            |
| `text_block`       | `76474f2f00894e77a0410b39fb17d0bf` | Type      | Portable Markdown text block class                                   |
| `markdown_content` | `e3e363d1dd294ccb8e6ff3b76d99bc33` | `text`    | Portable Markdown body on a `text_block`                             |
| `mentions`         | `3fab24b280664ead9a4d762fbf293967` | Reference | Inline entity mention references (indexed backlinks)                 |

## 4. Content-Addressed Assets, Framing & Attribution Pins

| Pin           | 32-hex UUIDv4                      | Kind      | Role                                                              |
| ------------- | ---------------------------------- | --------- | ----------------------------------------------------------------- |
| `image`       | `ba4e41460010499da0a3caaa7f579d0e` | Type      | Raster or vector image asset class                                |
| `video`       | `d7a4817c9795405b93e212df759c43f8` | Type      | Video asset class (poster via `cover`)                            |
| `audio`       | `b80d8ed434b540eb984a0fe5960fdc4b` | Type      | Audio recording asset class (artwork via `cover`)                 |
| `file`        | `6d7f45238d3942fb8da834e1a8384fbd` | Type      | PDF, dataset, archive, or file attachment class                   |
| `content`     | `61d84aec9d274e35a3b6db3cef202580` | `content` | 32-byte BLAKE3 digest of immutable blob bytes                     |
| `mime_type`   | `515f346fe0fb40c78ea95339787eecc1` | `text`    | IANA MIME type (auto-populated on upload)                         |
| `byte_size`   | `e1451913b4484ab796ce8806e27a2ef9` | `integer` | Exact payload byte length (auto-populated on upload)              |
| `width`       | `f7b33e08b76d4190aadacadaa9f561e1` | `integer` | Pixel width for `image` / `video`                                 |
| `height`      | `7f6ad0433e214257a6d48bdad36b1d84` | `integer` | Pixel height for `image` / `video`                                |
| `duration_ms` | `1f5e6dc8ad9d476ab69d9b95af8e0669` | `integer` | Duration in milliseconds for `video` / `audio`                    |
| `focal_x`     | `1cbbd11a24e14667922761c61092cdf2` | `decimal` | Horizontal subject center in `[0, 1]` on `image` or qualifier     |
| `focal_y`     | `636fc98442f64514a46ce36a1dba7897` | `decimal` | Vertical subject center in `[0, 1]` on `image` or qualifier       |
| `cover`       | `34f535072e6b42c5a84443981a77cfa2` | Reference | Wide hero/banner, card visual, and `video` / `audio` poster       |
| `avatar`      | `1155befffad549b7a2e0da4777b8792c` | Reference | 1:1 portrait or emblem (`person`, `organization`, `space`)        |
| `authors`     | `91a9e2f6e51a48f7997661de8561b690` | Reference | Creator(s) of a work, article, photo, video, or recording         |
| `sources`     | `49c5d5e1679a4dbdbfd33f618f227c94` | Reference | Citations & provenance (on entities or as statement `qualifiers`) |

## 5. Layout, Embeds, Bookmarks & Transclusion Pins

| Pin                    | 32-hex UUIDv4                      | Kind      | Role                                                            |
| ---------------------- | ---------------------------------- | --------- | --------------------------------------------------------------- |
| `columns_block`        | `bb3ffbbfb537401da5e5463879872ec1` | Type      | Multi-column container holding `column_slot` children           |
| `column_slot`          | `f8aeb8fd01774ce3b0f2d9b856c27549` | Type      | One column inside `columns_block` (nested `blocks`)             |
| `width_ratio`          | `6b067fed830445fdbf328a9110b09293` | `decimal` | Column slot fractional width in `(0, 1]`                        |
| `entity_embed_block`   | `ce7dda11971e4f12b57ef08dcb510094` | Type      | Embedded entity card block                                      |
| `target_entity`        | `0706105073454bc2bb9ac394a6e4a57c` | Reference | Target entity referenced by `entity_embed_block`                |
| `target_space`         | `03e222ff64394414b65afc5107e7f056` | `text`    | Optional SpaceId hint for an embedded entity                    |
| `display_mode`         | `4229ed53a5f24ffab3843135bfd7399d` | `text`    | Presentation mode (`link\|card\|preview\|properties\|expanded`) |
| `bookmark_block`       | `ae685f247b0740a8b5ddafec4f1f6143` | Type      | Web bookmark or allowlisted external embed block                |
| `bookmark_url`         | `9b49a14a63774615b8b47b736999a4b1` | `text`    | Validated HTTP(S) URL for a `bookmark_block`                    |
| `bookmark_site_name`   | `1c4234a9f63d41bea6cc7707ce5ea164` | `text`    | Optional site name on a `bookmark_block`                        |
| `bookmark_favicon_url` | `bab345a495dd40a4921b35502d3ff05f` | `text`    | Optional validated favicon URL on a `bookmark_block`            |
| `embed_mode`           | `64f1aa83563f436abeb8e447e0c4581d` | `text`    | Bookmark presentation (`card\|iframe`)                          |
| `block_ref`            | `44baaa507d95455b89d35ffd6f547d5d` | Type      | Reorder-safe transclusion wrapper referencing a shared block    |
| `source_block`         | `dbb7af40fa984f0f81c5251506025597` | Reference | Shared block entity transcluded by `block_ref`                  |
| `active_view_override` | `da7287ef36c74a48bd71d06c205c4b71` | Reference | Initial View override on a transcluded DataBlock                |
| `page_size_override`   | `693702efccef419cbdaa3a9a8427cbe9` | `integer` | Page size override on a transcluded DataBlock                   |
| `read_only`            | `faeb89652d794af492d62bc51bf06f28` | `boolean` | Locks inline edits on a transcluded placement                   |
| `canonical_owner`      | `6e43dd44ee06447aba651a484aee5ca2` | Reference | Canonical owning entity or Space of a shared block              |

## 6. Data Blocks, Collections & Source Kinds

| Pin                       | 32-hex UUIDv4                      | Kind       | Role                                                    |
| ------------------------- | ---------------------------------- | ---------- | ------------------------------------------------------- |
| `data_block`              | `b8803a8665de412bbb357e0c84adf473` | Type       | Unified queryable/curated Data Block class              |
| `collection_class`        | `538b160aa4b74a56b0b00318ecd737b5` | Type       | Curated manually ordered Collection class               |
| `collection_item`         | `a99f9ce12ffa4dac8c61f6310d46064a` | Reference  | Positioned reference to each member entity              |
| `semantic_type`           | `8023455af3ba41c6bf686e633905ec78` | Reference  | Target semantic Type of Collection / Query members      |
| `data_source_kind`        | `1f69cc9880d444abad493df6a7b15ee4` | Reference  | Reference from a DataBlock to its SourceKind entity     |
| `source_collection`       | `1295037a5d9c4d09b27c5502654b9177` | SourceKind | Manually curated entity list                            |
| `source_query`            | `3b069b04adbe4728917d1283fd4ac27e` | SourceKind | Live typed query over the active View's scope           |
| `source_all_of_geo`       | `f9adb87452b949828f55aa40792751e3` | SourceKind | Legacy all-of-Geo query (`source_query` + `all_public`) |
| `source_relation`         | `3c9e194c8b0d47a69f936ea0767b0393` | SourceKind | Entity-contextual relation traversal                    |
| `source_search`           | `82a56ce240b94e3e9ac573fb2cbbc8e7` | SourceKind | Lexical, semantic vector, or Hybrid RRF search          |
| `source_ranking`          | `150db6defe2344f0805afa57502e2c32` | SourceKind | Community ballot ranking or graph centrality            |
| `source_gql`              | `05ecdae2004e457a805ae6c69211c6b1` | SourceKind | Bounded read-only ISO GQL query                         |
| `source_collection_ref`   | `25347a324eec4f6a93b59032029de660` | Reference  | Shared Collection referenced by a Collection DataBlock  |
| `include_subtypes`        | `85a6a56b7a22466886fbda7895f045c2` | `boolean`  | Expand `sys.SubtypeOf` closure on a Query DataBlock     |
| `base_filter`             | `699103ff29b04fb7bdbee04ae889bc53` | `text`     | Structural membership `FilterGroup` JSON                |
| `anchor_mode`             | `88715bfd2a7441beb0b895e8ca20c0bb` | `text`     | `"current_entity"` (`$this`) or `"explicit_entity"`     |
| `anchor_entity`           | `be312e5debda4e3aa8a296a13353e42d` | Reference  | Explicit anchor entity on a Relation DataBlock          |
| `relation_property`       | `68053c7b58164fa09b6b9666d71e2dc5` | Reference  | Traversed relation Property on a Relation DataBlock     |
| `relation_direction`      | `1fde002e743b4c15a89c0354c60ff24b` | `text`     | `"outgoing"`, `"incoming"`, or `"both"`                 |
| `max_hops`                | `7e7516aacdc248ac882e0c47c66b96b8` | `integer`  | Maximum traversal depth (`1..4`)                        |
| `include_edge_statements` | `ca422b7f46e942f1af2081f431d902c7` | `boolean`  | Expand edge statements (`e @statements`)                |
| `search_config`           | `d60307837c1a49dabc9965ddfe9fcd6a` | `text`     | Validated JSON config for a Search DataBlock            |
| `ranking_config`          | `98d1c8a6e2f4492e9dd8e28edc580769` | `text`     | Validated JSON config for a Ranking DataBlock           |
| `gql_query`               | `684bedb64ec8490ea7450a7e89fc27e1` | `text`     | Read-only ISO GQL query text                            |
| `gql_params`              | `50de1da8dc3f42cc8069a3abb685e102` | `text`     | Validated JSON parameter bindings for `gql_query`       |
| `placeholder_text`        | `503e9e78866942439777af8fb75cdc56` | `text`     | Custom empty-state copy on a DataBlock                  |
| `placeholder_image`       | `6c49012e21fd4b35b97660210ea0ae0f` | Reference  | Custom empty-state image entity on a DataBlock          |

## 7. Views, 13 View Layouts & Scope Pins

| Pin                    | 32-hex UUIDv4                      | Kind      | Role                                                      |
| ---------------------- | ---------------------------------- | --------- | --------------------------------------------------------- |
| `view_class`           | `e304ad685fff45fea05175efdf4f633c` | Type      | View entity class                                         |
| `view`                 | `18e5f1bd91a2481791224274f66e8098` | Reference | Positioned reference from DataBlock/Collection to View    |
| `default_view`         | `003c2cebfcf7476da55acb1a27571f2e` | Reference | Initial default View reference                            |
| `view_layout`          | `1907fd1c81114a3ca378b1f353425b65` | Reference | Reference from a View to its Layout entity (`layout_*`)   |
| `view_layout_type`     | `20a21dc27371482fa1207b147f1dc319` | Type      | Class for View Layout descriptor entities                 |
| `layout_table`         | `cba271cef7c140339047614d174c69f1` | Layout    | Spreadsheet/grid table view                               |
| `layout_list`          | `7d497dba09c249b8968f716bcf520473` | Layout    | Structured vertical list view                             |
| `layout_gallery`       | `ccb70fc917f04a54b86e3b4d20cc7130` | Layout    | Media card gallery grid view                              |
| `layout_bulleted_list` | `0aaac6f7c916403eaf6d2e086dc92ada` | Layout    | Compact bulleted list view                                |
| `layout_explore`       | `f4063f3d5e904e4694ab04729caad52b` | Layout    | Rich editorial feed / explore card view                   |
| `layout_pill`          | `60022d24d9df4e1888faa71e915f8101` | Layout    | Compact inline pill/chip strip view                       |
| `layout_board`         | `56421fc7ef304a5f8db8e2825a2076d7` | Layout    | Kanban grouped board view                                 |
| `layout_calendar`      | `ac8749c9ca1d422090e8dd9b0ff4097e` | Layout    | Month/week calendar view over a Date property             |
| `layout_timeline`      | `67b873803ccf411384d5d96cb4098075` | Layout    | Chronological / Gantt timeline view                       |
| `layout_map`           | `bc5ed689cb884e70a545004ee6c849cd` | Layout    | Geographic map view over a Point property                 |
| `layout_chart`         | `e2ca85c885914759a7543180b7139a1e` | Layout    | Grouped aggregate bar/line/area/pie/scatter chart         |
| `layout_metric`        | `68d1d99ec432407285ed31699c06c16e` | Layout    | KPI / single-value or multi-metric summary strip          |
| `layout_graph`         | `4509958c63904e13b2338001a7b6286e` | Layout    | Interactive node-edge graph visualization                 |
| `column`               | `e7dcc2ae5eae46f1b747f3f08c473f1d` | Reference | Positioned reference from a View to each displayed column |
| `dropdown`             | `720dec9123044054b044c49a03cee273` | Reference | Positioned reference from a View to each filter dropdown  |
| `filter`               | `c3058aefd75748d2b3e5b00ac51849d6` | `text`    | Validated `FilterGroup` JSON AST                          |
| `sort`                 | `130245e56cc248669664c8333a6f0b17` | `text`    | Ordered `SortSpec[]` JSON                                 |
| `presentation`         | `fc1ee4e066f641408c848aa2de929ad6` | `text`    | Layout-specific presentation JSON                         |
| `page_size`            | `fd8d9863342d4dcea8fd9687805a88a4` | `integer` | Default page size (`1..100`)                              |
| `infinite_scroll`      | `456d585279fd4915aca820ff0a97b389` | `boolean` | Enables infinite scroll pagination                        |
| `view_all`             | `4c54a6551e384125a44cb1628358596f` | Reference | "View all" link target                                    |
| `tools`                | `721ac0d146404b0f93edf52535151d19` | Reference | Attached interactive View/DataBlock tools                 |
| `source_mode`          | `c8a14f62d51b4e29a31c7f8e04d92b15` | `text`    | Scope mode (`local`, `explicit_spaces`, `topic`, etc.)    |
| `source_space`         | `d4b29e71a83c4f15b9206e4a1c8d73e2` | `text`    | Positioned SpaceId list for `explicit_spaces`             |
| `excluded_space`       | `e7c41a93b62d480ea4517d3f9b2e86c4` | `text`    | Excluded SpaceId list under `all_accessible`              |
| `source_composition`   | `f1d58b24c73e491ab5628e4c0a3f97d6` | `text`    | `"union"`, `"override"`, or `"intersect"`                 |
| `source_topic`         | `48b3b76845654193ab2b59df6dc9eecc` | Reference | Topic entity under `source_mode = "topic"`                |
| `perspective`          | `99945a988e1540009ae71d85c0f679ee` | Reference | Explicit Perspective entity                               |
| `default_target_space` | `ce5257a25fdb47d3a7a95c20ff0f7c34` | `text`    | Default target SpaceId for "+ New" row creation           |
| `schema_map`           | `4faaede40c7f41e39ae072885cf8aaf2` | `text`    | Optional cross-Space schema alias JSON                    |
| `source_space_column`  | `e7df5ee6d75e44868fca3249f791ee86` | Property  | Synthetic column showing each row's originating SpaceId   |
