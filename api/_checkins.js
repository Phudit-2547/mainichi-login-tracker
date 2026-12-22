// Whole-list uploads from an older tab must never implicitly uncheck a day.
// Updated clients send only intentional history edits for existing games.
export function mergeCheckins(current, incoming, edits, checksOnly = false) {
  if (!Array.isArray(current?.games)) return incoming;
  const previous = new Map(current.games.map(g => [g.id, g]));
  const changes = new Map();
  for (const { id, key, done } of edits || []) {
    if (!changes.has(id)) changes.set(id, new Map());
    changes.get(id).set(key, done);
  }
  const base = checksOnly ? current : incoming;
  const mirrors = new Map(incoming.games.map(g => [g.id, g.lastLogin]));
  const games = base.games.map(g => {
    const old = previous.get(g.id);
    if (!Array.isArray(old?.history)) return g;
    const history = new Set(old.history);
    // Legacy uploads cannot distinguish an undo from missing history.
    if (!edits && Array.isArray(g.history)) for (const day of g.history) history.add(day);
    for (const [day, done] of changes.get(g.id) || []) {
      if (done) history.add(day);
      else history.delete(day);
    }
    return { ...g, history: [...history].sort(),
      lastLogin: history.size ? (changes.has(g.id) ? mirrors.get(g.id) : old.lastLogin) : null };
  });
  return { ...base, games };
}

// Retry a concurrent edit against the latest central history.
export async function saveSnapshot(sql, id, incoming, edits, checksOnly = false) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const [row] = await sql`SELECT payload, xmin::text AS revision FROM gacha_data WHERE device_id = ${id}`;
    const next = JSON.stringify(mergeCheckins(row?.payload, incoming, edits, checksOnly));
    const saved = row
      ? await sql`UPDATE gacha_data SET payload = ${next}::jsonb, updated_at = NOW()
          WHERE device_id = ${id} AND xmin::text = ${row.revision} RETURNING 1`
      : await sql`INSERT INTO gacha_data (device_id, payload) VALUES (${id}, ${next}::jsonb)
          ON CONFLICT (device_id) DO NOTHING RETURNING 1`;
    if (saved.length) return true;
  }
  return false;
}
