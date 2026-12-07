import { getDb, sendJson, normalizeIdentity, getSubmissionDocId } from "../lib/firebase.js";
import { cleanAnswers, gradeSubmission } from "../lib/quiz-core.js";

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const TOKEN_RE = /^[A-Za-z0-9-]{8,64}$/;
// Toleransi setelah end_time: jeda acak, retry, dan selisih jam perangkat siswa.
const GRACE_MS = (Number(process.env.SUBMIT_GRACE_SECONDS) || 600) * 1000;
const ALREADY_EXISTS = 6; // kode gRPC Firestore

function classAllowed(allowedClasses, kelas) {
  const list = String(allowedClasses || "")
    .split(",")
    .map((s) => normalizeIdentity(s))
    .filter(Boolean);
  if (list.length === 0) return true;
  return list.includes(normalizeIdentity(kelas));
}

export default async function handler(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" });

  try {
    const { assessmentId, nama, kelas, answers, token } = req.body || {};
    if (typeof assessmentId !== "string" || !ID_RE.test(assessmentId)) {
      return sendJson(res, 400, { error: "ID paket soal tidak valid." });
    }
    const namaClean = String(nama || "").trim();
    const kelasClean = String(kelas || "").trim();
    if (!namaClean || !kelasClean || namaClean.length > 100 || kelasClean.length > 100) {
      return sendJson(res, 400, { error: "Nama dan kelas peserta tidak valid." });
    }

    const db = getDb();
    const snap = await db.collection("assessments").doc(assessmentId).get();
    if (!snap.exists) return sendJson(res, 404, { error: "Paket soal tidak ditemukan." });
    const a = snap.data();
    if (a.tipe !== "soal_tetap") return sendJson(res, 400, { error: "Tipe paket ini tidak dilayani endpoint ini." });

    // Sengaja TIDAK memeriksa a.aktif: guru boleh menutup tautan sementara siswa masih mengerjakan.
    const endMs = a.end_time ? new Date(a.end_time).getTime() : NaN;
    if (!Number.isNaN(endMs) && Date.now() > endMs + GRACE_MS) {
      return sendJson(res, 403, { code: "closed", error: "Waktu pengiriman jawaban sudah ditutup. Hubungi pengajar." });
    }
    if (!classAllowed(a.allowed_classes, kelasClean)) {
      return sendJson(res, 403, { error: "Kelas tidak termasuk dalam daftar peserta paket ini." });
    }

    const items = Array.isArray(a.items) ? a.items : [];
    if (items.length === 0) return sendJson(res, 400, { error: "Paket soal belum berisi butir soal." });

    const { skor, detail } = gradeSubmission(items, cleanAnswers(answers, items.length));

    const payload = {
      assessment_id: assessmentId,
      mapel: a.mapel || "",
      kelas_soal: a.kelas || "",
      tipe: a.tipe,
      owner_username: a.owner_username || "esefha",
      owner_sekolah: a.owner_sekolah || "",
      nama_siswa: namaClean,
      kelas_siswa: kelasClean,
      skor,
      detail,
      submitted_at: new Date().toISOString(),
      graded_by: "server",
    };

    const col = db.collection("submissions");
    let ref;
    if (a.one_attempt) {
      ref = col.doc(getSubmissionDocId(assessmentId, namaClean, kelasClean));
    } else if (typeof token === "string" && TOKEN_RE.test(token)) {
      // Token per sesi pengerjaan: kiriman ulang/ganda dari sesi yang sama tidak menambah baris baru
      ref = col.doc(`${assessmentId}__s__${token}`);
    } else {
      ref = col.doc();
    }

    try {
      await ref.create(payload);
    } catch (err) {
      if (err && err.code === ALREADY_EXISTS) {
        return sendJson(res, 409, {
          code: "already_submitted",
          error: `Jawaban atas nama "${namaClean}" (${kelasClean}) sudah pernah masuk ke sistem sebelumnya.`,
        });
      }
      throw err;
    }

    // Skor sengaja tidak dikembalikan ke siswa (sama seperti halaman "Terima Kasih" sebelumnya)
    return sendJson(res, 200, { ok: true });
  } catch (err) {
    console.error("submit API error:", err);
    return sendJson(res, 500, { error: "Terjadi gangguan pada server. Coba lagi sebentar." });
  }
}
