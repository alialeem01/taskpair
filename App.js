import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  Modal,
  ScrollView,
  StyleSheet,
  StatusBar,
  Alert,
  Share,
  Linking,
  ActivityIndicator,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { collection, doc, setDoc, updateDoc, deleteDoc, onSnapshot } from 'firebase/firestore';
import { db } from './firebase';
import { setupNotifications, syncReminders, notifyNow, scheduleTest } from './notifications';
import {
  REPEATS,
  norm,
  uid,
  randomCode,
  isDoneNow,
  itemDone,
  fmt,
  withTimeout,
} from './helpers';

const SETTINGS_KEY = 'tp_settings_v1';
const TOP = (StatusBar.currentHeight || 24) + 8;

const TABS = [
  { key: 'todo', label: 'To do' },
  { key: 'sent', label: 'Sent' },
  { key: 'done', label: 'Done' },
];

// Opens the Android date picker, then the time picker. Calls onPicked(timestampMs).
function pickDateTime(initial, onPicked) {
  const base = initial ? new Date(initial) : new Date(Date.now() + 60 * 60 * 1000);
  DateTimePickerAndroid.open({
    value: base,
    mode: 'date',
    onChange: (e, d) => {
      if (e.type !== 'set' || !d) return;
      setTimeout(() => {
        DateTimePickerAndroid.open({
          value: d,
          mode: 'time',
          is24Hour: false,
          onChange: (e2, t) => {
            if (e2.type !== 'set' || !t) return;
            const out = new Date(d);
            out.setHours(t.getHours(), t.getMinutes(), 0, 0);
            onPicked(out.getTime());
          },
        });
      }, 50);
    },
  });
}

// ---------------------------------------------------------------- Settings

function SettingsScreen({ initial, onSave, onCancel }) {
  const [me, setMe] = useState(initial ? initial.me : '');
  const [partner, setPartner] = useState(initial ? initial.partner : '');
  const [space, setSpace] = useState(initial ? initial.space : '');

  function submit() {
    const m = me.trim();
    const p = partner.trim();
    const c = space.trim();
    if (!m || !p) {
      Alert.alert('Names needed', "Enter your name and your partner's name.");
      return;
    }
    if (norm(m) === norm(p)) {
      Alert.alert('Names must differ', 'Your name and your partner\'s name cannot be the same.');
      return;
    }
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(c)) {
      Alert.alert('Invalid space code', 'Use 8 to 64 letters, numbers, dashes or underscores.');
      return;
    }
    onSave({ me: m, partner: p, space: c });
  }

  async function test() {
    try {
      const ok = await setupNotifications();
      if (!ok) {
        Alert.alert('Notifications are off', 'Allow notifications for TaskPair in system settings.');
        return;
      }
      await scheduleTest();
      Alert.alert('Test scheduled', 'A notification will arrive in about 10 seconds.');
    } catch (e) {
      Alert.alert('Test failed', String(e && e.message ? e.message : e));
    }
  }

  return (
    <ScrollView style={s.root} contentContainerStyle={{ paddingTop: TOP, paddingBottom: 48, paddingHorizontal: 20 }}>
      <Text style={s.h1}>Set up TaskPair</Text>
      <Text style={s.help}>
        Both phones must use the same space code. On the other phone, swap the two names: your
        partner enters their own name first and yours second.
      </Text>

      <Text style={s.label}>Your name</Text>
      <TextInput style={s.input} value={me} onChangeText={setMe} placeholder="e.g. Ali" />

      <Text style={s.label}>Partner's name</Text>
      <TextInput style={s.input} value={partner} onChangeText={setPartner} placeholder="e.g. Sara" />

      <Text style={s.label}>Space code (shared secret)</Text>
      <TextInput
        style={s.input}
        value={space}
        onChangeText={setSpace}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="8 to 64 letters or numbers"
      />
      <View style={s.row}>
        <TouchableOpacity style={s.btnGhost} onPress={() => setSpace(randomCode())}>
          <Text style={s.btnGhostText}>Generate code</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={s.btnGhost}
          onPress={() => {
            if (space.trim()) Share.share({ message: `Join my TaskPair space. Code: ${space.trim()}` });
          }}
        >
          <Text style={s.btnGhostText}>Share code</Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity style={s.btnPrimary} onPress={submit}>
        <Text style={s.btnPrimaryText}>Save</Text>
      </TouchableOpacity>
      {onCancel ? (
        <TouchableOpacity style={s.btnGhostWide} onPress={onCancel}>
          <Text style={s.btnGhostText}>Cancel</Text>
        </TouchableOpacity>
      ) : null}
      <TouchableOpacity style={s.btnGhostWide} onPress={test}>
        <Text style={s.btnGhostText}>Send test reminder (10 s)</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

// ---------------------------------------------------------------- Editor

function Editor({ task, settings, space, onClose }) {
  const isNew = !task.id;
  const myKey = norm(settings.me);
  const [title, setTitle] = useState(task.title || '');
  const [notes, setNotes] = useState(task.notes || '');
  const [items, setItems] = useState(task.items || []);
  const [newItem, setNewItem] = useState('');
  const [assignTo, setAssignTo] = useState(
    task.assigneeKey ? (task.assigneeKey === myKey ? 'me' : 'partner') : 'partner'
  );
  const [remindAt, setRemindAt] = useState(task.remindAt || null);
  const [repeat, setRepeat] = useState(task.repeat || 'none');
  const [saving, setSaving] = useState(false);

  function addItem() {
    const text = newItem.trim();
    if (!text) return;
    setItems([...items, { id: uid(), text, done: false, doneAt: null }]);
    setNewItem('');
  }

  async function save() {
    const t = title.trim();
    if (!t) {
      Alert.alert('Title needed', 'Give the task a title.');
      return;
    }
    if (repeat !== 'none' && !remindAt) {
      Alert.alert('Pick a time', 'A repeating reminder needs a start date and time.');
      return;
    }
    const toMe = assignTo === 'me';
    const who = toMe ? settings.me : settings.partner;
    const pending = newItem.trim()
      ? [...items, { id: uid(), text: newItem.trim(), done: false, doneAt: null }]
      : items;
    const payload = {
      title: t,
      notes: notes.trim(),
      items: pending.map((i) => ({ id: i.id, text: i.text, done: !!i.done, doneAt: i.doneAt || null })),
      assignee: who,
      assigneeKey: norm(who),
      remindAt: remindAt || null,
      repeat,
      updatedAt: Date.now(),
    };
    setSaving(true);
    try {
      const col = collection(db, 'spaces', space, 'tasks');
      if (isNew) {
        await withTimeout(
          setDoc(doc(col), {
            ...payload,
            createdBy: settings.me,
            createdByKey: myKey,
            createdAt: Date.now(),
            done: false,
            doneAt: null,
          })
        );
      } else {
        await withTimeout(updateDoc(doc(col, task.id), payload));
      }
      onClose();
    } catch (e) {
      setSaving(false);
      Alert.alert('Could not save', String(e && e.message ? e.message : e));
    }
  }

  function remove() {
    Alert.alert('Delete task?', 'This removes it for both of you.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await withTimeout(deleteDoc(doc(db, 'spaces', space, 'tasks', task.id)));
            onClose();
          } catch (e) {
            Alert.alert('Could not delete', String(e && e.message ? e.message : e));
          }
        },
      },
    ]);
  }

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View style={s.root}>
        <View style={[s.editorBar, { paddingTop: TOP }]}>
          <TouchableOpacity onPress={onClose}>
            <Text style={s.link}>Cancel</Text>
          </TouchableOpacity>
          <Text style={s.editorTitle}>{isNew ? 'New task' : 'Edit task'}</Text>
          <TouchableOpacity onPress={save} disabled={saving}>
            <Text style={[s.link, saving && { opacity: 0.4 }]}>Save</Text>
          </TouchableOpacity>
        </View>

        <ScrollView
          contentContainerStyle={{ padding: 20, paddingBottom: 80 }}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={s.label}>Title</Text>
          <TextInput style={s.input} value={title} onChangeText={setTitle} placeholder="What needs doing?" />

          <Text style={s.label}>Notes</Text>
          <TextInput
            style={[s.input, { minHeight: 70, textAlignVertical: 'top' }]}
            value={notes}
            onChangeText={setNotes}
            multiline
            placeholder="Optional details"
          />

          <Text style={s.label}>Assign to</Text>
          <View style={s.row}>
            <TouchableOpacity
              style={[s.chip, assignTo === 'me' && s.chipOn]}
              onPress={() => setAssignTo('me')}
            >
              <Text style={[s.chipText, assignTo === 'me' && s.chipTextOn]}>Me ({settings.me})</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[s.chip, assignTo === 'partner' && s.chipOn]}
              onPress={() => setAssignTo('partner')}
            >
              <Text style={[s.chipText, assignTo === 'partner' && s.chipTextOn]}>{settings.partner}</Text>
            </TouchableOpacity>
          </View>

          <Text style={s.label}>Checklist</Text>
          {items.map((it) => (
            <View key={it.id} style={s.itemRow}>
              <Text style={s.itemText}>{it.text}</Text>
              <TouchableOpacity onPress={() => setItems(items.filter((x) => x.id !== it.id))}>
                <Text style={s.remove}>Remove</Text>
              </TouchableOpacity>
            </View>
          ))}
          <View style={s.row}>
            <TextInput
              style={[s.input, { flex: 1, marginBottom: 0 }]}
              value={newItem}
              onChangeText={setNewItem}
              placeholder="Add checklist item"
              onSubmitEditing={addItem}
              returnKeyType="done"
            />
            <TouchableOpacity style={s.btnSmall} onPress={addItem}>
              <Text style={s.btnPrimaryText}>Add</Text>
            </TouchableOpacity>
          </View>

          <Text style={s.label}>Reminder</Text>
          <View style={s.row}>
            <TouchableOpacity style={s.btnGhost} onPress={() => pickDateTime(remindAt, setRemindAt)}>
              <Text style={s.btnGhostText}>{remindAt ? fmt(remindAt) : 'Set date and time'}</Text>
            </TouchableOpacity>
            {remindAt ? (
              <TouchableOpacity
                style={s.btnGhost}
                onPress={() => {
                  setRemindAt(null);
                  setRepeat('none');
                }}
              >
                <Text style={s.btnGhostText}>Clear</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          <Text style={s.help}>The reminder rings on the phone of the person the task is assigned to.</Text>

          <Text style={s.label}>Repeat</Text>
          <View style={s.row}>
            {REPEATS.map((r) => (
              <TouchableOpacity
                key={r.key}
                style={[s.chip, repeat === r.key && s.chipOn]}
                onPress={() => setRepeat(r.key)}
              >
                <Text style={[s.chipText, repeat === r.key && s.chipTextOn]}>{r.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={s.help}>
            Daily repeats at the reminder time. Weekly repeats on the same weekday. Monthly repeats on
            the same day of the month.
          </Text>

          {!isNew ? (
            <TouchableOpacity style={s.btnDanger} onPress={remove}>
              <Text style={s.btnDangerText}>Delete task</Text>
            </TouchableOpacity>
          ) : null}
        </ScrollView>
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------- App

export default function App() {
  const [settings, setSettings] = useState(undefined); // undefined = loading, null = not set up
  const [showSettings, setShowSettings] = useState(false);
  const [tasks, setTasks] = useState([]);
  const [status, setStatus] = useState('connecting');
  const [errMsg, setErrMsg] = useState('');
  const [notifOK, setNotifOK] = useState(true);
  const [tab, setTab] = useState('todo');
  const [editing, setEditing] = useState(null);
  const firstLoad = useRef(true);

  const myKey = settings ? norm(settings.me) : '';
  const space = settings ? settings.space : '';

  // Load saved settings once.
  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(SETTINGS_KEY);
        setSettings(raw ? JSON.parse(raw) : null);
      } catch (e) {
        setSettings(null);
      }
    })();
  }, []);

  // Notification permission and channel.
  useEffect(() => {
    if (!space) return;
    setupNotifications()
      .then(setNotifOK)
      .catch(() => setNotifOK(false));
  }, [space]);

  // Live subscription to the shared task list.
  useEffect(() => {
    if (!space) return undefined;
    firstLoad.current = true;
    setStatus('connecting');
    setErrMsg('');
    const col = collection(db, 'spaces', space, 'tasks');
    const unsub = onSnapshot(
      col,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        setTasks(list);
        setStatus('ok');
        if (!firstLoad.current) {
          snap.docChanges().forEach((ch) => {
            if (ch.type !== 'added' || ch.doc.metadata.hasPendingWrites) return;
            const t = ch.doc.data();
            if (t.assigneeKey === myKey && t.createdByKey !== myKey) {
              notifyNow(`New task from ${t.createdBy}`, t.title || '');
            }
          });
        }
        firstLoad.current = false;
      },
      (err) => {
        setStatus('error');
        setErrMsg(String(err && err.message ? err.message : err));
      }
    );
    return () => unsub();
  }, [space, myKey]);

  // Re-create this phone's reminders whenever the list changes.
  useEffect(() => {
    if (status === 'ok' && myKey) syncReminders(tasks, myKey);
  }, [tasks, status, myKey]);

  const sorted = useMemo(() => {
    const byTime = (a, b) => {
      const ar = a.remindAt || Infinity;
      const br = b.remindAt || Infinity;
      if (ar !== br) return ar - br;
      return (a.createdAt || 0) - (b.createdAt || 0);
    };
    const todo = tasks.filter((t) => t.assigneeKey === myKey && !isDoneNow(t)).sort(byTime);
    const sent = tasks
      .filter((t) => t.createdByKey === myKey && t.assigneeKey !== myKey && !isDoneNow(t))
      .sort(byTime);
    const done = tasks
      .filter((t) => isDoneNow(t))
      .sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    return { todo, sent, done };
  }, [tasks, myKey]);

  function toggleTask(t) {
    const now = Date.now();
    updateDoc(doc(db, 'spaces', space, 'tasks', t.id), {
      done: !isDoneNow(t),
      doneAt: now,
      updatedAt: now,
    }).catch((e) => Alert.alert('Could not update', String(e && e.message ? e.message : e)));
  }

  function toggleItem(t, it) {
    const now = Date.now();
    const next = (t.items || []).map((x) =>
      x.id === it.id ? { ...x, done: !itemDone(t, x), doneAt: now } : x
    );
    updateDoc(doc(db, 'spaces', space, 'tasks', t.id), { items: next, updatedAt: now }).catch((e) =>
      Alert.alert('Could not update', String(e && e.message ? e.message : e))
    );
  }

  async function saveSettings(next) {
    try {
      await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch (e) {
      // Continue even if storage fails; the settings just will not persist.
    }
    setTasks([]);
    setSettings(next);
    setShowSettings(false);
  }

  if (settings === undefined) {
    return (
      <View style={[s.root, { alignItems: 'center', justifyContent: 'center' }]}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  if (settings === null || showSettings) {
    return (
      <SettingsScreen
        initial={settings}
        onSave={saveSettings}
        onCancel={settings ? () => setShowSettings(false) : null}
      />
    );
  }

  const list = sorted[tab];

  const renderTask = ({ item: t }) => {
    const done = isDoneNow(t);
    const items = t.items || [];
    const doneCount = items.filter((i) => itemDone(t, i)).length;
    return (
      <TouchableOpacity style={s.card} activeOpacity={0.85} onPress={() => setEditing(t)}>
        <View style={s.cardTop}>
          <TouchableOpacity
            onPress={() => toggleTask(t)}
            style={[s.check, done && s.checkOn]}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            {done ? <Text style={s.checkMark}>✓</Text> : null}
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={[s.cardTitle, done && s.strike]}>{t.title}</Text>
            <Text style={s.meta}>
              From {t.createdBy} to {t.assignee}
            </Text>
            {t.remindAt ? (
              <Text style={s.meta}>
                Reminder: {fmt(t.remindAt)}
                {t.repeat && t.repeat !== 'none' ? `, repeats ${t.repeat}` : ''}
              </Text>
            ) : null}
            {t.notes ? <Text style={s.meta}>{t.notes}</Text> : null}
            {items.length ? (
              <Text style={s.meta}>
                Checklist {doneCount}/{items.length}
              </Text>
            ) : null}
          </View>
        </View>
        {items.map((it) => {
          const d = itemDone(t, it);
          return (
            <TouchableOpacity key={it.id} style={s.subRow} onPress={() => toggleItem(t, it)}>
              <View style={[s.subCheck, d && s.checkOn]}>{d ? <Text style={s.subMark}>✓</Text> : null}</View>
              <Text style={[s.subText, d && s.strike]}>{it.text}</Text>
            </TouchableOpacity>
          );
        })}
      </TouchableOpacity>
    );
  };

  return (
    <View style={s.root}>
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent />
      <View style={[s.header, { paddingTop: TOP }]}>
        <View style={{ flex: 1 }}>
          <Text style={s.h1}>TaskPair</Text>
          <Text style={s.help}>
            {settings.me} and {settings.partner}
          </Text>
        </View>
        <TouchableOpacity onPress={() => setShowSettings(true)}>
          <Text style={s.link}>Settings</Text>
        </TouchableOpacity>
      </View>

      {status === 'error' ? (
        <View style={s.bannerBad}>
          <Text style={s.bannerText}>Cannot reach the shared list. {errMsg}</Text>
        </View>
      ) : null}
      {status === 'connecting' ? (
        <View style={s.banner}>
          <Text style={s.bannerText}>Connecting...</Text>
        </View>
      ) : null}
      {!notifOK ? (
        <TouchableOpacity style={s.bannerBad} onPress={() => Linking.openSettings()}>
          <Text style={s.bannerText}>Notifications are off, so reminders will not ring. Tap to open settings.</Text>
        </TouchableOpacity>
      ) : null}

      <View style={s.tabs}>
        {TABS.map((t) => (
          <TouchableOpacity key={t.key} style={[s.tab, tab === t.key && s.tabOn]} onPress={() => setTab(t.key)}>
            <Text style={[s.tabText, tab === t.key && s.tabTextOn]}>
              {t.label} ({sorted[t.key].length})
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <FlatList
        data={list}
        keyExtractor={(t) => t.id}
        renderItem={renderTask}
        contentContainerStyle={{ padding: 16, paddingBottom: 140 }}
        ListEmptyComponent={
          <Text style={[s.help, { textAlign: 'center', marginTop: 40 }]}>
            {tab === 'todo'
              ? 'Nothing assigned to you.'
              : tab === 'sent'
              ? 'Nothing waiting on your partner.'
              : 'No completed tasks yet.'}
          </Text>
        }
      />

      <TouchableOpacity style={s.fab} onPress={() => setEditing({})}>
        <Text style={s.fabText}>+ New task</Text>
      </TouchableOpacity>

      {editing ? (
        <Editor
          key={editing.id || 'new'}
          task={editing}
          settings={settings}
          space={space}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------- Styles

const COLORS = {
  bg: '#F5F6F8',
  card: '#FFFFFF',
  text: '#1B2330',
  muted: '#667085',
  line: '#E3E6EC',
  primary: '#2B6BE4',
  danger: '#C0392B',
  warn: '#FFF4D6',
  bad: '#FDE7E4',
};

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 12,
    backgroundColor: COLORS.card,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.line,
  },
  h1: { fontSize: 26, fontWeight: '700', color: COLORS.text },
  help: { fontSize: 13, color: COLORS.muted, marginTop: 4, marginBottom: 8, lineHeight: 18 },
  label: { fontSize: 13, fontWeight: '600', color: COLORS.text, marginTop: 16, marginBottom: 6 },
  input: {
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: COLORS.text,
    marginBottom: 8,
  },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 4 },
  link: { color: COLORS.primary, fontSize: 16, fontWeight: '600' },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.card,
  },
  chipOn: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  chipText: { color: COLORS.text, fontSize: 14 },
  chipTextOn: { color: '#FFFFFF', fontWeight: '600' },
  btnPrimary: {
    backgroundColor: COLORS.primary,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 24,
  },
  btnPrimaryText: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
  btnSmall: {
    backgroundColor: COLORS.primary,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    marginLeft: 8,
  },
  btnGhost: {
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.card,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  btnGhostWide: {
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.card,
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 12,
  },
  btnGhostText: { color: COLORS.text, fontSize: 15 },
  btnDanger: {
    borderWidth: 1,
    borderColor: COLORS.danger,
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 32,
  },
  btnDangerText: { color: COLORS.danger, fontSize: 16, fontWeight: '600' },
  banner: { backgroundColor: COLORS.warn, paddingHorizontal: 20, paddingVertical: 8 },
  bannerBad: { backgroundColor: COLORS.bad, paddingHorizontal: 20, paddingVertical: 8 },
  bannerText: { fontSize: 13, color: COLORS.text },
  tabs: { flexDirection: 'row', paddingHorizontal: 16, paddingTop: 12, gap: 8 },
  tab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#E9ECF2',
  },
  tabOn: { backgroundColor: COLORS.primary },
  tabText: { fontSize: 14, color: COLORS.text, fontWeight: '600' },
  tabTextOn: { color: '#FFFFFF' },
  card: {
    backgroundColor: COLORS.card,
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: COLORS.line,
  },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  cardTitle: { fontSize: 17, fontWeight: '600', color: COLORS.text },
  strike: { textDecorationLine: 'line-through', color: COLORS.muted },
  meta: { fontSize: 13, color: COLORS.muted, marginTop: 3 },
  check: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  checkOn: { backgroundColor: COLORS.primary },
  checkMark: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10, marginLeft: 38 },
  subCheck: {
    width: 20,
    height: 20,
    borderRadius: 5,
    borderWidth: 2,
    borderColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  subMark: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  subText: { fontSize: 15, color: COLORS.text, flex: 1 },
  fab: {
    position: 'absolute',
    right: 20,
    bottom: 36,
    backgroundColor: COLORS.primary,
    borderRadius: 28,
    paddingHorizontal: 22,
    paddingVertical: 15,
    elevation: 5,
  },
  fabText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  editorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 12,
    backgroundColor: COLORS.card,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.line,
  },
  editorTitle: { fontSize: 17, fontWeight: '700', color: COLORS.text },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 6,
  },
  itemText: { flex: 1, fontSize: 15, color: COLORS.text },
  remove: { color: COLORS.danger, fontSize: 13, marginLeft: 12 },
});
