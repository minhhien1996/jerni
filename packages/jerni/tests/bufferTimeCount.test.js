const bufferTimeCount = require("../lib/bufferTimeCount");
const subject = require("@async-generator/subject");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Records the timers created while it is installed and forgets each one when
// it fires or is cleared, so `pending` lists the timers still scheduled.
function trackTimers() {
  const { setTimeout: realSet, clearTimeout: realClear } = global;
  const pending = new Set();
  global.setTimeout = (fn, ms, ...args) => {
    const timer = realSet(
      (...a) => {
        pending.delete(timer);
        fn(...a);
      },
      ms,
      ...args,
    );
    pending.add(timer);
    return timer;
  };
  global.clearTimeout = (timer) => {
    pending.delete(timer);
    realClear(timer);
  };
  return {
    pending,
    restore() {
      global.setTimeout = realSet;
      global.clearTimeout = realClear;
    },
  };
}

describe("bufferTimeCount", () => {
  it("yields a batch as soon as it reaches count", async () => {
    async function* source() {
      yield* [1, 2, 3, 4, 5];
    }
    const batches = [];
    for await (const batch of bufferTimeCount(source(), 1000, 2)) {
      batches.push(batch);
    }
    expect(batches).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("yields what it has after `time` ms", async () => {
    const [source$, feed] = subject();
    const batches = bufferTimeCount(source$, 20, 100);

    // subject() only wakes a consumer that is already waiting
    const first = batches.next();
    await sleep(1);
    feed(1);
    feed(2);
    expect((await first).value).toEqual([1, 2]);
    // nothing arrived: an empty batch on the next tick
    expect((await batches.next()).value).toEqual([]);
    await batches.return();
  });

  it("stops its timer at the first tick after isStopped() turns true", async () => {
    const [source$] = subject(); // never yields, never ends
    let stopped = false;
    const timers = trackTimers();

    const done = (async () => {
      const batches = [];
      for await (const batch of bufferTimeCount(source$, 5, 100, () => stopped)) {
        batches.push(batch);
      }
      return batches;
    })();

    await sleep(30);
    stopped = true;
    const batches = await done;

    expect(batches.length).toBeGreaterThan(0);
    expect(batches.every((b) => b.length === 0)).toBe(true);
    timers.restore();
    expect(timers.pending.size).toBe(0);
  });

  it("clears its timer when the consumer stops iterating", async () => {
    const [source$, feed] = subject();

    setTimeout(() => {
      feed("a");
      feed("b");
    }, 1);
    const timers = trackTimers();
    for await (const batch of bufferTimeCount(source$, 50, 2)) {
      expect(batch).toEqual(["a", "b"]);
      break;
    }

    timers.restore();
    expect(timers.pending.size).toBe(0);
  });
});
