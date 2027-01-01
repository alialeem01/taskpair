// Small Node self-checks for the outbox, push and reminder fixes. Run: node --test selfcheck.test.mjs
import { registerHooks } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
const mock = {
  store,
  calls: { setDoc: [], updateDoc: [], scheduled: [] },
  seq: 0,
  logs: [],
  pushes: [],
  failSetSpace: '',
  offlineSet: false,
};
globalThis.__mock = mock;

const FAKES = {
  firestore: `
    const m = globalThis.__mock;
    export const collection = (...a) => ({ path: a.join('/') });
    export const doc = (...a) => ({ path: a.join('/') });
    export const getDoc = async () => ({ exists: () => false, data: () => ({}) });
    export const getDocs = async () => ({ docs: [] });
    export const onSnapshot = () => () => {};
    export const setDoc = async (ref, data, opts) => {
      m.seq += 1;
      m.calls.setDoc.push({ ref: ref.path, data, opts, seq: m.seq });
      if (m.offlineSet) throw new Error('offline');
      if (m.failSetSpace && ref.path.includes('/' + m.failSetSpace + '/')) throw new Error('permission');
    };
    export const updateDoc = async (ref, data) => {
      m.calls.updateDoc.push({ ref: ref.path, data });
    };
    export const deleteDoc = async () => {};
  `,
  asyncstorage: `
    const store = globalThis.__mock.store;
    export default {
      getItem: async (k) => (store.has(String(k)) ? store.get(String(k)) : null),
      setItem: async (k, v) => { store.set(String(k), String(v)); },
      removeItem: async (k) => { store.delete(String(k)); },
    };
  `,
  'react-native': `
    export const Platform = { OS: 'android' };
    export const AppState = { currentState: 'active', addEventListener: () => ({ remove() {} }) };
  `,
  firebase: `export const db = { name: 'db' };`,
  push: `
    export const sendPush = async (...args) => {
      const m = globalThis.__mock;
      m.seq += 1;
      m.pushes.push({ args, seq: m.seq });
      return true;
    };
  `,
  notifications: `export const setupNotifications = async () => true;`,
  'expo-notifications': `
    const m = globalThis.__mock;
    export const SchedulableTriggerInputTypes = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', DATE: 'date', TIME_INTERVAL: 'timeInterval' };
    export const AndroidImportance = { MAX: 5 };
    export const setNotificationHandler = () => {};
    export const setNotificationChannelAsync = async () => {};
    export const getPermissionsAsync = async () => ({ status: 'granted' });
    export const requestPermissionsAsync = async () => ({ status: 'granted' });
    export const getExpoPushTokenAsync = async () => ({ data: 'ExponentPushToken[test-token]' });
    export const cancelAllScheduledNotificationsAsync = async () => {};
    export const scheduleNotificationAsync = async (req) => {
      m.calls.scheduled.push(req);
      return 'n' + m.calls.scheduled.length;
    };
  `,
  'expo-constants': `export default { expoConfig: { extra: { eas: { projectId: '1234567890abcdef' } } } };`,
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    const bare = {
      'firebase/firestore': 'firestore',
      '@react-native-async-storage/async-storage': 'asyncstorage',
      'react-native': 'react-native',
      'expo-notifications': 'expo-notifications',
      'expo-constants': 'expo-constants',
      './firebase': 'firebase',
      './notifications': 'notifications',
    };
    if (bare[specifier]) return { url: 'fake:' + bare[specifier], shortCircuit: true };
    if (specifier === './push' && context.parentURL && context.parentURL.endsWith('/pairs.js')) {
      return { url: 'fake:push', shortCircuit: true };
    }
    if (specifier.startsWith('./') && !/\.[a-z]+$/i.test(specifier)) {
      return nextResolve(specifier + '.js', context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('fake:')) {
      return { format: 'module', source: FAKES[url.slice(5)], shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

async function waitFor(fn, label) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > 1500) throw new Error('timeout waiting for ' + label);
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function waitOutboxEmpty() {
  await waitFor(() => {
    try {
      return JSON.parse(store.get('tp_outbox_v1') || '[]').length === 0;
    } catch (e) {
      return true;
    }
  }, 'outbox empty');
  await new Promise((r) => setTimeout(r, 10));
}

test('outbox and push fixes', async (t) => {
  const pairs = await import('./pairs.js');

  await t.test('toggleTask untick clears doneAt', async () => {
    const before = mock.calls.updateDoc.length;
    const open = { space: 's1', id: 'task1', done: false, doneAt: null, repeat: 'none' };
    await pairs.toggleTask(open);
    await waitFor(() => mock.calls.updateDoc.length === before + 1, 'tick write');
    const ticked = mock.calls.updateDoc[before].data;
    assert.equal(ticked.done, true);
    assert.equal(typeof ticked.doneAt, 'number');

    const doneTask = { ...open, done: true };
    await pairs.toggleTask(doneTask);
    await waitFor(() => mock.calls.updateDoc.length === before + 2, 'untick write');
    const unticked = mock.calls.updateDoc[before + 1].data;
    assert.equal(unticked.done, false);
    assert.equal(unticked.doneAt, null);
    await waitOutboxEmpty();
  });

  await t.test('toggleItem untick clears doneAt', async () => {
    const task = {
      space: 's1',
      id: 'task2',
      repeat: 'none',
      items: [{ id: 'i1', text: 'buy milk', done: false, doneAt: null }],
    };
    const ticked = await pairs.toggleItem(task, task.items[0]);
    assert.equal(ticked.items[0].done, true);
    assert.equal(typeof ticked.items[0].doneAt, 'number');

    const unticked = await pairs.toggleItem({ ...task, items: ticked.items }, ticked.items[0]);
    assert.equal(unticked.items[0].done, false);
    assert.equal(unticked.items[0].doneAt, null);
    await waitOutboxEmpty();
  });

  await t.test('new-task push waits with the queued write', async () => {
    const settings = { me: 'Ali', meId: 'u1' };
    const target = { id: 'u2', name: 'Sara', space: 'sp1' };
    const push = { space: 'sp1', userId: 'u2', title: 'Ali sent you a task', body: 'Call', data: {} };
    mock.offlineSet = true;
    const writesBefore = mock.calls.setDoc.length;
    const pushesBefore = mock.pushes.length;
    await pairs.addTask(settings, target, { title: 'Call', notes: '', items: [], remindAt: null, repeat: 'none' }, push);
    await waitFor(() => mock.calls.setDoc.length === writesBefore + 1, 'offline write attempt');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(mock.pushes.length, pushesBefore, 'no push while write is queued');

    mock.offlineSet = false;
    const start = Date.now();
    while (mock.pushes.length === pushesBefore) {
      if (Date.now() - start > 1500) {
        throw new Error(
          'timeout waiting for queued push, setDoc=' + mock.calls.setDoc.length + ', pushes=' + mock.pushes.length
        );
      }
      await pairs.flushOutbox();
      await new Promise((r) => setTimeout(r, 20));
    }
    const write = mock.calls.setDoc[writesBefore];
    const sent = mock.pushes[pushesBefore];
    assert.equal(write.data.title, 'Call');
    assert.ok(write.seq < sent.seq, 'push sends after the write');
    assert.deepEqual(sent.args, ['sp1', 'u2', push.title, push.body, push.data]);
  });

  await t.test('push registration failure keeps push off and retries', async () => {
    const pushMod = await import('./push.js');
    store.clear();
    mock.failSetSpace = 's2';
    const settings = { meId: 'u1', selfSpace: 's1', pairs: [{ space: 's2', status: 'active' }] };
    const first = await pushMod.registerPush(settings);
    assert.equal(first, '', 'returns empty when one space failed');
    assert.equal(store.has('tp_push_reg_v1'), false, 'does not save registration on failure');

    mock.failSetSpace = '';
    const second = await pushMod.registerPush(settings);
    assert.equal(second, 'ExponentPushToken[test-token]');
    assert.equal(store.has('tp_push_reg_v1'), true, 'saves registration when all spaces succeed');
  });

  await t.test('monthly reminder sends month so expo accepts day 31', async () => {
    const notifications = await import('./notifications.js');
    mock.calls.scheduled.length = 0;
    const jan31 = new Date(2027, 0, 31, 9, 30).getTime();
    const apr30 = new Date(2027, 3, 30, 18, 5).getTime();
    await notifications.syncReminders(
      [
        { id: 't31', assigneeId: 'u1', remindAt: jan31, repeat: 'monthly', title: 'Pay rent', items: [] },
        { id: 't30', assigneeId: 'u1', remindAt: apr30, repeat: 'monthly', title: 'Water bill', items: [] },
      ],
      'u1'
    );
    const a = mock.calls.scheduled.find((x) => x.content.title === 'Pay rent');
    const b = mock.calls.scheduled.find((x) => x.content.title === 'Water bill');
    assert.equal(a.trigger.type, 'monthly');
    assert.equal(a.trigger.day, 31);
    assert.equal(a.trigger.month, 0);
    assert.equal(a.trigger.hour, 9);
    assert.equal(a.trigger.minute, 30);
    assert.equal(a.trigger.channelId, 'reminders');
    assert.equal(b.trigger.day, 30);
    assert.equal(b.trigger.month, 3);
  });
});
