// Read models used by the integration tests.
//
// The shapes and transforms are generic versions of patterns used by real
// jerni projections: soft-deleted documents (`end_at: null`), embedded arrays
// of sub-documents updated in place (positional `$`, `$[]`, `$[id]`), capped
// histories (`$push` + `$each` + `$slice`), counters (`$inc`), role lists per
// parent (`site_roles.$.role`) and aggregates read inside a transform
// (`readPipeline`).
const mapEvents = require("jerni/lib/mapEvents");
const { Model, readPipeline } = require("@jerni/store-mongo");

// ---------------------------------------------------------------------------
// zones: field update operators, array update operators, insert/delete
// ---------------------------------------------------------------------------
const Zones = new Model({
  name: "zones",
  version: "1",
  transform: mapEvents({
    ZONE_CREATED: ({ payload }) => ({
      insertOne: {
        id: payload.id,
        site_id: payload.site_id,
        name: payload.name,
        end_at: null,
        visits: 0,
        price: payload.price,
        low: payload.low,
        high: payload.high,
        flags: payload.flags || 0,
        legacy_code: payload.legacy_code,
        note: payload.note,
        tags: payload.tags || [],
        history: [],
        scores: [],
        notes: [],
        gadgets: payload.gadgets || [],
        slots: payload.slots || [],
        shifts: payload.shifts || [],
      },
    }),
    ZONES_IMPORTED: ({ payload }) => ({
      insertMany: payload.zones.map((zone) => ({
        end_at: null,
        tags: [],
        ...zone,
      })),
    }),

    // --- field update operators -------------------------------------------
    ZONE_RENAMED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $set: { name: payload.name } } },
    }),
    ZONE_REDESCRIBED: ({ payload }) => ({
      // `change` is accepted as an alias of `changes`
      updateOne: { where: { id: payload.id }, change: { $set: { note: payload.note } } },
    }),
    ZONE_NOTE_CLEARED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $unset: { note: "" } } },
    }),
    ZONE_VISITED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $inc: { visits: payload.count } } },
    }),
    ZONE_PRICE_SCALED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $mul: { price: payload.factor } } },
    }),
    ZONE_LOW_OBSERVED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $min: { low: payload.value } } },
    }),
    ZONE_HIGH_OBSERVED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $max: { high: payload.value } } },
    }),
    ZONE_CODE_MIGRATED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $rename: { legacy_code: "code" } } },
    }),
    ZONE_TOUCHED: ({ payload }) => ({
      updateOne: {
        where: { id: payload.id },
        changes: {
          $currentDate: { touched_at: true, touched_ts: { $type: "timestamp" } },
        },
      },
    }),
    ZONE_FLAGS_CHANGED: ({ payload }) => ({
      updateOne: {
        where: { id: payload.id },
        // payload.op is one of "and" | "or" | "xor"
        changes: { $bit: { flags: { [payload.op]: payload.mask } } },
      },
    }),
    ZONE_CLOSED: ({ payload }) => ({
      updateOne: { where: { id: payload.id, end_at: null }, changes: { $set: { end_at: payload.at } } },
    }),
    SITE_ZONES_CLOSED: ({ payload }) => ({
      updateMany: { where: { site_id: payload.site_id, end_at: null }, changes: { $set: { end_at: payload.at } } },
    }),

    // --- array update operators -------------------------------------------
    ZONE_TAGGED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $addToSet: { tags: payload.tag } } },
    }),
    ZONE_TAGS_ADDED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $addToSet: { tags: { $each: payload.tags } } } },
    }),
    ZONE_TAGS_REMOVED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $pullAll: { tags: payload.tags } } },
    }),
    ZONE_READING_RECORDED: ({ payload }) => ({
      updateOne: {
        where: { id: payload.id },
        // keep the last 3 readings only
        changes: { $push: { history: { $each: [payload.reading], $slice: -3 } } },
      },
    }),
    ZONE_STALE_READINGS_DROPPED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $pull: { history: { ts: { $lt: payload.before } } } } },
    }),
    ZONE_HISTORY_POPPED: ({ payload }) => ({
      // payload.end: -1 removes the first element, 1 the last
      updateOne: { where: { id: payload.id }, changes: { $pop: { history: payload.end } } },
    }),
    ZONE_SCORES_RANKED: ({ payload }) => ({
      updateOne: {
        where: { id: payload.id },
        // keep the two best scores
        changes: { $push: { scores: { $each: payload.scores, $sort: { value: -1 }, $slice: 2 } } },
      },
    }),
    ZONE_NOTE_PINNED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $push: { notes: { $each: [payload.text], $position: 0 } } } },
    }),
    ZONE_GADGET_ATTACHED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $push: { gadgets: payload.gadget } } },
    }),
    GADGET_STATE_CHANGED: ({ payload }) => ({
      // positional `$`: the first matching element of the array in the filter
      updateMany: {
        where: { "gadgets.id": payload.gadget_id },
        changes: { $set: { "gadgets.$.state": payload.state } },
      },
    }),
    ZONE_GADGETS_RESET: ({ payload }) => ({
      // all-positional `$[]`
      updateOne: { where: { id: payload.id }, changes: { $set: { "gadgets.$[].state": "idle" } } },
    }),
    GADGETS_OF_KIND_PAUSED: ({ payload }) => ({
      // filtered positional `$[g]` with arrayFilters
      updateMany: {
        where: { "gadgets.kind": payload.kind },
        changes: { $set: { "gadgets.$[g].state": "paused" } },
        arrayFilters: [{ "g.kind": payload.kind }],
      },
    }),
    PROGRAM_STEP_FINISHED: ({ payload }) => ({
      // nested filtered positional operators
      updateMany: {
        where: { "gadgets.id": payload.gadget_id },
        changes: { $set: { "gadgets.$[g].programs.$[p].state": "done" } },
        arrayFilters: [{ "g.id": payload.gadget_id }, { "p.step": payload.step }],
      },
    }),
    GADGET_DETACHED: ({ payload }) => ({
      updateMany: { where: { "gadgets.id": payload.gadget_id }, changes: { $pull: { gadgets: { id: payload.gadget_id } } } },
    }),
    SHIFT_MEMBER_REMOVED: ({ payload }) => ({
      // $pullAll on every element of an array of arrays. Array updates fail on
      // documents without the field, so only target documents that have it.
      updateMany: {
        where: { shifts: { $exists: true } },
        changes: { $pullAll: { "shifts.$[]": [payload.member] } },
      },
    }),
    ZONE_SLOT_LABELLED: ({ payload }) => ({
      // numeric-index path into an existing array element
      updateOne: {
        where: { id: payload.id },
        changes: { $set: { [`slots.${payload.index}.label`]: payload.label } },
      },
    }),

    // --- deletes ------------------------------------------------------------
    ZONE_PURGED: ({ payload }) => ({ deleteOne: { where: { id: payload.id } } }),
    SITE_PURGED: ({ payload }) => ({ deleteMany: { where: { site_id: payload.site_id } } }),
  }),
});

// ---------------------------------------------------------------------------
// items: query operators. Each ITEMS_MATCHED event runs updateMany with an
// arbitrary filter and records which documents it matched.
// ---------------------------------------------------------------------------
const Items = new Model({
  name: "items",
  version: "1",
  transform: mapEvents({
    ITEMS_SEEDED: ({ payload }) => ({ insertMany: payload.items }),
    ITEMS_MATCHED: ({ payload }) => ({
      updateMany: {
        where: payload.where,
        changes: { $addToSet: { matched_by: payload.label } },
      },
    }),
  }),
});

// ---------------------------------------------------------------------------
// members: role lists per site (positional update of a sub-document)
// ---------------------------------------------------------------------------
const Members = new Model({
  name: "members",
  version: "1",
  transform: mapEvents({
    MEMBER_JOINED: ({ payload }) => ({
      insertOne: { id: payload.id, name: payload.name, site_roles: [] },
    }),
    MEMBER_ROLE_GRANTED: ({ payload }) => ({
      updateOne: {
        where: { id: payload.id, "site_roles.site_id": { $ne: payload.site_id } },
        changes: { $push: { site_roles: { site_id: payload.site_id, role: payload.role } } },
      },
    }),
    MEMBER_ROLE_CHANGED: ({ payload }) => ({
      updateOne: {
        where: { id: payload.id, "site_roles.site_id": payload.site_id },
        changes: { $set: { "site_roles.$.role": payload.role } },
      },
    }),
    MEMBER_ROLE_REVOKED: ({ payload }) => ({
      updateOne: {
        where: { id: payload.id },
        changes: { $pull: { site_roles: { site_id: payload.site_id } } },
      },
    }),
  }),
});

// ---------------------------------------------------------------------------
// tasks + task_stats: readPipeline (aggregation inside a transform)
// ---------------------------------------------------------------------------
const Tasks = new Model({
  name: "tasks",
  version: "1",
  transform: mapEvents({
    TASK_CREATED: ({ payload }) => ({
      insertOne: {
        id: payload.id,
        site_id: payload.site_id,
        owner_id: payload.owner_id,
        points: payload.points,
        done: false,
        labels: payload.labels || [],
      },
    }),
    TASK_COMPLETED: ({ payload }) => ({
      updateOne: { where: { id: payload.id }, changes: { $set: { done: true } } },
    }),
  }),
});

const TaskStats = new Model({
  name: "task_stats",
  version: "1",
  transform: mapEvents({
    // A pipeline sees the read models as they were before the current event:
    // the store writes the previous events, runs the aggregation, then
    // retries the current event. The task inserted by this same event is
    // therefore not counted yet.
    TASK_CREATED: ({ payload }) => {
      const [existing] = readPipeline(Tasks, [
        { $match: { site_id: payload.site_id } },
        { $count: "count" },
      ]);
      return {
        insertOne: {
          kind: "creation",
          task_id: payload.id,
          tasks_before: existing ? existing.count : 0,
        },
      };
    },
    // cross-model read: find the task's site, then update that site's stats
    TASK_COMPLETED: ({ payload }) => {
      const [task] = readPipeline(Tasks, [
        { $match: { id: payload.id } },
        { $project: { _id: 0, site_id: 1 } },
      ]);
      if (!task) return [];
      return {
        updateMany: {
          where: { kind: "site", site_id: task.site_id },
          changes: { $inc: { completions: 1 } },
        },
      };
    },
    SITE_STATS_REQUESTED: ({ payload }) => siteStatsOps(payload.site_id),
  }),
});

function siteStatsOps(siteId) {
  const [stats] = readPipeline(Tasks, [
    { $match: { site_id: siteId } },
    { $unwind: { path: "$labels", preserveNullAndEmptyArrays: true } },
    {
      $group: {
        _id: "$id",
        points: { $first: "$points" },
        done: { $first: "$done" },
        owner_id: { $first: "$owner_id" },
        labels: { $addToSet: "$labels" },
      },
    },
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        done: { $sum: { $cond: ["$done", 1, 0] } },
        points: { $sum: "$points" },
        max_points: { $max: "$points" },
        min_points: { $min: "$points" },
        avg_points: { $avg: "$points" },
        owners: { $addToSet: "$owner_id" },
        labels: { $push: "$labels" },
      },
    },
    {
      $project: {
        _id: 0,
        total: 1,
        done: 1,
        points: 1,
        max_points: 1,
        min_points: 1,
        avg_points: 1,
        owner_count: { $size: "$owners" },
        labels: {
          $reduce: {
            input: "$labels",
            initialValue: [],
            in: { $setUnion: ["$$value", "$$this"] },
          },
        },
      },
    },
  ]);

  return [
    { deleteMany: { where: { kind: "site", site_id: siteId } } },
    { insertOne: { kind: "site", site_id: siteId, completions: 0, ...stats } },
  ];
}

module.exports = { Zones, Items, Members, Tasks, TaskStats };
