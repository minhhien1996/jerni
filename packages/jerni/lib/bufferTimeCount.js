// Groups items of an async iterable into batches. A batch is yielded when it
// reaches `count` items, or every `time` ms since the previous batch (possibly
// empty), like @async-generator/buffer-time-count.
//
// Unlike that package, its timer stops: when the source ends, when the
// consumer stops iterating, or at the first tick after `isStopped()` returns
// true. A source that never ends (an aborted subscription) would otherwise
// keep a timer running forever.
const TICK = Symbol("tick");

module.exports = async function* bufferTimeCount(
  source,
  time,
  count,
  isStopped = () => false,
) {
  const iterator = source[Symbol.asyncIterator]();
  let buffer = [];
  let timer = null;
  let tick = null;
  let next = iterator.next();

  const armTimer = () => {
    clearTimeout(timer);
    tick = new Promise((resolve) => {
      timer = setTimeout(() => resolve(TICK), time);
    });
  };

  const flush = () => {
    const batch = buffer;
    buffer = [];
    armTimer();
    return batch;
  };

  armTimer();

  try {
    while (true) {
      const result = await Promise.race([next, tick]);

      if (result === TICK) {
        if (isStopped()) break;
        yield flush();
        continue;
      }

      if (result.done) break;

      buffer.push(result.value);
      next = iterator.next();

      if (buffer.length >= count) {
        yield flush();
      }
    }

    if (buffer.length) yield buffer;
  } finally {
    clearTimeout(timer);
  }
};
