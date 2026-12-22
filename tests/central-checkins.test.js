import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { mergeCheckins, saveSnapshot } from '../api/_checkins.js';
import { collectDigest, collectDueGames } from '../api/notify.js';

const day = '2026-12-22';
const game = { id: 'a', name: 'A', resetHour: 4, resetMinute: 0, timezone: 'Asia/Bangkok', history: [] };
const stale = { games: [game] };
const tick = { id: 'a', key: day, done: true };
const checked = { games: [{ ...game, history: [day] }] };
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('a stale device cannot bring back a reset reminder or a missing digest entry', () => {
  const now = new Date('2026-12-22T20:30:00Z');
  assert.equal(collectDueGames(stale.games, now, 'UTC').length, 1);
  for (const edits of [undefined, []]) {
    const { games } = mergeCheckins(checked, stale, edits);
    assert.equal(collectDueGames(games, now, 'UTC').length, 0);
    assert.equal(collectDigest(games, now, 'UTC').done[0], 'A');
    assert.equal(collectDigest(games, now, 'UTC').left.length, 0);
  }
});

test('only an intentional undo clears a tick and other devices cannot restore it from cache', () => {
  const undone = mergeCheckins(checked, stale, [{ ...tick, done: false }]);
  assert.deepEqual(mergeCheckins(undone, checked, []).games[0].history, []);
});

test('simultaneous checks retry against central games and preserve newer settings', async () => {
  let payload = { games: [{ ...game, name: 'renamed' }, { ...game, id: 'b' }] };
  let revision = 1;
  const sql = async ([query], value, id, expected) => {
    if (query.startsWith('SELECT')) return [{ payload, revision }];
    if (expected !== revision) return [];
    payload = JSON.parse(value);
    revision++;
    return [{}];
  };
  assert.deepEqual(await Promise.all(['a', 'b'].map(id =>
    saveSnapshot(sql, 'test', stale, [{ ...tick, id }], true))), [true, true]);
  assert.equal(payload.games[0].name, 'renamed');
  assert.deepEqual(payload.games.map(g => g.history), [[day], [day]]);
});

test('a failed immediate POST survives reload and retries on the next pull', async () => {
  const source = read('../index.html');
  const script = source.slice(source.indexOf('const pendingChecks'), source.indexOf('   Time math')).split('/* ===')[0];
  const storage = new Map();
  const posts = [];
  let offline = true;
  const browser = () => {
    const context = {
      Blob, session: null, syncCode: 'test', syncTimer: null, syncReady: true,
      localStorage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k) },
      state: structuredClone(stale), setSyncDot() {}, canSync: () => true, authHeaders: () => ({}),
      render() {}, refreshQuestSheet() {}, mergeQuests: () => [], migrateGame: g => ({...g, quests: []}),
      STORAGE_KEY: 'games', fetch: async (_, opts) => {
        if (!opts.method) return { ok: true, json: async () => ({ payload: stale }) };
        posts.push(JSON.parse(opts.body));
        if (offline) throw new Error('offline');
        return { ok: true };
      }
    };
    vm.runInNewContext(script + '\nthis.stage = e => { checksFor(checkStore()).push(e); persistChecks(checkStore()); };', context);
    return context;
  };
  const first = browser();
  first.stage(tick);
  const pending = first.scheduleSync(true);
  assert.equal(posts.length, 1);
  await pending;
  offline = false;
  const second = browser();
  await second.pullFromServer();
  assert.deepEqual(posts[1].checkins, [tick]);
  assert.equal(second.state.games[0].history[0], day);
  assert.equal(storage.has('mainichi-pending-v1:test'), false);
});
