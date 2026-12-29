const JerniPersistenceTimeout = require("../lib/JerniPersistenceTimeout");
const createJourney = require("../lib/createJourney2");
const makeServer = require("./makeServer");
const makeTestStore = require("./makeTestStore");

// waitFor() is documented to take the event returned by commit(), but callers
// also pass a bare { id } (e.g. an id they read back). Such an object has no
// `meta`, which used to throw inside waitFor and leave the promise pending.
describe("#waitFor with a bare { id }", () => {
  let server;
  let journey;
  let subInstance;

  beforeEach(async () => {
    ({ server } = await makeServer({ port: 19061, ns: "test_wait_for_bare_id" }));
  });

  afterEach(async () => {
    if (journey) await journey.dispose();
    if (subInstance) await subInstance.dispose();
    journey = subInstance = undefined;
    server.destroy();
  });

  it("resolves once the event is persisted", async () => {
    const store = makeTestStore((event) => event.id);
    journey = createJourney({ writeTo: "http://localhost:19061", stores: [store] });
    subInstance = createJourney({ writeTo: "http://localhost:19061", stores: [store] });

    (async function () {
      // eslint-disable-next-line no-unused-vars
      for await (const output of subInstance.begin({ pulseTime: 1 })) {
      }
    })();

    const { id } = await journey.commit({ type: "test" });
    await journey.waitFor({ id }, 1000);

    expect(await store.getDriver()).toEqual([id]);
  });

  it("rejects with JerniPersistenceTimeout when the event is never persisted", async () => {
    const store = makeTestStore((event) => event.id);
    journey = createJourney({ writeTo: "http://localhost:19061", stores: [store] });

    const { id } = await journey.commit({ type: "test" });

    await expect(journey.waitFor({ id }, 100)).rejects.toBeInstanceOf(
      JerniPersistenceTimeout,
    );
  });
});
