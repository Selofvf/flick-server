const express   = require('express');
const admin     = require('firebase-admin');

const serviceAccount = process.env.SERVICE_ACCOUNT_JSON
  ? JSON.parse(process.env.SERVICE_ACCOUNT_JSON)
  : require('./serviceAccount.json');

admin.initializeApp({
  credential:  admin.credential.cert(serviceAccount),
  databaseURL: 'https://flick-messenger-d6494-default-rtdb.europe-west1.firebasedatabase.app',
});

const db        = admin.firestore();
const rtdb      = admin.database();
const messaging = admin.messaging();
const app       = express();
app.use(express.json());

app.get('/', (req, res) => res.send('Flick Server running!'));

// ── Новые сообщения → push ───────────────────────────────────────────────────
db.collectionGroup('messages').onSnapshot(async (snap) => {
  for (const change of snap.docChanges()) {
    if (change.type !== 'added') continue;
    const msg    = change.doc.data();
    const chatId = change.doc.ref.parent.parent?.id;
    if (!chatId || !msg.senderId) continue;

    // Пропускаем старые сообщения
    const createdAt = msg.createdAt?.toMillis?.() ?? 0;
    if (Date.now() - createdAt > 10000) continue;

    const chatDoc = await db.collection('chats').doc(chatId).get();
    const members = chatDoc.data()?.members ?? [];
    const tokens  = [];

    for (const uid of members) {
      if (uid === msg.senderId) continue; // не отправляем себе
      const userDoc = await db.collection('users').doc(uid).get();
      const token   = userDoc.data()?.fcmToken;
      if (token) tokens.push(token);
    }

    if (tokens.length === 0) continue;

    await messaging.sendEachForMulticast({
      tokens,
      notification: {
        title: msg.senderName || 'Flick',
        body:  msg.text || '📷 Фото',
      },
      data: { chatId, type: 'message' },
      android: {
        priority: 'high',
        notification: { channelId: 'flick_messages', sound: 'default' },
      },
    });
  }
});

// ── Входящий звонок → push ───────────────────────────────────────────────────
// Слушаем появление offer в RTDB — значит кто-то начал звонить
rtdb.ref('calls').on('child_added', async (snap) => {
  const chatId = snap.key;
  if (!chatId) return;

  // Проверяем что есть offer (именно звонок, не мусор)
  const offerSnap = await rtdb.ref(`calls/${chatId}/offer`).get();
  if (!offerSnap.exists()) return;

  const chatDoc = await db.collection('chats').doc(chatId).get();
  const data    = chatDoc.data();
  if (!data) return;

  const members = data.members ?? [];
  const names   = data.names   ?? {};

  // Определяем звонящего — тот у кого есть callerCandidates
  // callerName берём из names (первое значение)
  const nameValues = Object.values(names);
  const callerName = nameValues.length > 0 ? nameValues[0] : 'Кто-то';

  // Отправляем только тем кто НЕ является инициатором
  // Инициатор уже открыл CallScreen, ему не нужно уведомление
  // Отправляем всем — Flutter сам проигнорирует если это наш звонок
  const tokens = [];
  for (const uid of members) {
    const userDoc = await db.collection('users').doc(uid).get();
    const token   = userDoc.data()?.fcmToken;
    if (token) tokens.push({ token, uid });
  }

  for (const { token } of tokens) {
    try {
      await messaging.send({
        token,
        notification: {
          title: '📞 Входящий звонок',
          body:  `${callerName} звонит вам`,
        },
        data: {
          chatId,
          callerName,
          type: 'call',
        },
        android: {
          priority: 'high',
          notification: {
            channelId: 'flick_calls',
            sound:     'default',
          },
        },
        apns: {
          payload: {
            aps: {
              sound:            'default',
              contentAvailable: true,
            },
          },
        },
      });
    } catch (e) {
      console.error('Ошибка отправки push:', e.message);
    }
  }
});

// Когда звонок завершён — чистим RTDB
rtdb.ref('calls').on('child_removed', (snap) => {
  console.log(`Звонок завершён: ${snap.key}`);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Flick Server on port ${PORT}`));
