// readPipeline() inside transforms, positional updates of role lists, and
// read-side calls on the collections returned by journey.getReader().
const createHarness = require("./harness");
const { Members, Tasks, TaskStats } = require("./models");

jest.setTimeout(30000);

let h;
let tasks;
let stats;
let members;

const TASKS = [
  { id: "t1", site_id: "s1", owner_id: "u1", points: 3, labels: ["fix", "urgent"] },
  { id: "t2", site_id: "s1", owner_id: "u2", points: 5, labels: ["fix"] },
  { id: "t3", site_id: "s1", owner_id: "u1", points: 1 },
  { id: "t4", site_id: "s2", owner_id: "u3", points: 8, labels: ["plan"] },
];

beforeAll(async () => {
  h = await createHarness({
    dbName: "it_pipeline_reads",
    port: 19112,
    models: [Members, Tasks, TaskStats],
  });
  tasks = await h.reader(Tasks);
  stats = await h.reader(TaskStats);
  members = await h.reader(Members);

  await h.commitAll(TASKS.map((task) => ["TASK_CREATED", task]));
  await h.commitAll([
    ["MEMBER_JOINED", { id: "u1", name: "Ann" }],
    ["MEMBER_JOINED", { id: "u2", name: "Bob" }],
    ["MEMBER_JOINED", { id: "u3", name: "Cid" }],
  ]);
});

afterAll(async () => {
  await h.dispose();
});

describe("readPipeline inside a transform", () => {
  test("$match + $count sees the tasks projected by earlier events", async () => {
    const creations = await stats
      .find({ kind: "creation" }, { projection: { _id: 0, task_id: 1, tasks_before: 1 } })
      .sort({ task_id: 1 })
      .toArray();
    expect(creations).toEqual([
      { task_id: "t1", tasks_before: 0 },
      { task_id: "t2", tasks_before: 1 },
      { task_id: "t3", tasks_before: 2 },
      { task_id: "t4", tasks_before: 0 },
    ]);
  });

  test("$unwind + two-stage $group + $project with accumulators and $reduce", async () => {
    await h.commit("SITE_STATS_REQUESTED", { site_id: "s1" });
    const s1 = await stats.findOne({ kind: "site", site_id: "s1" }, { projection: { _id: 0, __v: 0, __op: 0 } });
    expect({ ...s1, labels: [...s1.labels].sort() }).toEqual({
      kind: "site",
      site_id: "s1",
      completions: 0,
      total: 3,
      done: 0,
      points: 9,
      max_points: 5,
      min_points: 1,
      avg_points: 3,
      owner_count: 2,
      labels: ["fix", "urgent"],
    });
  });

  test("$match + $project as a cross-model lookup, then $inc", async () => {
    await h.commit("SITE_STATS_REQUESTED", { site_id: "s2" });
    await h.commit("TASK_COMPLETED", { id: "t4" });
    await h.commit("TASK_COMPLETED", { id: "unknown" });
    expect(await stats.findOne({ kind: "site", site_id: "s2" })).toMatchObject({ completions: 1 });
    expect(await tasks.findOne({ id: "t4" })).toMatchObject({ done: true });
  });
});

describe("role lists with positional updates", () => {
  test("$push guarded by $ne, positional $set, $pull", async () => {
    await h.commitAll([
      ["MEMBER_ROLE_GRANTED", { id: "u1", site_id: "s1", role: "viewer" }],
      ["MEMBER_ROLE_GRANTED", { id: "u1", site_id: "s2", role: "viewer" }],
      // already has a role on s1: the guard skips it
      ["MEMBER_ROLE_GRANTED", { id: "u1", site_id: "s1", role: "manager" }],
      ["MEMBER_ROLE_CHANGED", { id: "u1", site_id: "s2", role: "manager" }],
    ]);
    expect((await members.findOne({ id: "u1" })).site_roles).toEqual([
      { site_id: "s1", role: "viewer" },
      { site_id: "s2", role: "manager" },
    ]);

    await h.commit("MEMBER_ROLE_REVOKED", { id: "u1", site_id: "s1" });
    expect((await members.findOne({ id: "u1" })).site_roles).toEqual([
      { site_id: "s2", role: "manager" },
    ]);
  });
});

describe("reads through getReader()", () => {
  test("find with projection, sort, skip and limit", async () => {
    const page = await tasks
      .find({}, { projection: { _id: 0, id: 1, points: 1 } })
      .sort({ points: -1 })
      .skip(1)
      .limit(2)
      .toArray();
    expect(page).toEqual([
      { id: "t2", points: 5 },
      { id: "t1", points: 3 },
    ]);
  });

  test("findOne, countDocuments, estimatedDocumentCount, distinct", async () => {
    expect(await tasks.findOne({ id: "t3" }, { projection: { _id: 0, owner_id: 1 } })).toEqual({ owner_id: "u1" });
    expect(await tasks.findOne({ id: "missing" })).toBeNull();
    expect(await tasks.countDocuments({ site_id: "s1" })).toBe(3);
    expect(await tasks.countDocuments({}, { skip: 1, limit: 2 })).toBe(2);
    expect(await tasks.estimatedDocumentCount()).toBe(4);
    expect((await tasks.distinct("owner_id")).sort()).toEqual(["u1", "u2", "u3"]);
    expect((await tasks.distinct("labels", { site_id: "s1" })).sort()).toEqual(["fix", "urgent"]);
  });

  test("cursor iteration with for await and a batch size", async () => {
    const ids = [];
    for await (const task of tasks.find({}).sort({ id: 1 }).batchSize(1)) {
      ids.push(task.id);
    }
    expect(ids).toEqual(["t1", "t2", "t3", "t4"]);
  });

  test("aggregate: $lookup with localField/foreignField and $unwind", async () => {
    const rows = await tasks
      .aggregate([
        { $match: { site_id: "s1" } },
        { $lookup: { from: members.collectionName, localField: "owner_id", foreignField: "id", as: "owner" } },
        { $unwind: "$owner" },
        { $project: { _id: 0, id: 1, owner: "$owner.name" } },
        { $sort: { id: 1 } },
      ])
      .toArray();
    expect(rows).toEqual([
      { id: "t1", owner: "Ann" },
      { id: "t2", owner: "Bob" },
      { id: "t3", owner: "Ann" },
    ]);
  });

  test("aggregate: $lookup with let/pipeline, $addFields, $replaceRoot", async () => {
    const rows = await members
      .aggregate([
        {
          $lookup: {
            from: tasks.collectionName,
            let: { member: "$id" },
            pipeline: [
              { $match: { $expr: { $eq: ["$owner_id", "$$member"] } } },
              { $group: { _id: null, points: { $sum: "$points" }, count: { $sum: 1 } } },
            ],
            as: "work",
          },
        },
        { $addFields: { work: { $arrayElemAt: ["$work", 0] } } },
        { $replaceRoot: { newRoot: { name: "$name", points: "$work.points", count: "$work.count" } } },
        { $sort: { name: 1 } },
      ])
      .toArray();
    expect(rows).toEqual([
      { name: "Ann", points: 4, count: 2 },
      { name: "Bob", points: 5, count: 1 },
      { name: "Cid", points: 8, count: 1 },
    ]);
  });

  test("aggregate: $facet, $sortByCount, $bucket, $count, $skip, $limit", async () => {
    const [result] = await tasks
      .aggregate([
        {
          $facet: {
            by_site: [{ $sortByCount: "$site_id" }],
            buckets: [
              { $bucket: { groupBy: "$points", boundaries: [0, 4, 10], default: "other", output: { n: { $sum: 1 } } } },
            ],
            done: [{ $match: { done: true } }, { $count: "n" }],
            second: [{ $sort: { id: 1 } }, { $skip: 1 }, { $limit: 1 }, { $project: { _id: 0, id: 1 } }],
          },
        },
      ])
      .toArray();
    expect(result).toEqual({
      by_site: [
        { _id: "s1", count: 3 },
        { _id: "s2", count: 1 },
      ],
      buckets: [
        { _id: 0, n: 2 },
        { _id: 4, n: 2 },
      ],
      done: [{ n: 1 }],
      second: [{ id: "t2" }],
    });
  });

  test("aggregate: expression operators in $project", async () => {
    const [row] = await tasks
      .aggregate([
        { $match: { id: "t1" } },
        {
          $project: {
            _id: 0,
            title: { $concat: ["$site_id", "/", "$id"] },
            upper: { $toUpper: "$id" },
            label_count: { $size: "$labels" },
            first_label: { $arrayElemAt: ["$labels", 0] },
            urgent: { $in: ["urgent", "$labels"] },
            doubled: { $multiply: ["$points", 2] },
            bucket: { $switch: { branches: [{ case: { $gte: ["$points", 5] }, then: "high" }], default: "low" } },
            short: { $filter: { input: "$labels", as: "l", cond: { $lte: [{ $strLenCP: "$$l" }, 3] } } },
            with_hash: { $map: { input: "$labels", as: "l", in: { $concat: ["#", "$$l"] } } },
            owner: { $ifNull: ["$missing", "nobody"] },
          },
        },
      ])
      .toArray();
    expect(row).toEqual({
      title: "s1/t1",
      upper: "T1",
      label_count: 2,
      first_label: "fix",
      urgent: true,
      doubled: 6,
      bucket: "low",
      short: ["fix"],
      with_hash: ["#fix", "#urgent"],
      owner: "nobody",
    });
  });
});
