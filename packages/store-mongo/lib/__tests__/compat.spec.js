const { MongoClient, Collection } = require("mongodb");
const makeStore = require("../makeStore");
const translateClientOptions = require("../compat/clientOptions");
const JerniStoreMongoWriteError = require("../JerniStoreMongoWriteError");

const URL = process.env.MONGODB_URL || "mongodb://127.0.0.1:27017";
const DB_NAME = "test_compat";

const model = {
  name: "things",
  version: "1",
  transform(event) {
    if (event.type === "ADDED") return [{ insertOne: event.payload }];
    return [];
  },
};

describe("mongoClientOpts written for driver 3", () => {
  test("renames options that have a driver 6 equivalent", () => {
    const warnings = [];
    const opts = translateClientOptions(
      { poolSize: 7, minSize: 1, sslValidate: false, sslCA: "ca", appName: "x" },
      (m) => warnings.push(m),
    );
    expect(opts).toEqual({
      maxPoolSize: 7,
      minPoolSize: 1,
      tlsAllowInvalidCertificates: true,
      ca: "ca",
      appName: "x",
    });
    expect(warnings).toHaveLength(4);
    expect(warnings[0]).toMatch(/poolSize .*maxPoolSize/);
  });

  test("keeps the new name when both are given", () => {
    expect(translateClientOptions({ poolSize: 7, maxPoolSize: 3 })).toEqual({ maxPoolSize: 3 });
  });

  test("drops options driver 6 no longer has", () => {
    const warnings = [];
    const opts = translateClientOptions(
      { autoReconnect: true, reconnectTries: 30, useNewUrlParser: true, useUnifiedTopology: true, w: 1 },
      (m) => warnings.push(m),
    );
    expect(opts).toEqual({ w: 1 });
    expect(warnings).toHaveLength(4);
    expect(warnings[0]).toMatch(/autoReconnect .*ignored/);
  });

  test("a store configured with them starts and warns once per option", async () => {
    const logger = { warn: jest.fn() };
    const store = await makeStore({
      name: DB_NAME,
      url: URL,
      dbName: DB_NAME,
      models: [model],
      logger,
      mongoClientOpts: { poolSize: 5, autoReconnect: true, reconnectTries: 30 },
    });
    try {
      await (await store.getDriver(model)).countDocuments({});
      expect(logger.warn).toHaveBeenCalledTimes(3);
      expect(logger.warn.mock.calls.map(([m]) => m).join("\n")).toMatch(/poolSize[\s\S]*autoReconnect[\s\S]*reconnectTries/);
    } finally {
      await store.dispose();
    }
  });
});

describe("legacy usage warnings", () => {
  let store;
  let logger;
  let coll;

  beforeAll(async () => {
    await clean();
    logger = { warn: jest.fn() };
    store = await makeStore({ name: DB_NAME, url: URL, dbName: DB_NAME, models: [model], logger, legacyWarnings: true });
    await store.handleEvents([
      { id: 1, type: "ADDED", payload: { id: "a", qty: 1 } },
      { id: 2, type: "ADDED", payload: { id: "b", qty: 2 } },
    ]);
    coll = await store.getDriver(model);
  });

  afterAll(async () => {
    await store.dispose();
  });

  beforeEach(() => logger.warn.mockClear());

  const warnings = () => logger.warn.mock.calls.map(([m]) => m);

  test("the wrapped collection is still a driver Collection and returns real results", async () => {
    expect(coll).toBeInstanceOf(Collection);
    expect(coll.collectionName).toBe("things_v1");
    const docs = await coll.find({}, { projection: { _id: 0, id: 1 } }).sort({ id: 1 }).toArray();
    expect(docs).toEqual([{ id: "a" }, { id: "b" }]);
    expect(warnings()).toEqual([]);
  });

  test("projection passed as options", async () => {
    const docs = await coll.find({ id: "a" }, { id: 1 }).toArray();
    expect(docs[0]).toHaveProperty("qty"); // ignored by the driver, as before
    await coll.findOne({ id: "a" }, { fields: { id: 1 } });
    expect(warnings()).toEqual([
      expect.stringMatching(/find\(filter, options\) has unknown option\(s\) id\b.*projection/),
      expect.stringMatching(/findOne\(filter, \{ fields \}\) is ignored/),
    ]);
  });

  test("the warning names the caller and is logged once per call site", async () => {
    for (let i = 0; i < 3; i++) {
      await coll.countDocuments({});
      await coll.count({});
    }
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toMatch(/count\(\) is deprecated\..*collection things_v1, at .*compat\.spec\.js:\d+:\d+/);
  });

  test("cursor.count(), also after chained calls", async () => {
    expect(await coll.find({}).sort({ id: 1 }).limit(5).count()).toBe(2);
    expect(warnings()).toEqual([expect.stringMatching(/cursor\.count\(\) is deprecated/)]);
  });

  test("findOneAndUpdate: reading .value and passing returnOriginal", async () => {
    const result = await coll.findOneAndUpdate(
      { id: "a" },
      { $set: { seen: true } },
      { returnOriginal: false },
    );
    expect(result.id).toBe("a"); // the document itself
    expect(result.value).toBeUndefined();
    expect(warnings()).toEqual([
      expect.stringMatching(/returnOriginal is ignored/),
      expect.stringMatching(/result \.value does not exist/),
    ]);
  });

  test("a document with a real `value` field does not warn", async () => {
    await coll.updateOne({ id: "b" }, { $set: { value: 42 } });
    const doc = await coll.findOneAndUpdate({ id: "b" }, { $set: { seen: true } });
    expect(doc.value).toBe(42);
    expect(warnings()).toEqual([]);
  });

  test("write results: .ops, .result and bulkWrite n* fields", async () => {
    const inserted = await coll.insertOne({ id: "tmp" });
    expect(inserted.ops).toBeUndefined();
    const deleted = await coll.deleteOne({ id: "tmp" });
    expect(deleted.result).toBeUndefined();
    const bulk = await coll.bulkWrite([{ updateOne: { filter: { id: "a" }, update: { $set: { x: 1 } } } }]);
    expect(bulk.nModified).toBeUndefined();
    expect(bulk.modifiedCount).toBe(1);
    expect(warnings()).toEqual([
      expect.stringMatching(/insertOne\(\) result \.ops .*insertedId/),
      expect.stringMatching(/deleteOne\(\) result \.result .*deletedCount/),
      expect.stringMatching(/bulkWrite\(\) result \.nModified .*modifiedCount/),
    ]);
  });

  test("removed methods and callbacks", async () => {
    expect(coll.insert).toBeUndefined();
    const found = await coll.findOne({ id: "a" }, () => {});
    expect(found).toBeTruthy();
    expect(warnings()).toEqual([
      expect.stringMatching(/insert\(\) does not exist .*insertOne/),
      expect.stringMatching(/findOne\(\) was given a callback/),
    ]);
  });

  test("off by default", async () => {
    const quiet = await makeStore({ name: DB_NAME, url: URL, dbName: DB_NAME, models: [model], logger });
    try {
      const plain = await quiet.getDriver(model);
      await plain.count({});
      expect(plain.insert).toBeUndefined();
      expect(warnings()).toEqual([]);
    } finally {
      await quiet.dispose();
    }
  });

  test("JERNI_STORE_MONGO_LEGACY_WARNINGS=1 turns it on", async () => {
    process.env.JERNI_STORE_MONGO_LEGACY_WARNINGS = "1";
    const fromEnv = await makeStore({ name: DB_NAME, url: URL, dbName: DB_NAME, models: [model], logger });
    try {
      await (await fromEnv.getDriver(model)).count({});
      expect(warnings()).toEqual([expect.stringMatching(/count\(\) is deprecated/)]);
    } finally {
      delete process.env.JERNI_STORE_MONGO_LEGACY_WARNINGS;
      await fromEnv.dispose();
    }
  });
});

describe("JerniStoreMongoWriteError#err", () => {
  test("is a deprecated, non-enumerable alias of the first write error", () => {
    const writeError = { code: 11000, errmsg: "dup", getOperation: () => ({ q: {} }) };
    const error = new JerniStoreMongoWriteError({ writeErrors: [writeError] }, model);
    const emit = jest.spyOn(process, "emitWarning").mockImplementation(() => {});
    try {
      expect(Object.keys(error)).not.toContain("err");
      expect(error.err).toBe(writeError);
      expect(error.err).toBe(writeError);
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit.mock.calls[0][1]).toMatchObject({ type: "DeprecationWarning" });
    } finally {
      emit.mockRestore();
    }
  });
});

async function clean() {
  const client = await MongoClient.connect(URL);
  await client.db(DB_NAME).dropDatabase();
  await client.close();
}
