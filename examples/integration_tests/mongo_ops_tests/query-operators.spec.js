// Query operators used in the `where` filter of transform operations. Each
// ITEMS_MATCHED event runs updateMany with the filter under test and tags the
// documents it matched, so the test checks the filter as the store applies it.
const createHarness = require("./harness");
const { Items } = require("./models");

jest.setTimeout(30000);

let h;
let items;

const SEED = [
  { sku: "a", qty: 5, price: 10, kind: "tool", tags: ["red", "big"], size: { h: 10, w: 2 }, code: "AB-1", parts: [{ n: "x", q: 1 }, { n: "y", q: 5 }], spare: null, bits: 0b0101, loc: [1, 1] },
  { sku: "b", qty: 15, price: 20, kind: "tool", tags: ["blue"], size: { h: 3, w: 4 }, code: "ab-2", parts: [{ n: "x", q: 7 }], bits: 0b0011, loc: [9, 9] },
  { sku: "c", qty: 25, price: 5, kind: "seed", tags: ["red", "small"], size: { h: 1, w: 1 }, code: "CD-3", parts: [], label: "c", loc: [4, 4] },
  { sku: "d", qty: 0, price: "n/a", kind: "seed", tags: [], size: { h: 8, w: 8 }, code: "XY-4", parts: [{ n: "z", q: 2 }], bits: 0b1000 },
];

beforeAll(async () => {
  h = await createHarness({ dbName: "it_query_ops", port: 19111, models: [Items] });
  items = await h.reader(Items);
  await h.commit("ITEMS_SEEDED", { items: SEED });
});

afterAll(async () => {
  await h.dispose();
});

async function matched(label, where) {
  await h.commit("ITEMS_MATCHED", { label, where });
  return (await items.find({ matched_by: label }, { projection: { sku: 1 } }).toArray())
    .map((d) => d.sku)
    .sort();
}

const cases = [
  // comparison
  ["$eq", { qty: { $eq: 15 } }, ["b"]],
  ["implicit equality", { kind: "seed" }, ["c", "d"]],
  ["$ne", { kind: { $ne: "tool" } }, ["c", "d"]],
  ["$gt", { qty: { $gt: 15 } }, ["c"]],
  ["$gte", { qty: { $gte: 15 } }, ["b", "c"]],
  ["$lt", { qty: { $lt: 5 } }, ["d"]],
  ["$lte", { qty: { $lte: 5 } }, ["a", "d"]],
  ["$in", { sku: { $in: ["a", "c", "zz"] } }, ["a", "c"]],
  ["$nin", { sku: { $nin: ["a", "c"] } }, ["b", "d"]],
  // logical
  ["$and", { $and: [{ kind: "tool" }, { qty: { $gt: 5 } }] }, ["b"]],
  ["$or", { $or: [{ qty: 0 }, { price: 20 }] }, ["b", "d"]],
  ["$nor", { $nor: [{ kind: "tool" }, { qty: 0 }] }, ["c"]],
  ["$not", { qty: { $not: { $gt: 5 } } }, ["a", "d"]],
  // element
  ["$exists: true", { label: { $exists: true } }, ["c"]],
  ["$exists: false", { bits: { $exists: false } }, ["c"]],
  ["null matches null and missing", { spare: null }, ["a", "b", "c", "d"]],
  ["$type by alias", { price: { $type: "string" } }, ["d"]],
  ["$type null", { spare: { $type: "null" } }, ["a"]],
  ["$type number", { price: { $type: "number" } }, ["a", "b", "c"]],
  // evaluation
  ["$regex", { code: { $regex: "^ab", $options: "i" } }, ["a", "b"]],
  ["$regex anchored at the end", { code: { $regex: "-[34]$" } }, ["c", "d"]],
  ["$mod", { qty: { $mod: [10, 5] } }, ["a", "b", "c"]],
  ["$expr", { $expr: { $gt: ["$size.h", "$size.w"] } }, ["a"]],
  [
    "$jsonSchema",
    { $jsonSchema: { required: ["label"], properties: { qty: { bsonType: "int", minimum: 20 } } } },
    ["c"],
  ],
  // array
  ["array contains", { tags: "red" }, ["a", "c"]],
  ["$all", { tags: { $all: ["red", "big"] } }, ["a"]],
  ["$size", { tags: { $size: 0 } }, ["d"]],
  ["$elemMatch", { parts: { $elemMatch: { n: "x", q: { $gt: 3 } } } }, ["b"]],
  ["dotted path into array of documents", { "parts.n": "z" }, ["d"]],
  ["numeric index path", { "tags.0": "red" }, ["a", "c"]],
  // embedded documents
  ["dotted path", { "size.h": { $gte: 8 } }, ["a", "d"]],
  ["whole embedded document", { size: { h: 1, w: 1 } }, ["c"]],
  // bitwise
  ["$bitsAllSet", { bits: { $bitsAllSet: 0b0001 } }, ["a", "b"]],
  ["$bitsAnySet", { bits: { $bitsAnySet: 0b1100 } }, ["a", "d"]],
  ["$bitsAllClear", { bits: { $bitsAllClear: 0b0001 } }, ["d"]],
  ["$bitsAnyClear", { bits: { $bitsAnyClear: 0b0011 } }, ["a", "d"]],
  // geospatial (no index needed for $geoWithin)
  ["$geoWithin $box", { loc: { $geoWithin: { $box: [[0, 0], [5, 5]] } } }, ["a", "c"]],
  ["$geoWithin $center", { loc: { $geoWithin: { $center: [[9, 9], 1] } } }, ["b"]],
  [
    "$geoWithin $geometry",
    { loc: { $geoWithin: { $geometry: { type: "Polygon", coordinates: [[[3, 3], [6, 3], [6, 6], [3, 6], [3, 3]]] } } } },
    ["c"],
  ],
  // comment
  ["$comment", { kind: "tool", $comment: "tools only" }, ["a", "b"]],
];

test.each(cases)("%s", async (label, where, expected) => {
  expect(await matched(label, where)).toEqual(expected);
});
