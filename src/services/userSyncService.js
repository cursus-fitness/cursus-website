/**
 * CURSUS Cloud Sync & Authentication Service
 *
 * Connects to the same Firebase project (`cursus-7ec9c`) used by GOT-App.
 * Reads Firebase Web config from runtime environment (`window.__CURSUS_FIREBASE_CONFIG__`,
 * `<meta name="cursus-firebase-config">`, or `process.env`) without hardcoding any API keys.
 *
 * Security:
 * - Never trusts a userId/uid from URL query parameters or hashes.
 * - Always resolves profile and activity data from the authenticated Firebase Auth user
 *   (`auth.currentUser`), supporting both `users/{email}` (GOT-App's primary key) and
 *   `users/{uid}` as permitted by `firestore.rules`.
 */

const FIREBASE_CDN_VERSION = '10.14.1';

const DEFAULT_PROGRESS_META = [
  { key: 'running', name: 'Running', color: '#ccff00' },
  { key: 'walking', name: 'Walking', color: '#a3e635' },
  { key: 'cycling', name: 'Cycling', color: '#38bdf8' },
  { key: 'swimming', name: 'Swimming', color: '#f59e0b' }
];

const DEFAULT_GOALS = [
  { label: 'Steps', current: 0, target: 300000, unit: 'steps', color: '#ccff00' },
  { label: 'Distance', current: 0, target: 200, unit: 'km', color: '#38bdf8' },
  { label: 'Calories', current: 0, target: 15000, unit: 'kcal', color: '#ff6b5e' }
];

let firebaseConfigPromise = null;
let firebaseCtxPromise = null;

function getSyncFirebaseConfig() {
  if (typeof window !== 'undefined' && window.__CURSUS_FIREBASE_CONFIG__) {
    const cfg = window.__CURSUS_FIREBASE_CONFIG__;
    if (cfg && cfg.apiKey && cfg.projectId) return cfg;
  }

  if (typeof document !== 'undefined') {
    const meta = document.querySelector('meta[name="cursus-firebase-config"]');
    if (meta && meta.content) {
      try {
        const parsed = JSON.parse(meta.content);
        if (parsed && parsed.apiKey && parsed.projectId) return parsed;
      } catch {
        // Ignore malformed meta config
      }
    }
  }

  const env = typeof globalThis !== 'undefined' && globalThis.process && globalThis.process.env
    ? globalThis.process.env
    : null;
  if (env) {
    const apiKey = env.FIREBASE_API_KEY || env.EXPO_PUBLIC_FIREBASE_API_KEY;
    const projectId = env.FIREBASE_PROJECT_ID || env.EXPO_PUBLIC_FIREBASE_PROJECT_ID;
    if (apiKey && projectId) {
      return {
        apiKey,
        authDomain: env.FIREBASE_AUTH_DOMAIN || env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com`,
        projectId,
        storageBucket: env.FIREBASE_STORAGE_BUCKET || env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET || `${projectId}.firebasestorage.app`,
        messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID || env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '',
        appId: env.FIREBASE_APP_ID || env.EXPO_PUBLIC_FIREBASE_APP_ID || ''
      };
    }
  }

  return null;
}

async function resolveFirebaseConfig() {
  const syncCfg = getSyncFirebaseConfig();
  if (syncCfg) return syncCfg;

  if (!firebaseConfigPromise) {
    firebaseConfigPromise = (async () => {
      if (typeof fetch !== 'function') return null;
      const candidates = [
        '/firebase-config.json',
        new URL('../../firebase-config.json', import.meta.url).href,
        './firebase-config.json',
        '/__/firebase/init.json'
      ];
      for (const url of candidates) {
        try {
          const res = await fetch(url, { cache: 'no-store' });
          if (!res.ok) continue;
          const cfg = await res.json();
          if (cfg && cfg.apiKey && cfg.projectId) {
            return cfg;
          }
        } catch {
          // Try next config source
        }
      }
      return null;
    })();
  }
  return firebaseConfigPromise;
}

export async function isFirebaseConfigured() {
  const cfg = await resolveFirebaseConfig();
  return Boolean(cfg);
}

async function getFirebaseContext() {
  const config = await resolveFirebaseConfig();
  if (!config) return null;

  if (!firebaseCtxPromise) {
    firebaseCtxPromise = (async () => {
      const base = `https://www.gstatic.com/firebasejs/${FIREBASE_CDN_VERSION}`;
      const [appMod, authMod, fsMod] = await Promise.all([
        import(`${base}/firebase-app.js`),
        import(`${base}/firebase-auth.js`),
        import(`${base}/firebase-firestore.js`)
      ]);

      const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(config);
      const auth = authMod.getAuth(app);
      const db = fsMod.getFirestore(app);
      // Complete any pending Google redirect sign-in if popup fell back to redirect
      const redirectCred = await authMod.getRedirectResult(auth).catch(() => null);
      if (redirectCred && redirectCred.user) {
        await ensureGoogleUserDoc(db, fsMod, redirectCred.user);
      }
      return { app, auth, db, authMod, fsMod };
    })().catch(() => {
      firebaseCtxPromise = null;
      return null;
    });
  }
  return firebaseCtxPromise;
}

function sanitizeText(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  const str = String(value)
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
  return str || fallback;
}

function sanitizeImageUrl(url) {
  const cleaned = sanitizeText(url, '');
  if (!cleaned) return '';
  if (/^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(cleaned)) {
    return cleaned;
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === 'https:') return parsed.href;
  } catch {
    // Reject invalid or relative/unsafe URLs
  }
  return '';
}

function formatDurationSeconds(totalSec) {
  const sec = Math.max(0, Math.round(Number(totalSec) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatCompactDuration(totalSec) {
  const sec = Math.max(0, Math.round(Number(totalSec) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m`;
}

function formatPace(durationSec, distanceKm) {
  if (!Number.isFinite(durationSec) || !Number.isFinite(distanceKm) || distanceKm <= 0.01) {
    return '—';
  }
  const secPerKm = durationSec / distanceKm;
  if (!Number.isFinite(secPerKm) || secPerKm <= 0 || secPerKm > 3600) return '—';
  const mins = Math.floor(secPerKm / 60);
  const secs = Math.round(secPerKm % 60);
  if (secs === 60) return `${mins + 1}:00 /km`;
  return `${mins}:${String(secs).padStart(2, '0')} /km`;
}

function formatActivityDate(rawDate) {
  if (!rawDate) return '';
  const d = new Date(rawDate);
  if (Number.isNaN(d.getTime())) return sanitizeText(rawDate, '');
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function normalizeActivityTypeLabel(rawType) {
  const t = sanitizeText(rawType, 'run').toLowerCase();
  if (t.includes('walk')) return 'Walk';
  if (t.includes('run')) return 'Run';
  if (t.includes('cycl') || t.includes('bike') || t.includes('ride')) return 'Cycle';
  if (t.includes('swim')) return 'Swim';
  if (t.includes('wearable')) return 'Sync';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function mapDisciplineKey(rawType) {
  const t = sanitizeText(rawType, '').toLowerCase();
  if (t.includes('walk')) return 'walking';
  if (t.includes('run')) return 'running';
  if (t.includes('cycl') || t.includes('bike') || t.includes('ride')) return 'cycling';
  if (t.includes('swim')) return 'swimming';
  return null;
}

/**
 * Project GPS `{ latitude, longitude }` coordinates (GOT-App format) or
 * already-normalized `[x, y]` points into `[0..1, 0..1]` canvas coordinates.
 */
function normalizeRoutePoints(rawRoute) {
  if (!Array.isArray(rawRoute) || rawRoute.length === 0) return [];

  const latLngPts = [];
  const normPts = [];

  for (const pt of rawRoute) {
    if (Array.isArray(pt) && pt.length >= 2) {
      const x = Number(pt[0]);
      const y = Number(pt[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        normPts.push([x, y]);
      }
    } else if (pt && typeof pt === 'object') {
      const lat = Number(pt.latitude ?? pt.lat);
      const lng = Number(pt.longitude ?? pt.lng ?? pt.lon);
      if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        latLngPts.push([lat, lng]);
      } else {
        const x = Number(pt.x);
        const y = Number(pt.y);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          normPts.push([x, y]);
        }
      }
    }
  }

  if (latLngPts.length >= 2) {
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    for (const [lat, lng] of latLngPts) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    }
    const latSpan = maxLat - minLat || 0.0005;
    const lngSpan = maxLng - minLng || 0.0005;
    const pad = 0.12;
    const scale = 1 - pad * 2;

    return latLngPts.map(([lat, lng]) => {
      const nx = pad + ((lng - minLng) / lngSpan) * scale;
      const ny = pad + (1 - (lat - minLat) / latSpan) * scale;
      return [Number(nx.toFixed(4)), Number(ny.toFixed(4))];
    });
  }

  return normPts;
}

function getActivityDistanceKm(raw) {
  if (Number.isFinite(Number(raw.distance)) && Number(raw.distance) >= 0) {
    return Number(raw.distance);
  }
  if (Number.isFinite(Number(raw.distanceMeters)) && Number(raw.distanceMeters) >= 0) {
    return Number(raw.distanceMeters) / 1000;
  }
  return 0;
}

function normalizeActivity(raw, index) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const distKm = getActivityDistanceKm(item);
  const durationSec = Number(item.duration);
  const hasNumericDuration = Number.isFinite(durationSec) && durationSec >= 0;
  const elevationNum = Number(item.elevation);
  const caloriesNum = Number(item.calories);
  const typeLabel = normalizeActivityTypeLabel(item.type);

  const distText = typeof item.distance === 'string' && item.distance.includes('km')
    ? sanitizeText(item.distance)
    : `${distKm.toFixed(2)} km`;

  const timeText = item.time
    ? sanitizeText(String(item.time))
    : formatDurationSeconds(hasNumericDuration ? durationSec : 0);

  const paceText = item.pace
    ? sanitizeText(String(item.pace))
    : formatPace(hasNumericDuration ? durationSec : 0, distKm);

  const elevationText = typeof item.elevation === 'string' && item.elevation.includes('m')
    ? sanitizeText(item.elevation)
    : `${Math.round(Number.isFinite(elevationNum) ? elevationNum : 0)} m`;

  const caloriesText = typeof item.calories === 'string' && item.calories.includes('kcal')
    ? sanitizeText(item.calories)
    : `${Math.round(Number.isFinite(caloriesNum) ? caloriesNum : 0)} kcal`;

  return {
    id: sanitizeText(item.id || item.clientActivityId || `act-${index + 1}`),
    type: typeLabel,
    title: sanitizeText(item.title || `${typeLabel} Session`),
    date: formatActivityDate(item.date),
    rawDate: item.date || '',
    location: sanitizeText(item.location || 'Recorded GPS Route'),
    distance: distText,
    time: timeText,
    pace: paceText,
    elevation: elevationText,
    calories: caloriesText,
    image: sanitizeImageUrl(
      item.cardBgImage ||
      item.image ||
      item.imageUrl ||
      item.photoUrl ||
      item.thumbnail ||
      (Array.isArray(item.photos) ? item.photos[0] : '') ||
      ''
    ),
    route: normalizeRoutePoints(item.coordinates || item.route || item.routePoints),
    _rawDistKm: distKm,
    _rawDurationSec: hasNumericDuration ? durationSec : 0,
    _rawCalories: Number.isFinite(caloriesNum) ? caloriesNum : 0,
    _rawSteps: Number.isFinite(Number(item.steps)) ? Number(item.steps) : 0,
    _rawType: sanitizeText(item.type || 'running')
  };
}

function normalizeAchievement(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  return {
    title: sanitizeText(item.title || 'Milestone'),
    desc: sanitizeText(item.desc || item.description || ''),
    date: formatActivityDate(item.date || item.earnedAt || ''),
    icon: sanitizeText(
      item.icon || 'M12 2l2.9 6.1L22 9.2l-5 4.9 1.2 6.9L12 17.8 5.8 21l1.2-6.9-5-4.9 7.1-1.1L12 2z'
    )
  };
}

function deriveAchievementsFromActivities(normalizedActivities) {
  if (!normalizedActivities.length) return [];
  const badges = [];
  const totalDist = normalizedActivities.reduce((s, a) => s + a._rawDistKm, 0);
  const totalCals = normalizedActivities.reduce((s, a) => s + a._rawCalories, 0);
  const maxSingleDist = normalizedActivities.reduce((m, a) => Math.max(m, a._rawDistKm), 0);
  const firstDate = normalizedActivities[normalizedActivities.length - 1]?.date || '';

  badges.push({
    title: 'First Course',
    desc: 'Completed and synced your first tracked workout session.',
    date: firstDate,
    icon: 'M12 2l2.9 6.1L22 9.2l-5 4.9 1.2 6.9L12 17.8 5.8 21l1.2-6.9-5-4.9 7.1-1.1L12 2z'
  });

  if (maxSingleDist >= 5) {
    badges.push({
      title: '5K Finisher',
      desc: 'Covered 5 km or more in a single recorded session.',
      date: '',
      icon: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z'
    });
  }
  if (totalDist >= 25) {
    badges.push({
      title: '25 KM Milestone',
      desc: 'Logged over 25 km of cumulative distance in CURSUS.',
      date: '',
      icon: 'M3 17l6-6 4 4 8-8'
    });
  }
  if (totalCals >= 2500) {
    badges.push({
      title: '2,500 kcal Burned',
      desc: 'Reached 2,500+ cumulative active kilocalories.',
      date: '',
      icon: 'M12 2c1 4-2 6-2 9a4 4 0 0 0 8 0c0-3-2-5-2-9'
    });
  }

  return badges;
}

function normalizeUserDashboard(uid, userDoc = {}, activitiesList = [], achievementsList = [], authUser = null) {
  const profileSrc = userDoc.profile && typeof userDoc.profile === 'object' ? userDoc.profile : userDoc;
  const monthlySrc = userDoc.monthlyRecord && typeof userDoc.monthlyRecord === 'object' ? userDoc.monthlyRecord : {};

  const sortedRaw = [...activitiesList].sort((a, b) => {
    const da = new Date(a.date || 0).getTime();
    const db = new Date(b.date || 0).getTime();
    return (Number.isFinite(db) ? db : 0) - (Number.isFinite(da) ? da : 0);
  });

  const normalizedActivities = sortedRaw.map(normalizeActivity);

  const now = new Date();
  const curMonth = now.getMonth();
  const curYear = now.getFullYear();
  const monthLabel = now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  let monthSteps = 0;
  let monthDistKm = 0;
  let monthCals = 0;
  let totalSteps = 0;
  let totalDistKm = 0;
  let totalCals = 0;

  const disciplineTotals = {
    running: { distKm: 0, durSec: 0, cals: 0 },
    walking: { distKm: 0, durSec: 0, cals: 0 },
    cycling: { distKm: 0, durSec: 0, cals: 0 },
    swimming: { distKm: 0, durSec: 0, cals: 0 }
  };

  for (const act of normalizedActivities) {
    totalSteps += act._rawSteps;
    totalDistKm += act._rawDistKm;
    totalCals += act._rawCalories;

    const d = act.rawDate ? new Date(act.rawDate) : null;
    if (d && !Number.isNaN(d.getTime()) && d.getMonth() === curMonth && d.getFullYear() === curYear) {
      monthSteps += act._rawSteps;
      monthDistKm += act._rawDistKm;
      monthCals += act._rawCalories;
    }

    const discKey = mapDisciplineKey(act._rawType);
    if (discKey && disciplineTotals[discKey]) {
      disciplineTotals[discKey].distKm += act._rawDistKm;
      disciplineTotals[discKey].durSec += act._rawDurationSec;
      disciplineTotals[discKey].cals += act._rawCalories;
    }
  }

  const stepsVal = monthlySrc.steps ?? (normalizedActivities.length ? monthSteps : (userDoc.monthlySteps ?? 0));
  const distVal = monthlySrc.distance ?? (normalizedActivities.length ? Number(monthDistKm.toFixed(1)) : (userDoc.monthlyDistance ?? 0));
  const calVal = monthlySrc.calories ?? (normalizedActivities.length ? Math.round(monthCals) : (userDoc.monthlyCalories ?? 0));

  const progress = Array.isArray(userDoc.progress) && userDoc.progress.length
    ? userDoc.progress.map((p, idx) => ({
        name: sanitizeText(p.name || DEFAULT_PROGRESS_META[idx % DEFAULT_PROGRESS_META.length].name),
        distance: sanitizeText(String(p.distance ?? '0.0 km')),
        time: sanitizeText(String(p.time ?? '0m')),
        calories: sanitizeText(String(p.calories ?? '0 kcal')),
        color: sanitizeText(p.color || DEFAULT_PROGRESS_META[idx % DEFAULT_PROGRESS_META.length].color)
      }))
    : DEFAULT_PROGRESS_META.map((meta) => {
        const tot = disciplineTotals[meta.key];
        return {
          name: meta.name,
          distance: `${tot.distKm.toFixed(1)} km`,
          time: formatCompactDuration(tot.durSec),
          calories: `${Math.round(tot.cals).toLocaleString()} kcal`,
          color: meta.color
        };
      });

  const targetSteps = Number(userDoc.targetSteps ?? userDoc.goals?.steps?.target ?? 300000) || 300000;
  const targetKm = Number(userDoc.targetKm ?? userDoc.weeklyTargetKm ?? userDoc.goals?.distance?.target ?? 200) || 200;
  const targetCalories = Number(userDoc.targetCalories ?? userDoc.goals?.calories?.target ?? 15000) || 15000;

  const baseSteps = Number(userDoc.goalBaselineSteps) || 0;
  const baseKm = Number(userDoc.goalBaselineDistanceKm) || 0;
  const baseCals = Number(userDoc.goalBaselineCalories) || 0;

  const currentGoalSteps = userDoc.targetSteps ? Math.max(0, totalSteps - baseSteps) : stepsVal;
  const currentGoalKm = (userDoc.targetKm || userDoc.weeklyTargetKm)
    ? Math.max(0, Number((totalDistKm - baseKm).toFixed(1)))
    : distVal;
  const currentGoalCals = userDoc.targetCalories ? Math.max(0, Math.round(totalCals - baseCals)) : calVal;

  const goalsRaw = Array.isArray(userDoc.goals) && userDoc.goals.length
    ? userDoc.goals
    : [
        { label: 'Steps', current: currentGoalSteps, target: targetSteps, unit: 'steps', color: '#ccff00' },
        { label: 'Distance', current: currentGoalKm, target: targetKm, unit: 'km', color: '#38bdf8' },
        { label: 'Calories', current: currentGoalCals, target: targetCalories, unit: 'kcal', color: '#ff6b5e' }
      ];

  const mergedAchievements = achievementsList.length
    ? achievementsList.map(normalizeAchievement)
    : (Array.isArray(userDoc.achievements) && userDoc.achievements.length
        ? userDoc.achievements.map(normalizeAchievement)
        : deriveAchievementsFromActivities(normalizedActivities));

  return {
    uid,
    profile: {
      name: sanitizeText(profileSrc.name || authUser?.displayName || 'CURSUS Athlete'),
      age: profileSrc.age !== undefined && profileSrc.age !== null && profileSrc.age !== '' ? sanitizeText(profileSrc.age) : '—',
      email: sanitizeText(profileSrc.email || authUser?.email || ''),
      country: sanitizeText(profileSrc.country || ''),
      height: sanitizeText(profileSrc.height || ''),
      weight: sanitizeText(profileSrc.weight || ''),
      avatarUrl: sanitizeImageUrl(
        profileSrc.profilePic ||
        profileSrc.avatarUrl ||
        profileSrc.photoURL ||
        profileSrc.photoUrl ||
        authUser?.photoURL ||
        ''
      )
    },
    monthlyRecord: {
      month: sanitizeText(monthlySrc.month || monthLabel),
      stats: [
        { label: 'Steps', value: Number(stepsVal).toLocaleString(), unit: 'steps' },
        { label: 'Distance', value: String(distVal), unit: 'km' },
        { label: 'Calories', value: Number(calVal).toLocaleString(), unit: 'kcal' }
      ]
    },
    activities: normalizedActivities,
    progress,
    goals: goalsRaw.map((g, idx) => ({
      label: sanitizeText(g.label || DEFAULT_GOALS[idx % DEFAULT_GOALS.length].label),
      current: Math.max(0, Number(g.current) || 0),
      target: Math.max(1, Number(g.target) || 1),
      unit: sanitizeText(g.unit || DEFAULT_GOALS[idx % DEFAULT_GOALS.length].unit),
      color: sanitizeText(g.color || DEFAULT_GOALS[idx % DEFAULT_GOALS.length].color)
    })),
    achievements: mergedAchievements
  };
}

/**
 * Subscribe to Firebase authentication state changes.
 * Callback receives `{ uid, email, displayName, photoURL }` or `null`.
 */
export async function onAuthStateChange(callback) {
  const ctx = await getFirebaseContext();
  if (!ctx) {
    callback(null);
    return () => {};
  }

  return ctx.authMod.onAuthStateChanged(ctx.auth, (user) => {
    if (!user) {
      callback(null);
      return;
    }
    callback({
      uid: user.uid,
      email: user.email || '',
      displayName: user.displayName || '',
      photoURL: user.photoURL || ''
    });
  });
}

/**
 * Fetch the authenticated user's profile, activities, progress, goals, and achievements.
 * Never trusts an external or URL-supplied userId — always uses `ctx.auth.currentUser`.
 */
export async function fetchUserDashboardData(authUser = null) {
  const ctx = await getFirebaseContext();
  if (!ctx || !ctx.auth.currentUser) {
    throw new Error('Authentication required.');
  }

  const current = ctx.auth.currentUser;
  const uid = current.uid;
  const cleanEmail = (current.email || authUser?.email || '').trim().toLowerCase();

  // GOT-App stores user docs under `users/{cleanEmail}`; web sign-ups may use `users/{uid}`.
  const candidateIds = Array.from(new Set([cleanEmail, uid].filter(Boolean)));

  try {
    const { db, fsMod } = ctx;
    let mergedUserDoc = {};
    const activitiesById = new Map();
    const achievementsList = [];

    for (const docId of candidateIds) {
      const userRef = fsMod.doc(db, 'users', docId);
      const activitiesRef = fsMod.collection(db, 'users', docId, 'activities');
      const achievementsRef = fsMod.collection(db, 'users', docId, 'achievements');

      const [userSnap, actSnap, achSnap] = await Promise.all([
        fsMod.getDoc(userRef).catch(() => null),
        fsMod.getDocs(activitiesRef).catch(() => ({ docs: [] })),
        fsMod.getDocs(achievementsRef).catch(() => ({ docs: [] }))
      ]);

      if (userSnap && userSnap.exists()) {
        const data = userSnap.data();
        // Strip password hash if present in GOT-App's user document
        if (data && typeof data === 'object') {
          const { password: _omit, ...safeData } = data;
          mergedUserDoc = { ...mergedUserDoc, ...safeData };
        }
      }

      if (actSnap && Array.isArray(actSnap.docs)) {
        for (const d of actSnap.docs) {
          if (!activitiesById.has(d.id)) {
            activitiesById.set(d.id, { id: d.id, ...d.data() });
          }
        }
      }

      if (achSnap && Array.isArray(achSnap.docs)) {
        for (const d of achSnap.docs) {
          achievementsList.push({ id: d.id, ...d.data() });
        }
      }
    }

    return normalizeUserDashboard(
      uid,
      mergedUserDoc,
      Array.from(activitiesById.values()),
      achievementsList,
      {
        uid,
        email: current.email || '',
        displayName: current.displayName || '',
        photoURL: current.photoURL || ''
      }
    );
  } catch {
    throw new Error('Unable to load your synced profile right now.');
  }
}

async function ensureGoogleUserDoc(db, fsMod, user) {
  const cleanEmail = (user && user.email ? user.email : '').trim().toLowerCase();
  if (!cleanEmail) return;

  const emailDocRef = fsMod.doc(db, 'users', cleanEmail);
  const existing = await fsMod.getDoc(emailDocRef).catch(() => null);
  if (!existing || !existing.exists()) {
    await fsMod.setDoc(
      emailDocRef,
      {
        name: sanitizeText(user.displayName || 'Google User'),
        email: cleanEmail,
        profilePic: sanitizeImageUrl(user.photoURL || '') || null,
        created_at: new Date().toISOString()
      },
      { merge: true }
    ).catch(() => {});
  }
}

/**
 * Sign in with Google (matching GOT-App's Google Sign-In flow).
 */
export async function loginWithGoogle() {
  const ctx = await getFirebaseContext();
  if (!ctx) {
    throw new Error('Cloud authentication is not configured for this site.');
  }

  try {
    const provider = new ctx.authMod.GoogleAuthProvider();
    provider.addScope('profile');
    provider.addScope('email');

    let cred;
    try {
      cred = await ctx.authMod.signInWithPopup(ctx.auth, provider);
    } catch (popupErr) {
      if (
        popupErr &&
        (popupErr.code === 'auth/popup-blocked' ||
          popupErr.code === 'auth/operation-not-supported-in-this-environment')
      ) {
        try {
          sessionStorage.setItem('cursus_google_redirect', '1');
        } catch {
          // Ignore storage restrictions
        }
        await ctx.authMod.signInWithRedirect(ctx.auth, provider);
        return null;
      }
      throw popupErr;
    }
    const user = cred.user;
    await ensureGoogleUserDoc(ctx.db, ctx.fsMod, user);

    return {
      uid: user.uid,
      email: user.email || '',
      displayName: user.displayName || '',
      photoURL: user.photoURL || ''
    };
  } catch (err) {
    if (err && err.code === 'auth/popup-closed-by-user') {
      throw new Error('Google sign-in was cancelled.');
    }
    throw new Error('Google sign-in failed. Please try again.');
  }
}

/**
 * Sign in an existing user with email and password via Firebase Auth.
 */
export async function loginWithEmail(email, password) {
  const cleanEmail = sanitizeText(email).toLowerCase();
  if (!cleanEmail || !password) {
    throw new Error('Please enter both email and password.');
  }

  const ctx = await getFirebaseContext();
  if (!ctx) {
    throw new Error('Cloud authentication is not configured for this site.');
  }

  try {
    const cred = await ctx.authMod.signInWithEmailAndPassword(ctx.auth, cleanEmail, password);
    return {
      uid: cred.user.uid,
      email: cred.user.email || cleanEmail,
      displayName: cred.user.displayName || '',
      photoURL: cred.user.photoURL || ''
    };
  } catch {
    throw new Error('Invalid email or password.');
  }
}

/**
 * Register a new user with Firebase Auth and initialize their `users/{cleanEmail}` document
 * using the same schema as GOT-App.
 */
export async function registerWithEmail({ name, email, password, preferredActivities = [], units = 'KM' }) {
  const cleanName = sanitizeText(name);
  const cleanEmail = sanitizeText(email).toLowerCase();
  if (!cleanName || !cleanEmail || !password) {
    throw new Error('Please complete all required fields.');
  }

  const ctx = await getFirebaseContext();
  if (!ctx) {
    throw new Error('Cloud authentication is not configured for this site.');
  }

  try {
    const cred = await ctx.authMod.createUserWithEmailAndPassword(ctx.auth, cleanEmail, password);
    await ctx.authMod.updateProfile(cred.user, { displayName: cleanName });

    const initialDoc = {
      name: cleanName,
      email: cleanEmail,
      age: null,
      height: null,
      weight: null,
      country: null,
      sex: null,
      notifications: 1,
      location: 1,
      batterySaver: 0,
      profilePic: null,
      preferences: {
        activities: preferredActivities,
        units
      },
      created_at: new Date().toISOString()
    };

    await ctx.fsMod.setDoc(ctx.fsMod.doc(ctx.db, 'users', cleanEmail), initialDoc, { merge: true });
    return {
      uid: cred.user.uid,
      email: cleanEmail,
      displayName: cleanName
    };
  } catch {
    throw new Error('Could not create account. Please verify your details.');
  }
}

/**
 * Sign out the current Firebase Auth user.
 */
export async function logoutUser() {
  const ctx = await getFirebaseContext();
  if (ctx) {
    await ctx.authMod.signOut(ctx.auth);
  }
}

/**
 * Save a support inquiry backup to Firestore `support_messages` collection.
 */
export async function saveSupportMessage({ name, email, topic, message }) {
  const ctx = await getFirebaseContext();
  if (!ctx) {
    console.error('[Support] Firebase is not initialized; skipping Firestore backup.');
    return false;
  }

  try {
    const { db, fsMod } = ctx;
    await fsMod.addDoc(fsMod.collection(db, 'support_messages'), {
      name: sanitizeText(name),
      email: sanitizeText(email).toLowerCase(),
      topic: sanitizeText(topic),
      message: sanitizeText(message),
      createdAt: new Date().toISOString()
    });
    return true;
  } catch (err) {
    console.error('[Support] Firestore backup write failed:', err?.code || err?.message || err);
    return false;
  }
}
