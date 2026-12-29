// Runs a real jerni pipeline for one test file:
//   journey.commit() -> heq-server (in memory) -> subscriber journey
//   -> @jerni/store-mongo -> MongoDB -> journey.getReader()
//
// Every test file gets its own database and port so files can run in
// parallel.
const micro = require("micro");
const enableDestroy = require("server-destroy");
const heqServer = require("heq-server");
const inMemoryQueue = require("heq-server/src/adapters/in-memory");
const createJourney = require("jerni");
const { MongoClient } = require("mongodb");
const { makeStore } = require("@jerni/store-mongo");

const MONGODB_URL = process.env.MONGODB_URL || "mongodb://127.0.0.1:27017";

async function startHeqServer(port) {
  const queue = await inMemoryQueue();
  const server = micro(await heqServer({ queue }));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, resolve);
  });
  enableDestroy(server);
  return server;
}

module.exports = async function createHarness({ dbName, port, models }) {
  const client = await MongoClient.connect(MONGODB_URL);
  await client.db(dbName).dropDatabase();

  const server = await startHeqServer(port);
  const writeTo = `http://localhost:${port}`;

  const store = (name) =>
    makeStore({ name, url: MONGODB_URL, dbName, models });

  // the "API" side commits events and reads read models
  const api = createJourney({ writeTo, stores: [await store(`${dbName}_api`)] });
  // the "worker" side projects events into MongoDB
  const worker = createJourney({ writeTo, stores: [await store(`${dbName}_worker`)] });

  // runs until worker.dispose(); the loop itself never needs to finish
  (async () => {
    // eslint-disable-next-line no-unused-vars
    for await (const output of worker.begin({ pulseTime: 1 })) {
    }
  })();

  return {
    db: client.db(dbName),

    /** commit an event and wait until it is projected */
    async commit(type, payload) {
      const event = await api.commit({ type, payload });
      await api.waitFor(event, 5000);
      return event;
    },

    /** commit several events in order, then wait for the last one */
    async commitAll(events) {
      let last;
      for (const [type, payload] of events) {
        last = await api.commit({ type, payload });
      }
      await api.waitFor(last, 5000);
      return last;
    },

    reader(model) {
      return api.getReader(model);
    },

    async dispose() {
      await api.dispose();
      await worker.dispose();
      server.destroy();
      await client.close();
    },
  };
};
