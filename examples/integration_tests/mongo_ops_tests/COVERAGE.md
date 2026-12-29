# MongoDB operations covered by the integration tests

These tests run the whole pipeline: `journey.commit()` → heq-server →
subscriber journey → `@jerni/store-mongo` → MongoDB → `journey.getReader()`.
CI runs them against MongoDB 3.6, 4.4, 5.0, 6.0, 7.0 and 8.0. Everything
works on 3.6 except the cases marked "MongoDB ≥ x" in
`index-and-stage-operators.spec.js`, which return early on older servers and
run on every server that has the feature.

Run locally (needs a MongoDB on `MONGODB_URL`, default `mongodb://127.0.0.1:27017`):

```sh
cd examples/integration_tests
NODE_ENV=production npx jest mongo_ops_tests
```

Files:

- `harness.js`: an in-memory heq-server plus an "api" journey (commits and
  reads) and a "worker" journey (projects) per test file
- `models.js`: the read models and their transforms
- `update-operators.spec.js`, `query-operators.spec.js`,
  `pipeline-and-reads.spec.js`, `index-and-stage-operators.spec.js`: the
  tests. The last one creates a text and a 2dsphere index directly on the
  read model collection, because the store creates no indexes.

The operator lists follow the MongoDB manual's operator reference
(<https://www.mongodb.com/docs/manual/reference/operator/>).

## How store-mongo applies transform operations

Each operation a transform returns becomes one `bulkWrite` operation with an
optimistic-locking guard on `__v` (event id) and `__op` (operation index
within the event), so re-applying an event is a no-op.

| Transform operation | Sent to MongoDB as | Notes |
| ------------------- | ------------------ | ----- |
| `insertOne: doc` | `updateOne` with `upsert: true`, `$setOnInsert: { __v, __op, ...doc }` and a guard filter | the guard only skips re-applying the same event |
| `insertMany: [docs]` | one such upsert per document | `__op` increases per document |
| `updateOne/updateMany: { where, changes, arrayFilters }` | `updateOne/updateMany` with `$and: [where, guard]`, `upsert: false` | `__v`/`__op` are added to `$set`; `change` is an alias of `changes` |
| `deleteOne/deleteMany: { where }` | `deleteOne/deleteMany` with `$and: [where, guard]` | |

Not supported by the store, so not tested: `replaceOne`, update pipelines
(an array as `changes`), upserting updates, and the `collation`/`hint`
options. `arrayFilters` is the only update option passed through.
`$setOnInsert` is only used internally by inserts.

## Write operations

| Operation | Test |
| --------- | ---- |
| insertOne | update-operators › insert › insertOne … |
| insertMany | update-operators › insert › insertMany … |
| updateOne | most update operator tests |
| updateMany | soft delete …; positional $ …; filtered positional $[g] …; $pull removes a sub-document … |
| deleteOne | update-operators › delete › deleteOne |
| deleteMany | update-operators › delete › deleteMany |
| `change` alias | `change` is an alias of `changes` |
| `__v`/`__op` stamping | the store stamps __v and __op on every update |

## Update operators

| Operator | Test (update-operators.spec.js unless noted) |
| -------- | -------------------------------------------- |
| `$set` | $set; plus most array tests |
| `$unset` | $unset |
| `$inc` | $inc; pipeline-and-reads › … then $inc |
| `$mul` | $mul |
| `$min` | $min only lowers the value |
| `$max` | $max only raises the value |
| `$rename` | $rename |
| `$currentDate` (`true` and `{ $type: "timestamp" }`) | $currentDate as date and as timestamp |
| `$bit` (`and`, `or`, `xor`) | $bit and / or / xor |
| `$setOnInsert` | used by every insert (see above) |
| `$` (positional) | positional $ updates the matched element …; pipeline-and-reads › role lists |
| `$[]` (all positional) | all-positional $[] …; $pullAll on every element of an array of arrays |
| `$[<id>]` + `arrayFilters` | filtered positional $[g] …; nested filtered positional operators |
| numeric index path (`a.1.b`) | $set on a numeric-index path … |
| `$addToSet` (value and `$each`) | $addToSet with a single value and with $each |
| `$pop` (`1` and `-1`) | $pop from the front and from the back |
| `$pull` (value condition and sub-document match) | $pull with a condition; $pull removes a sub-document …; role lists |
| `$pullAll` | $pullAll; $pullAll on every element … ($[]) |
| `$push` | $push guarded by $ne (role lists) |
| `$each` | capped history; top N; prepend |
| `$slice` | $push with $each + $slice …; … + $sort + $slice … |
| `$sort` | $push with $each + $sort + $slice keeps the top N |
| `$position` | $push with $each + $position prepends |

## Query operators (in `where`)

All in query-operators.spec.js, except where noted.

| Group | Operators |
| ----- | --------- |
| Comparison | `$eq`, implicit equality, `$ne`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$nin` |
| Logical | `$and`, `$or`, `$nor`, `$not` |
| Element | `$exists` (true/false), `$type` (string alias, `"null"`, `"number"`), `null` matching null and missing fields |
| Evaluation | `$regex` (with `$options`), `$mod`, `$expr`, `$jsonSchema` |
| Array | element match on an array field, `$all`, `$size`, `$elemMatch`, dotted path into an array of documents, numeric index path |
| Embedded documents | dotted path, whole-document equality |
| Bitwise | `$bitsAllSet`, `$bitsAnySet`, `$bitsAllClear`, `$bitsAnyClear` |
| Geospatial | `$geoWithin` with `$box`, `$center` and `$geometry` (Polygon); `$geoIntersects`, `$near`, `$nearSphere` (index-and-stage) |
| Text | `$text` with words, a phrase and a negated word (index-and-stage) |
| JavaScript | `$where` (index-and-stage) |
| Misc | `$comment`; `$rand` in `$expr` (index-and-stage, MongoDB ≥ 4.4.2) |
| Soft delete guard | `end_at: null` in update filters (update-operators › soft delete …) |


## Aggregation

### `readPipeline()` inside a transform (pipeline-and-reads.spec.js)

| Test | Stages and operators |
| ---- | -------------------- |
| $match + $count sees the tasks projected by earlier events | `$match`, `$count` |
| $unwind + two-stage $group + $project … | `$unwind` (`preserveNullAndEmptyArrays`), `$group` with `$first`, `$sum`, `$max`, `$min`, `$avg`, `$addToSet`, `$push`; `$project` with `$cond`, `$size`, `$reduce`, `$setUnion` |
| $match + $project as a cross-model lookup, then $inc | `$match`, `$project` on another model |

A pipeline sees the read models as they were before the current event: the
store writes the earlier events, runs the aggregation, then retries the
current event. The first test pins this down.

### `getReader(model).aggregate()` (pipeline-and-reads.spec.js)

| Test | Stages and operators |
| ---- | -------------------- |
| $lookup with localField/foreignField and $unwind | `$match`, `$lookup`, `$unwind`, `$project`, `$sort` |
| $lookup with let/pipeline, $addFields, $replaceRoot | `$lookup` (`let` + `pipeline`), `$expr`, `$group`, `$addFields`, `$arrayElemAt`, `$replaceRoot` |
| $facet, $sortByCount, $bucket, $count, $skip, $limit | `$facet`, `$sortByCount`, `$bucket`, `$count`, `$sort`, `$skip`, `$limit` |
| expression operators in $project | `$concat`, `$toUpper`, `$size`, `$arrayElemAt`, `$in`, `$multiply`, `$switch`, `$filter`, `$strLenCP`, `$map`, `$ifNull` |

### More stages (index-and-stage-operators.spec.js)

| Test | Stages and operators |
| ---- | -------------------- |
| $geoNear | `$geoNear` (2dsphere index, `distanceField`, `spherical`) |
| $graphLookup | `$graphLookup` with `depthField` |
| $sample | `$sample` |
| $bucketAuto | `$bucketAuto` |
| $redact | `$redact` with `$$PRUNE`/`$$KEEP` |
| $collStats and $indexStats | `$collStats`, `$indexStats` |
| $out | `$out` |
| $merge (MongoDB ≥ 4.2) | `$merge` with `on`, `whenMatched: "merge"`, `whenNotMatched: "insert"` |
| $set and $unset stages (MongoDB ≥ 4.2) | `$set`, `$unset` stages |
| type conversion (MongoDB ≥ 4.0) | `$toString`, `$toInt`, `$convert` with `onError` |
| $unionWith (MongoDB ≥ 4.4) | `$unionWith` with a pipeline |
| $setWindowFields running total (MongoDB ≥ 5.0) | `$setWindowFields` with a document window |
| $densify (MongoDB ≥ 5.1) | `$densify` |
| $fill (MongoDB ≥ 5.3) | `$fill` with `locf` |

### Not covered

- Stages that do not read a collection, or need an admin context:
  `$documents`, `$changeStream`, `$currentOp`, `$listSessions`,
  `$listLocalSessions`, `$planCacheStats`, `$shardedDataDistribution`.
  Change streams also need a replica set.
- Atlas-only stages: `$search`, `$searchMeta`, `$vectorSearch`.

## Read-side collection API (`getReader()`)

| Call | Test (pipeline-and-reads.spec.js unless noted) |
| ---- | ---------------------------------------------- |
| `find` + `projection`, `sort`, `skip`, `limit`, `toArray` | find with projection, sort, skip and limit |
| `findOne` (with projection, and no match → `null`) | findOne, countDocuments, … |
| `countDocuments` (with filter, with `skip`/`limit`) | findOne, countDocuments, … |
| `estimatedDocumentCount` | findOne, countDocuments, … |
| `distinct` (with and without a filter, on an array field) | findOne, countDocuments, …; update-operators › deleteOne |
| cursor `for await` + `batchSize` | cursor iteration with for await and a batch size |
| `aggregate` | see above |
| `$near` with `$maxDistance` (sorted by distance) | index-and-stage › $near sorts by distance |
| `$nearSphere` | index-and-stage › $nearSphere |
| `$text` with a `textScore` projection and sort | index-and-stage › $text with a textScore projection and sort |
