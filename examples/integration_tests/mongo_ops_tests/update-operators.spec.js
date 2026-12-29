// Update operators emitted by transforms, end to end through jerni and
// @jerni/store-mongo. See COVERAGE.md for the operator checklist.
const { Timestamp } = require("mongodb");
const createHarness = require("./harness");
const { Zones } = require("./models");

jest.setTimeout(30000);

let h;
let zones;

beforeAll(async () => {
  h = await createHarness({ dbName: "it_update_ops", port: 19110, models: [Zones] });
  zones = await h.reader(Zones);
});

afterAll(async () => {
  await h.dispose();
});

const HIDDEN = { _id: 0, __v: 0, __op: 0 };
const zone = (id) => zones.findOne({ id }, { projection: HIDDEN });

async function createZone(id, extra = {}) {
  await h.commit("ZONE_CREATED", {
    id,
    site_id: "site-1",
    name: `zone ${id}`,
    price: 10,
    low: 5,
    high: 5,
    ...extra,
  });
}

describe("insert", () => {
  test("insertOne projects the document with optimistic-locking fields", async () => {
    await createZone("ins-1", { note: "hello" });

    const doc = await zones.findOne({ id: "ins-1" });
    expect(doc).toMatchObject({
      id: "ins-1",
      site_id: "site-1",
      end_at: null,
      note: "hello",
      tags: [],
    });
    expect(doc.__v).toEqual(expect.any(Number));
    expect(doc.__op).toBe(0);
  });

  test("insertMany projects every document with increasing __op", async () => {
    await h.commit("ZONES_IMPORTED", {
      zones: [
        { id: "imp-1", site_id: "site-imp" },
        { id: "imp-2", site_id: "site-imp" },
        { id: "imp-3", site_id: "site-imp" },
      ],
    });

    const docs = await zones
      .find({ site_id: "site-imp" }, { projection: { _id: 0, id: 1, __op: 1 } })
      .sort({ id: 1 })
      .toArray();
    expect(docs.map((d) => d.id)).toEqual(["imp-1", "imp-2", "imp-3"]);
    expect(new Set(docs.map((d) => d.__op)).size).toBe(3);
  });
});

describe("field update operators", () => {
  test("$set", async () => {
    await createZone("set-1");
    await h.commit("ZONE_RENAMED", { id: "set-1", name: "renamed" });
    expect((await zone("set-1")).name).toBe("renamed");
  });

  test("`change` is an alias of `changes`", async () => {
    await createZone("alias-1");
    await h.commit("ZONE_REDESCRIBED", { id: "alias-1", note: "via change" });
    expect((await zone("alias-1")).note).toBe("via change");
  });

  test("the store stamps __v and __op on every update", async () => {
    await createZone("stamp-1");
    const event = await h.commit("ZONE_RENAMED", { id: "stamp-1", name: "stamped" });
    const doc = await zones.findOne({ id: "stamp-1" });
    expect(doc.__v).toBe(event.id);
    expect(doc.__op).toBe(0);
  });

  test("two events inserting the same id create two documents", async () => {
    await createZone("replay-1");
    await createZone("replay-1");
    // the insert guard only skips re-applying the same event; without a
    // unique index, a second event's insert is a new document
    expect(await zones.countDocuments({ id: "replay-1" })).toBe(2);
  });

  test("$unset", async () => {
    await createZone("unset-1", { note: "to be removed" });
    await h.commit("ZONE_NOTE_CLEARED", { id: "unset-1" });
    expect(await zone("unset-1")).not.toHaveProperty("note");
  });

  test("$inc", async () => {
    await createZone("inc-1");
    await h.commit("ZONE_VISITED", { id: "inc-1", count: 2 });
    await h.commit("ZONE_VISITED", { id: "inc-1", count: 3 });
    expect((await zone("inc-1")).visits).toBe(5);
  });

  test("$mul", async () => {
    await createZone("mul-1", { price: 10 });
    await h.commit("ZONE_PRICE_SCALED", { id: "mul-1", factor: 1.5 });
    expect((await zone("mul-1")).price).toBe(15);
  });

  test("$min only lowers the value", async () => {
    await createZone("min-1", { low: 5 });
    await h.commit("ZONE_LOW_OBSERVED", { id: "min-1", value: 7 });
    expect((await zone("min-1")).low).toBe(5);
    await h.commit("ZONE_LOW_OBSERVED", { id: "min-1", value: 2 });
    expect((await zone("min-1")).low).toBe(2);
  });

  test("$max only raises the value", async () => {
    await createZone("max-1", { high: 5 });
    await h.commit("ZONE_HIGH_OBSERVED", { id: "max-1", value: 3 });
    expect((await zone("max-1")).high).toBe(5);
    await h.commit("ZONE_HIGH_OBSERVED", { id: "max-1", value: 9 });
    expect((await zone("max-1")).high).toBe(9);
  });

  test("$rename", async () => {
    await createZone("rename-1", { legacy_code: "Z-01" });
    await h.commit("ZONE_CODE_MIGRATED", { id: "rename-1" });
    const doc = await zone("rename-1");
    expect(doc.code).toBe("Z-01");
    expect(doc).not.toHaveProperty("legacy_code");
  });

  test("$currentDate as date and as timestamp", async () => {
    await createZone("date-1");
    const before = Date.now() - 60_000;
    await h.commit("ZONE_TOUCHED", { id: "date-1" });
    const doc = await zone("date-1");
    expect(doc.touched_at).toBeInstanceOf(Date);
    expect(doc.touched_at.getTime()).toBeGreaterThan(before);
    expect(doc.touched_ts).toBeInstanceOf(Timestamp);
  });

  test("$bit and / or / xor", async () => {
    await createZone("bit-1", { flags: 0b0101 });
    await h.commit("ZONE_FLAGS_CHANGED", { id: "bit-1", op: "or", mask: 0b0010 });
    expect((await zone("bit-1")).flags).toBe(0b0111);
    await h.commit("ZONE_FLAGS_CHANGED", { id: "bit-1", op: "and", mask: 0b0110 });
    expect((await zone("bit-1")).flags).toBe(0b0110);
    await h.commit("ZONE_FLAGS_CHANGED", { id: "bit-1", op: "xor", mask: 0b0011 });
    expect((await zone("bit-1")).flags).toBe(0b0101);
  });

  test("soft delete with a null-equality guard: updateOne and updateMany", async () => {
    await createZone("soft-1", { site_id: "site-soft" });
    await createZone("soft-2", { site_id: "site-soft" });
    await createZone("soft-3", { site_id: "site-soft" });

    await h.commit("ZONE_CLOSED", { id: "soft-1", at: 100 });
    // already closed: the `end_at: null` guard must not match it again
    await h.commit("ZONE_CLOSED", { id: "soft-1", at: 200 });
    await h.commit("SITE_ZONES_CLOSED", { site_id: "site-soft", at: 300 });

    const docs = await zones
      .find({ site_id: "site-soft" }, { projection: { _id: 0, id: 1, end_at: 1 } })
      .sort({ id: 1 })
      .toArray();
    expect(docs).toEqual([
      { id: "soft-1", end_at: 100 },
      { id: "soft-2", end_at: 300 },
      { id: "soft-3", end_at: 300 },
    ]);
    expect(await zones.countDocuments({ site_id: "site-soft", end_at: null })).toBe(0);
  });
});

describe("array update operators", () => {
  test("$addToSet with a single value and with $each", async () => {
    await createZone("ats-1", { tags: ["a"] });
    await h.commit("ZONE_TAGGED", { id: "ats-1", tag: "a" });
    await h.commit("ZONE_TAGGED", { id: "ats-1", tag: "b" });
    await h.commit("ZONE_TAGS_ADDED", { id: "ats-1", tags: ["b", "c", "d"] });
    expect((await zone("ats-1")).tags).toEqual(["a", "b", "c", "d"]);
  });

  test("$pullAll", async () => {
    await createZone("pullall-1", { tags: ["a", "b", "c", "b"] });
    await h.commit("ZONE_TAGS_REMOVED", { id: "pullall-1", tags: ["b", "c"] });
    expect((await zone("pullall-1")).tags).toEqual(["a"]);
  });

  test("$push with $each + $slice keeps a capped history", async () => {
    await createZone("hist-1");
    for (let ts = 1; ts <= 5; ts++) {
      await h.commit("ZONE_READING_RECORDED", { id: "hist-1", reading: { ts, value: ts * 10 } });
    }
    expect((await zone("hist-1")).history).toEqual([
      { ts: 3, value: 30 },
      { ts: 4, value: 40 },
      { ts: 5, value: 50 },
    ]);
  });

  test("$pull with a condition", async () => {
    await createZone("pull-1");
    for (let ts = 1; ts <= 3; ts++) {
      await h.commit("ZONE_READING_RECORDED", { id: "pull-1", reading: { ts, value: ts } });
    }
    await h.commit("ZONE_STALE_READINGS_DROPPED", { id: "pull-1", before: 3 });
    expect((await zone("pull-1")).history).toEqual([{ ts: 3, value: 3 }]);
  });

  test("$pop from the front and from the back", async () => {
    await createZone("pop-1");
    for (let ts = 1; ts <= 3; ts++) {
      await h.commit("ZONE_READING_RECORDED", { id: "pop-1", reading: { ts } });
    }
    await h.commit("ZONE_HISTORY_POPPED", { id: "pop-1", end: -1 });
    expect((await zone("pop-1")).history).toEqual([{ ts: 2 }, { ts: 3 }]);
    await h.commit("ZONE_HISTORY_POPPED", { id: "pop-1", end: 1 });
    expect((await zone("pop-1")).history).toEqual([{ ts: 2 }]);
  });

  test("$push with $each + $sort + $slice keeps the top N", async () => {
    await createZone("rank-1");
    await h.commit("ZONE_SCORES_RANKED", { id: "rank-1", scores: [{ value: 3 }, { value: 9 }] });
    await h.commit("ZONE_SCORES_RANKED", { id: "rank-1", scores: [{ value: 5 }, { value: 1 }] });
    expect((await zone("rank-1")).scores).toEqual([{ value: 9 }, { value: 5 }]);
  });

  test("$push with $each + $position prepends", async () => {
    await createZone("pos-1");
    await h.commit("ZONE_NOTE_PINNED", { id: "pos-1", text: "first" });
    await h.commit("ZONE_NOTE_PINNED", { id: "pos-1", text: "second" });
    expect((await zone("pos-1")).notes).toEqual(["second", "first"]);
  });

  test("positional $ updates the matched element in every matching document", async () => {
    await createZone("p-1", { gadgets: [{ id: "g-1", kind: "pump" }, { id: "g-2", kind: "valve" }] });
    await createZone("p-2", { gadgets: [{ id: "g-2", kind: "valve" }] });

    await h.commit("GADGET_STATE_CHANGED", { gadget_id: "g-2", state: "on" });

    expect((await zone("p-1")).gadgets).toEqual([
      { id: "g-1", kind: "pump" },
      { id: "g-2", kind: "valve", state: "on" },
    ]);
    expect((await zone("p-2")).gadgets).toEqual([{ id: "g-2", kind: "valve", state: "on" }]);
  });

  test("all-positional $[] updates every element", async () => {
    await createZone("all-1", {
      gadgets: [
        { id: "a-1", state: "on" },
        { id: "a-2", state: "error" },
      ],
    });
    await h.commit("ZONE_GADGETS_RESET", { id: "all-1" });
    expect((await zone("all-1")).gadgets.map((g) => g.state)).toEqual(["idle", "idle"]);
  });

  test("filtered positional $[g] with arrayFilters", async () => {
    await createZone("af-1", {
      gadgets: [
        { id: "f-1", kind: "pump", state: "on" },
        { id: "f-2", kind: "valve", state: "on" },
        { id: "f-3", kind: "pump", state: "on" },
      ],
    });
    await h.commit("GADGETS_OF_KIND_PAUSED", { kind: "pump" });
    expect((await zone("af-1")).gadgets.map((g) => [g.id, g.state])).toEqual([
      ["f-1", "paused"],
      ["f-2", "on"],
      ["f-3", "paused"],
    ]);
  });

  test("nested filtered positional operators", async () => {
    await createZone("nest-1", {
      gadgets: [
        {
          id: "n-1",
          programs: [
            { step: 1, state: "running" },
            { step: 2, state: "running" },
          ],
        },
        { id: "n-2", programs: [{ step: 1, state: "running" }] },
      ],
    });
    await h.commit("PROGRAM_STEP_FINISHED", { gadget_id: "n-1", step: 1 });
    const { gadgets } = await zone("nest-1");
    expect(gadgets[0].programs.map((p) => p.state)).toEqual(["done", "running"]);
    expect(gadgets[1].programs.map((p) => p.state)).toEqual(["running"]);
  });

  test("$pull removes a sub-document from every document", async () => {
    await createZone("det-1", { gadgets: [{ id: "d-1" }, { id: "d-2" }] });
    await createZone("det-2", { gadgets: [{ id: "d-1" }] });
    await h.commit("GADGET_DETACHED", { gadget_id: "d-1" });
    expect((await zone("det-1")).gadgets).toEqual([{ id: "d-2" }]);
    expect((await zone("det-2")).gadgets).toEqual([]);
  });

  test("$pullAll on every element of an array of arrays ($[])", async () => {
    await createZone("shift-1", { shifts: [["ann", "bob"], ["bob", "cid"], []] });
    await h.commit("SHIFT_MEMBER_REMOVED", { member: "bob" });
    expect((await zone("shift-1")).shifts).toEqual([["ann"], ["cid"], []]);
  });

  test("$set on a numeric-index path keeps the other fields of the element", async () => {
    await createZone("slot-1", {
      slots: [
        { type: "port", label: "a" },
        { type: "pump", label: "b" },
        { type: "port", label: "c" },
      ],
    });
    await h.commit("ZONE_SLOT_LABELLED", { id: "slot-1", index: 1, label: "B" });
    expect((await zone("slot-1")).slots).toEqual([
      { type: "port", label: "a" },
      { type: "pump", label: "B" },
      { type: "port", label: "c" },
    ]);
  });
});

describe("delete", () => {
  test("deleteOne", async () => {
    await createZone("del-1", { site_id: "site-del" });
    await createZone("del-2", { site_id: "site-del" });
    await h.commit("ZONE_PURGED", { id: "del-1" });
    expect(await zones.distinct("id", { site_id: "site-del" })).toEqual(["del-2"]);
  });

  test("deleteMany", async () => {
    await createZone("delm-1", { site_id: "site-delm" });
    await createZone("delm-2", { site_id: "site-delm" });
    await h.commit("SITE_PURGED", { site_id: "site-delm" });
    expect(await zones.countDocuments({ site_id: "site-delm" })).toBe(0);
  });
});
