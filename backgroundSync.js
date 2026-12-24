// Background sync: checks shared lists on a schedule and tells the creator
// when the assignee ticks a checklist item or completes a task.
// Runs in a headless task (expo-background-task) when the app is closed.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as TaskManager from 'expo-task-manager';
import * as BackgroundTask from 'expo-background-task';
import { collection, getDocs } from 'firebase/firestore';
import { db } from './firebase';
import { notifyNow } from './notifications';
import { getSavedPushToken, pushConfigured } from './push';
import { isDoneNow, itemDone } from './helpers';
import { flushOutbox } from './pairs';
import { runAutoUpdate } from './autoUpdate';

const SETTINGS_KEY = 'tp_settings_v2';
const SEEN_KEY = 'tp_seen_v1';
export const BACKGROUND_TASK = 'duodo-item-check';

// Snapshot of which tasks and items are done, keyed by space:taskId.
export function snapshotTasks(tasks) {
  const out = {};
  (tasks || []).forEach((t) => {
    const key = (t.space || '') + ':' + t.id;
    const items = {};
    (t.items || []).forEach((it) => {
      if (itemDone(t, it)) items[it.id] = true;
    });
    const msgs = {};
    (t.comments || []).forEach((c) => {
      if (c && c.id) msgs[c.id] = true;
    });
    out[key] = { done: isDoneNow(t), items, msgs };
  });
  return out;
}

// Text used for notifications. Checklists have no title, so use the first item.
export function taskLabel(t) {
  if (t.title) return t.title;
  const first = (t.items || [])[0];
  return first && first.text ? first.text : 'Checklist';
}

// "task" or "checklist", for message text.
export function taskKind(t) {
  return t.type === 'checklist' || (t.items || []).length ? 'checklist' : 'task';
}

// Lists notifications for ticks that are new since the previous snapshot.
// isSelfTap(key) lets the foreground screen skip ticks the user made here.
export function findCheckEvents(prev, tasks, meId, isSelfTap) {
  const events = [];
  if (!prev || !meId) return events;
  const next = snapshotTasks(tasks);
  const selfTap = isSelfTap || (() => false);
  (tasks || []).forEach((t) => {
    const key = (t.space || '') + ':' + t.id;
    const before = prev[key];
    const after = next[key];
    if (!after) return;
    // A new task or checklist that a partner assigned to me.
    if (!before) {
      if (t.assigneeId === meId && t.createdById !== meId) {
        events.push({
          title: `New ${taskKind(t)} from ${t.createdBy || 'Partner'}`,
          body: taskLabel(t),
        });
      }
      return;
    }
    // New messages from the other person on this task or one of its items.
    // Old snapshots have no msgs field, so old messages do not ring again.
    if (before.msgs) {
      const fresh = (t.comments || []).filter(
        (c) => c && c.id && !before.msgs[c.id] && c.byId && c.byId !== meId && !selfTap('m:' + key + ':' + c.id)
      );
      fresh.forEach((c) => {
        events.push({
          title: `New message from ${c.by || t.assignee || 'Partner'}`,
          body: c.itemText ? `${c.itemText}: ${c.text}` : `${taskLabel(t)}: ${c.text}`,
          msgId: c.id,
        });
      });
    }
    if (t.createdById !== meId || t.assigneeId === meId) return;
    const all = t.items || [];
    const newly = all.filter(
      (it) => after.items[it.id] && !before.items[it.id] && !selfTap('i:' + key + ':' + it.id)
    );
    if (newly.length) {
      const doneCount = all.filter((it) => after.items[it.id]).length;
      const who = t.assignee || 'Someone';
      const label = taskLabel(t);
      const body =
        newly.length === 1
          ? `${label}: ${newly[0].text} (${doneCount}/${all.length})`
          : `${label}: ${newly.length} items checked (${doneCount}/${all.length})`;
      events.push({ title: `${who} checked ${newly.length === 1 ? 'an item' : 'items'}`, body });
    }
    if (after.done && !before.done && !selfTap('t:' + key)) {
      events.push({ title: `${t.assignee || 'Someone'} completed the ${taskKind(t)}`, body: taskLabel(t) });
    }
  });
  return events;
}

export async function loadSeen() {
  try {
    const raw = await AsyncStorage.getItem(SEEN_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

export async function saveSeen(snapshot) {
  try {
    await AsyncStorage.setItem(SEEN_KEY, JSON.stringify(snapshot));
  } catch (e) {
    // Ignore. The next run will just use the current state.
  }
}

// Reads the settings and all task lists once, then sends local notifications
// for ticks that happened since the last snapshot. Returns events sent.
export async function runBackgroundCheck() {
  const raw = await AsyncStorage.getItem(SETTINGS_KEY);
  if (!raw) return [];
  const settings = JSON.parse(raw);
  if (!settings || !settings.meId || !settings.selfSpace) return [];
  // Send unsent changes first, so both phones have the latest state.
  await flushOutbox().catch(() => {});
  const spaces = [settings.selfSpace].concat((settings.pairs || []).map((p) => p.space));
  const tasks = [];
  let failed = 0;
  for (const sp of spaces) {
    try {
      const snap = await getDocs(collection(db, 'spaces', sp, 'tasks'));
      snap.docs.forEach((d) => tasks.push({ ...d.data(), id: d.id, space: sp }));
    } catch (e) {
      failed += 1;
    }
  }
  // Without a full read, keep the old snapshot. An empty list would look like
  // every task is new on the next run.
  if (failed) return [];
  const prev = await loadSeen();
  const events = findCheckEvents(prev, tasks, settings.meId, null);
  // With push on, the assignee phone sends the instant push. Only update the saved state.
  const hasPush = pushConfigured() && !!(await getSavedPushToken());
  if (!hasPush) {
    for (const ev of events) {
      await notifyNow(ev.title, ev.body);
    }
  }
  await saveSeen(snapshotTasks(tasks));
  return events;
}

if (!TaskManager.isTaskDefined(BACKGROUND_TASK)) {
  TaskManager.defineTask(BACKGROUND_TASK, async () => {
    try {
      await runBackgroundCheck();
      await runAutoUpdate();
      return BackgroundTask.BackgroundTaskResult.Success;
    } catch (e) {
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
  });
}

// Registers the periodic background check. Minimum interval is 15 minutes.
export async function registerBackgroundSync() {
  try {
    const status = await BackgroundTask.getStatusAsync();
    if (status !== BackgroundTask.BackgroundTaskStatus.Available) return false;
    await BackgroundTask.registerTaskAsync(BACKGROUND_TASK, { minimumInterval: 15 });
    return true;
  } catch (e) {
    return false;
  }
}
