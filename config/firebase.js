const admin = require('firebase-admin');

// Initialize Firebase Admin
let firebaseInitialized = false;

if (!admin.apps.length) {
  try {
    // Validate environment variables
    if (!process.env.FIREBASE_PROJECT_ID) {
      throw new Error('FIREBASE_PROJECT_ID is not set');
    }
    if (!process.env.FIREBASE_CLIENT_EMAIL) {
      throw new Error('FIREBASE_CLIENT_EMAIL is not set');
    }
    if (!process.env.FIREBASE_PRIVATE_KEY) {
      throw new Error('FIREBASE_PRIVATE_KEY is not set');
    }

    admin.initializeApp({
      credential: admin.credential.cert({
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
      }),
    });

    firebaseInitialized = true;
    console.log('Firebase Admin initialized successfully');
  } catch (error) {
    console.error('Error initializing Firebase Admin:', error.message);
    console.error('Notifications will be disabled');
    firebaseInitialized = false;
  }
}

const ANDROID_NOTIFICATION_CHANNEL_ID = 'vagabond_notifications';

/**
 * FCM requires all data payload values to be strings.
 */
const stringifyDataPayload = (data = {}) => {
  const result = {};
  if (!data || typeof data !== 'object') return result;
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined && value !== null) {
      result[key] = typeof value === 'string' ? value : String(value);
    }
  }
  return result;
};

const buildCommonPayload = (title, body, data) => ({
  notification: {
    title: title || 'Vagabond',
    body: body || '',
  },
  data: stringifyDataPayload(data),
  android: {
    priority: 'high',
    notification: {
      channelId: ANDROID_NOTIFICATION_CHANNEL_ID,
      icon: 'ic_notification',
      sound: 'default',
    },
  },
  apns: {
    payload: {
      aps: {
        sound: 'default',
      },
    },
  },
});

const sendNotification = async (token, title, body, data = {}) => {
  if (!firebaseInitialized) {
    console.warn('Firebase not initialized, skipping notification');
    return null;
  }
  if (!token) return null;

  try {
    const message = {
      ...buildCommonPayload(title, body, data),
      token,
    };

    const response = await admin.messaging().send(message);
    console.log('Successfully sent notification:', response);
    return response;
  } catch (error) {
    console.error('Error sending notification:', error.message);
    return null;
  }
};

const sendMulticastNotification = async (tokens, title, body, data = {}) => {
  if (!firebaseInitialized) {
    console.warn('Firebase not initialized, skipping multicast notification');
    return null;
  }

  const validTokens = [...new Set((tokens || []).filter(t => typeof t === 'string' && t.trim().length > 0))];
  if (validTokens.length === 0) return null;

  try {
    const message = {
      ...buildCommonPayload(title, body, data),
      tokens: validTokens,
    };

    const messaging = admin.messaging();
    const response = typeof messaging.sendEachForMulticast === 'function'
      ? await messaging.sendEachForMulticast(message)
      : await messaging.sendMulticast(message);
    console.log(`Successfully sent ${response.successCount} notifications`);
    return response;
  } catch (error) {
    console.error('Error sending multicast notification:', error.message);
    return null;
  }
};

module.exports = {
  admin,
  sendNotification,
  sendMulticastNotification,
  firebaseInitialized
};
