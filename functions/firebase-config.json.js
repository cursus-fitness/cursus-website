/**
 * Cloudflare Pages Function: GET /firebase-config.json
 *
 * Serves public Firebase Web SDK configuration from Cloudflare Pages
 * environment variables without committing secrets or config files to Git.
 */
export async function onRequestGet(context) {
  const env = context.env || {};

  const apiKey = env.FIREBASE_API_KEY || env.EXPO_PUBLIC_FIREBASE_API_KEY || '';
  const projectId = env.FIREBASE_PROJECT_ID || env.EXPO_PUBLIC_FIREBASE_PROJECT_ID || '';

  if (!apiKey || !projectId) {
    return new Response(
      JSON.stringify({ error: 'Cloud authentication is not configured for this site.' }),
      {
        status: 503,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store'
        }
      }
    );
  }

  const config = {
    apiKey,
    authDomain: env.FIREBASE_AUTH_DOMAIN || env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com`,
    projectId,
    storageBucket: env.FIREBASE_STORAGE_BUCKET || env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET || `${projectId}.firebasestorage.app`,
    messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID || env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '',
    appId: env.FIREBASE_APP_ID || env.EXPO_PUBLIC_FIREBASE_APP_ID || '',
    measurementId: env.FIREBASE_MEASUREMENT_ID || env.EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID || ''
  };

  return new Response(JSON.stringify(config), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}
