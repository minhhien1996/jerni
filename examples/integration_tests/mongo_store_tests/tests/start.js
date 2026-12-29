// Runs a subscriber journey until `reporter` returns a truthy value.
// The returned promise also has `stop()`, which disposes the journey for
// tests that never break out of the loop.
module.exports = function start(reporter, initializer, ...params) {
  const ready = initializer(...params);

  const done = (async () => {
    const journey = await ready;
    for await (const output of journey.begin()) {
      const brk = await reporter(output);
      if (brk) break;
    }
    await journey.dispose();
  })();

  done.stop = async () => (await ready).dispose();
  return done;
};
