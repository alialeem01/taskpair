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
import { LinearGradient } from 'expo-linear-gradient';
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
import appConfig from './app.json';

const APP_VERSION = appConfig.expo.version;
const UPDATE_REPO = 'alialeem01/taskpair';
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

// Returns true when version string a is newer than version string b.
function isNewer(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

// Liquid glass background used by every screen.
function Backdrop() {
  return (
    <LinearGradient
      colors={['#E9EFFF', '#F5ECFF', '#E3F6FC']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={StyleSheet.absoluteFill}
    />
  );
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
    <View style={s.root}>
      <Backdrop />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingTop: TOP + 12, paddingBottom: 48, paddingHorizontal: 20 }}>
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
    </View>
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
        <Backdrop />
        <View style={[s.editorBar, { paddingTop: TOP }]}>
          <TouchableOpacity style={s.barLeft} onPress={onClose}>
            <Text style={s.link}>Cancel</Text>
          </TouchableOpacity>
          <Text style={s.editorTitle}>{isNew ? 'New task' : 'Edit task'}</Text>
          <TouchableOpacity style={s.barRight} onPress={save} disabled={saving}>
            <Text style={[s.link, saving && { opacity: 0.4 }]}>Save</Text>
          </TouchableOpacity>
        </View>

        <ScrollView
          contentContainerStyle={{ padding: 20, paddingBottom: 80 }}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={s.label}>Title</Text>
          <TextInput style={s.input} value={title} onChangeText={setTitle} placeholder="What needs doing?" autoFocus />

          <Text style={s.label}>Notes (optional)</Text>
          <TextInput
            style={[s.input, { minHeight: 70, textAlignVertical: 'top' }]}
            value={notes}
            onChangeText={setNotes}
            multiline
            placeholder="Add details if you want"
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
              <View style={s.subCheck} />
              <Text style={[s.itemText, { marginLeft: 10 }]}>{it.text}</Text>
              <TouchableOpacity
                onPress={() => setItems(items.filter((x) => x.id !== it.id))}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Text style={s.remove}>Remove</Text>
              </TouchableOpacity>
            </View>
          ))}
          <TextInput
            style={s.input}
            value={newItem}
            onChangeText={setNewItem}
            placeholder="Add item, then press Enter"
            onSubmitEditing={addItem}
            submitBehavior="submit"
            returnKeyType="done"
          />
          <Text style={s.help}>Type an item and press Enter. Each item becomes a check point.</Text>

          <Text style={s.label}>Reminder (optional)</Text>
          <View style={s.row}>
            <TouchableOpacity style={s.btnGhost} onPress={() => pickDateTime(remindAt, setRemindAt)}>
              <Text style={s.btnGhostText}>{remindAt ? fmt(remindAt) : 'Add reminder'}</Text>
            </TouchableOpacity>
            {remindAt ? (
              <TouchableOpacity
                style={s.btnGhost}
                onPress={() => {
                  setRemindAt(null);
                  setRepeat('none');
                }}
              >
                <Text style={s.btnGhostText}>Remove</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {remindAt ? (
            <>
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
                Daily repeats at the reminder time. Weekly on the same weekday. Monthly on the same day.
              </Text>
            </>
          ) : null}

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
  const [checking, setChecking] = useState(false);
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

  // Ask the update channel (GitHub releases) for the latest version.
  async function checkUpdate() {
    if (checking) return;
    setChecking(true);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: ctrl.signal,
      });
      if (res.status === 404) {
        Alert.alert('Up to date', `You have version ${APP_VERSION}. No update is published yet.`);
        return;
      }
      if (!res.ok) throw new Error(`Server replied ${res.status}`);
      const rel = await res.json();
      const latest = String(rel.tag_name || '').replace(/^v/i, '');
      if (!latest || !isNewer(latest, APP_VERSION)) {
        Alert.alert('Up to date', `You have the latest version (${APP_VERSION}).`);
        return;
      }
      const apk = (rel.assets || []).find((a) => /\.apk$/i.test(a.name || ''));
      const url = apk ? apk.browser_download_url : rel.html_url;
      const notes = (rel.body || '').trim();
      Alert.alert(
        'Update available',
        `Version ${latest} is ready. You have ${APP_VERSION}.` + (notes ? `\n\n${notes}` : ''),
        [
          { text: 'Later', style: 'cancel' },
          { text: 'Download', onPress: () => Linking.openURL(url) },
        ]
      );
    } catch (e) {
      Alert.alert('Could not check for updates', 'Check your internet connection and try again.');
    } finally {
      clearTimeout(timer);
      setChecking(false);
    }
  }

  if (settings === undefined) {
    return (
      <View style={[s.root, { alignItems: 'center', justifyContent: 'center' }]}>
        <Backdrop />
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
      <Backdrop />
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent />
      <View style={[s.header, { paddingTop: TOP }]}>
        <View style={{ flex: 1 }}>
          <Text style={s.brand}>TaskPair</Text>
          <Text style={s.headerSub} numberOfLines={1}>
            {settings.me} + {settings.partner}  ·  v{APP_VERSION}
          </Text>
        </View>
        <TouchableOpacity
          style={s.updateBtn}
          onPress={checkUpdate}
          disabled={checking}
          accessibilityLabel="Check for updates"
        >
          {checking ? (
            <ActivityIndicator size="small" color={COLORS.primary} />
          ) : (
            <Text style={s.updateBtnText}>Check update</Text>
          )}
        </TouchableOpacity>
        <TouchableOpacity style={s.settingsBtn} onPress={() => setShowSettings(true)}>
          <Text style={s.settingsBtnText}>Settings</Text>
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

      <TouchableOpacity style={s.fab} onPress={() => setEditing({})} activeOpacity={0.85}>
        <LinearGradient
          colors={['#6366F1', '#8B5CF6']}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={s.fabGrad}
        >
          <Text style={s.fabText}>+ New task</Text>
        </LinearGradient>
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
  bg: '#EEF2FF',
  card: 'rgba(255,255,255,0.62)',
  glass: 'rgba(255,255,255,0.5)',
  glassLine: 'rgba(255,255,255,0.95)',
  text: '#1E1B4B',
  muted: '#5B6085',
  primary: '#5B5CE6',
  primaryDark: '#3730A3',
  accent: '#F59E0B',
  danger: '#DC2626',
  warn: 'rgba(255,214,102,0.35)',
  bad: 'rgba(254,178,178,0.4)',
};

const SHADOW = {
  shadowColor: '#3B3FA8',
  shadowOpacity: 0.12,
  shadowRadius: 16,
  shadowOffset: { width: 0, height: 8 },
  elevation: 3,
};

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginTop: 8,
    paddingHorizontal: 18,
    paddingBottom: 14,
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderRadius: 26,
    borderWidth: 1,
    borderColor: COLORS.glassLine,
    ...SHADOW,
  },
  brand: { fontSize: 26, fontWeight: '800', color: COLORS.text, letterSpacing: 0.2 },
  headerSub: { fontSize: 12, color: COLORS.muted, marginTop: 3, fontWeight: '500' },
  updateBtn: {
    borderWidth: 1,
    borderColor: COLORS.glassLine,
    backgroundColor: 'rgba(255,255,255,0.6)',
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginRight: 8,
    minWidth: 86,
    alignItems: 'center',
    justifyContent: 'center',
  },
  updateBtnText: { color: COLORS.primary, fontSize: 12, fontWeight: '700' },
  settingsBtn: {
    backgroundColor: 'rgba(91,92,230,0.9)',
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
    elevation: 2,
  },
  settingsBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  h1: { fontSize: 28, fontWeight: '800', color: COLORS.text, letterSpacing: 0.2 },
  help: { fontSize: 13, color: COLORS.muted, marginTop: 4, marginBottom: 8, lineHeight: 19 },
  label: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.primaryDark,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    marginTop: 18,
    marginBottom: 6,
  },
  input: {
    backgroundColor: 'rgba(255,255,255,0.6)',
    borderWidth: 1,
    borderColor: COLORS.glassLine,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: COLORS.text,
    marginBottom: 10,
  },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 6 },
  link: { color: COLORS.primary, fontSize: 16, fontWeight: '700' },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: COLORS.glassLine,
    backgroundColor: 'rgba(255,255,255,0.55)',
  },
  chipOn: { backgroundColor: 'rgba(91,92,230,0.92)', borderColor: 'rgba(255,255,255,0.4)' },
  chipText: { color: COLORS.text, fontSize: 14 },
  chipTextOn: { color: '#FFFFFF', fontWeight: '700' },
  btnPrimary: {
    backgroundColor: 'rgba(91,92,230,0.92)',
    borderRadius: 16,
    paddingVertical: 15,
    alignItems: 'center',
    marginTop: 24,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
    shadowColor: COLORS.primary,
    shadowOpacity: 0.3,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
  },
  btnPrimaryText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  btnSmall: {
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    paddingHorizontal: 18,
    paddingVertical: 13,
    marginLeft: 8,
  },
  btnGhost: {
    borderWidth: 1,
    borderColor: COLORS.glassLine,
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  btnGhostWide: {
    borderWidth: 1,
    borderColor: COLORS.glassLine,
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 12,
  },
  btnGhostText: { color: COLORS.text, fontSize: 15, fontWeight: '600' },
  btnDanger: {
    borderWidth: 1,
    borderColor: 'rgba(220,38,38,0.5)',
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 32,
  },
  btnDangerText: { color: COLORS.danger, fontSize: 16, fontWeight: '700' },
  banner: { backgroundColor: COLORS.warn, paddingHorizontal: 20, paddingVertical: 10 },
  bannerBad: { backgroundColor: COLORS.bad, paddingHorizontal: 20, paddingVertical: 10 },
  bannerText: { fontSize: 13, color: COLORS.text, fontWeight: '500' },
  tabs: {
    flexDirection: 'row',
    marginHorizontal: 16,
    marginTop: 14,
    backgroundColor: 'rgba(255,255,255,0.38)',
    borderRadius: 20,
    padding: 5,
    gap: 4,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.8)',
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 15,
  },
  tabOn: {
    backgroundColor: 'rgba(255,255,255,0.92)',
    elevation: 2,
    shadowColor: '#3B3FA8',
    shadowOpacity: 0.14,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  tabText: { fontSize: 14, color: COLORS.muted, fontWeight: '600' },
  tabTextOn: { color: COLORS.primary, fontWeight: '700' },
  card: {
    backgroundColor: COLORS.card,
    borderRadius: 24,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: COLORS.glassLine,
    ...SHADOW,
  },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  cardTitle: { fontSize: 17, fontWeight: '700', color: COLORS.text },
  strike: { textDecorationLine: 'line-through', color: COLORS.muted },
  meta: { fontSize: 13, color: COLORS.muted, marginTop: 4, lineHeight: 18 },
  check: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: 'rgba(91,92,230,0.85)',
    backgroundColor: 'rgba(255,255,255,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  checkOn: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  checkMark: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10, marginLeft: 40 },
  subCheck: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: COLORS.primary,
    backgroundColor: 'rgba(255,255,255,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  subMark: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  subText: { fontSize: 15, color: COLORS.text, flex: 1 },
  fab: {
    position: 'absolute',
    right: 20,
    bottom: 34,
    borderRadius: 32,
    shadowColor: '#5B5CE6',
    shadowOpacity: 0.4,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 7 },
    elevation: 7,
  },
  fabGrad: {
    borderRadius: 32,
    paddingHorizontal: 24,
    paddingVertical: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.4)',
    alignItems: 'center',
  },
  fabText: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', letterSpacing: 0.3 },
  editorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 14,
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.9)',
  },
  editorTitle: { fontSize: 17, fontWeight: '800', color: COLORS.text, textAlign: 'center' },
  barLeft: { flex: 1, alignItems: 'flex-start' },
  barRight: { flex: 1, alignItems: 'flex-end' },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderWidth: 1,
    borderColor: COLORS.glassLine,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 8,
  },
  itemText: { flex: 1, fontSize: 15, color: COLORS.text },
  remove: { color: COLORS.danger, fontSize: 13, fontWeight: '600', marginLeft: 12 },
});
