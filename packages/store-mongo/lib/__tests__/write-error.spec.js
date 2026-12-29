const { MongoClient } = require("mongodb");
const makeStore = require("../makeStore");
const JerniStoreMongoWriteError = require("../JerniStoreMongoWriteError");

const URL = process.env.MONGODB_URL || "mongodb://127.0.0.1:27017";
const DB_NAME = "test_write_error";

const model = {
  name: "counters",
  version: "1",
  transform(event) {
    if (event.type === "CREATED") {
      return [{ insertOne: { _id: 1, label: "not a number" } }];
    }
    if (event.type === "INCREMENTED") {
      // $inc on a string field is rejected by the server (TypeMismatch)
      return [{ updateOne: { where: { _id: 1 }, changes: { $inc: { label: 1 } } } }];
    }
    return [];
  },
};

describe("JerniStoreMongoWriteError", () => {
  let store;

  beforeAll(async () => {
    const client = await MongoClient.connect(URL);
    await client.db(DB_NAME).dropDatabase();
    await client.close();

    store = await makeStore({ name: DB_NAME, url: URL, dbName: DB_NAME, models: [model] });
  });

  afterAll(async () => {
    await store.dispose();
  });

  it("wraps a failed bulk write with the model, code, failed op and write errors", async () => {
    await store.handleEvents([{ id: 1, type: "CREATED" }]);

    const error = await store
      .handleEvents([{ id: 2, type: "INCREMENTED" }])
      .then(
        () => null,
        (err) => err,
      );

    expect(error).toBeInstanceOf(JerniStoreMongoWriteError);
    expect(error.name).toBe("JerniStoreMongoWriteError");
    expect(error.model).toEqual({ name: "counters", version: "1" });
    expect(error.code).toBe(14); // TypeMismatch
    expect(error.message).toMatch(/\$inc/);
    expect(error.writeErrors).toHaveLength(1);
    expect(error.op).toMatchObject({
      q: { $and: [{ _id: 1 }, expect.any(Object)] },
      u: { $inc: { label: 1 } },
    });
    expect(error.cause).toBeDefined();
  });
});
