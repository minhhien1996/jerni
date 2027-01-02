// Translates MongoClient options that driver 3.x accepted but driver 6.x
// rejects with `MongoParseError: option … is not supported`, so a store
// configured for 1.x still starts. Each translated or dropped option is
// reported once through `warn`.
//
// Only the options object is translated, not options in the connection
// string.

// old name -> [new name, value mapper]
const RENAMED = {
  poolSize: ["maxPoolSize"],
  minSize: ["minPoolSize"],
  sslCA: ["ca"],
  sslCert: ["cert"],
  sslKey: ["key"],
  sslPass: ["passphrase"],
  sslValidate: ["tlsAllowInvalidCertificates", (validate) => !validate],
};

// old name -> why it can be dropped
const DROPPED = {
  autoReconnect: "the driver reconnects by itself",
  auto_reconnect: "the driver reconnects by itself",
  reconnectTries: "the driver retries by itself (see serverSelectionTimeoutMS)",
  reconnectInterval: "the driver retries by itself (see serverSelectionTimeoutMS)",
  numberOfRetries: "the driver retries by itself (see retryReads/retryWrites)",
  bufferMaxEntries: "operations wait for server selection instead",
  keepAlive: "TCP keep-alive is always on",
  keepAliveInitialDelay: "TCP keep-alive is always on",
  ha: "monitoring is always on",
  haInterval: "use heartbeatFrequencyMS",
  domainsEnabled: "removed",
  loggerLevel: "use the driver's MONGODB_LOG_* environment variables",
  logger: "use the driver's MONGODB_LOG_* environment variables",
  promiseLibrary: "native promises are always used",
  validateOptions: "options are always validated",
  useUnifiedTopology: "has no effect since driver 4",
  useNewUrlParser: "has no effect since driver 4",
  useFindAndModify: "a mongoose option, not a driver option",
  useCreateIndex: "a mongoose option, not a driver option",
};

module.exports = function translateClientOptions(opts = {}, warn = () => {}) {
  const translated = {};

  for (const [key, value] of Object.entries(opts)) {
    if (RENAMED[key]) {
      const [newKey, mapValue = (v) => v] = RENAMED[key];
      if (opts[newKey] === undefined) translated[newKey] = mapValue(value);
      warn(
        `mongoClientOpts.${key} is not supported by the mongodb 6 driver; ` +
          `using ${newKey} instead. Rename it in your store config.`,
      );
      continue;
    }

    if (DROPPED[key]) {
      warn(
        `mongoClientOpts.${key} is not supported by the mongodb 6 driver and ` +
          `was ignored (${DROPPED[key]}). Remove it from your store config.`,
      );
      continue;
    }

    translated[key] = value;
  }

  return translated;
};

module.exports.RENAMED = RENAMED;
module.exports.DROPPED = DROPPED;
