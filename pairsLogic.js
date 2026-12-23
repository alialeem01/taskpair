// Pure logic for multi-person pairing. No Firebase or React imports, so it is easy to test.
import { randomCode, uid, isDoneNow } from './helpers';

// Fresh settings for a new install. meId identifies this phone's user in every shared list.
export function newSettings(name) {
  return {
    meId: 'u_' + uid(),
    me: String(name || '').trim(),
    selfSpace: randomCode(24), // private list for tasks assigned to myself
    pairs: [], // [{ space, name, otherId, status: 'pending' | 'active' }]
  };
}

// Reacts to a change of a pair's shared "meta" document.
// Returns { changed, settings, event }. event is null, { type:'joined', name } or { type:'unpaired', name }.
export function applyMeta(settings, space, meta) {
  const pair = settings.pairs.find((p) => p.space === space);
  if (!pair || !meta) return { changed: false, settings, event: null };

  if (meta.status === 'active' && pair.status === 'pending' && meta.joinerId) {
    const name = meta.joinerName || 'Partner';
    const next = {
      ...settings,
      pairs: settings.pairs.map((p) =>
        p.space === space ? { ...p, name, otherId: meta.joinerId, status: 'active' } : p
      ),
    };
    return { changed: true, settings: next, event: { type: 'joined', name } };
  }

  if (meta.status === 'unpaired' && meta.unpairedBy !== settings.meId) {
    const next = { ...settings, pairs: settings.pairs.filter((p) => p.space !== space) };
    return { changed: true, settings: next, event: { type: 'unpaired', name: pair.name || 'Your partner' } };
  }

  return { changed: false, settings, event: null };
}

// Who a task can be assigned to: me (private list) plus every connected partner.
export function assigneeOptions(settings) {
  const opts = [{ key: 'me', space: settings.selfSpace, id: settings.meId, name: settings.me, label: 'Me' }];
  settings.pairs
    .filter((p) => p.status === 'active' && p.otherId)
    .forEach((p) => opts.push({ key: p.space, space: p.space, id: p.otherId, name: p.name, label: p.name }));
  return opts;
}

// Puts unsent local changes on top of the task list, so the list is right
// without internet. ops are sent in order; values are final (not "toggle").
export function applyOutbox(tasks, ops) {
  if (!ops || !ops.length) return tasks;
  const map = new Map();
  (tasks || []).forEach((t) => map.set((t.space || '') + ':' + t.id, t));
  ops.forEach((op) => {
    const key = op.space + ':' + op.taskId;
    if (op.op === 'delete') {
      map.delete(key);
      return;
    }
    if (op.op === 'set') {
      map.set(key, { ...op.data, id: op.taskId, space: op.space });
      return;
    }
    const cur = map.get(key);
    if (cur) map.set(key, { ...cur, ...op.data });
  });
  return Array.from(map.values());
}

// Splits all tasks (from all lists) into the three tabs.
export function selectViews(tasks, meId) {
  const byTime = (a, b) => {
    const ar = a.remindAt || Infinity;
    const br = b.remindAt || Infinity;
    if (ar !== br) return ar - br;
    return (a.createdAt || 0) - (b.createdAt || 0);
  };
  const todo = tasks.filter((t) => t.assigneeId === meId && !isDoneNow(t)).sort(byTime);
  const sent = tasks
    .filter((t) => t.createdById === meId && t.assigneeId !== meId && !isDoneNow(t))
    .sort(byTime);
  const done = tasks.filter((t) => isDoneNow(t)).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  return { todo, sent, done };
}
