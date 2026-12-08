import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const appScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];

function between(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `missing ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `missing ${endMarker}`);
  return source.slice(start, end);
}

function dataContext() {
  const context = { COLORS: ['#000000'], uid: () => 'generated', cycleKey: () => '2026-12-08' };
  vm.createContext(context);
  vm.runInContext(between(appScript, 'function migrateGame(', '\nfunction load('), context);
  return context;
}

function summaryContext() {
  const context = {};
  vm.createContext(context);
  vm.runInContext(between(appScript, 'const QUEST_DAY', '\nfunction renderQuestChip('), context);
  return context;
}

const T = Date.parse('2026-12-08T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const H = 3600 * 1000;
const D = 24 * H;

test('games without quests migrate to an empty list; invalid quests are dropped', () => {
  const { migrateGame } = dataContext();
  const base = { id: 'fgo', name: 'Fate/GO', resetHour: 4, resetMinute: 0, history: [] };
  assert.deepEqual([...migrateGame(base).quests], []);
  const g = migrateGame({ ...base, quests: [
    { id: 'a', title: '  Clear event — free 5★ Tamamo ', deadline: 'nope', updatedAt: iso(T) },
    { id: 'b', title: '   ' },
    { title: 'no id' },
  ] });
  assert.equal(g.quests.length, 1);
  assert.equal(g.quests[0].title, 'Clear event — free 5★ Tamamo');
  assert.equal(g.quests[0].deadline, null);
  assert.equal(g.quests[0].doneAt, null);
});

test('quests are untouched by login history (no reset with the daily cycle)', () => {
  const { migrateGame } = dataContext();
  const quest = { id: 'a', title: 'Skin', doneAt: iso(T - 2 * D), createdAt: iso(T - 5 * D), updatedAt: iso(T - 2 * D) };
  const g = migrateGame({ id: 'al', name: 'Azur Lane', history: ['2026-12-01'], quests: [quest] });
  assert.equal(g.quests[0].doneAt, quest.doneAt);
});

test('mergeQuests keeps the newer edit per quest and unions new quests', () => {
  const { mergeQuests } = dataContext();
  const server = [
    { id: 'a', title: 'Old title', updatedAt: iso(T - H) },
    { id: 'b', title: 'Server only', updatedAt: iso(T - H) },
  ];
  const local = [
    { id: 'a', title: 'New title', updatedAt: iso(T) },
    { id: 'c', title: 'Added offline', updatedAt: iso(T) },
  ];
  const merged = Object.fromEntries(mergeQuests(server, local).map(q => [q.id, q.title]));
  assert.deepEqual(merged, { a: 'New title', b: 'Server only', c: 'Added offline' });
});

test('a newer delete tombstone beats an older copy, and old tombstones are pruned', () => {
  const { mergeQuests, migrateQuests } = dataContext();
  const merged = mergeQuests(
    [{ id: 'a', title: 'Still here on server', updatedAt: iso(T - H) }],
    [{ id: 'a', deleted: true, updatedAt: iso(T) }],
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].deleted, true);
  assert.equal(migrateQuests([{ id: 'a', deleted: true, updatedAt: iso(T - 100 * D) }], T).length, 0);
  assert.equal(migrateQuests([{ id: 'a', deleted: true, updatedAt: iso(T - D) }], T).length, 1);
});

test('chip summary: none, neutral, amber ≤3 days, red <24h, ended, all done', () => {
  const { questSummary } = summaryContext();
  const pick = (s) => s && { tone: s.tone, label: s.label };
  assert.equal(questSummary([], T), null);
  assert.equal(questSummary([{ id: 'x', deleted: true }], T), null);
  assert.deepEqual(pick(questSummary([{ title: 'Grail', deadline: null }], T)), { tone: 'idle', label: '1 quest' });
  assert.deepEqual(pick(questSummary([{ deadline: iso(T + 10 * D) }], T)), { tone: 'idle', label: '1 quest · 10d left' });
  assert.deepEqual(pick(questSummary([
    { deadline: iso(T + 2 * D + H) }, { deadline: null },
  ], T)), { tone: 'soon', label: '2 quests · 2d left' });
  assert.deepEqual(pick(questSummary([{ deadline: iso(T + 5 * H) }], T)), { tone: 'urgent', label: '1 quest · 5h left' });
  assert.deepEqual(pick(questSummary([{ deadline: iso(T - H) }], T)), { tone: 'ended', label: '1 quest · Ended' });
  assert.deepEqual(pick(questSummary([
    { deadline: iso(T + H), doneAt: iso(T) }, { doneAt: iso(T) },
  ], T)), { tone: 'done', label: '2 quests' });
});

test('sheet order: soonest deadline, then open-ended, then ended', () => {
  const { sortActiveQuests } = summaryContext();
  const list = [
    { id: 'ended', deadline: iso(T - H), createdAt: '1' },
    { id: 'open', deadline: null, createdAt: '2' },
    { id: 'late', deadline: iso(T + 9 * D), createdAt: '3' },
    { id: 'soon', deadline: iso(T + D), createdAt: '4' },
  ];
  assert.deepEqual([...sortActiveQuests(list, T).map(q => q.id)], ['soon', 'late', 'open', 'ended']);
});
