# @jerni/store-mongo

Transform events provided by [`jerni`](https://npm.im/jerni) and persist the output to a MongoDB Database.

## Installation

```
> npm i jerni @jerni/store-mongo
```

or, for yarn user

```
> yarn add jerni @jerni/store-mongo
```

## Usage

> Before you start, please make yourself comfortable with the concept of [`jerni` architecture](https://github.com/tungv/jerni)

Create a JavaScript file as follow (given it's located at `src/journey.js`)

```js
// src/journey.js
const createJourney = require("jerni");
const { makeStore } = require("@jerni/store-mongo");

// an example journey initializer
// for more examples, please visit: https://github.com/tungv/jerni/tree/master/examples
// for API documentations: please visit: https://docs.jerni.dev
module.exports = async function() {
  const mongoStore = await makeStore({
    name: "your store name",
    url: "mongodb://<...hostname...>:<...port...>",
    dbName: "database name",
    models: [
      collection1, // see more about models below
      collection2,
    ],
    // optional:
    // mongoClientOpts: { maxPoolSize: 10 }, // passed to MongoClient
    // logger: console, // anything with warn(); receives the store's warnings
    // legacyWarnings: true, // log read-side code written for driver 3 (staging/tests),
    //                       // also enabled by JERNI_STORE_MONGO_LEGACY_WARNINGS=1
  });

  // at this point, mongoStore is ready to use

  const journey = createJourney({
    writeTo: "http://localhost:6181",
    stores: [store],
  });

  return journey;
};
```

## Compatibility

| `@jerni/store-mongo` | MongoDB Node.js driver | MongoDB server | Node.js |
| -------------------- | ---------------------- | -------------- | ------- |
| 1.x                  | 3.x (3.7)              | 2.6 – 5.0      | ≥ 12    |
| 2.x                  | 6.9.x (pinned `~6.9`)  | 3.6 – 8.0      | ≥ 20    |

The driver is pinned to 6.9.x because it is the newest driver line that still
supports MongoDB 3.6 while fully supporting 8.0, so applications can upgrade
this package first and the database server afterwards.

## Migrating from 1.x to 2.x

The full guide, with before/after tables, search patterns and a rollout
order, is in [MIGRATION.md](./MIGRATION.md). In short:

`store.getDriver(model)` (and `journey.getReader(model)`) return the driver's
`Collection`, so application code that queries read models sees the driver
upgrade from 3.x to 6.x. Check your read-side code for:

- **Callbacks** are no longer supported. Use promises / `await`.
- **Removed legacy methods**: `insert`, `update`, `remove`, `save`,
  `findAndModify`, `ensureIndex`, `group`, `mapReduce`, `geoHaystackSearch`.
  Use `insertOne/Many`, `updateOne/Many`, `deleteOne/Many`, `findOneAndUpdate`,
  `createIndex`, `aggregate`.
- **Find options**: pass projections as `{ projection: { ... } }`. The second
  argument of `find(filter, options)` is options; a bare projection there was
  already ignored by 3.x and still is.
- **Counting**: prefer `countDocuments` / `estimatedDocumentCount` over the
  deprecated `count()` and `cursor.count()`.
- **Result shapes**: write results expose `acknowledged`, `insertedId(s)`,
  `matchedCount`, `modifiedCount`, `upsertedId`, `deletedCount`. `result.result`
  and `result.ops` are gone. `findOneAndUpdate/Replace/Delete` resolve to the
  document itself (pass `includeResultMetadata: true` for `{ value, ok }`), and
  `returnOriginal` is replaced by `returnDocument: "before" | "after"`.
- **BSON**: use `ObjectId` (not `ObjectID`) from `mongodb`. BSON values created
  by another copy of the driver or of `bson` (e.g. 1.x) cannot be written
  through this driver.
- **`mongoClientOpts`**: options driver 6 rejects (`poolSize`,
  `autoReconnect`, `reconnectTries`, the `ssl*` options, …) are translated or
  dropped, with one warning each at startup. Update your config to the new
  names.
- **Staging check**: set `JERNI_STORE_MONGO_LEGACY_WARNINGS=1` (or pass
  `legacyWarnings: true`) to log read-side code that still relies on driver 3
  behaviour, such as projections passed as options or `findOneAndUpdate(…).value`.
- **Write errors**: `JerniStoreMongoWriteError` keeps `model`, `code` and `op`,
  deprecates `err`, and adds `writeErrors` and `cause` (the driver's
  `MongoBulkWriteError`). `message` comes from the first write error.

See the driver's upgrade notes for everything else:
https://www.mongodb.com/docs/drivers/node/current/upgrade/
