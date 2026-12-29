// Operators that need an index ($text, geospatial), server-side JavaScript
// ($where), the less common aggregation stages, and features that only exist
// on newer servers.
//
// Tests marked "MongoDB ≥ x" return early on older servers. CI runs this
// file against 3.6, 4.4, 5.0, 6.0, 7.0 and 8.0, so each of them still runs on
// every server that supports it.
const createHarness = require("./harness");
const { Items } = require("./models");

jest.setTimeout(30000);

let h;
let items;
let coll; // same collection, for index setup and $out/$merge targets
let serverVersion;

const point = (lng, lat) => ({ type: "Point", coordinates: [lng, lat] });

const SEED = [
  { sku: "a", name: "ann", boss: null, title: "green garden hose", qty: 5, cat: "tools", point: point(106.7, 10.77), day: 1 },
  { sku: "b", name: "bob", boss: "ann", title: "red garden shovel", qty: 15, cat: "tools", point: point(106.71, 10.78), day: 2 },
  { sku: "c", name: "cid", boss: "bob", title: "tomato seeds", qty: 25, cat: "seeds", point: point(105.85, 21.03), day: 4 },
  { sku: "d", name: "dan", boss: "bob", title: "pepper seeds pack", qty: 0, cat: "seeds", point: point(108.2, 16.05), day: 5 },
];

beforeAll(async () => {
  h = await createHarness({ dbName: "it_index_stage_ops", port: 19113, models: [Items] });
  items = await h.reader(Items);
  coll = h.db.collection(items.collectionName);
  serverVersion = (await h.db.admin().serverInfo()).versionArray;

  await h.commit("ITEMS_SEEDED", { items: SEED });
  await coll.createIndex({ title: "text" });
  await coll.createIndex({ point: "2dsphere" });
});

afterAll(async () => {
  await h.dispose();
});

function atLeast(version) {
  const wanted = version.split(".").map(Number);
  for (let i = 0; i < wanted.length; i++) {
    const have = serverVersion[i] || 0;
    if (have !== wanted[i]) return have > wanted[i];
  }
  return true;
}

// runs `fn` only on servers that have the feature
const since = (version, name, fn) =>
  test(`${name} (MongoDB ≥ ${version})`, async () => {
    if (!atLeast(version)) return;
    await fn();
  });

async function matched(label, where) {
  await h.commit("ITEMS_MATCHED", { label, where });
  return (await items.find({ matched_by: label }, { projection: { sku: 1 } }).toArray())
    .map((d) => d.sku)
    .sort();
}

const skus = (docs) => docs.map((d) => d.sku);

const SAIGON = point(106.7, 10.77);
const AROUND_SAIGON = {
  type: "Polygon",
  coordinates: [[[106.6, 10.7], [106.8, 10.7], [106.8, 10.9], [106.6, 10.9], [106.6, 10.7]]],
};

describe("query operators in a transform's where", () => {
  test("$text with words", async () => {
    expect(await matched("text-words", { $text: { $search: "garden" } })).toEqual(["a", "b"]);
  });

  test("$text with a phrase and a negated word", async () => {
    expect(await matched("text-phrase", { $text: { $search: '"garden hose"' } })).toEqual(["a"]);
    expect(await matched("text-negated", { $text: { $search: "seeds -pepper" } })).toEqual(["c"]);
  });

  test("$geoIntersects", async () => {
    expect(
      await matched("geo-intersects", { point: { $geoIntersects: { $geometry: AROUND_SAIGON } } }),
    ).toEqual(["a", "b"]);
  });

  test("$near and $nearSphere", async () => {
    expect(
      await matched("near", { point: { $near: { $geometry: SAIGON, $maxDistance: 5000 } } }),
    ).toEqual(["a", "b"]);
    expect(
      await matched("near-sphere", { point: { $nearSphere: { $geometry: SAIGON, $maxDistance: 1e6 } } }),
    ).toEqual(["a", "b", "d"]);
  });

  test("$where", async () => {
    // server-side JavaScript: deprecated since 8.0 but still available
    expect(await matched("where", { $where: "this.qty > 10" })).toEqual(["b", "c"]);
  });

  since("4.4.2", "$rand in $expr", async () => {
    expect(await matched("rand", { $expr: { $lt: [{ $rand: {} }, 2] } })).toEqual(["a", "b", "c", "d"]);
  });
});

describe("index-backed reads through getReader()", () => {
  test("$near sorts by distance", async () => {
    const docs = await items
      .find({ point: { $near: { $geometry: point(106.71, 10.78), $maxDistance: 5000 } } })
      .toArray();
    expect(skus(docs)).toEqual(["b", "a"]);
  });

  test("$nearSphere", async () => {
    const docs = await items
      .find({ point: { $nearSphere: { $geometry: SAIGON, $maxDistance: 1e6 } } })
      .toArray();
    // Da Nang (d) is within 1000 km of Saigon, Hanoi (c) is not
    expect(skus(docs)).toEqual(["a", "b", "d"]);
  });

  test("$text with a textScore projection and sort", async () => {
    const docs = await items
      .find({ $text: { $search: "garden seeds" } }, { projection: { sku: 1, score: { $meta: "textScore" } } })
      .sort({ score: { $meta: "textScore" } })
      .toArray();
    expect(skus(docs).sort()).toEqual(["a", "b", "c", "d"]);
    expect(docs.every((d) => typeof d.score === "number")).toBe(true);
  });
});

describe("aggregation stages", () => {
  test("$geoNear", async () => {
    const docs = await items
      .aggregate([
        { $geoNear: { near: point(105.85, 21.03), distanceField: "dist", spherical: true } },
        { $limit: 2 },
        { $project: { _id: 0, sku: 1, dist: 1 } },
      ])
      .toArray();
    expect(skus(docs)).toEqual(["c", "d"]);
    expect(docs[0].dist).toBeCloseTo(0, 3); // 3.6 returns ~1e-10
  });

  test("$graphLookup", async () => {
    const [ann] = await items
      .aggregate([
        { $match: { name: "ann" } },
        {
          $graphLookup: {
            from: items.collectionName,
            startWith: "$name",
            connectFromField: "name",
            connectToField: "boss",
            as: "reports",
            depthField: "depth",
          },
        },
        { $project: { _id: 0, reports: { name: 1, depth: 1 } } },
      ])
      .toArray();
    const reports = ann.reports.map((r) => [r.name, r.depth]).sort();
    expect(reports).toEqual([
      ["bob", 0],
      ["cid", 1],
      ["dan", 1],
    ]);
  });

  test("$sample", async () => {
    const docs = await items.aggregate([{ $sample: { size: 2 } }]).toArray();
    expect(docs).toHaveLength(2);
    expect(new Set(skus(docs)).size).toBe(2);
  });

  test("$bucketAuto", async () => {
    const buckets = await items.aggregate([{ $bucketAuto: { groupBy: "$qty", buckets: 2 } }]).toArray();
    expect(buckets).toHaveLength(2);
    expect(buckets.reduce((n, b) => n + b.count, 0)).toBe(4);
  });

  test("$redact", async () => {
    const docs = await items
      .aggregate([
        { $redact: { $cond: { if: { $eq: ["$cat", "seeds"] }, then: "$$PRUNE", else: "$$KEEP" } } },
        { $sort: { sku: 1 } },
      ])
      .toArray();
    expect(skus(docs)).toEqual(["a", "b"]);
  });

  test("$collStats and $indexStats", async () => {
    const [stats] = await items.aggregate([{ $collStats: { count: {} } }]).toArray();
    expect(stats.count).toBe(4);

    const indexes = await items.aggregate([{ $indexStats: {} }]).toArray();
    expect(indexes.map((i) => i.name).sort()).toEqual(["_id_", "point_2dsphere", "title_text"]);
  });

  test("$out", async () => {
    await items
      .aggregate([{ $match: { cat: "tools" } }, { $project: { sku: 1, qty: 1 } }, { $out: "items_out" }])
      .toArray();
    const out = await h.db.collection("items_out").find({}, { projection: { _id: 0 } }).sort({ sku: 1 }).toArray();
    expect(out).toEqual([
      { sku: "a", qty: 5 },
      { sku: "b", qty: 15 },
    ]);
  });

  since("4.2", "$merge", async () => {
    const target = h.db.collection("items_merged");
    await target.insertOne({ _id: "tools", total: -1, kept: true });
    await items
      .aggregate([
        { $group: { _id: "$cat", total: { $sum: "$qty" } } },
        { $merge: { into: "items_merged", on: "_id", whenMatched: "merge", whenNotMatched: "insert" } },
      ])
      .toArray();
    expect(await target.find().sort({ _id: 1 }).toArray()).toEqual([
      { _id: "seeds", total: 25 },
      { _id: "tools", total: 20, kept: true },
    ]);
  });

  since("4.2", "$set and $unset stages", async () => {
    const [doc] = await items
      .aggregate([
        { $match: { sku: "a" } },
        { $set: { double: { $multiply: ["$qty", 2] } } },
        { $unset: ["_id", "point", "title", "matched_by", "__v", "__op"] },
        { $project: { sku: 1, double: 1 } },
      ])
      .toArray();
    expect(doc).toEqual({ sku: "a", double: 10 });
  });

  since("4.0", "type conversion: $toString, $convert, $toInt", async () => {
    const [doc] = await items
      .aggregate([
        { $match: { sku: "b" } },
        {
          $project: {
            _id: 0,
            str: { $toString: "$qty" },
            num: { $toInt: "12" },
            bad: { $convert: { input: "$title", to: "int", onError: -1 } },
          },
        },
      ])
      .toArray();
    expect(doc).toEqual({ str: "15", num: 12, bad: -1 });
  });

  since("4.4", "$unionWith", async () => {
    const docs = await items
      .aggregate([
        { $match: { cat: "tools" } },
        { $project: { _id: 0, sku: 1 } },
        { $unionWith: { coll: items.collectionName, pipeline: [{ $match: { cat: "seeds" } }, { $project: { _id: 0, sku: 1 } }] } },
      ])
      .toArray();
    expect(skus(docs).sort()).toEqual(["a", "b", "c", "d"]);
  });

  since("5.0", "$setWindowFields running total", async () => {
    const docs = await items
      .aggregate([
        {
          $setWindowFields: {
            sortBy: { sku: 1 },
            output: { running: { $sum: "$qty", window: { documents: ["unbounded", "current"] } } },
          },
        },
        { $project: { _id: 0, sku: 1, running: 1 } },
      ])
      .toArray();
    expect(docs).toEqual([
      { sku: "a", running: 5 },
      { sku: "b", running: 20 },
      { sku: "c", running: 45 },
      { sku: "d", running: 45 },
    ]);
  });

  since("5.1", "$densify", async () => {
    const days = await items
      .aggregate([
        { $project: { _id: 0, day: 1 } },
        { $densify: { field: "day", range: { step: 1, bounds: "full" } } },
        { $sort: { day: 1 } },
      ])
      .toArray();
    expect(days.map((d) => d.day)).toEqual([1, 2, 3, 4, 5]);
  });

  since("5.3", "$fill", async () => {
    const docs = await items
      .aggregate([
        { $project: { _id: 0, day: 1, qty: 1 } },
        { $densify: { field: "day", range: { step: 1, bounds: "full" } } },
        { $fill: { sortBy: { day: 1 }, output: { qty: { method: "locf" } } } },
        { $sort: { day: 1 } },
      ])
      .toArray();
    expect(docs.map((d) => d.qty)).toEqual([5, 15, 15, 25, 0]);
  });
});
