const makeTestStore = require("./makeTestStore");
const createJourney = require("../lib/createJourney2");
const makeTestLogger = require("./makeTestLogger");
const makeServer = require("./makeServer");

describe("IO error handling", () => {
  it("should recover when connection to heq-server fails", async () => {
    jest.setTimeout(2000);
    const [logger, logs] = makeTestLogger();
    let { queue, server } = await makeServer({
      ns: "test-begin-method",
      port: 19070,
    });

    try {
      const store = makeTestStore((event) => event.id);

      const journey = createJourney({
        writeTo: "http://localhost:19070",
        stores: [store],
        logger,
      });

      await journey.commit({ type: "event1", payload: {} });

      (async function () {
        await sleep(100);
        logger.debug("[test] kill");
        server.destroy();
        await sleep(100);
        server = (
          await makeServer({
            ns: "test-begin-method",
            port: 19070,
            queue,
          })
        ).server;
        logger.debug("[test] server restored");
        await journey.commit({ type: "event2", payload: {} });
      })();

      const db = await store.getDriver();
      for await (const output of journey.begin()) {
        if (output.some((o) => o === "done 2")) break;
      }

      expect(db).toEqual([1, 2]);
    } finally {
      server.destroy();
    }

    // The exact error text ("aborted", "ReadError", "ECONNREFUSED ::1" vs
    // "127.0.0.1", ...) and the number of retries depend on the Node version
    // and timing, so assert on the recovery sequence instead of a snapshot.
    const indexOf = (pattern) => logs.findIndex((line) => pattern.test(line));
    const kill = indexOf(/\[test\] kill/);
    const reconnect = indexOf(/reconnection scheduled after \d+ms/);
    const restored = indexOf(/\[test\] server restored/);
    const event2 = indexOf(/handling event #2/);

    expect(indexOf(/handling event #1/)).toBeGreaterThan(-1);
    expect(kill).toBeGreaterThan(-1);
    expect(reconnect).toBeGreaterThan(kill);
    expect(restored).toBeGreaterThan(reconnect);
    expect(event2).toBeGreaterThan(restored);
    // reconnects resume after the last handled event
    expect(logs.slice(kill).join("\n")).toContain("'last-event-id': '1'");
  });
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
