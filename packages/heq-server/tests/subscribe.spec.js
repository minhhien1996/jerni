const got = require("got");
const ports = require("port-authority");
const createServer = require("./createHeqServer");
const ensureDestroy = require("./teardown");
const commitSomething = require("./testCommit");
const simpleParse = require("./simpleParse");
const readStream = require("./readStream");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

describe("http::subscribe", () => {
  it("should able to subscribe from the beginning", async () => {
    jest.setTimeout(500);
    const port = await ports.find(32000);
    const server = await createServer(port, "__testSub1__");
    ensureDestroy(server);

    for (let i = 0; i < 5; ++i) await commitSomething({ port });

    const stream = got.stream(`http://localhost:${port}/subscribe`, {
      headers: {
        "Last-Event-ID": 2,
        "Burst-Time": 1,
        "Burst-Count": 2,
      },
    });

    // stop after receiving event #5
    const text = await readStream(stream, { isDone: t => t.includes("id: 5") });

    expect(simpleParse(text)).toEqual([
      { id: 3, payload: { key: "value" }, type: "TEST" },
      { id: 4, payload: { key: "value" }, type: "TEST" },
      { id: 5, payload: { key: "value" }, type: "TEST" },
    ]);
  });

  it("should able to subscribe from a past event id", async () => {
    jest.setTimeout(500);
    const port = await ports.find(32000);
    const server = await createServer(port, "__testSub2__");
    ensureDestroy(server);

    for (let i = 0; i < 5; ++i) await commitSomething({ port });

    const stream = got.stream(`http://localhost:${port}/subscribe`, {
      headers: {
        "Last-Event-ID": 2,
        "Burst-Time": 10,
        "Burst-Count": 3,
      },
    });

    const reading = readStream(stream, { isDone: t => t.includes("id: 10") });

    for (let i = 0; i < 5; ++i) await commitSomething({ port });

    // stop after receiving event #10
    const events = simpleParse(await reading);

    expect(events).toEqual([
        { id: 3, payload: { key: "value" }, type: "TEST" },
        { id: 4, payload: { key: "value" }, type: "TEST" },
        { id: 5, payload: { key: "value" }, type: "TEST" },
        { id: 6, payload: { key: "value" }, type: "TEST" },
        { id: 7, payload: { key: "value" }, type: "TEST" },
        { id: 8, payload: { key: "value" }, type: "TEST" },
        { id: 9, payload: { key: "value" }, type: "TEST" },
      { id: 10, payload: { key: "value" }, type: "TEST" },
    ]);
  });

  process.env.REDIS_E2E &&
    it("should wait for a specific time ", async () => {
      const port = await ports.find(32000);
      const server = await createServer(port, "__testSub3__");
      ensureDestroy(server);

      const stream = got.stream(`http://localhost:${port}/subscribe`, {
        headers: {
          "Last-Event-ID": 0,
          "Burst-Time": 100,
        },
      });

      const reading = readStream(stream, { stopAfterMs: 400 });

      for (let i = 0; i < 5; ++i) {
        await sleep(45);
        await commitSomething({ port });
      }

      const received = [];
      for (const item of (await reading).split("\n\n")) {
        if (item.startsWith(":ok")) {
          continue;
        }

        const idRow = item.split("\n")[0];
        const id = idRow.substr(4);
        if (id) received.push(id);
      }

      expect(received).toEqual(["2", "4", "5"]);
    });

  it("should only return a subset of events matching types", async () => {
    const port = await ports.find(32000);
    const server = await createServer(port, "__testSub4__");

    ensureDestroy(server);

    const stream = got.stream(`http://localhost:${port}/subscribe?includes=A`, {
      headers: {
        "Last-Event-ID": 0,
        "Burst-Time": 10,
      },
    });

    (async function() {
      await commitSomething({
        port,
        reqBody: {
          type: "A",
        },
      });
      await commitSomething({
        port,
        reqBody: {
          type: "B",
        },
      });
      await commitSomething({
        port,
        reqBody: {
          type: "A",
        },
      });
      await commitSomething({
        port,
        reqBody: {
          type: "A",
        },
      });
      await commitSomething({
        port,
        reqBody: {
          type: "B",
        },
      });
      await commitSomething({
        port,
        reqBody: {
          type: "A",
        },
      });
    })();

    const text = await readStream(stream, { isDone: t => t.includes("id: 6") });

    expect(simpleParse(text)).toEqual([
      { id: 1, type: "A" },
      { id: 3, type: "A" },
      { id: 4, type: "A" },
      { id: 6, type: "A" },
    ]);
  });
});
