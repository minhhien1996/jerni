# Migrating `@jerni/store-mongo` from 1.x to 2.x

2.x moves the bundled MongoDB Node.js driver from 3.x to 6.9.x so that
applications can run against MongoDB 6.0, 7.0 and 8.0. Driver 6.9.x still
supports MongoDB 3.6, so you can upgrade your applications first, while the
database is still on its old version, and upgrade the server afterwards.

| | 1.x | 2.x |
| - | --- | --- |
| MongoDB Node.js driver | 3.x | 6.9.x (pinned `~6.9.0`) |
| MongoDB server | 2.6 – 5.0 | 3.6 – 8.0 |
| Node.js | ≥ 12 | ≥ 20 |
| `jerni` | 1.x | 1.x |

## What does not change

- **Transforms.** `insertOne`, `insertMany`, `updateOne`, `updateMany`,
  `deleteOne`, `deleteMany`, `where`, `changes`/`change` and `arrayFilters` work
  exactly as before. So do the optimistic locking fields `__v`/`__op` and the
  update and query operators you use in them.
- **`readPipeline()`** inside transforms.
- **Stored data.** Collection names (`<model>_v<version>`), the checkpoint
  collection `__snapshots_v1.0.0` and document shapes are unchanged. There is no
  data migration, and a subscriber on 2.x resumes from the checkpoint written
  by 1.x.
- **`store.handleEvents()` results.** It still returns
  `{ [model]: { added, modified, removed } }`.

`examples/integration_tests/mongo_ops_tests` exercises all of the above
against MongoDB 3.6 to 8.0; see its `COVERAGE.md`.

## What changes

### 1. The collections you read from are driver 6 collections

`journey.getReader(model)` and `store.getDriver(model)` return the driver's
`Collection` as is. Every read-side call your application makes on them now
goes through driver 6. **This is where almost all migration work is.**

| 1.x (driver 3) | 2.x (driver 6) |
| -------------- | -------------- |
| `coll.find(q, cb)`, `cursor.toArray(cb)`, any callback | promises only: `await coll.find(q).toArray()` |
| `coll.insert(docs)` | `insertOne(doc)` / `insertMany(docs)` |
| `coll.update(q, u)` / `coll.update(q, u, { multi: true })` | `updateOne(q, u)` / `updateMany(q, u)` |
| `coll.remove(q)` | `deleteOne(q)` / `deleteMany(q)` |
| `coll.save(doc)` | `replaceOne({ _id }, doc, { upsert: true })` |
| `coll.findAndModify(...)` | `findOneAndUpdate` / `findOneAndReplace` / `findOneAndDelete` |
| `coll.ensureIndex(spec)` | `createIndex(spec)` |
| `coll.count(q)` | still works but is deprecated: use `countDocuments(q)`, or `estimatedDocumentCount()` without a filter |
| `cursor.count()` | still works but is deprecated: use `coll.countDocuments(q)` with the same filter |
| `coll.group`, `coll.mapReduce`, `geoHaystackSearch` | `aggregate([...])` |
| `find(q, { name: 1 })` (projection as 2nd arg) | `find(q, { projection: { name: 1 } })`. The old form was already ignored by driver 3, so such code has been fetching whole documents. |

Result shapes:

| Call | 1.x result | 2.x result |
| ---- | ---------- | ---------- |
| `findOneAndUpdate`, `findOneAndReplace`, `findOneAndDelete` | `{ value, ok, lastErrorObject }` | **the document itself** (or `null`); pass `includeResultMetadata: true` to get `{ value, ok, lastErrorObject }` back |
| option `returnOriginal: false` | | `returnDocument: "after"` (`returnOriginal` is ignored) |
| `insertOne` | `{ insertedId, ops, result: { n, ok } }` | `{ acknowledged, insertedId }` |
| `insertMany` | `{ insertedIds, ops, insertedCount, result }` | `{ acknowledged, insertedIds, insertedCount }` |
| `updateOne/Many` | `{ result: { n, nModified, ok }, matchedCount, modifiedCount, upsertedId }` | `{ acknowledged, matchedCount, modifiedCount, upsertedId, upsertedCount }` |
| `deleteOne/Many` | `{ result: { n, ok }, deletedCount }` | `{ acknowledged, deletedCount }` |
| `bulkWrite` | `nInserted`, `nMatched`, `nModified`, `nUpserted`, `nRemoved`, `getUpsertedIds()`, plus the `*Count` fields | only `insertedCount`, `matchedCount`, `modifiedCount`, `upsertedCount`, `deletedCount`, `insertedIds`, `upsertedIds`; the `n*` fields are `undefined` |

The `findOneAnd*` change does not throw: `const { value } = await
coll.findOneAndUpdate(...)` quietly gives `undefined`. Search for it
explicitly.

> Reads are for read models. If your application writes to a reader collection
> directly, the write bypasses events and is lost on the next replay. The upgrade
> is a good moment to move those writes into transforms.

### 2. BSON values

- Import `ObjectId` (not `ObjectID`) from `mongodb` or `bson` 6.
- Do not pass BSON objects created by another copy of the driver or of `bson`
  (for example `ObjectID` from a 3.x driver used elsewhere in the same
  application) into 2.x collections. Driver 6 rejects them or may serialize them
  wrongly. Convert them first: `new ObjectId(String(oldId))`.
- `Long`, `Decimal128`, `Timestamp` and the other types come from bson 6.

### 3. Connection options (`mongoClientOpts`)

Driver 6 rejects many options driver 3 accepted, with `MongoParseError:
option <name> is not supported`. The store translates them so a 1.x config
still starts, and logs one warning per option at startup:

| Option in 1.x config | What 2.x does | Change your config to |
| -------------------- | ------------- | --------------------- |
| `poolSize`, `minSize` | renamed | `maxPoolSize`, `minPoolSize` |
| `sslCA`, `sslCert`, `sslKey`, `sslPass` | renamed | `ca`, `cert`, `key`, `passphrase` |
| `sslValidate: false` | renamed and inverted | `tlsAllowInvalidCertificates: true` |
| `autoReconnect`, `auto_reconnect`, `reconnectTries`, `reconnectInterval`, `numberOfRetries` | dropped | nothing: the driver retries by itself (see `serverSelectionTimeoutMS`, `retryReads`, `retryWrites`) |
| `bufferMaxEntries`, `keepAlive`, `keepAliveInitialDelay`, `ha`, `haInterval`, `domainsEnabled`, `loggerLevel`, `logger`, `promiseLibrary`, `validateOptions` | dropped | remove them |
| `useUnifiedTopology`, `useNewUrlParser` | dropped (driver 6 only warns about them) | remove them |
| `useFindAndModify`, `useCreateIndex` (mongoose options) | dropped | remove them |

When both an old and a new name are given, the new one wins. The translation
covers the options object only: options in the connection string are passed
to the driver as they are. Other options driver 6 rejects still fail at
startup. The warnings go to the store's `logger` option (anything with a
`warn()` method), or to `console.warn`.

### 4. `JerniStoreMongoWriteError`

The error passed to `begin()`'s `onError` handler when a write fails:

| Field | 1.x | 2.x |
| ----- | --- | --- |
| `name`, `model` | same | same |
| `code` | server error code | same (taken from the first write error when the bulk error has none) |
| `op` | failed operation | same intent: the first failed operation as sent to `bulkWrite` (`{ q, u, … }`) |
| `message` | `errmsg` of the bulk error | `errmsg` of the first write error. The text can differ between server versions, so match on `code`, not on the message. |
| `err` | inner error | **deprecated**: still returns the first write error (not enumerable, so it no longer shows up in logs of the error), and the first read emits a `DeprecationWarning`. Use `writeErrors` or `cause`. |
| `writeErrors` | | new: the driver's write errors |
| `cause` | | new: the driver's `MongoBulkWriteError` |

### 5. Runtime

- Node.js 20 or newer.
- Jest users: bson 6 needs `TextEncoder` and `performance`. Use Jest 29 with
  `testEnvironment: "node"`; Jest 26 with jsdom fails at import.
- `mongo-heartbeat` and `saslprep` are no longer dependencies of the store.
  Add them to your own `package.json` if you used them directly.

## Finding legacy read-side code in staging

Some driver 3 habits still run on driver 6, but do the wrong thing without an
error: a projection passed as options is ignored, `findOneAndUpdate(...).value`
is `undefined`, a callback is never called. The store can log these as they
happen. Turn it on in a test or staging environment:

```sh
JERNI_STORE_MONGO_LEGACY_WARNINGS=1
```

or per store with `makeStore({ …, legacyWarnings: true })` (the option wins
over the environment variable). It does not depend on jerni's dev mode.

The collections returned by `getReader()` / `getDriver()` are then wrapped, and
each legacy use logs one line per call site, through the store's `logger`
(or `console.warn`):

```
[@jerni/store-mongo] legacy usage: find(filter, options) has unknown option(s) id. If this is a projection it is ignored and whole documents come back: use find(filter, { projection: { … } }). (collection areas_v3, at /app/src/graphql/Area/Area.resolver.js:84:21)
```

It reports:

| Use | Why it matters |
| --- | -------------- |
| `find`/`findOne` with unknown options, or `{ fields }` | a projection passed as options is ignored |
| `count()`, `cursor.count()` | deprecated |
| reading `.value`, `.ok` or `.lastErrorObject` on a `findOneAnd*` result | the result is the document itself, so these are `undefined` |
| `returnOriginal` on `findOneAnd*` | ignored; use `returnDocument` |
| reading `.ops`, `.result` or the bulk `n*` fields on write results | no longer returned |
| a callback as the last argument | never called |
| `insert`, `update`, `remove`, `save`, `ensureIndex`, … | removed (the call still fails, but the warning names the replacement) |

Nothing else changes: every call reaches the real collection and returns its
real result, and the wrapped collection is still `instanceof Collection`. The
wrapper adds a little work to every call, so leave it off in production.
Transforms and the store's own writes are not wrapped.

## Step by step

1. **Find the affected code.** Run your tests and a manual pass in staging
   with `JERNI_STORE_MONGO_LEGACY_WARNINGS=1` (see above). Also, in each
   application that uses jerni, search the
   read side, meaning code that uses `getReader(`, `getDriver(` or anything those
   collections are passed to:

   ```sh
   # result shapes and options that changed silently
   grep -rnE "findOneAnd(Update|Replace|Delete)|returnOriginal|\.ops\b|result\.result|\.result\.(n|nModified)\b|\bn(Inserted|Matched|Modified|Upserted|Removed)\b" src
   # removed methods
   grep -rnE "\.(insert|update|remove|save|findAndModify|ensureIndex|group|mapReduce)\(" src
   # deprecated, still working: count() on collections and cursors
   grep -rnE "\.count\(" src
   # BSON and connection options
   grep -rnE "ObjectID\b|mongoClientOpts|poolSize|autoReconnect|reconnectTries|useUnifiedTopology|useNewUrlParser" src
   # write error handling
   grep -rnE "JerniStoreMongoWriteError|\.err\b|errmsg" src
   ```

   Mongoose models and other ODMs are not affected by this package. Tell them
   apart from reader collections when you go through the hits.
2. **Fix the hits** using the tables above. Most are mechanical.
3. **Bump the dependency** to `@jerni/store-mongo@^2` in every subscriber and in
   every service that calls `getReader()`. Upgrade them together: a service on 1.x
   and a subscriber on 2.x can share a database, but mixed driver versions in one
   process cause the BSON problems from section 2.
4. **Remove `mongodb` 3.x** from an application's own dependencies if it was
   only there for jerni. If the application uses the driver directly as well, move
   that copy to 6.9.x too.
5. **Test against your current server version.** Run your read-side tests, then
   a subscriber replay from scratch (`journey.clean()` + `begin()`) on a copy
   of production events. Compare the resulting collections with the 1.x ones.
6. **Deploy** while the server is still on its old version. 2.x behaves the
   same on 3.6 to 8.0.
7. **Upgrade the server** one major version at a time (3.6 → 4.0 → 4.2 → 4.4 →
   5.0 → 6.0 → 7.0 → 8.0), with its feature compatibility version, as MongoDB's
   upgrade guides describe. Re-run the replay check at the target version.

## Server behaviour changes to check while upgrading MongoDB

These come from the server, not from this package, but they show up in jerni
read models:

- **5.0**: an update with an empty operand (`$push: {}`, `$set: {}`) is a
  no-op instead of an error. A transform that used to fail on such input
  (stopping the subscriber) now succeeds, so a replay can differ from history.
  Guard against empty operands in transforms.
- **5.0**: update fields are applied in lexicographic order (numeric field
  names in numeric order). Values are the same, but new sub-documents can have
  a different key order.
- **4.4**: sort order of documents with equal sort keys is no longer stable.
  Add `_id` as a tiebreaker when paginating with `skip`.
- **6.1**: `$regex` uses PCRE2. Some patterns PCRE accepted are rejected.
  Escape user input before putting it into `$regex`.
- **8.0**: `{ field: null }` (and `$in: [null]`, `$ne: null`) no longer
  matches the deprecated BSON `undefined` type. Data written by Node.js drivers
  stores `undefined` as null or omits it, so only imported or legacy data is
  affected. Check with `countDocuments({ field: { $type: "undefined" } })`.

## References

- Driver upgrade notes: <https://www.mongodb.com/docs/drivers/node/current/upgrade/>
- Driver compatibility: <https://www.mongodb.com/docs/drivers/node/current/compatibility/>
- Server release notes: <https://www.mongodb.com/docs/manual/release-notes/>
