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
  }
};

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
