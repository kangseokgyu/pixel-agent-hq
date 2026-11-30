import assert from "node:assert/strict";
import test from "node:test";

import { createSessionController, resolveLogoutTargetOrigin } from "../src/session-controller.mjs";
import { createEmptySnapshot } from "../lib/snapshot-schema.mjs";

function makeHooks() {
  const logs = {
    syncStates: [],
    connectionMsgs: [],
    offlineBanners: [],
    snapshots: [],
    resets: 0,
    loggedOut: 0,
  };
  return {
    logs,
    hooks: {
      formatTime: (v) => String(v || "스냅샷"),
      getLastSuccessAt: () => "2026-11-14T00:00:00.000Z",
      setRefreshDisabled() {},
      setConnectSubmitDisabled() {},
      setSyncStatus: (msg, state) => logs.syncStates.push({ msg, state }),
      setConnectionMessage: (msg, state) => logs.connectionMsgs.push({ msg, state }),
      setOfflineBanner: (msg) => logs.offlineBanners.push(msg),
      onSnapshot: (snap) => logs.snapshots.push(snap),
      onResetEmpty: () => { logs.resets += 1; },
      setStaticUnconnectedControls() {},
      onRestoredConnection() {},
      onConnected: (_conn, snap) => logs.snapshots.push(snap),
      onBeforeLogoutClear() {},
      onLoggedOut: () => { logs.loggedOut += 1; },
    },
  };
}

function makeMemoryOpfs(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    isSupported: () => true,
    async loadConnection() { return map.get("connection") ?? null; },
    async saveConnection(v) { map.set("connection", v); return v; },
    async loadSnapshot() { return map.get("snapshot") ?? null; },
    async saveSnapshot(v) { map.set("snapshot", v); return v; },
    async clearAll() { map.clear(); return { cleared: true }; },
  };
}

test("session controller transitions cleanly across unconnected, connected, offline-cached, and logout", async () => {
  const { logs, hooks } = makeHooks();
  const opfs = makeMemoryOpfs();
  const posted = [];
  let swCleared = 0;

  const windowObj = {
    location: { origin: "null" },
    origin: "https://owner.github.io",
    setInterval: () => 1,
    clearInterval: () => {},
    dispatchEvent() {},
    parent: {
      postMessage: (msg, targetOrigin) => posted.push({ msg, targetOrigin }),
      __wipsClearSwSession: async () => { swCleared += 1; },
    },
  };

  const controller = createSessionController({
    initialSnapshot: createEmptySnapshot(),
    explicitMode: "static",
    windowObj,
    navigatorObj: { onLine: true },
    opfsStore: opfs,
    hooks,
    fetchImpl: async () => new Response(JSON.stringify({
      results: [{
        id: "task-1",
        url: "https://app.notion.com/task-1",
        properties: {
          일감: { title: [{ plain_text: "세션 테스트 일감" }] },
          담당자: { select: { name: "sb" } },
          상태: { status: { name: "진행" } },
        },
      }],
      has_more: false,
    }), { status: 200, headers: { "content-type": "application/json" } }),
  });

  assert.equal(controller.isStaticMode(), true);
  assert.equal(controller.getModeState(), "unconnected");

  await controller.initStatic();
  assert.equal(controller.getModeState(), "unconnected");

  const connected = await controller.connect({
    token: "demo_token_abc123",
    dataSourceId: "11111111-2222-4333-8444-555555555555",
  });
  assert.equal(connected.ok, true);
  assert.equal(controller.getModeState(), "connected");
  assert.equal(logs.snapshots.length, 1);

  controller.handleOffline();
  assert.equal(controller.getModeState(), "offline-cached");
  assert.match(logs.offlineBanners.at(-1), /오프라인/);

  await controller.logout();
  assert.equal(controller.getModeState(), "unconnected");
  assert.equal(controller.getActiveConnection(), null);
  assert.equal(logs.loggedOut, 1);
  assert.equal(swCleared, 1);
  assert.deepEqual(posted, [{ msg: { type: "wips:logout" }, targetOrigin: "https://owner.github.io" }]);
});

test("resolveLogoutTargetOrigin falls back to window.origin when srcdoc location.origin is null", () => {
  assert.equal(resolveLogoutTargetOrigin({ location: { origin: "null" }, origin: "https://site.test" }), "https://site.test");
  assert.equal(resolveLogoutTargetOrigin({ location: { origin: "https://a.test" }, origin: "https://b.test" }), "https://a.test");
  assert.equal(resolveLogoutTargetOrigin({ location: { origin: "null" }, origin: "null" }), null);
});

test("session controller deduplicates concurrent local refreshes and discards late connect via sessionEpoch", async () => {
  const { logs, hooks } = makeHooks();
  let resolveFetch;
  let calls = 0;

  const localController = createSessionController({
    initialSnapshot: { snapshotDate: "2026-11-14", results: [{ title: "seed" }] },
    explicitMode: "local",
    windowObj: { setInterval: () => 1, clearInterval: () => {} },
    navigatorObj: { onLine: true },
    hooks,
    fetchImpl: () => {
      calls += 1;
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    },
  });
  assert.equal(localController.getModeState(), "local");

  const p1 = localController.refresh();
  const p2 = localController.refresh();
  assert.equal(calls, 1);
  resolveFetch(new Response(JSON.stringify({
    snapshotDate: "2026-11-15",
    results: [{ title: "updated" }],
    lastSuccessAt: "2026-11-15T00:00:00.000Z",
  }), { status: 200 }));
  await Promise.all([p1, p2]);
  assert.equal(logs.snapshots.length, 1);
  assert.equal(logs.snapshots[0].snapshotDate, "2026-11-15");

  let releaseStatic;
  const staticHooks = makeHooks();
  const staticController = createSessionController({
    initialSnapshot: createEmptySnapshot(),
    explicitMode: "static",
    windowObj: { setInterval: () => 1, clearInterval: () => {}, dispatchEvent() {}, location: { origin: "https://a.test" } },
    navigatorObj: { onLine: true },
    opfsStore: makeMemoryOpfs(),
    hooks: staticHooks.hooks,
    fetchImpl: () => new Promise((resolve) => {
      releaseStatic = resolve;
    }),
  });

  const connectPromise = staticController.connect({
    token: "demo_token_abc123",
    dataSourceId: "11111111-2222-4333-8444-555555555555",
  });
  await staticController.logout();
  releaseStatic(new Response(JSON.stringify({ results: [], has_more: false }), { status: 200 }));
  const connectResult = await connectPromise;
  assert.equal(connectResult.aborted, true);
  assert.equal(staticHooks.logs.snapshots.length, 0);
});

test("session controller caches checklists across static polls by lastEditedTime and clears cache on logout", async () => {
  const { logs, hooks } = makeHooks();
  const opfs = makeMemoryOpfs();
  let queryCount = 0;
  const blockCallsByQuery = [];

  const controller = createSessionController({
    initialSnapshot: createEmptySnapshot(),
    explicitMode: "static",
    windowObj: {
      location: { origin: "https://owner.github.io" },
      setInterval: () => 1,
      clearInterval: () => {},
      dispatchEvent() {},
    },
    navigatorObj: { onLine: true },
    opfsStore: opfs,
    hooks,
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.includes("/data_sources/")) {
        queryCount += 1;
        blockCallsByQuery.push([]);
        const changedTimestamp = queryCount === 2 ? "2026-11-30T02:00:00.000Z" : "2026-11-30T01:00:00.000Z";
        return new Response(JSON.stringify({
          results: [
            {
              id: "task-same",
              url: "https://app.notion.com/task-same",
              last_edited_time: "2026-11-30T01:00:00.000Z",
              properties: {
                일감: { title: [{ plain_text: "유지 일감" }] },
                담당자: { select: { name: "sb" } },
                상태: { status: { name: "진행" } },
              },
            },
            {
              id: "task-changed",
              url: "https://app.notion.com/task-changed",
              last_edited_time: changedTimestamp,
              properties: {
                일감: { title: [{ plain_text: "변경 일감" }] },
                담당자: { select: { name: "sb" } },
                상태: { status: { name: "진행" } },
              },
            },
          ],
          has_more: false,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }

      const match = href.match(/\/blocks\/([^/]+)\/children/);
      assert.ok(match);
      const blockId = decodeURIComponent(match[1]);
      blockCallsByQuery[queryCount - 1].push(blockId);
      return new Response(JSON.stringify({
        results: [
          {
            id: `${blockId}-todo-${queryCount}`,
            type: "to_do",
            has_children: false,
            to_do: { rich_text: [{ plain_text: `${blockId} q${queryCount}` }], checked: queryCount === 2 },
          },
        ],
        has_more: false,
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });

  const credentials = {
    token: "demo_token_abc123",
    dataSourceId: "11111111-2222-4333-8444-555555555555",
  };

  assert.equal((await controller.connect(credentials)).ok, true);
  assert.deepEqual(blockCallsByQuery[0].sort(), ["task-changed", "task-same"]);

  await controller.refresh();
  assert.deepEqual(blockCallsByQuery[1], ["task-changed"]);

  const secondById = new Map(logs.snapshots[1].results.map((item) => [item.id, item]));
  assert.deepEqual(secondById.get("task-same").checklist, [{ text: "task-same q1", done: false }]);
  assert.deepEqual(secondById.get("task-changed").checklist, [{ text: "task-changed q2", done: true }]);

  await controller.logout();
  assert.equal((await controller.connect(credentials)).ok, true);
  assert.deepEqual(blockCallsByQuery[2].sort(), ["task-changed", "task-same"]);
});

function makeTimerWindow(extra = {}) {
  const intervals = [];
  const windowObj = {
    location: { origin: "https://owner.github.io" },
    setInterval: (fn, ms) => {
      const entry = { id: intervals.length + 1, fn, ms, cleared: false };
      intervals.push(entry);
      return entry.id;
    },
    clearInterval: (id) => {
      const entry = intervals.find((item) => item.id === id);
      if (entry) entry.cleared = true;
    },
    dispatchEvent() {},
    ...extra,
  };
  return {
    windowObj,
    intervals,
    activeIntervals: () => intervals.filter((item) => !item.cleared),
  };
}

test("session controller registers a single polling timer in local mode via initLocal()", async () => {
  const { logs, hooks } = makeHooks();
  const timers = makeTimerWindow();
  let fetchCount = 0;

  const controller = createSessionController({
    initialSnapshot: { snapshotDate: "2026-11-30", results: [{ title: "seed" }] },
    explicitMode: "local",
    windowObj: timers.windowObj,
    navigatorObj: { onLine: true },
    documentObj: { visibilityState: "visible" },
    hooks,
    fetchImpl: async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({
        snapshotDate: "2026-11-30",
        results: [{ title: `poll-${fetchCount}` }],
        lastSuccessAt: `2026-11-30T0${fetchCount}:00:00.000Z`,
      }), { status: 200 });
    },
  });

  await Promise.all([controller.initLocal(), controller.initLocal()]);
  controller.startPolling();
  assert.equal(fetchCount, 1);
  assert.equal(timers.activeIntervals().length, 1);
  assert.equal(timers.activeIntervals()[0].ms, 30_000);

  await timers.activeIntervals()[0].fn();
  assert.equal(fetchCount, 2);
  assert.equal(logs.snapshots.at(-1).results[0].title, "poll-2");
});

test("session controller blocks polling while offline and resumes refresh and polling when back online", async () => {
  // 1. Static offline boot with cached snapshot: 0 fetches, 0 active timers
  const cachedOpfs = makeMemoryOpfs({
    connection: {
      token: "demo_token_abc123",
      dataSourceId: "11111111-2222-4333-8444-555555555555",
    },
    snapshot: {
      snapshotDate: "2026-11-30",
      lastSuccessAt: "2026-11-30T01:00:00.000Z",
      results: [{ id: "t1", title: "오프라인 캐시", owner: "sb", status: "진행" }],
    },
  });
  const cachedTimers = makeTimerWindow();
  const cachedHooks = makeHooks();
  let cachedFetchCalls = 0;

  const offlineCachedController = createSessionController({
    initialSnapshot: createEmptySnapshot(),
    explicitMode: "static",
    windowObj: cachedTimers.windowObj,
    navigatorObj: { onLine: false },
    documentObj: { visibilityState: "visible" },
    opfsStore: cachedOpfs,
    hooks: cachedHooks.hooks,
    fetchImpl: async () => {
      cachedFetchCalls += 1;
      throw new Error("should not fetch while offline");
    },
  });

  await offlineCachedController.initStatic();
  assert.equal(cachedFetchCalls, 0);
  assert.equal(cachedTimers.activeIntervals().length, 0);
  assert.equal(offlineCachedController.getModeState(), "offline-cached");

  // 2. Static offline boot without cached snapshot: 0 fetches, 0 active timers
  const emptyTimers = makeTimerWindow();
  const emptyHooks = makeHooks();
  let emptyFetchCalls = 0;
  const offlineNoCacheController = createSessionController({
    initialSnapshot: createEmptySnapshot(),
    explicitMode: "static",
    windowObj: emptyTimers.windowObj,
    navigatorObj: { onLine: false },
    documentObj: { visibilityState: "visible" },
    opfsStore: makeMemoryOpfs({
      connection: {
        token: "demo_token_abc123",
        dataSourceId: "11111111-2222-4333-8444-555555555555",
      },
    }),
    hooks: emptyHooks.hooks,
    fetchImpl: async () => {
      emptyFetchCalls += 1;
      throw new Error("should not fetch while offline");
    },
  });

  await offlineNoCacheController.initStatic();
  assert.equal(emptyFetchCalls, 0);
  assert.equal(emptyTimers.activeIntervals().length, 0);

  // 3. Local offline boot: 0 fetches, 0 active timers
  const localTimers = makeTimerWindow();
  const localHooks = makeHooks();
  let localFetchCalls = 0;
  const localOfflineController = createSessionController({
    initialSnapshot: { snapshotDate: "2026-11-30", results: [{ title: "seed" }] },
    explicitMode: "local",
    windowObj: localTimers.windowObj,
    navigatorObj: { onLine: false },
    documentObj: { visibilityState: "visible" },
    hooks: localHooks.hooks,
    fetchImpl: async () => {
      localFetchCalls += 1;
      throw new Error("should not fetch while offline");
    },
  });

  await localOfflineController.initLocal();
  assert.equal(localFetchCalls, 0);
  assert.equal(localTimers.activeIntervals().length, 0);
  assert.match(localHooks.logs.syncStates.at(-1).msg, /^오프라인 · /);

  // 4. Online -> Offline -> Online transition stops timer then resumes refresh and polling
  const nav = { onLine: true };
  const transitionTimers = makeTimerWindow();
  const transitionHooks = makeHooks();
  let queryCalls = 0;

  const liveController = createSessionController({
    initialSnapshot: createEmptySnapshot(),
    explicitMode: "static",
    windowObj: transitionTimers.windowObj,
    navigatorObj: nav,
    documentObj: { visibilityState: "visible" },
    opfsStore: makeMemoryOpfs(),
    hooks: transitionHooks.hooks,
    fetchImpl: async (url) => {
      if (String(url).includes("/data_sources/")) {
        queryCalls += 1;
        return new Response(JSON.stringify({
          results: [{
            id: "task-live",
            url: "https://app.notion.com/task-live",
            properties: {
              일감: { title: [{ plain_text: `온라인 일감 ${queryCalls}` }] },
              담당자: { select: { name: "sb" } },
              상태: { status: { name: "진행" } },
            },
          }],
          has_more: false,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ results: [], has_more: false }), { status: 200 });
    },
  });

  await liveController.connect({
    token: "demo_token_abc123",
    dataSourceId: "11111111-2222-4333-8444-555555555555",
  });
  assert.equal(queryCalls, 1);
  assert.equal(transitionTimers.activeIntervals().length, 1);

  nav.onLine = false;
  liveController.handleOffline();
  assert.equal(transitionTimers.activeIntervals().length, 0);
  assert.equal(queryCalls, 1);
  assert.equal(liveController.getModeState(), "offline-cached");

  nav.onLine = true;
  liveController.handleOnline();
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(transitionHooks.logs.offlineBanners.at(-1), "");
  assert.equal(queryCalls, 2);
  assert.equal(transitionTimers.activeIntervals().length, 1);
  assert.equal(liveController.getModeState(), "connected");
});

test("session controller stops polling when hidden and refreshes/resumes when visible", async () => {
  // 1. Static active session: visible -> hidden -> visible
  const doc = { visibilityState: "visible" };
  const nav = { onLine: true };
  const timers = makeTimerWindow();
  const { hooks } = makeHooks();
  let queryCalls = 0;

  const staticController = createSessionController({
    initialSnapshot: createEmptySnapshot(),
    explicitMode: "static",
    windowObj: timers.windowObj,
    navigatorObj: nav,
    documentObj: doc,
    opfsStore: makeMemoryOpfs(),
    hooks,
    fetchImpl: async (url) => {
      if (String(url).includes("/data_sources/")) {
        queryCalls += 1;
        return new Response(JSON.stringify({ results: [], has_more: false }), { status: 200 });
      }
      return new Response(JSON.stringify({ results: [], has_more: false }), { status: 200 });
    },
  });

  // Unconnected static session must ignore visible transitions
  staticController.handleVisibilityChange();
  assert.equal(queryCalls, 0);
  assert.equal(timers.activeIntervals().length, 0);

  await staticController.connect({
    token: "demo_token_abc123",
    dataSourceId: "11111111-2222-4333-8444-555555555555",
  });
  assert.equal(queryCalls, 1);
  assert.equal(timers.activeIntervals().length, 1);

  doc.visibilityState = "hidden";
  staticController.handleVisibilityChange();
  assert.equal(timers.activeIntervals().length, 0);
  assert.equal(queryCalls, 1);

  // While offline, returning to visible must not refresh or poll
  nav.onLine = false;
  doc.visibilityState = "visible";
  staticController.handleVisibilityChange();
  assert.equal(timers.activeIntervals().length, 0);
  assert.equal(queryCalls, 1);

  // When back online and visible, visibilitychange resumes refresh + single timer
  nav.onLine = true;
  staticController.handleVisibilityChange();
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(queryCalls, 2);
  assert.equal(timers.activeIntervals().length, 1);

  // 2. Local mode: hidden -> visible
  const localDoc = { visibilityState: "visible" };
  const localTimers = makeTimerWindow();
  let localCalls = 0;
  const localController = createSessionController({
    initialSnapshot: { snapshotDate: "2026-11-30", results: [{ title: "seed" }] },
    explicitMode: "local",
    windowObj: localTimers.windowObj,
    navigatorObj: { onLine: true },
    documentObj: localDoc,
    hooks: makeHooks().hooks,
    fetchImpl: async () => {
      localCalls += 1;
      return new Response(JSON.stringify({
        snapshotDate: "2026-11-30",
        results: [{ title: `local-${localCalls}` }],
        lastSuccessAt: "2026-11-30T01:00:00.000Z",
      }), { status: 200 });
    },
  });

  await localController.initLocal();
  assert.equal(localCalls, 1);
  assert.equal(localTimers.activeIntervals().length, 1);

  localDoc.visibilityState = "hidden";
  localController.handleVisibilityChange();
  assert.equal(localTimers.activeIntervals().length, 0);

  localDoc.visibilityState = "visible";
  localController.handleVisibilityChange();
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(localCalls, 2);
  assert.equal(localTimers.activeIntervals().length, 1);
});
