// Optional warnings for read-side code written for the mongodb 3.x driver.
//
// store.getDriver() / journey.getReader() return a driver 6 Collection. Some
// 3.x habits still run on it but do the wrong thing without an error: a
// projection passed as options is ignored, `findOneAndUpdate(...).value` is
// undefined, a callback is never called. When enabled, the collection is
// wrapped so each such use logs a warning naming the call site, once per
// call site. Behaviour is unchanged: every call goes to the real collection
// and returns its real result.
//
// Meant for test and staging environments; enable with the store option
// `legacyWarnings: true` or JERNI_STORE_MONGO_LEGACY_WARNINGS=1.

const PREFIX = "[@jerni/store-mongo] legacy usage:";

// options accepted by find()/findOne() in driver 6, plus the read options
// every command takes. Any other key is probably a projection.
const FIND_OPTIONS = new Set([
  "allowDiskUse", "allowPartialResults", "awaitData", "batchSize", "collation",
  "comment", "explain", "hint", "let", "limit", "max", "maxAwaitTimeMS",
  "maxTimeMS", "min", "noCursorTimeout", "oplogReplay", "projection",
  "readConcern", "readPreference", "returnKey", "session", "showRecordId",
  "singleBatch", "skip", "sort", "tailable", "timeout", "timeoutMS",
  "timeoutMode", "raw", "promoteLongs", "promoteValues", "promoteBuffers",
  "bsonRegExp", "fieldsAsRaw", "useBigInt64", "enableUtf8Validation",
  "serializeFunctions", "ignoreUndefined", "checkKeys", "dbName",
  "authdb", "willRetryWrite", "omitReadPreference", "signal",
]);

const REMOVED_METHODS = {
  insert: "insertOne / insertMany",
  update: "updateOne / updateMany",
  remove: "deleteOne / deleteMany",
  save: "replaceOne({ _id }, doc, { upsert: true })",
  findAndModify: "findOneAndUpdate / findOneAndReplace / findOneAndDelete",
  findAndRemove: "findOneAndDelete",
  ensureIndex: "createIndex",
  group: "aggregate",
  mapReduce: "aggregate",
  geoHaystackSearch: "aggregate with $geoNear",
  parallelCollectionScan: "find",
};

const FIND_ONE_AND = new Set(["findOneAndUpdate", "findOneAndReplace", "findOneAndDelete"]);

// result fields of driver 3 that driver 6 no longer returns
const LEGACY_RESULT_FIELDS = {
  insertOne: { ops: "use insertedId", result: "use acknowledged / insertedId" },
  insertMany: { ops: "use insertedIds", result: "use acknowledged / insertedCount" },
  updateOne: { result: "use matchedCount / modifiedCount" },
  updateMany: { result: "use matchedCount / modifiedCount" },
  replaceOne: { result: "use matchedCount / modifiedCount", ops: "re-read the document" },
  deleteOne: { result: "use deletedCount" },
  deleteMany: { result: "use deletedCount" },
  bulkWrite: {
    nInserted: "use insertedCount",
    nMatched: "use matchedCount",
    nModified: "use modifiedCount",
    nUpserted: "use upsertedCount",
    nRemoved: "use deletedCount",
    getUpsertedIds: "use upsertedIds",
    getInsertedIds: "use insertedIds",
  },
};

const FIND_ONE_AND_LEGACY_FIELDS = ["value", "ok", "lastErrorObject"];

const CURSOR_CHAIN = new Set([
  "sort", "limit", "skip", "project", "filter", "batchSize", "hint", "min",
  "max", "comment", "maxTimeMS", "collation", "addCursorFlag", "returnKey",
  "showRecordId", "allowDiskUse", "map", "withReadConcern", "withReadPreference",
  "match", "group", "unwind", "lookup", "out", "redact", "geoNear", "addStage",
]);

function isEnabled(option) {
  if (option !== undefined) return Boolean(option);
  const env = process.env.JERNI_STORE_MONGO_LEGACY_WARNINGS;
  return env === "1" || env === "true";
}

const path = require("path");
const LIB_DIR = path.resolve(__dirname, "..") + path.sep;
const TESTS_DIR = path.join(LIB_DIR, "__tests__") + path.sep;

const isOwnFrame = (line) => line.includes(LIB_DIR) && !line.includes(TESTS_DIR);

// file:line of the first stack frame outside this package and the driver
function callSite() {
  const { stackTraceLimit } = Error;
  Error.stackTraceLimit = 50;
  const stack = new Error().stack || "";
  Error.stackTraceLimit = stackTraceLimit;

  const frames = stack.split("\n").slice(1);
  const frame = frames.find(
    (line) =>
      !isOwnFrame(line) &&
      !line.includes(`${path.sep}node_modules${path.sep}mongodb${path.sep}`) &&
      !line.includes("node:internal") &&
      !line.includes("<anonymous>"),
  );
  if (!frame) return "unknown location";
  const match = frame.match(/\(?([^()\s]+:\d+:\d+)\)?\s*$/);
  return match ? match[1] : frame.trim();
}

function makeReporter(log) {
  const seen = new Set();
  return function report(collectionName, message) {
    const site = callSite();
    const key = `${message}@${site}`;
    if (seen.has(key)) return;
    seen.add(key);
    log(`${PREFIX} ${message} (collection ${collectionName}, at ${site})`);
  };
}

// forward every access to the target, with the target as `this`, so driver
// classes with private state keep working
function forward(target, prop) {
  const value = Reflect.get(target, prop, target);
  return typeof value === "function" ? value.bind(target) : value;
}

function checkCallback(report, name, method, args) {
  if (typeof args[args.length - 1] === "function") {
    report(
      name,
      `${method}() was given a callback. The mongodb 6 driver does not call ` +
        `callbacks, so it will never run. Use the returned promise.`,
    );
  }
}

function checkFindOptions(report, name, method, options) {
  if (!options || typeof options !== "object") return;
  if ("fields" in options) {
    report(name, `${method}(filter, { fields }) is ignored. Use { projection: { … } }.`);
  }
  const unknown = Object.keys(options).filter((k) => k !== "fields" && !FIND_OPTIONS.has(k));
  if (unknown.length) {
    report(
      name,
      `${method}(filter, options) has unknown option(s) ${unknown.join(", ")}. ` +
        `If this is a projection it is ignored and whole documents come back: ` +
        `use ${method}(filter, { projection: { … } }).`,
    );
  }
}

// wraps a result object so reading a field driver 3 returned, and driver 6
// does not, logs a warning
function watchResult(report, name, method, result, legacyFields) {
  if (!result || typeof result !== "object") return result;
  return new Proxy(result, {
    get(target, prop, receiver) {
      if (
        typeof prop === "string" &&
        Object.prototype.hasOwnProperty.call(legacyFields, prop) &&
        !(prop in target)
      ) {
        report(name, `${method}() result .${prop} does not exist with the mongodb 6 driver: ${legacyFields[prop]}.`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function watchCursor(report, name, cursor) {
  const proxy = new Proxy(cursor, {
    get(target, prop) {
      if (prop === "count") {
        report(name, `cursor.count() is deprecated. Use collection.countDocuments(filter).`);
      }
      const value = forward(target, prop);
      if (typeof value === "function" && CURSOR_CHAIN.has(prop)) {
        // chained calls return the cursor itself: keep returning the proxy
        return (...args) => {
          const out = value(...args);
          return out === target ? proxy : out;
        };
      }
      return value;
    },
  });
  return proxy;
}

function watchCollection(collection, log) {
  const report = makeReporter(log);
  const name = collection.collectionName;

  return new Proxy(collection, {
    get(target, prop) {
      if (typeof prop === "string" && REMOVED_METHODS[prop] && !(prop in target)) {
        report(name, `${prop}() does not exist in the mongodb 6 driver. Use ${REMOVED_METHODS[prop]}.`);
        return undefined;
      }

      const value = forward(target, prop);
      if (typeof value !== "function") return value;

      return (...args) => {
        checkCallback(report, name, prop, args);

        if (prop === "count") {
          report(name, `count() is deprecated. Use countDocuments(filter), or estimatedDocumentCount() without a filter.`);
        }
        if (prop === "find" || prop === "findOne") {
          checkFindOptions(report, name, prop, args[1]);
        }
        if (FIND_ONE_AND.has(prop)) {
          const options = prop === "findOneAndDelete" ? args[1] : args[2];
          if (options && "returnOriginal" in options) {
            report(
              name,
              `${prop}() option returnOriginal is ignored by the mongodb 6 driver. ` +
                `Use returnDocument: "before" | "after".`,
            );
          }
          if (options && options.projection === undefined && options.fields) {
            report(name, `${prop}() option fields is ignored. Use projection.`);
          }
        }

        const out = value(...args);

        if (prop === "find" || prop === "aggregate") {
          return watchCursor(report, name, out);
        }
        if (FIND_ONE_AND.has(prop)) {
          const options = (prop === "findOneAndDelete" ? args[1] : args[2]) || {};
          if (options.includeResultMetadata) return out;
          return out.then((doc) => {
            const legacy = {};
            for (const field of FIND_ONE_AND_LEGACY_FIELDS) {
              legacy[field] = `the mongodb 6 driver resolves to the document itself (or null); pass includeResultMetadata: true for { value, ok }`;
            }
            return watchResult(report, name, prop, doc, legacy);
          });
        }
        if (LEGACY_RESULT_FIELDS[prop] && out && typeof out.then === "function") {
          return out.then((result) => watchResult(report, name, prop, result, LEGACY_RESULT_FIELDS[prop]));
        }
        return out;
      };
    },
  });
}

module.exports = { isEnabled, watchCollection, PREFIX };
