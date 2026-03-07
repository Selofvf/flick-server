const express  = require('express');
const admin    = require('firebase-admin');
const serviceAccount = process.env.SERVICE_ACCOUNT_JSON
  ? JSON.parse(process.env.SERVICE_ACCOUNT_JSON)
  : require('./serviceAccount.json');

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: 'https://flick-messenger-d6494-default-rtdb.europe-west1.firebasedatabase.app',
});

const db       = admin.firestore();
const rtdb     = admin.database();
const messaging = admin.messaging();
const app      = express();
app.use(express.json());

app.get('/', (req, res) => res.send('Flick Server running!'));

// Слушаем новые сообщения
db.collectionGroup('messages').onSnapshot(async (snap) => {
  for (const change of snap.docChanges()) {
    if (change.type !== 'added') continue;
    const msg    = change.doc.data();
    const chatId = change.doc.ref.parent.parent?.id;
    if (!chatId || !msg.senderId) continue;

    // Пропускаем старые сообщения (старше 10 секунд)
    const createdAt = msg.createdAt?.toMillis?.() ?? 0;
    if (Date.now() - createdAt > 10000) continue;

    const chatDoc  = await db.collection('chats').doc(chatId).get();
    const members  = chatDoc.data()?.members ?? [];
    const tokens   = [];

    for (const uid of members) {
      if (uid === msg.senderId) continue;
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

// Слушаем входящие звонки
rtdb.ref('calls').on('child_added', async (snap) => {
  const chatId = snap.key;
  if (!chatId) return;

  const chatDoc = await db.collection('chats').doc(chatId).get();
  const data    = chatDoc.data();
  const members = data?.members ?? [];
  const names   = data?.names   ?? {};

  const callerName = Object.values(names)[0] ?? 'Кто-то';
  const tokens = [];

  for (const uid of members) {
    const userDoc = await db.collection('users').doc(uid).get();
    const token   = userDoc.data()?.fcmToken;
    if (token) tokens.push(token);
  }

  for (const token of tokens) {
    await messaging.send({
      token,
      notification: {
        title: '📞 Входящий звонок',
        body:  `${callerName} звонит вам`,
      },
      data: { chatId, type: 'call' },
      android: {
        priority: 'high',
        notification: { channelId: 'flick_calls', sound: 'default' },
      },
    });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Flick Server on port ${PORT}`));