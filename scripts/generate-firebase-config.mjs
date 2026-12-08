#!/usr/bin/env node
/**
 * Optional build-time script for static hosts (e.g., Cloudflare Pages build command).
 * Reads FIREBASE_* environment variables and writes gitignored `firebase-config.json`.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const env = process.env;
const apiKey = env.FIREBASE_API_KEY || env.EXPO_PUBLIC_FIREBASE_API_KEY || '';
const projectId = env.FIREBASE_PROJECT_ID || env.EXPO_PUBLIC_FIREBASE_PROJECT_ID || '';

if (!apiKey || !projectId) {
  console.log('[build] FIREBASE_API_KEY or FIREBASE_PROJECT_ID not set; skipping firebase-config.json generation.');
  process.exit(0);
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

const outPath = resolve(process.cwd(), 'firebase-config.json');
writeFileSync(outPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
console.log('[build] Generated firebase-config.json from environment variables.');
