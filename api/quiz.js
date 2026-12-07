import { getDb, sendJson, normalizeIdentity, getSubmissionDocId } from "../lib/firebase.js";
import { publicMeta, sanitizeItem } from "../lib/quiz-core.js";

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

function validTime(iso) {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? null : ms;
}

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
    const { action, id, pin, nama, kelas } = req.body || {};

    // Jam server saja (tanpa akses database), dipakai klien untuk mengoreksi jam perangkat yang salah
    if (action === "time") {
      return sendJson(res, 200, { server_time: new Date().toISOString() });
    }

    if (typeof id !== "string" || !ID_RE.test(id)) {
      return sendJson(res, 400, { error: "ID paket soal tidak valid." });
    }

    const db = getDb();
    const snap = await db.collection("assessments").doc(id).get();
    if (!snap.exists) return sendJson(res, 404, { error: "Paket soal tidak ditemukan." });
    const a = snap.data();
    const now = Date.now();

    // Info ringan tanpa soal: dipakai halaman masuk & polling perpanjangan waktu
    if (action === "info") {
      return sendJson(res, 200, { assessment: publicMeta(id, a), server_time: new Date(now).toISOString() });
    }

    // Mulai ujian: semua pemeriksaan dilakukan di server, soal dikirim TANPA kunci
    if (action === "start") {
      if (!a.aktif) return sendJson(res, 403, { error: "Paket soal sudah dinonaktifkan oleh pengajar." });
      if (a.tipe !== "soal_tetap") return sendJson(res, 400, { error: "Tipe paket ini tidak dilayani endpoint ini." });

      const namaClean = String(nama || "").trim();
      const kelasClean = String(kelas || "").trim();
      if (!namaClean || !kelasClean || namaClean.length > 100 || kelasClean.length > 100) {
        return sendJson(res, 400, { error: "Harap isi Nama Lengkap dan Kelas dengan benar." });
      }

      const startMs = validTime(a.start_time);
      const endMs = validTime(a.end_time);
      if (startMs && now < startMs) return sendJson(res, 403, { error: "Ujian belum dimulai." });
      if (endMs && now > endMs) return sendJson(res, 403, { error: "Waktu pengerjaan untuk paket soal ini sudah habis." });

      if (!classAllowed(a.allowed_classes, kelasClean)) {
        return sendJson(res, 403, { error: "Kelas tidak termasuk dalam daftar peserta paket ini." });
      }

      if (a.pin_akses) {
        const given = String(pin || "").trim().toUpperCase();
        if (given !== String(a.pin_akses).trim().toUpperCase()) {
          return sendJson(res, 401, { error: "Token / PIN ujian tidak sesuai!" });
        }
      }

      if (a.one_attempt) {
        const sub = await db.collection("submissions").doc(getSubmissionDocId(id, namaClean, kelasClean)).get();
        if (sub.exists) {
          return sendJson(res, 409, {
            code: "already_submitted",
            error: `Peserta atas nama "${namaClean}" (${kelasClean}) sudah tercatat mengirimkan jawaban pada ujian ini. Pengiriman ganda tidak diizinkan.`,
          });
        }
      }

      const items = (Array.isArray(a.items) ? a.items : []).map(sanitizeItem);
      return sendJson(res, 200, {
        items,
        end_time: a.end_time || "",
        server_time: new Date(now).toISOString(),
      });
    }

    return sendJson(res, 400, { error: "Aksi tidak dikenali." });
  } catch (err) {
    console.error("quiz API error:", err);
    return sendJson(res, 500, { error: "Terjadi gangguan pada server. Coba lagi sebentar." });
  }
}
