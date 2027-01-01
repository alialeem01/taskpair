// Storage, Firestore operations, offline outbox and the live-sync hook for multi-person pairing.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
} from 'firebase/firestore';
import { db } from './firebase';
import { randomCode, withTimeout, isDoneNow, itemDone, uid } from './helpers';
import { applyOutbox } from './pairsLogic';
import { sendPush } from './push';

export * from './pairsLogic';

const KEY = 'tp_settings_v2';
const CACHE_KEY = 'tp_tasks_cache_v1';
const OUTBOX_KEY = 'tp_outbox_v1';

// Listener retries wait longer after each failure, up to 60 seconds.
const RETRY_DELAYS = [2500, 5000, 10000, 20000, 40000, 60000];
const retryDelay = (tries) =>
  RETRY_DELAYS[Math.min(Math.max(tries, 1) - 1, RETRY_DELAYS.length - 1)];
// After 3 failed listener attempts, read the list on a timer instead.
const FALLBACK_AFTER = 3;
const FALLBACK_EVERY = 10000;

// Last known tasks per list, so the list shows at once when the app opens.
async function loadTaskCache() {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' ? v : {};
  } catch (e) {
    return {};
  }
}

function saveTaskCache(bySpace) {
  AsyncStorage.setItem(CACHE_KEY, JSON.stringify(bySpace)).catch(() => {});
}

const metaRef = (space) => doc(db, 'spaces', space, 'meta', 'state');
const taskRef = (t) => doc(db, 'spaces', t.space, 'tasks', t.id);

// ------------------------------------------------------------ offline outbox
// Every task change goes in this queue first. The list updates at once from the
// queue, also without internet. The queue is saved on the phone and sent to
// Firestore in order. When the internet comes back, both phones get the latest.

let outbox = [];
let outboxReady = null;
const outboxListeners = new Set();
const inflight = new Map();
let flushing = false;
let flushAgain = false;

function notifyOutbox() {
  outboxListeners.forEach((fn) => {
    try {
      fn(outbox);
    } catch (e) {}
  });
}

async function loadOutbox() {
  try {
    const raw = await AsyncStorage.getItem(OUTBOX_KEY);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((o) => o && o.uid && o.space && o.taskId && o.op) : [];
  } catch (e) {
    return [];
  }
}

function persistOutbox() {
  AsyncStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox)).catch(() => {});
}

function ensureOutbox() {
  if (!outboxReady) {
    outboxReady = loadOutbox().then((saved) => {
      // Keep ops that were added while the saved queue was still loading.
      const have = new Set(outbox.map((o) => o.uid));
      outbox = saved.filter((o) => !have.has(o.uid)).concat(outbox);
      notifyOutbox();
    });
  }
  return outboxReady;
}

function enqueue(op) {
  const full = { uid: uid(), at: Date.now(), ...op };
  outbox = outbox.concat(full);
  persistOutbox();
  notifyOutbox();
  flushOutbox();
  return full.uid;
}

function writeOp(op) {
  const ref = taskRef({ space: op.space, id: op.taskId });
  if (op.op === 'set') return setDoc(ref, op.data);
  if (op.op === 'edit') return updateDoc(ref, op.data);
  return deleteDoc(ref);
}

// Reuses the same Firestore write until it finishes, so retries do not pile up.
function sendOnce(op) {
  let p = inflight.get(op.uid);
  if (!p) {
    p = writeOp(op).catch((e) => {
      inflight.delete(op.uid);
      const code = e && e.code ? String(e.code) : '';
      // The task or list is gone. Drop the op instead of blocking the queue.
      if (code === 'not-found') return 'drop';
      throw e;
    });
    inflight.set(op.uid, p);
  }
  return p;
}

// Sends queued changes to Firestore in order. Stops at the first one that
// fails and tries again later.
export async function flushOutbox() {
  if (flushing) {
    flushAgain = true;
    return;
  }
  flushing = true;
  try {
    await ensureOutbox();
    for (;;) {
      if (!outbox.length) break;
      const op = outbox[0];
      let res;
      try {
        res = await withTimeout(sendOnce(op), 5000);
      } catch (e) {
        // A real error (for example permission). Try a few times, then drop.
        const tries = (op.tries || 0) + 1;
        if (tries >= 3) {
          res = 'drop';
        } else {
          op.tries = tries;
          res = 'timeout';
        }
      }
      if (res === 'timeout') break;
      inflight.delete(op.uid);
      outbox = outbox.filter((o) => o.uid !== op.uid);
      persistOutbox();
      notifyOutbox();
      // Push that was waiting for internet. Send it once the change is saved.
      if (op.push && res !== 'drop') {
        sendPush(op.push.space, op.push.userId, op.push.title, op.push.body, op.push.data).catch(() => {});
      }
    }
  } finally {
    flushing = false;
    if (flushAgain) {
      flushAgain = false;
      setTimeout(() => {
        flushOutbox();
      }, 0);
    }
  }
}

// ------------------------------------------------------------ storage

export async function loadSettings() {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (!s || !s.meId || !s.me || !s.selfSpace) return null;
    s.pairs = Array.isArray(s.pairs) ? s.pairs : [];
    return s;
  } catch (e) {
    return null;
  }
}

export async function saveSettings(s) {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(s));
  } catch (e) {
    // Ignore. Settings just will not survive a restart.
  }
}

// ------------------------------------------------------------ pairing

// One click: creates a new shared list in "pending" state. Returns the new settings.
export async function createInvite(settings) {
  const space = randomCode(24);
  const res = await withTimeout(
    setDoc(metaRef(space), {
      status: 'pending',
      ownerId: settings.meId,
      ownerName: settings.me,
      createdAt: Date.now(),
    })
  );
  if (res === 'timeout') throw new Error('No connection. Check the internet and try again.');
  return {
    ...settings,
    pairs: [...settings.pairs, { space, name: '', otherId: '', status: 'pending' }],
  };
}

// invite = { space, from } from parseInvite. Returns the new settings.
export async function acceptInvite(settings, invite) {
  if (settings.pairs.some((p) => p.space === invite.space)) {
    throw new Error('You are already connected through this invitation.');
  }
  const snap = await withTimeout(getDoc(metaRef(invite.space)), 10000);
  if (snap === 'timeout') throw new Error('No connection. Check the internet and try again.');
  if (!snap.exists()) throw new Error('This invitation was not found. Ask for a new one.');
  const m = snap.data();
  if (m.status !== 'pending') {
    throw new Error('This invitation was already used or cancelled. Ask for a new one.');
  }
  if (m.ownerId === settings.meId) throw new Error('You cannot accept your own invitation.');
  const res = await withTimeout(
    updateDoc(metaRef(invite.space), {
      status: 'active',
      joinerId: settings.meId,
      joinerName: settings.me,
      joinedAt: Date.now(),
    }),
    10000
  );
  if (res === 'timeout') throw new Error('No connection. Check the internet and try again.');
  return {
    ...settings,
    pairs: [
      ...settings.pairs,
      { space: invite.space, name: m.ownerName || invite.from, otherId: m.ownerId, status: 'active' },
    ],
  };
}

// Ends a pairing (or cancels a pending invite) on both phones. Returns the new settings.
export async function unpairSpace(settings, space) {
  try {
    await withTimeout(
      updateDoc(metaRef(space), { status: 'unpaired', unpairedBy: settings.meId, updatedAt: Date.now() }),
      6000
    );
  } catch (e) {
    // Still remove it on this phone even if the other side cannot be told right now.
  }
  return { ...settings, pairs: settings.pairs.filter((p) => p.space !== space) };
}

// ------------------------------------------------------------ tasks
// These functions never wait for the server. The change shows on this phone at
// once and the outbox sends it when the internet is there.

// data = { title, notes, items, remindAt, repeat }. target = one entry of assigneeOptions().
// push is optional and rides with the queued write, so it also works offline.
export async function addTask(settings, target, data, push) {
  await ensureOutbox();
  const id = uid();
  const now = Date.now();
  const task = {
    ...data,
    assignee: target.name,
    assigneeId: target.id,
    createdBy: settings.me,
    createdById: settings.meId,
    createdAt: now,
    updatedAt: now,
    done: false,
    doneAt: null,
  };
  const op = { op: 'set', space: target.space, taskId: id, data: task };
  if (push) op.push = push;
  enqueue(op);
  return id;
}

// task comes from the list (it carries .space and .id). push is optional:
// { space, userId, title, body, data } is sent when the change reaches the server.
export async function editTask(task, data, push) {
  await ensureOutbox();
  const op = { op: 'edit', space: task.space, taskId: task.id, data: { ...data, updatedAt: Date.now() } };
  if (push) op.push = push;
  enqueue(op);
}

export async function removeTask(task) {
  await ensureOutbox();
  // Drop earlier unsent changes for this task; the delete replaces them.
  outbox = outbox.filter((o) => !(o.space === task.space && o.taskId === task.id));
  enqueue({ op: 'delete', space: task.space, taskId: task.id });
}

export async function toggleTask(task) {
  await ensureOutbox();
  const now = Date.now();
  const done = !isDoneNow(task);
  enqueue({
    op: 'edit',
    space: task.space,
    taskId: task.id,
    data: { done, doneAt: done ? now : null, updatedAt: now },
  });
}

// Ticks one item. When all items are ticked, the checklist completes in the same
// change. When one item is unticked, a completed checklist opens again.
// Returns { allDone, items, done } so the screen can send the right push message.
export async function toggleItem(task, item) {
  await ensureOutbox();
  const now = Date.now();
  // Start from the newest state of this task, including changes that are
  // still waiting in the outbox. Fast taps on several items then all count.
  const pending = outbox.filter((o) => o.space === task.space && o.taskId === task.id);
  const cur = pending.length ? applyOutbox([task], pending)[0] || task : task;
  const next = (cur.items || []).map((x) => {
    if (x.id !== item.id) return x;
    const doneNow = !itemDone(cur, x);
    return { ...x, done: doneNow, doneAt: doneNow ? now : null };
  });
  const allDone = next.length > 0 && next.every((x) => itemDone(cur, x));
  const wasDone = isDoneNow(cur);
  const data = { items: next, updatedAt: now };
  if (allDone && !wasDone) {
    data.done = true;
    data.doneAt = now;
  } else if (!allDone && wasDone) {
    data.done = false;
    data.doneAt = null;
  }
  const done = allDone || wasDone;
  enqueue({ op: 'edit', space: task.space, taskId: task.id, data });
  return { allDone, items: next, done };
}

// ------------------------------------------------------------ live sync

// Subscribes to every list (private + one per pair) and to every pair's meta document.
// onMeta(space, metaData) and onNewTask(task) are optional callbacks.
// Returns { tasks, status: 'connecting' | 'ok' | 'error', error }.
export function useSpaces(settings, onMeta, onNewTask) {
  const [bySpace, setBySpace] = useState({});
  const [status, setStatus] = useState('connecting');
  const [error, setError] = useState('');
  const [outboxOps, setOutboxOps] = useState([]);
  const cb = useRef({ onMeta, onNewTask });
  cb.current = { onMeta, onNewTask };

  const meId = settings ? settings.meId : '';
  const spaces = settings ? [settings.selfSpace, ...settings.pairs.map((p) => p.space)] : [];
  const spacesKey = spaces.join(',');
  const metaKey = settings ? settings.pairs.map((p) => p.space + ':' + p.status).join(',') : '';

  const cacheRef = useRef({});

  // Unsent changes: show them on top of the server list.
  useEffect(() => {
    const onOps = (ops) => setOutboxOps(ops);
    outboxListeners.add(onOps);
    ensureOutbox().then(() => onOps(outbox));
    return () => {
      outboxListeners.delete(onOps);
    };
  }, []);

  // Retry unsent changes and reconnect when the app comes back to the screen.
  useEffect(() => {
    const timer = setInterval(() => {
      if (outbox.length && AppState.currentState === 'active') flushOutbox();
    }, 4000);
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') flushOutbox();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, []);

  // Show the last known tasks at once, before the network answers.
  useEffect(() => {
    if (!meId) return undefined;
    let active = true;
    loadTaskCache().then((c) => {
      if (!active) return;
      const kept = {};
      spaces.forEach((sp) => {
        if (Array.isArray(c[sp])) kept[sp] = c[sp];
      });
      if (!Object.keys(kept).length) return;
      cacheRef.current = { ...kept, ...cacheRef.current };
      setBySpace((prev) => ({ ...kept, ...prev }));
    });
    return () => {
      active = false;
    };
  }, [meId, spacesKey]);

  // Task lists. Firestore stops a listener for good when it sends an error
  // (for example "Target id already exists" or a network drop). Make a new
  // listener after a growing pause, up to 60 seconds. If the listener keeps
  // failing, read the list with a normal read on a timer so the list still updates.
  useEffect(() => {
    if (!meId) return undefined;
    let active = true;
    const loaded = {};
    const first = {};
    const unsubs = {};
    const timers = {};
    const pollTimers = {};
    const pollBusy = {};
    const tries = {};
    const fallback = {};
    // Forget lists that are no longer part of this account (for example after unpair).
    setBySpace((prev) => {
      const next = {};
      spaces.forEach((sp) => {
        if (prev[sp]) next[sp] = prev[sp];
      });
      return next;
    });
    setStatus('connecting');
    setError('');

    const applyList = (sp, list) => {
      setBySpace((prev) => ({ ...prev, [sp]: list }));
      const nextCache = { ...cacheRef.current, [sp]: list };
      cacheRef.current = nextCache;
      saveTaskCache(nextCache);
      loaded[sp] = true;
      if (spaces.every((s) => loaded[s])) {
        setStatus('ok');
        setError('');
      }
    };

    const stopPoll = (sp) => {
      if (pollTimers[sp]) {
        clearInterval(pollTimers[sp]);
        pollTimers[sp] = null;
      }
    };

    const poll = (sp) => {
      if (!active || pollBusy[sp]) return;
      pollBusy[sp] = true;
      withTimeout(getDocs(collection(db, 'spaces', sp, 'tasks')), 10000)
        .then((snap) => {
          if (!active || !snap || snap === 'timeout') return;
          applyList(sp, snap.docs.map((d) => ({ ...d.data(), id: d.id, space: sp })));
        })
        .catch(() => {})
        .finally(() => {
          pollBusy[sp] = false;
        });
    };

    const startPoll = (sp) => {
      if (pollTimers[sp]) return;
      poll(sp);
      pollTimers[sp] = setInterval(() => {
        if (AppState.currentState === 'active') poll(sp);
      }, FALLBACK_EVERY);
    };

    const listen = (sp) => {
      if (!active) return;
      if (unsubs[sp]) {
        try {
          unsubs[sp]();
        } catch (e) {}
        unsubs[sp] = null;
      }
      first[sp] = true;
      if (!fallback[sp]) loaded[sp] = false;
      unsubs[sp] = onSnapshot(
        collection(db, 'spaces', sp, 'tasks'),
        (snap) => {
          if (!active) return;
          tries[sp] = 0;
          fallback[sp] = false;
          stopPoll(sp);
          applyList(sp, snap.docs.map((d) => ({ ...d.data(), id: d.id, space: sp })));
          if (!first[sp]) {
            snap.docChanges().forEach((ch) => {
              if (ch.type === 'added' && !ch.doc.metadata.hasPendingWrites && cb.current.onNewTask) {
                cb.current.onNewTask({ ...ch.doc.data(), id: ch.doc.id, space: sp });
              }
            });
          }
          first[sp] = false;
        },
        (err) => {
          if (!active) return;
          try {
            unsubs[sp]();
          } catch (e) {}
          unsubs[sp] = null;
          tries[sp] = (tries[sp] || 0) + 1;
          if (!fallback[sp]) {
            loaded[sp] = false;
            setStatus('error');
            setError(String(err && err.message ? err.message : err));
          }
          if (tries[sp] >= FALLBACK_AFTER) {
            fallback[sp] = true;
            startPoll(sp);
          }
          if (timers[sp]) clearTimeout(timers[sp]);
          timers[sp] = setTimeout(() => {
            timers[sp] = null;
            listen(sp);
          }, retryDelay(tries[sp]));
        }
      );
    };

    spaces.forEach(listen);
    return () => {
      active = false;
      spaces.forEach((sp) => {
        if (timers[sp]) clearTimeout(timers[sp]);
        stopPoll(sp);
        if (unsubs[sp]) {
          try {
            unsubs[sp]();
          } catch (e) {}
        }
      });
    };
  }, [spacesKey, meId]);

  // Pair status (joined / unpaired). The live listener gives fast updates;
  // a short poll backs it up while an invitation is waiting for an answer.
  useEffect(() => {
    if (!meId) return undefined;
    let active = true;
    const pending = settings.pairs.filter((p) => p.status === 'pending');
    const pull = () => {
      pending.forEach((p) => {
        withTimeout(getDoc(metaRef(p.space)), 5000)
          .then((snap) => {
            if (active && snap && snap !== 'timeout' && snap.exists() && cb.current.onMeta) {
              cb.current.onMeta(p.space, snap.data());
            }
          })
          .catch(() => {});
      });
    };
    const unsubs = {};
    const retryTimers = {};
    const metaTries = {};
    const listenMeta = (p) => {
      if (!active) return;
      if (unsubs[p.space]) {
        try {
          unsubs[p.space]();
        } catch (e) {}
        unsubs[p.space] = null;
      }
      unsubs[p.space] = onSnapshot(
        metaRef(p.space),
        (snap) => {
          metaTries[p.space] = 0;
          if (snap.exists() && cb.current.onMeta) cb.current.onMeta(p.space, snap.data());
        },
        () => {
          if (!active) return;
          try {
            unsubs[p.space]();
          } catch (e) {}
          unsubs[p.space] = null;
          metaTries[p.space] = (metaTries[p.space] || 0) + 1;
          if (retryTimers[p.space]) clearTimeout(retryTimers[p.space]);
          retryTimers[p.space] = setTimeout(() => {
            retryTimers[p.space] = null;
            listenMeta(p);
          }, retryDelay(metaTries[p.space]));
        }
      );
    };
    settings.pairs.forEach(listenMeta);
    let timer = null;
    if (pending.length) {
      timer = setInterval(() => {
        if (AppState.currentState === 'active') pull();
      }, 3000);
    }
    pull();
    // Check again as soon as the app comes back to the screen.
    const appSub = AppState.addEventListener('change', (st) => {
      if (st === 'active') pull();
    });
    return () => {
      active = false;
      if (timer) clearInterval(timer);
      appSub.remove();
      settings.pairs.forEach((p) => {
        if (retryTimers[p.space]) clearTimeout(retryTimers[p.space]);
        if (unsubs[p.space]) {
          try {
            unsubs[p.space]();
          } catch (e) {}
        }
      });
    };
  }, [metaKey, meId]);

  const tasks = useMemo(() => {
    const base = Object.keys(bySpace).reduce((all, k) => all.concat(bySpace[k]), []);
    return applyOutbox(base, outboxOps);
  }, [bySpace, outboxOps]);

  return { tasks, status, error };
}
