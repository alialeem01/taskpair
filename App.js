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
  BackHandler,
  AppState,
} from 'react-native';
import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Notifications from 'expo-notifications';
import {
  APP_VERSION,
  UPDATE_PAGE,
  isNewer,
  fetchLatestRelease,
  downloadApk,
  savePendingUpdate,
  getPendingUpdate,
  checkAndDownloadUpdate,
  installApk,
} from './autoUpdate';
import { setupNotifications, syncReminders, notifyNow, scheduleTest, notePushMessage, pushMessageSeen } from './notifications';
import {
  loadSettings,
  saveSettings,
  newSettings,
  createInvite,
  acceptInvite,
  unpairSpace,
  addTask,
  editTask,
  removeTask,
  toggleTask,
  toggleItem,
  useSpaces,
  applyMeta,
  assigneeOptions,
} from './pairs';
import { buildInviteMessage, parseInvite } from './invite';
import { registerPush, sendPush, pushConfigured } from './push';
import {
  registerBackgroundSync,
  loadSeen,
  saveSeen,
  snapshotTasks,
  findCheckEvents,
  taskLabel,
  taskKind,
} from './backgroundSync';
import { REPEATS, uid, fmt, isDoneNow, itemDone } from './helpers';
// Top space below the phone status bar and notch. Uses the real safe-area
// inset. The 24 fallback covers the tallest common cutout, so the app name
// never sits under the camera or the clock.
function useTop() {
  const insets = useSafeAreaInsets();
  return Math.max(insets.top || 0, StatusBar.currentHeight || 0, 24) + 8;
}

// Bottom space above the Android gesture bar or 3-button nav bar.
function useBottom() {
  const insets = useSafeAreaInsets();
  return insets.bottom || 0;
}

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

const errText = (e) => String(e && e.message ? e.message : e);

// Flat paper background used by every screen.
function Backdrop() {
  return <View style={[StyleSheet.absoluteFill, { backgroundColor: COLORS.bg }]} />;
}

// Bar with a Back button and a centered title.
function ScreenBar({ title, onBack }) {
  const TOP = useTop();
  return (
    <View style={[s.screenBar, { paddingTop: TOP + 6 }]}>
      <TouchableOpacity style={s.backBtn} onPress={onBack} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
        <Text style={s.link}>Back</Text>
      </TouchableOpacity>
      <Text style={s.screenTitle}>{title}</Text>
      <View style={s.backBtn} />
    </View>
  );
}

// ---------------------------------------------------------------- First run

function FirstRunScreen({ onContinue }) {
  const TOP = useTop();
  const BOTTOM = useBottom();
  const [name, setName] = useState('');

  function submit() {
    const n = name.trim();
    if (!n) {
      Alert.alert('Name needed', 'Enter your name.');
      return;
    }
    onContinue(n);
  }

  return (
    <View style={s.root}>
      <Backdrop />
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent />
      <ScrollView
        contentContainerStyle={{ paddingTop: TOP + 24, paddingHorizontal: 20, paddingBottom: 48 + BOTTOM }}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={s.h1}>Welcome to Dovo</Text>
        <Text style={s.help}>
          Shared lists and reminders for two or more people. Enter your name to start.
        </Text>

        <Text style={s.label}>Your name</Text>
        <TextInput style={s.input} value={name} onChangeText={setName} placeholder="e.g. Ali" autoFocus />

        <TouchableOpacity style={s.btnPrimary} onPress={submit}>
          <Text style={s.btnPrimaryText}>Continue</Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------- Invitation

function AcceptScreen({ invite, settings, onAccept, onDecline }) {
  const TOP = useTop();
  const BOTTOM = useBottom();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const needsName = !settings;

  async function accept() {
    if (busy) return;
    if (needsName && !name.trim()) {
      Alert.alert('Name needed', 'Enter your name.');
      return;
    }
    setBusy(true);
    try {
      await onAccept(name.trim());
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={s.root}>
      <Backdrop />
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent />
      <ScrollView
        contentContainerStyle={{ paddingTop: TOP + 24, paddingHorizontal: 20, paddingBottom: 48 + BOTTOM }}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={s.h1}>Invitation</Text>
        <Text style={s.help}>{invite.from} invited you to share tasks and reminders.</Text>

        {needsName ? (
          <>
            <Text style={s.label}>Your name</Text>
            <TextInput style={s.input} value={name} onChangeText={setName} placeholder="e.g. Sara" autoFocus />
          </>
        ) : (
          <Text style={s.help}>You will appear as {settings.me}.</Text>
        )}

        <TouchableOpacity style={[s.btnPrimary, busy && { opacity: 0.6 }]} onPress={accept} disabled={busy}>
          {busy ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : (
            <Text style={s.btnPrimaryText}>Accept</Text>
          )}
        </TouchableOpacity>
        <TouchableOpacity style={s.btnGhostWide} onPress={onDecline}>
          <Text style={s.btnGhostText}>Decline</Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------- People

function PeopleScreen({ settings, onBack, onInvite, onShareAgain, onUnpair, onJoin }) {
  const BOTTOM = useBottom();
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const pairs = settings.pairs || [];

  function join() {
    const p = parseInvite(pasteText);
    if (!p) {
      Alert.alert('Not a valid invitation', 'Paste the full link you received.');
      return;
    }
    onJoin(p);
  }

  return (
    <View style={s.root}>
      <Backdrop />
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent />
      <ScreenBar title="People" onBack={onBack} />
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 48 + BOTTOM }} keyboardShouldPersistTaps="handled">
        <TouchableOpacity style={s.btnPrimary} onPress={onInvite}>
          <Text style={s.btnPrimaryText}>Invite someone</Text>
        </TouchableOpacity>
        <Text style={s.help}>
          Send the link to one person. They open it and tap Accept. You can join many people, and each
          person has their own private list with you.
        </Text>

        <Text style={s.label}>Your people</Text>
        {pairs.length === 0 ? (
          <Text style={s.help}>Nobody yet. Tap Invite someone and send the link.</Text>
        ) : (
          pairs.map((p) => {
            const pending = p.status === 'pending';
            return (
              <View key={p.space} style={s.pairRow}>
                <Text style={s.pairName}>{p.name || (pending ? 'Invitation sent' : 'Partner')}</Text>
                <Text style={s.meta}>{pending ? 'Waiting for them to accept' : 'Connected'}</Text>
                <View style={[s.row, { marginTop: 10 }]}>
                  {pending ? (
                    <TouchableOpacity style={s.btnGhost} onPress={() => onShareAgain(p)}>
                      <Text style={s.btnGhostText}>Share again</Text>
                    </TouchableOpacity>
                  ) : null}
                  <TouchableOpacity style={s.btnGhost} onPress={() => onUnpair(p)}>
                    <Text style={s.btnGhostText}>{pending ? 'Cancel' : 'Unpair'}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })
        )}

        <Text style={s.label}>Have a link from someone?</Text>
        {pasteOpen ? (
          <>
            <TextInput
              style={s.input}
              value={pasteText}
              onChangeText={setPasteText}
              placeholder="Paste the invitation link"
              autoCapitalize="none"
              autoCorrect={false}
            />
            <TouchableOpacity style={s.btnGhost} onPress={join}>
              <Text style={s.btnGhostText}>Join</Text>
            </TouchableOpacity>
          </>
        ) : (
          <TouchableOpacity onPress={() => setPasteOpen(true)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Text style={s.link}>Paste an invitation link</Text>
          </TouchableOpacity>
        )}
      </ScrollView>
    </View>
  );
}

// In-app update progress. The app downloads the new APK itself and opens the Android installer.
// It shows as a small banner, so the update runs in the background while the app stays usable.
function UpdateBanner({ update, onClose, onRetry, onBrowser, onInstall, bottomOffset }) {
  const BOTTOM = useBottom();
  if (!update) return null;
  return (
    <View style={[s.updateBanner, { bottom: (bottomOffset || 24) + BOTTOM }]}>
      <View style={s.updateHead}>
        <Text style={s.updateTitle}>
          {update.stage === 'error'
            ? 'Update failed'
            : update.stage === 'install'
              ? 'Last step'
              : 'Updating app in the background'}
        </Text>
        {update.stage !== 'error' ? (
          <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Text style={s.updateHide}>Hide</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      {update.stage === 'download' ? (
        <>
          <Text style={s.meta}>
            Downloading version {update.version}… {update.percent}%. You can keep using the app.
          </Text>
          <View style={s.progressTrack}>
            <View style={[s.progressFill, { width: update.percent + '%' }]} />
          </View>
        </>
      ) : null}
      {update.stage === 'install' ? (
        <>
          <Text style={s.meta}>Download complete. Tap Install to finish.</Text>
          <View style={s.updateBtns}>
            <TouchableOpacity style={s.updateBtn} onPress={onInstall}>
              <Text style={s.btnGhostText}>Install</Text>
            </TouchableOpacity>
          </View>
        </>
      ) : null}
      {update.stage === 'error' ? (
        <>
          <Text style={s.meta}>{update.error || 'Could not download the update.'}</Text>
          <View style={s.updateBtns}>
            <TouchableOpacity style={s.updateBtn} onPress={onRetry}>
              <Text style={s.btnGhostText}>Try again</Text>
            </TouchableOpacity>
            <TouchableOpacity style={s.updateBtn} onPress={onBrowser}>
              <Text style={s.btnGhostText}>Browser</Text>
            </TouchableOpacity>
            <TouchableOpacity style={s.updateBtn} onPress={onClose}>
              <Text style={s.btnGhostText}>Close</Text>
            </TouchableOpacity>
          </View>
        </>
      ) : null}
    </View>
  );
}

// Small dialog to send a message about a task or one checklist item, or to reply to one.
function MessageModal({ target, onClose, onSend }) {
  const [text, setText] = useState('');
  // Start empty each time the dialog opens, also after Cancel kept the old text.
  useEffect(() => {
    setText('');
  }, [target]);
  if (!target) return null;
  const item = target.item;
  const reply = target.reply;
  function submit() {
    const v = text.trim();
    if (!v) return;
    setText('');
    onSend(v);
  }
  return (
    <Modal visible transparent statusBarTranslucent animationType="fade" onRequestClose={onClose}>
      <View style={s.modalWrap}>
        <View style={s.modalCard}>
          <Text style={s.modalTitle}>
            {reply
              ? `Reply to ${reply.by}`
              : item
                ? 'Message about this item'
                : `Message about this ${target.kind}`}
          </Text>
          {item ? (
            <Text style={s.modalItem} numberOfLines={2}>
              {item.text}
            </Text>
          ) : null}
          {reply ? (
            <Text style={s.modalReply} numberOfLines={3}>
              “{reply.text}”
            </Text>
          ) : null}
          <TextInput
            style={[s.input, { minHeight: 90, marginTop: 12 }]}
            value={text}
            onChangeText={setText}
            placeholder={reply ? 'Type your reply' : 'Type your message'}
            multiline
            autoFocus
          />
          <View style={s.modalBtns}>
            <TouchableOpacity style={[s.btnGhost, { flex: 1 }]} onPress={onClose}>
              <Text style={[s.btnGhostText, { textAlign: 'center' }]}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[s.btnPrimary, { flex: 1, marginTop: 0, paddingVertical: 13 }]}
              onPress={submit}
            >
              <Text style={s.btnPrimaryText}>Send</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------- Settings

function SettingsScreen({ settings, checking, update, pushOn, pushReady, onBack, onTest, onCheckUpdate, onUpdateClose, onUpdateRetry, onUpdateBrowser, onUpdateInstall }) {
  const BOTTOM = useBottom();
  return (
    <View style={s.root}>
      <Backdrop />
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent />
      <ScreenBar title="Settings" onBack={onBack} />
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 140 + BOTTOM }}>
        <Text style={s.label}>Account</Text>
        <Text style={s.help}>Signed in as {settings.me}</Text>

        <Text style={s.label}>Version</Text>
        <Text style={s.help}>You have Dovo v{APP_VERSION}.</Text>
        <TouchableOpacity style={s.btnGhostWide} onPress={onCheckUpdate} disabled={checking}>
          {checking ? (
            <ActivityIndicator size="small" color={COLORS.primary} />
          ) : (
            <Text style={s.btnGhostText}>Check update</Text>
          )}
        </TouchableOpacity>

        <Text style={s.label}>Notifications</Text>
        <Text style={s.help}>
          {!pushReady
            ? 'Instant push is not set up in this build. Alerts can be up to 15 minutes late.'
            : pushOn
              ? 'Instant push is on for this phone. Alerts arrive in seconds.'
              : 'Instant push is off. Allow notifications in system settings, then open the app again.'}
        </Text>
        <TouchableOpacity style={s.btnGhostWide} onPress={onTest}>
          <Text style={s.btnGhostText}>Send test reminder (10 s)</Text>
        </TouchableOpacity>
      </ScrollView>
      <UpdateBanner
        update={update}
        onClose={onUpdateClose}
        onRetry={onUpdateRetry}
        onBrowser={onUpdateBrowser}
        onInstall={onUpdateInstall}
        bottomOffset={24}
      />
    </View>
  );
}

// ---------------------------------------------------------------- Editor

function Editor({ task, live, settings, onClose }) {
  const TOP = useTop();
  const BOTTOM = useBottom();
  const isNew = !task.id;
  const options = assigneeOptions(settings);
  const defaultTarget = options.find((o) => o.key !== 'me') || options[0];
  const [kind, setKind] = useState(
    task.type || (isNew || (task.items || []).length ? 'checklist' : 'task')
  );
  const [text, setText] = useState(
    [task.title, task.notes].filter((x) => x && String(x).trim()).join('\n')
  );
  const [items, setItems] = useState(task.items || []);
  const [newItem, setNewItem] = useState('');
  const [assignKey, setAssignKey] = useState(defaultTarget ? defaultTarget.key : 'me');
  const [remindAt, setRemindAt] = useState(task.remindAt || null);
  const [repeat, setRepeat] = useState(task.repeat || 'none');
  const [saving, setSaving] = useState(false);

  function addItem() {
    const t = newItem.trim();
    if (!t) return;
    setItems([...items, { id: uid(), text: t, done: false, doneAt: null }]);
    setNewItem('');
  }

  async function save() {
    const t = text.trim();
    const allItems = kind === 'checklist' ? items : [];
    const pending =
      kind === 'checklist' && newItem.trim()
        ? [...allItems, { id: uid(), text: newItem.trim(), done: false, doneAt: null }]
        : allItems;
    if (kind === 'checklist' && !pending.length) {
      Alert.alert('Add an item', 'Type at least one checklist item.');
      return;
    }
    if (kind === 'task' && !t) {
      Alert.alert('Text needed', 'Type what needs doing.');
      return;
    }
    if (repeat !== 'none' && !remindAt) {
      Alert.alert('Pick a time', 'A repeating reminder needs a start date and time.');
      return;
    }
    const data = {
      type: kind,
      // A checklist has no title. Only its items are shown.
      title: kind === 'checklist' ? '' : t,
      notes: '',
      items: pending.map((i) => ({ id: i.id, text: i.text, done: !!i.done, doneAt: i.doneAt || null })),
      remindAt: remindAt || null,
      repeat,
    };
    if (!isNew && kind === 'task' && (task.items || []).length) {
      // A checklist turned into a task starts open.
      data.done = false;
      data.doneAt = null;
    }
    if (!isNew && kind === 'checklist') {
      // Keep the ticks the assignee made while this screen was open.
      const newest = live || task;
      const liveItems = newest.items || [];
      const merged = data.items.map((i) => {
        const l = liveItems.find((x) => x.id === i.id);
        return l
          ? { id: i.id, text: i.text, done: !!l.done, doneAt: l.doneAt || null }
          : { id: i.id, text: i.text, done: false, doneAt: null };
      });
      data.items = merged;
      const allDone = merged.length > 0 && merged.every((x) => x.done);
      data.done = allDone;
      data.doneAt = allDone ? newest.doneAt || Date.now() : null;
    }
    setSaving(true);
    try {
      let res;
      if (isNew) {
        const target = options.find((o) => o.key === assignKey) || options[0];
        // The push rides with the queued write, so it is sent when internet is there.
        const push =
          target.id !== settings.meId
            ? {
                space: target.space,
                userId: target.id,
                title: `${settings.me} sent you a ${kind === 'checklist' ? 'checklist' : 'task'}`,
                body: kind === 'checklist' ? `Checklist: ${pending.length} items` : data.title || '',
                data: {},
              }
            : null;
        res = await addTask(settings, target, data, push);
      } else {
        res = await editTask(task, data);
      }
      if (res === 'timeout') throw new Error('No connection. Check the internet and try again.');
      onClose();
    } catch (e) {
      setSaving(false);
      Alert.alert('Could not save', errText(e));
    }
  }

  function remove() {
    Alert.alert('Delete?', 'This removes it for both of you.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            const res = await removeTask(task);
            if (res === 'timeout') throw new Error('No connection. Check the internet and try again.');
            onClose();
          } catch (e) {
            Alert.alert('Could not delete', errText(e));
          }
        },
      },
    ]);
  }

  return (
    <Modal visible statusBarTranslucent animationType="slide" onRequestClose={onClose}>
      <View style={s.root}>
        <Backdrop />
        <View style={[s.editorBar, { paddingTop: TOP + 6 }]}>
          <TouchableOpacity style={s.backBtn} onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Text style={s.link}>Back</Text>
          </TouchableOpacity>
          <Text style={s.editorTitle}>{isNew ? 'New' : 'Edit'}</Text>
          <View style={s.backBtn} />
        </View>

        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 48 + BOTTOM }}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={s.label}>Type</Text>
          <View style={s.seg}>
            <TouchableOpacity
              style={[s.segBtn, kind === 'checklist' && s.segOn]}
              onPress={() => setKind('checklist')}
            >
              <Text style={[s.segText, kind === 'checklist' && s.segTextOn]}>Checklist</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[s.segBtn, kind === 'task' && s.segOn]}
              onPress={() => setKind('task')}
            >
              <Text style={[s.segText, kind === 'task' && s.segTextOn]}>Task</Text>
            </TouchableOpacity>
          </View>
          <Text style={s.help}>
            {kind === 'task' ? 'One simple thing to do.' : 'A list of check points.'}
          </Text>

          {kind === 'task' ? (
            <>
              <Text style={s.label}>Task</Text>
              <TextInput
                style={[s.input, { minHeight: 52 }]}
                value={text}
                onChangeText={setText}
                multiline
                placeholder="What needs doing?"
                autoFocus
              />
            </>
          ) : null}

          {kind === 'checklist' ? (
            <>
              <Text style={s.label}>Checklist items</Text>
              {items.map((it) => (
                <View key={it.id} style={s.itemRow}>
                  <View style={s.subCheck}>
                    <Text style={s.subMarkSample}>✓</Text>
                  </View>
                  <Text style={s.itemText}>{it.text}</Text>
                  <TouchableOpacity
                    onPress={() => setItems(items.filter((x) => x.id !== it.id))}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  >
                    <Text style={s.remove}>Remove</Text>
                  </TouchableOpacity>
                </View>
              ))}
              <View style={s.addRow}>
                <TextInput
                  style={[s.input, s.addInput]}
                  value={newItem}
                  onChangeText={setNewItem}
                  placeholder="Add an item"
                  onSubmitEditing={addItem}
                  submitBehavior="submit"
                  returnKeyType="done"
                  autoFocus
                />
                <TouchableOpacity
                  style={[s.addBtn, !newItem.trim() && { opacity: 0.45 }]}
                  onPress={addItem}
                  disabled={!newItem.trim()}
                >
                  <Text style={s.addBtnText}>Add</Text>
                </TouchableOpacity>
              </View>
              <Text style={s.help}>Type an item, then press Add or Enter.</Text>
            </>
          ) : null}

          <Text style={s.label}>Assign to</Text>
          {isNew ? (
            <View style={s.row}>
              {options.map((o) => (
                <TouchableOpacity
                  key={o.key}
                  style={[s.chip, assignKey === o.key && s.chipOn]}
                  onPress={() => setAssignKey(o.key)}
                >
                  <Text style={[s.chipText, assignKey === o.key && s.chipTextOn]}>{o.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : (
            <Text style={s.help}>Assigned to {task.assignee}</Text>
          )}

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
              <Text style={s.btnDangerText}>Delete</Text>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity
            style={[s.btnPrimary, saving && { opacity: 0.5 }]}
            onPress={save}
            disabled={saving}
          >
            <Text style={s.btnPrimaryText}>Save</Text>
          </TouchableOpacity>
          <TouchableOpacity style={s.btnGhostWide} onPress={onClose}>
            <Text style={s.btnGhostText}>Cancel</Text>
          </TouchableOpacity>
        </ScrollView>
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------- App

export default function App() {
  const TOP = useTop();
  const BOTTOM = useBottom();
  const [settings, setSettings] = useState(undefined); // undefined = loading, null = first run
  const settingsRef = useRef(null);
  const [invite, setInvite] = useState(null); // { space, from } or null
  const [screen, setScreen] = useState('home'); // 'home' | 'people' | 'settings'
  const [notifOK, setNotifOK] = useState(true);
  const [pushOn, setPushOn] = useState(false); // true when this phone has a push token
  const [editing, setEditing] = useState(null);
  const [checking, setChecking] = useState(false);
  const [update, setUpdate] = useState(null); // in-app update: { stage, percent, version, url, error }
  const [msgTarget, setMsgTarget] = useState(null); // { task, item, kind } for the message dialog
  const seenRef = useRef(null); // last seen done state per task, to spot items the assignee ticks
  const selfTapRef = useRef({}); // ticks I made here, so I do not notify myself
  const autoInstallRef = useRef(''); // update version already sent to the installer this session

  async function persist(next) {
    settingsRef.current = next;
    setSettings(next);
    await saveSettings(next);
  }

  useEffect(() => {
    loadSettings().then((s) => {
      settingsRef.current = s;
      setSettings(s);
    });
  }, []);

  function handleMeta(space, meta) {
    const cur = settingsRef.current;
    if (!cur) return;
    const r = applyMeta(cur, space, meta);
    if (!r.changed) return;
    persist(r.settings);
    if (r.event && r.event.type === 'joined') {
      notifyNow(r.event.name + ' joined', 'You are now connected.');
    }
    if (r.event && r.event.type === 'unpaired') {
      notifyNow(r.event.name + ' ended the pairing', 'Shared tasks with them are no longer shown.');
    }
  }

  const { tasks, status, error } = useSpaces(settings || null, handleMeta);

  const meId = settings ? settings.meId : '';

  useEffect(() => {
    if (meId && (status === 'ok' || tasks.length > 0)) syncReminders(tasks, meId);
  }, [tasks, status, meId]);

  useEffect(() => {
    if (meId) {
      setupNotifications().then(setNotifOK).catch(() => setNotifOK(false));
      registerBackgroundSync().catch(() => {});
    }
  }, [meId]);

  // Remember messages that came with an instant push, so the app does not alert twice.
  useEffect(() => {
    const sub = Notifications.addNotificationReceivedListener((n) => {
      const d = n && n.request && n.request.content && n.request.content.data;
      if (d && d.msgId) notePushMessage(d.msgId);
    });
    return () => sub.remove();
  }, []);

  // Automatic update: check, download and open the Android installer with no
  // dialog. Runs when the app opens and when it comes back on screen.
  // The background task runs the same check while the app is closed.
  useEffect(() => {
    let active = true;
    const run = async () => {
      try {
        const pending = await getPendingUpdate();
        if (!active) return;
        if (pending) {
          if (autoInstallRef.current !== pending.version) {
            autoInstallRef.current = pending.version;
            setUpdate({
              stage: 'install',
              percent: 100,
              version: pending.version,
              url: pending.url,
              pageUrl: pending.pageUrl,
              uri: pending.uri,
              error: '',
            });
            try {
              await installApk(pending.uri);
            } catch (e) {
              setUpdate((u) => (u ? { ...u, stage: 'error', error: errText(e) } : u));
            }
          }
          return;
        }
        const r = await checkAndDownloadUpdate();
        if (!active || !r || !r.pending || !r.downloaded) return;
        autoInstallRef.current = r.pending.version;
        setUpdate({
          stage: 'install',
          percent: 100,
          version: r.pending.version,
          url: r.pending.url,
          pageUrl: r.pending.pageUrl,
          uri: r.pending.uri,
          error: '',
        });
        try {
          await installApk(r.pending.uri);
        } catch (e) {
          setUpdate((u) => (u ? { ...u, stage: 'error', error: errText(e) } : u));
        }
      } catch (e) {
        // Silent. The next run tries again.
      }
    };
    run();
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') run();
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, []);

  // Tapping the "Update ready" notification opens the Android installer.
  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((r) => {
      const d =
        r &&
        r.notification &&
        r.notification.request &&
        r.notification.request.content &&
        r.notification.request.content.data;
      if (d && d.updateApk) installApk(d.updateApk).catch(() => {});
    });
    return () => sub.remove();
  }, []);

  // Register this phone's push token in every shared list so partners can reach it instantly.
  const settingsKey = settings && settings.meId
    ? settings.meId + '|' + [settings.selfSpace].concat((settings.pairs || []).map((p) => p.space)).join(',')
    : '';
  useEffect(() => {
    if (!settingsKey) return undefined;
    let active = true;
    const run = () => {
      registerPush(settingsRef.current)
        .then((tok) => {
          if (active) setPushOn(!!tok);
        })
        .catch(() => {});
    };
    run();
    // Try again when the app comes back, for example after the user allows notifications.
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') run();
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, [settingsKey]);

  // Tell the creator when the assignee ticks a checklist item or completes the task.
  // The seen state is shared with the background task so nothing is missed or sent twice.
  useEffect(() => {
    if (status !== 'ok' || !meId) return undefined;
    let active = true;
    const list = tasks;
    (async () => {
      let prev = seenRef.current;
      if (prev === null) {
        prev = await loadSeen();
        if (!active) return;
      }
      const tookSelfTap = (k) => {
        const ts = selfTapRef.current[k];
        if (ts && Date.now() - ts < 60000) {
          delete selfTapRef.current[k];
          return true;
        }
        return false;
      };
      const events = findCheckEvents(prev, list, meId, tookSelfTap);
      const next = snapshotTasks(list);
      seenRef.current = next;
      saveSeen(next);
      // With push on, the other phone sends the instant push for ticks. Skip the local copy.
      // A message always gets an alert: wait a moment for the instant push first,
      // so the phone does not alert two times for the same message.
      if (!pushOn) {
        events.forEach((ev) => notifyNow(ev.title, ev.body));
      } else {
        events.forEach((ev) => {
          if (!ev.msgId) return;
          setTimeout(() => {
            if (pushMessageSeen(ev.msgId)) return;
            notePushMessage(ev.msgId);
            notifyNow(ev.title, ev.body);
          }, 8000);
        });
      }
    })();
    return () => {
      active = false;
    };
  }, [tasks, status, meId, pushOn]);

  // Receive an invitation link (first open or while the app runs).
  useEffect(() => {
    let active = true;
    Linking.getInitialURL()
      .then((u) => {
        const p = parseInvite(u);
        if (active && p) setInvite(p);
      })
      .catch(() => {});
    const sub = Linking.addEventListener('url', ({ url }) => {
      const p = parseInvite(url);
      if (p) setInvite(p);
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, []);

  // Android hardware back: go back to the home screen instead of leaving the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (invite) {
        setInvite(null);
        return true;
      }
      if (screen !== 'home') {
        setScreen('home');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [invite, screen]);

  async function inviteSomeone() {
    try {
      const next = await createInvite(settingsRef.current);
      await persist(next);
      const pair = next.pairs[next.pairs.length - 1];
      await Share.share({ message: buildInviteMessage(pair.space, next.me) });
    } catch (e) {
      Alert.alert('Could not create the invitation', errText(e));
    }
  }

  async function shareAgain(pair) {
    try {
      await Share.share({ message: buildInviteMessage(pair.space, settingsRef.current.me) });
    } catch (e) {}
  }

  function confirmUnpair(pair) {
    const pending = pair.status === 'pending';
    Alert.alert(
      pending ? 'Cancel invitation?' : 'Unpair from ' + pair.name + '?',
      pending
        ? 'The invitation link will stop working.'
        : 'You will both stop seeing the tasks you share. You can invite each other again later.',
      [
        { text: 'Keep', style: 'cancel' },
        {
          text: pending ? 'Cancel invitation' : 'Unpair',
          style: 'destructive',
          onPress: async () => {
            const next = await unpairSpace(settingsRef.current, pair.space);
            await persist(next);
          },
        },
      ]
    );
  }

  async function acceptCurrentInvite(nameIfNew) {
    try {
      let cur = settingsRef.current;
      if (!cur) cur = newSettings(nameIfNew);
      const next = await acceptInvite(cur, invite);
      await persist(next);
      setInvite(null);
    } catch (e) {
      Alert.alert('Could not join', errText(e));
    }
  }

  async function test() {
    try {
      const ok = await setupNotifications();
      if (!ok) {
        Alert.alert('Notifications are off', 'Allow notifications for Dovo in system settings.');
        return;
      }
      await scheduleTest();
      Alert.alert('Test scheduled', 'A notification will arrive in about 10 seconds.');
    } catch (e) {
      Alert.alert('Test failed', errText(e));
    }
  }

  // Manual check from Settings. The automatic check runs in the background.
  async function checkUpdate() {
    if (checking) return;
    setChecking(true);
    try {
      const rel = await fetchLatestRelease();
      if (!rel) {
        Alert.alert('Up to date', `You have version ${APP_VERSION}. No update is published yet.`);
        return;
      }
      if (!isNewer(rel.version, APP_VERSION)) {
        Alert.alert('Up to date', `You have the latest version (${APP_VERSION}).`);
        return;
      }
      const notes = rel.notes;
      Alert.alert(
        'Update available',
        `Version ${rel.version} is ready. You have ${APP_VERSION}.` + (notes ? `\n\n${notes}` : ''),
        [
          { text: 'Later', style: 'cancel' },
          { text: 'Update now', onPress: () => installUpdate(rel.url, rel.version) },
        ]
      );
    } catch (e) {
      Alert.alert('Could not check for updates', 'Check your internet connection and try again.');
    } finally {
      setChecking(false);
    }
  }

  // Downloads the new APK inside the app and opens the Android installer.
  async function installUpdate(url, version) {
    setUpdate({ stage: 'download', percent: 0, version, url, pageUrl: UPDATE_PAGE, uri: '', error: '' });
    try {
      const uri = await downloadApk(url, version, (percent) => {
        setUpdate((u) => (u ? { ...u, percent } : u));
      });
      await savePendingUpdate({ version, url, pageUrl: UPDATE_PAGE, uri, checkedAt: Date.now() });
      autoInstallRef.current = version;
      setUpdate((u) => (u ? { ...u, stage: 'install', percent: 100, uri } : u));
      await installApk(uri);
    } catch (e) {
      setUpdate((u) => (u ? { ...u, stage: 'error', error: errText(e) } : u));
    }
  }

  async function installPending() {
    const uri = (update && update.uri) || '';
    if (!uri) return;
    try {
      await installApk(uri);
    } catch (e) {
      setUpdate((u) => (u ? { ...u, stage: 'error', error: errText(e) } : u));
    }
  }

  function retryUpdate() {
    if (!update) return;
    if (update.uri) installPending();
    else if (update.url) installUpdate(update.url, update.version);
  }

  function openUpdateInBrowser() {
    const url = (update && update.pageUrl) || UPDATE_PAGE;
    Linking.openURL(url).catch(() => {});
  }

  if (settings === undefined) {
    return (
      <View style={[s.root, { alignItems: 'center', justifyContent: 'center' }]}>
        <Backdrop />
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  if (invite) {
    return (
      <AcceptScreen
        invite={invite}
        settings={settings}
        onAccept={acceptCurrentInvite}
        onDecline={() => setInvite(null)}
      />
    );
  }

  if (settings === null) {
    return <FirstRunScreen onContinue={(name) => persist(newSettings(name))} />;
  }

  if (screen === 'people') {
    return (
      <PeopleScreen
        settings={settings}
        onBack={() => setScreen('home')}
        onInvite={inviteSomeone}
        onShareAgain={shareAgain}
        onUnpair={confirmUnpair}
        onJoin={(p) => {
          setScreen('home');
          setInvite(p);
        }}
      />
    );
  }

  if (screen === 'settings') {
    return (
      <SettingsScreen
        settings={settings}
        checking={checking}
        update={update}
        pushOn={pushOn}
        pushReady={pushConfigured()}
        onBack={() => setScreen('home')}
        onTest={test}
        onCheckUpdate={checkUpdate}
        onUpdateClose={() => setUpdate(null)}
        onUpdateRetry={retryUpdate}
        onUpdateBrowser={openUpdateInBrowser}
        onUpdateInstall={installPending}
      />
    );
  }

  // One combined to-do list: open tasks first (newest on top), completed tasks below.
  // Do not use a hook here: this code runs after early returns.
  const openTasks = tasks
    .filter((t) => !isDoneNow(t))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const doneTasks = tasks
    .filter((t) => isDoneNow(t))
    .sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  const list = doneTasks.length
    ? [...openTasks, { id: '__done_header', sectionHeader: 'Completed' }, ...doneTasks]
    : openTasks;
  const showAlert = (e) => Alert.alert('Could not update', errText(e));

  const openMessage = (task, item) => {
    setMsgTarget({ task, item: item || null, kind: taskKind(task), reply: null });
  };

  // Reply to a message from the other person. A reply to an item message stays
  // on the same item, also when that item was changed or removed later.
  const openReply = (task, c) => {
    const item = c.itemId ? (task.items || []).find((x) => x.id === c.itemId) || null : null;
    setMsgTarget({
      task,
      item,
      kind: taskKind(task),
      reply: {
        id: c.id,
        by: c.by,
        text: c.text,
        itemId: c.itemId || '',
        itemText: c.itemText || '',
      },
    });
  };

  // The assignee sends a message about the task or one item. Either person can
  // reply to a message. It saves through the outbox, so it works without internet.
  function sendMessage(text) {
    const target = msgTarget;
    if (!target) return;
    const fresh = tasks.find((x) => x.id === target.task.id && x.space === target.task.space) || target.task;
    const item = target.item;
    const reply = target.reply;
    const msg = {
      id: uid(),
      text,
      itemId: reply ? reply.itemId : item ? item.id : '',
      itemText: reply ? reply.itemText : item ? item.text : '',
      by: settings.me,
      byId: meId,
      at: Date.now(),
    };
    if (reply) {
      msg.replyToId = reply.id;
      msg.replyToBy = reply.by;
      msg.replyToText = reply.text;
    }
    const comments = (fresh.comments || []).concat(msg);
    setMsgTarget(null);
    selfTapRef.current['m:' + (fresh.space || '') + ':' + fresh.id + ':' + msg.id] = Date.now();
    // The push is queued with the message, so it is sent when internet is there.
    // It goes to the other person, also when the creator replies to the assignee.
    const otherId = fresh.createdById !== meId ? fresh.createdById : fresh.assigneeId;
    const push =
      otherId && otherId !== meId
        ? {
            space: fresh.space,
            userId: otherId,
            title: `${settings.me} sent a message`,
            body: item
              ? `${item.text}: ${text}`
              : reply && reply.itemText
                ? `${reply.itemText}: ${text}`
                : `${taskLabel(fresh)}: ${text}`,
            data: { taskId: fresh.id, msgId: msg.id },
          }
        : null;
    editTask(fresh, { comments }, push).catch(showAlert);
  }

  const renderTask = ({ item: t }) => {
    if (t.sectionHeader) {
      return (
        <Text style={s.sectionLabel}>
          {t.sectionHeader}
        </Text>
      );
    }
    const done = isDoneNow(t);
    const items = t.items || [];
    const doneCount = items.filter((i) => itemDone(t, i)).length;
    // Checklist cards have no big round mark. They complete when all items are ticked.
    const hasItems = items.length > 0;
    const markDone = async () => {
      selfTapRef.current['t:' + (t.space || '') + ':' + t.id] = Date.now();
      try {
        await toggleTask(t);
        if (!done && t.createdById !== meId) {
          sendPush(
            t.space,
            t.createdById,
            `${t.assignee || settings.me} completed the ${taskKind(t)}`,
            taskLabel(t),
            { taskId: t.id }
          ).catch(() => {});
        }
      } catch (e) {
        showAlert(e);
      }
    };
    return (
      <View style={[s.card, !hasItems && s.cardTask]}>
        <View style={s.cardTop}>
          {hasItems ? null : (
          <TouchableOpacity
            onPress={markDone}
            style={[s.check, s.checkBlue, done && s.checkDoneBlue]}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            {done ? <Text style={[s.checkMark, s.checkMarkBlue]}>✓</Text> : null}
          </TouchableOpacity>
          )}
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={0.85} onPress={() => setEditing(t)}>
            {hasItems ? (
              <>
                <Text style={s.kicker}>From {t.createdBy} · Checklist</Text>
                <Text style={s.cardTitle}>
                  {doneCount} of {items.length} done
                </Text>
              </>
            ) : (
              <>
                <Text style={[s.kicker, s.kickerBlue]}>
                  From {t.createdBy} to {t.assignee}
                </Text>
                <Text style={[s.cardTitle, s.titleBlue, done && s.strikeBlue]}>{t.title}</Text>
              </>
            )}
            {t.remindAt ? (
              <Text style={[s.meta, !hasItems && s.metaBlue]}>
                Reminder: {fmt(t.remindAt)}
                {t.repeat && t.repeat !== 'none' ? `, repeats ${t.repeat}` : ''}
              </Text>
            ) : null}
            {t.notes ? <Text style={[s.meta, !hasItems && s.metaBlue]}>{t.notes}</Text> : null}
          </TouchableOpacity>
        </View>
        {hasItems ? (
          <View style={s.strip}>
            {items.map((it) => (
              <View key={it.id} style={[s.stripSeg, itemDone(t, it) && s.stripOn]} />
            ))}
          </View>
        ) : null}
        {items.map((it) => {
          const d = itemDone(t, it);
          return (
            <View key={it.id} style={[s.subRow, hasItems && s.subRowFlush]}>
              <TouchableOpacity
                style={s.subTap}
                activeOpacity={0.7}
                onPress={async () => {
                  selfTapRef.current['i:' + (t.space || '') + ':' + t.id + ':' + it.id] = Date.now();
                  try {
                    const r = await toggleItem(t, it);
                    const all = (r && r.items) || t.items || [];
                    if (!d && t.createdById !== meId) {
                      if (r && r.allDone) {
                        sendPush(
                          t.space,
                          t.createdById,
                          `${t.assignee || settings.me} completed the ${taskKind(t)}`,
                          taskLabel(t),
                          { taskId: t.id }
                        ).catch(() => {});
                      } else {
                        const itemCount = all.filter((x) => itemDone(t, x)).length;
                        sendPush(
                          t.space,
                          t.createdById,
                          `${t.assignee || settings.me} checked an item`,
                          `${taskLabel(t)}: ${it.text} (${itemCount}/${all.length})`,
                          { taskId: t.id }
                        ).catch(() => {});
                      }
                    }
                  } catch (e) {
                    showAlert(e);
                  }
                }}
              >
                <View style={[s.subCheck, d && s.checkOn]}>
                  <Text style={[s.subMark, !d && s.subMarkSample]}>✓</Text>
                </View>
                <Text style={[s.subText, d && s.strike]}>{it.text}</Text>
              </TouchableOpacity>
              {t.assigneeId === meId ? (
                <TouchableOpacity
                  style={s.itemMsgBtn}
                  onPress={() => openMessage(t, it)}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Text style={s.itemMsgText}>Message</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          );
        })}
        {(t.comments || []).length ? (
          <View style={s.msgs}>
            {(t.comments || []).map((c) => (
              <View key={c.id} style={s.msg}>
                {c.itemText ? <Text style={s.msgItem}>On: {c.itemText}</Text> : null}
                {c.replyToText ? (
                  <Text style={s.msgReply} numberOfLines={2}>
                    Reply to {c.replyToBy}: {c.replyToText}
                  </Text>
                ) : null}
                <Text style={s.msgText}>{c.text}</Text>
                <View style={s.msgFoot}>
                  <Text style={s.msgMeta}>
                    {c.by}
                    {c.at ? ' · ' + fmt(c.at) : ''}
                  </Text>
                  {c.byId !== meId ? (
                    <TouchableOpacity
                      style={s.replyBtn}
                      onPress={() => openReply(t, c)}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <Text style={s.replyText}>Reply</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
        ) : null}
        {t.assigneeId === meId && !hasItems ? (
          <View style={s.cardActions}>
            <TouchableOpacity style={s.msgBtn} onPress={() => openMessage(t, null)}>
              <Text style={s.msgBtnText}>Send a message</Text>
            </TouchableOpacity>
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <View style={s.root}>
      <Backdrop />
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent />
      <View style={[s.header, { paddingTop: TOP + 18 }]}>
        <View style={{ flex: 1 }}>
          <Text style={s.brand}>Dovo</Text>
          <Text style={s.headerSub} numberOfLines={1}>
            {settings.me} · {openTasks.length} open
          </Text>
        </View>
        <TouchableOpacity style={s.pillBtn} onPress={() => setScreen('people')}>
          <Text style={s.pillBtnText}>People</Text>
        </TouchableOpacity>
        <TouchableOpacity style={s.settingsBtn} onPress={() => setScreen('settings')}>
          <Text style={s.settingsBtnText}>Settings</Text>
        </TouchableOpacity>
      </View>

      {status === 'error' ? (
        <View style={s.bannerBad}>
          <Text style={s.bannerText}>Cannot reach the shared list. {error}</Text>
        </View>
      ) : null}
      {status === 'connecting' && tasks.length === 0 ? (
        <View style={s.banner}>
          <Text style={s.bannerText}>Connecting...</Text>
        </View>
      ) : null}
      {!notifOK ? (
        <TouchableOpacity style={s.bannerBad} onPress={() => Linking.openSettings()}>
          <Text style={s.bannerText}>Notifications are off, so reminders will not ring. Tap to open settings.</Text>
        </TouchableOpacity>
      ) : null}

      <FlatList
        data={list}
        keyExtractor={(t) => t.id}
        renderItem={renderTask}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={7}
        contentContainerStyle={{ padding: 16, paddingTop: 14, paddingBottom: 140 + BOTTOM }}
        ListEmptyComponent={
          <Text style={[s.help, { textAlign: 'center', marginTop: 40 }]}>
            No tasks yet. Tap + New to add one.
          </Text>
        }
      />

      <TouchableOpacity style={[s.fab, { bottom: 28 + BOTTOM }]} onPress={() => setEditing({})} activeOpacity={0.85}>
        <Text style={s.fabText}>+ New</Text>
      </TouchableOpacity>

      {editing ? (
        <Editor
          key={editing.id || 'new'}
          task={editing}
          live={editing.id ? tasks.find((x) => x.id === editing.id && x.space === editing.space) || editing : editing}
          settings={settings}
          onClose={() => setEditing(null)}
        />
      ) : null}

      <UpdateBanner
        update={update}
        onClose={() => setUpdate(null)}
        onRetry={retryUpdate}
        onBrowser={openUpdateInBrowser}
        onInstall={installPending}
        bottomOffset={110}
      />

      <MessageModal target={msgTarget} onClose={() => setMsgTarget(null)} onSend={sendMessage} />
    </View>
  );
}

// ---------------------------------------------------------------- Styles

// Bold outline look: ink borders, hard bottom edge (works on Android without
// shadow blur), one electric blue action, yellow for messages.
const COLORS = {
  bg: '#F1F3F7',
  card: '#FFFFFF',
  text: '#10131A',
  muted: '#5A6274',
  primary: '#2B4BFF',
  primaryDark: '#10131A',
  accent: '#FFDE3B',
  danger: '#D92D2D',
  warn: '#FFDE3B',
  bad: '#FFD6D6',
  line: '#10131A',
  blueSoft: '#D6DEFF',
  yellowSoft: '#FFF6CC',
  dash: '#D5DAE6',
  tickOff: '#E1E5EE',
};

// Outline plus a thick bottom edge. Android elevation makes a grey blur, so
// the "stamp" edge is done with a bottom border instead.
const EDGE = { borderWidth: 2, borderColor: COLORS.line, borderBottomWidth: 5 };

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 20,
    marginTop: 6,
    paddingBottom: 12,
  },
  brand: { fontSize: 32, fontWeight: '900', color: COLORS.text, letterSpacing: -0.8 },
  headerSub: { fontSize: 13, color: COLORS.muted, marginTop: 4, fontWeight: '600' },
  pillBtn: {
    ...EDGE,
    borderBottomWidth: 4,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginRight: 8,
  },
  pillBtnText: { color: COLORS.text, fontSize: 13, fontWeight: '800' },
  settingsBtn: {
    ...EDGE,
    borderBottomWidth: 4,
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  settingsBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  h1: { fontSize: 30, fontWeight: '900', color: COLORS.text, letterSpacing: -0.6 },
  help: { fontSize: 13, color: COLORS.muted, marginTop: 4, marginBottom: 8, lineHeight: 19, fontWeight: '600' },
  label: {
    fontSize: 13.5,
    fontWeight: '800',
    color: COLORS.text,
    marginTop: 16,
    marginBottom: 7,
  },
  input: {
    backgroundColor: '#FFFFFF',
    borderWidth: 2,
    borderColor: COLORS.line,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.text,
    marginBottom: 10,
  },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 6 },
  link: { color: COLORS.primary, fontSize: 16, fontWeight: '900' },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: COLORS.line,
    backgroundColor: '#FFFFFF',
  },
  chipOn: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.line,
  },
  chipText: { color: COLORS.text, fontSize: 14, fontWeight: '800' },
  chipTextOn: { color: '#FFFFFF', fontWeight: '900' },
  seg: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 4,
    gap: 4,
    borderWidth: 2,
    borderColor: COLORS.line,
    marginTop: 6,
  },
  segBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 9,
    borderRadius: 9,
  },
  segOn: { backgroundColor: COLORS.text },
  segText: { fontSize: 14, color: COLORS.muted, fontWeight: '800' },
  segTextOn: { color: '#FFFFFF', fontWeight: '900' },
  btnPrimary: {
    ...EDGE,
    borderBottomWidth: 6,
    backgroundColor: COLORS.primary,
    borderRadius: 16,
    paddingVertical: 15,
    alignItems: 'center',
    marginTop: 24,
  },
  btnPrimaryText: { color: '#FFFFFF', fontSize: 17, fontWeight: '900' },
  btnGhost: {
    borderWidth: 2,
    borderColor: COLORS.line,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  btnGhostWide: {
    borderWidth: 2,
    borderColor: COLORS.line,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 12,
  },
  btnGhostText: { color: COLORS.text, fontSize: 15, fontWeight: '800' },
  btnDanger: {
    borderWidth: 2,
    borderColor: COLORS.danger,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 24,
  },
  btnDangerText: { color: COLORS.danger, fontSize: 16, fontWeight: '900' },
  banner: {
    backgroundColor: COLORS.warn,
    borderBottomWidth: 2,
    borderBottomColor: COLORS.line,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  bannerBad: {
    backgroundColor: COLORS.bad,
    borderBottomWidth: 2,
    borderBottomColor: COLORS.line,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  bannerText: { fontSize: 13, color: COLORS.text, fontWeight: '700' },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.muted,
    marginTop: 8,
    marginBottom: 10,
    marginLeft: 4,
  },
  card: {
    ...EDGE,
    backgroundColor: COLORS.card,
    borderRadius: 16,
    padding: 14,
    marginBottom: 14,
  },
  cardTask: { backgroundColor: COLORS.primary },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  kicker: { fontSize: 12, fontWeight: '800', color: COLORS.muted, marginBottom: 3 },
  kickerBlue: { color: COLORS.blueSoft },
  cardTitle: { fontSize: 19, fontWeight: '900', color: COLORS.text, letterSpacing: -0.2 },
  titleBlue: { color: '#FFFFFF' },
  strike: { textDecorationLine: 'line-through', color: COLORS.muted },
  strikeBlue: { textDecorationLine: 'line-through', color: COLORS.blueSoft },
  meta: { fontSize: 12.5, color: COLORS.muted, marginTop: 4, lineHeight: 18, fontWeight: '600' },
  metaBlue: { color: COLORS.blueSoft },
  strip: { flexDirection: 'row', gap: 4, marginTop: 10 },
  stripSeg: {
    flex: 1,
    height: 8,
    borderRadius: 3,
    borderWidth: 2,
    borderColor: COLORS.line,
    backgroundColor: COLORS.tickOff,
  },
  stripOn: { backgroundColor: COLORS.accent },
  check: {
    width: 28,
    height: 28,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: COLORS.line,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  checkBlue: { borderColor: '#FFFFFF', backgroundColor: 'transparent' },
  checkOn: { backgroundColor: COLORS.primary, borderColor: COLORS.line },
  checkDoneBlue: { backgroundColor: '#FFFFFF', borderColor: '#FFFFFF' },
  checkMark: { color: '#FFFFFF', fontSize: 16, fontWeight: '900' },
  checkMarkBlue: { color: COLORS.primary },
  subRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 8,
    paddingTop: 8,
    paddingBottom: 4,
    borderTopWidth: 2,
    borderTopColor: COLORS.dash,
    borderStyle: 'dashed',
    minHeight: 40,
  },
  subRowFlush: { marginLeft: 0 },
  subCheck: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: COLORS.line,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  subMark: { color: '#FFFFFF', fontSize: 14, fontWeight: '900' },
  subMarkSample: { color: '#FFFFFF' },
  subTap: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  subText: { fontSize: 15, color: COLORS.text, flex: 1, lineHeight: 20, fontWeight: '600' },
  cardActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  msgs: { marginTop: 10, gap: 8 },
  msg: {
    backgroundColor: COLORS.yellowSoft,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 2,
    borderColor: COLORS.line,
    borderBottomWidth: 4,
  },
  msgItem: { fontSize: 11.5, fontWeight: '800', color: '#7A5B00', marginBottom: 2 },
  msgText: { fontSize: 14, color: COLORS.text, lineHeight: 19, fontWeight: '600' },
  msgReply: {
    fontSize: 11.5,
    color: COLORS.muted,
    borderLeftWidth: 3,
    borderLeftColor: COLORS.primary,
    paddingLeft: 7,
    marginBottom: 4,
    lineHeight: 16,
    fontWeight: '600',
  },
  msgFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 },
  msgMeta: { fontSize: 11.5, color: COLORS.muted, fontWeight: '600' },
  replyBtn: { paddingHorizontal: 4, paddingVertical: 2 },
  replyText: { color: COLORS.primary, fontSize: 12, fontWeight: '900' },
  msgBtn: {
    alignSelf: 'flex-start',
    borderWidth: 2,
    borderColor: COLORS.line,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  msgBtnText: { color: COLORS.primary, fontSize: 13, fontWeight: '900' },
  itemMsgBtn: {
    marginLeft: 8,
    borderWidth: 2,
    borderColor: COLORS.line,
    backgroundColor: '#FFFFFF',
    borderRadius: 9,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  itemMsgText: { color: COLORS.primary, fontSize: 12, fontWeight: '900' },
  fab: {
    position: 'absolute',
    right: 18,
    bottom: 28,
    backgroundColor: COLORS.primary,
    borderWidth: 2,
    borderColor: COLORS.line,
    borderBottomWidth: 5,
    borderRadius: 14,
    paddingHorizontal: 22,
    paddingVertical: 15,
  },
  fabText: { color: '#FFFFFF', fontSize: 16, fontWeight: '900' },
  screenBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 12,
    backgroundColor: COLORS.bg,
    borderBottomWidth: 2,
    borderBottomColor: COLORS.line,
  },
  backBtn: { width: 60, alignItems: 'flex-start' },
  screenTitle: { flex: 1, fontSize: 20, fontWeight: '900', color: COLORS.text, textAlign: 'center' },
  pairRow: {
    ...EDGE,
    borderBottomWidth: 4,
    backgroundColor: COLORS.card,
    borderRadius: 16,
    padding: 14,
    marginBottom: 12,
  },
  pairName: { fontSize: 17, fontWeight: '900', color: COLORS.text },
  modalWrap: {
    flex: 1,
    backgroundColor: 'rgba(16,19,26,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    ...EDGE,
    borderBottomWidth: 6,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
  },
  updateBanner: {
    position: 'absolute',
    left: 14,
    right: 14,
    ...EDGE,
    borderBottomWidth: 4,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    elevation: 12,
    zIndex: 30,
  },
  updateHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  updateTitle: { fontSize: 15, fontWeight: '900', color: COLORS.text, flex: 1 },
  updateHide: { fontSize: 13, fontWeight: '900', color: COLORS.primary },
  updateBtns: { flexDirection: 'row', gap: 8, marginTop: 10, flexWrap: 'wrap' },
  updateBtn: {
    borderWidth: 2,
    borderColor: COLORS.line,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  progressTrack: {
    height: 10,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: COLORS.line,
    backgroundColor: COLORS.tickOff,
    overflow: 'hidden',
    marginTop: 12,
  },
  progressFill: { height: 6, backgroundColor: COLORS.accent },
  editorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 12,
    backgroundColor: COLORS.bg,
    borderBottomWidth: 2,
    borderBottomColor: COLORS.line,
  },
  editorTitle: { flex: 1, fontSize: 20, fontWeight: '900', color: COLORS.text, textAlign: 'center' },
  itemRow: {
    ...EDGE,
    borderBottomWidth: 3,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 8,
  },
  itemText: { flex: 1, fontSize: 15, color: COLORS.text, fontWeight: '600' },
  remove: { color: COLORS.danger, fontSize: 12.5, fontWeight: '900' },
  addRow: { flexDirection: 'row', alignItems: 'stretch', gap: 8, marginBottom: 4 },
  addInput: { flex: 1, marginBottom: 0 },
  addBtn: {
    ...EDGE,
    borderBottomWidth: 4,
    backgroundColor: COLORS.accent,
    borderRadius: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addBtnText: { color: COLORS.text, fontSize: 14, fontWeight: '900' },
  modalTitle: { fontSize: 19, fontWeight: '900', color: COLORS.text },
  modalItem: { fontSize: 13, color: COLORS.muted, marginTop: 4, fontWeight: '700' },
  modalReply: {
    fontSize: 13,
    color: COLORS.muted,
    borderLeftWidth: 3,
    borderLeftColor: COLORS.primary,
    paddingLeft: 8,
    marginTop: 8,
    lineHeight: 18,
    fontWeight: '600',
  },
  modalBtns: { flexDirection: 'row', gap: 10, marginTop: 12 },
});
