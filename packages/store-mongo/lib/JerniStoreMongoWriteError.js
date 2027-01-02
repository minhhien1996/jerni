// Wraps the driver's MongoBulkWriteError (or any error thrown by bulkWrite)
// with the model that failed.
module.exports = class JerniStoreMongoWriteError extends Error {
  constructor(bulkWriteError, model) {
    const writeErrors = toArray(bulkWriteError.writeErrors);
    const firstWriteError = writeErrors[0];

    super(
      (firstWriteError && firstWriteError.errmsg) ||
        bulkWriteError.errmsg ||
        bulkWriteError.message,
    );
    this.name = "JerniStoreMongoWriteError";

    this.model = { name: model.name, version: model.version };
    this.code =
      bulkWriteError.code != null
        ? bulkWriteError.code
        : firstWriteError && firstWriteError.code;
    this.writeErrors = writeErrors;
    // the operation that failed first, as sent to bulkWrite
    this.op = firstWriteError ? getOp(firstWriteError) : undefined;
    this.cause = bulkWriteError;

    // 1.x exposed the failed write as `err`. Kept as a deprecated,
    // non-enumerable alias so old onError handlers keep working.
    Object.defineProperty(this, "err", {
      enumerable: false,
      configurable: true,
      get() {
        warnErrDeprecated();
        return firstWriteError;
      },
    });
  }
};

let errDeprecationWarned = false;
function warnErrDeprecated() {
  if (errDeprecationWarned) return;
  errDeprecationWarned = true;
  process.emitWarning(
    "JerniStoreMongoWriteError#err is deprecated. Use writeErrors[0], code and op, or cause.",
    { type: "DeprecationWarning", code: "JERNI_STORE_MONGO_ERR" },
  );
}

function toArray(writeErrors) {
  if (!writeErrors) return [];
  return Array.isArray(writeErrors) ? writeErrors : [writeErrors];
}

function getOp(writeError) {
  if (typeof writeError.getOperation === "function") {
    return writeError.getOperation();
  }
  return writeError.op || (writeError.err && writeError.err.op);
}
