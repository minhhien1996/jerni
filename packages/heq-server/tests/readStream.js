// Collects a subscription stream until `isDone(text)` returns true (or the
// optional `stopAfterMs` elapses), then closes the stream from the client side.
//
// The tests used to stop by destroying the server and waiting for the client
// stream's "end", but old got versions on newer Node never emit "end" or
// "error" for a destroyed socket, so the tests hung.
module.exports = function readStream(stream, { isDone = () => false, stopAfterMs } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let timer;

    const finish = () => {
      clearTimeout(timer);
      stream.removeAllListeners("data");
      stream.on("error", () => {});
      stream.destroy();
      resolve(chunks.join(""));
    };

    if (stopAfterMs !== undefined) timer = setTimeout(finish, stopAfterMs);

    stream.on("data", data => {
      chunks.push(String(data));
      if (isDone(chunks.join(""))) finish();
    });
    stream.on("error", err => {
      clearTimeout(timer);
      reject(err);
    });
  });
};
