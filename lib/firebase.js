import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

// Isi environment variable FIREBASE_SERVICE_ACCOUNT dengan seluruh isi file JSON service account
// (Firebase Console > Project settings > Service accounts > Generate new private key).
export function getDb() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT belum dipasang di Vercel Environment Variables.");
    const sa = JSON.parse(raw);
    if (sa.private_key) sa.private_key = sa.private_key.replace(/\\n/g, "\n");
    initializeApp({ credential: cert(sa) });
  }
  return getFirestore();
}

export function sendJson(res, status, body) {
  res.setHeader("Cache-Control", "no-store");
  return res.status(status).json(body);
}

// Harus identik dengan normalizeIdentity & getSubmissionDocId di index.html
export function normalizeIdentity(str) {
  return String(str || "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function getSubmissionDocId(assessmentId, nama, kelas) {
  const safeName = normalizeIdentity(nama).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const safeClass = normalizeIdentity(kelas).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return `${assessmentId}__${safeName}__${safeClass}`;
}
