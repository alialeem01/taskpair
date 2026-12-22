// Storage, Firestore operations and the live-sync hook for multi-person pairing.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
} from 'firebase/firestore';
import { db } from './firebase';
import { randomCode, withTimeout, isDoneNow, itemDone } from './helpers';

export * from './pairsLogic';

const KEY = 'tp_settings_v2';
const CACHE_KEY = 'tp_tasks_cache_v1';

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
  const snap = await getDoc(metaRef(invite.space));
  if (!snap.exists()) throw new Error('This invitation was not found. Ask for a new one.');
  const m = snap.data();
  if (m.status !== 'pending') {
    throw new Error('This invitation was already used or cancelled. Ask for a new one.');
  }
  if (m.ownerId === settings.meId) throw new Error('You cannot accept your own invitation.');
  await updateDoc(metaRef(invite.space), {
    status: 'active',
    joinerId: settings.meId,
    joinerName: settings.me,
    joinedAt: Date.now(),
  });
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
      updateDoc(metaRef(space), { status: 'unpaired', unpairedBy: settings.meId, updatedAt: Date.now() })
    );
  } catch (e) {
    // Still remove it on this phone even if the other side cannot be told right now.
  }
  return { ...settings, pairs: settings.pairs.filter((p) => p.space !== space) };
}

// ------------------------------------------------------------ tasks

// data = { title, notes, items, remindAt, repeat }. target = one entry of assigneeOptions().
export function addTask(settings, target, data) {
  const now = Date.now();
  const col = collection(db, 'spaces', target.space, 'tasks');
  return withTimeout(
    setDoc(doc(col), {
      ...data,
      assignee: target.name,
      assigneeId: target.id,
      createdBy: settings.me,
      createdById: settings.meId,
      createdAt: now,
      updatedAt: now,
      done: false,
      doneAt: null,
    })
  );
}

// task comes from the list (it carries .space and .id).
export function editTask(task, data) {
  return withTimeout(updateDoc(taskRef(task), { ...data, updatedAt: Date.now() }));
}

export function removeTask(task) {
  return withTimeout(deleteDoc(taskRef(task)));
}

export function toggleTask(task) {
  const now = Date.now();
  return updateDoc(taskRef(task), { done: !isDoneNow(task), doneAt: now, updatedAt: now });
}

export function toggleItem(task, item) {
  const now = Date.now();
  const next = (task.items || []).map((x) =>
    x.id === item.id ? { ...x, done: !itemDone(task, x), doneAt: now } : x
  );
  return updateDoc(taskRef(task), { items: next, updatedAt: now });
}

// ------------------------------------------------------------ live sync

// Subscribes to every list (private + one per pair) and to every pair's meta document.
// onMeta(space, metaData) and onNewTask(task) are optional callbacks.
// Returns { tasks, status: 'connecting' | 'ok' | 'error', error }.
export function useSpaces(settings, onMeta, onNewTask) {
  const [bySpace, setBySpace] = useState({});
  const [status, setStatus] = useState('connecting');
  const [error, setError] = useState('');
  const cb = useRef({ onMeta, onNewTask });
  cb.current = { onMeta, onNewTask };

  const meId = settings ? settings.meId : '';
  const spaces = settings ? [settings.selfSpace, ...settings.pairs.map((p) => p.space)] : [];
  const spacesKey = spaces.join(',');
  const metaKey = settings ? settings.pairs.map((p) => p.space + ':' + p.status).join(',') : '';

  const cacheRef = useRef({});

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
  }, [meId]);

  // Task lists
  useEffect(() => {
    if (!meId) return undefined;
    const loaded = {};
    const first = {};
    setStatus('connecting');
    setError('');
    const unsubs = spaces.map((sp) => {
      first[sp] = true;
      return onSnapshot(
        collection(db, 'spaces', sp, 'tasks'),
        (snap) => {
          const list = snap.docs.map((d) => ({ ...d.data(), id: d.id, space: sp }));
          setBySpace((prev) => ({ ...prev, [sp]: list }));
          cacheRef.current = { ...cacheRef.current, [sp]: list };
          saveTaskCache(cacheRef.current);
          loaded[sp] = true;
          if (spaces.every((s) => loaded[s])) setStatus('ok');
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
          setStatus('error');
          setError(String(err && err.message ? err.message : err));
        }
      );
    });
    return () => unsubs.forEach((u) => u());
  }, [spacesKey, meId]);

  // Pair status (joined / unpaired). The live listener gives fast updates;
  // a short poll backs it up so an accepted invitation shows up at once.
  useEffect(() => {
    if (!meId) return undefined;
    let active = true;
    const pending = settings.pairs.filter((p) => p.status === 'pending');
    const pull = () => {
      pending.forEach((p) => {
        getDoc(metaRef(p.space))
          .then((snap) => {
            if (active && snap.exists() && cb.current.onMeta) cb.current.onMeta(p.space, snap.data());
          })
          .catch(() => {});
      });
    };
    const unsubs = settings.pairs.map((p) =>
      onSnapshot(
        metaRef(p.space),
        (snap) => {
          if (snap.exists() && cb.current.onMeta) cb.current.onMeta(p.space, snap.data());
        },
        () => {}
      )
    );
    const timer = setInterval(pull, 1500);
    pull();
    // Check again as soon as the app comes back to the screen.
    const appSub = AppState.addEventListener('change', (st) => {
      if (st === 'active') pull();
    });
    return () => {
      active = false;
      clearInterval(timer);
      appSub.remove();
      unsubs.forEach((u) => u());
    };
  }, [metaKey, meId]);

  const tasks = useMemo(
    () => Object.keys(bySpace).reduce((all, k) => all.concat(bySpace[k]), []),
    [bySpace]
  );

  return { tasks, status, error };
}
