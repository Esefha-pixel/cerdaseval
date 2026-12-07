// Logika murni (tanpa Firebase) agar mudah diuji. Penilaian di sini identik dengan submitQuiz() lama di index.html.

// Penyeragaman nama kelas: huruf besar, pemisah apa pun (spasi . _ - /) jadi satu spasi,
// awalan "Kelas"/"Kls" dibuang. Contoh: "x-a", "X.A", " x  a ", "Kelas X A" -> "X A".
// HARUS identik dengan rapikanKelas() di index.html.
export function rapikanKelas(str) {
  return String(str ?? "")
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[\s._\-\u2013\u2014\/\\]+/g, " ")
    .trim()
    .replace(/^(KELAS|KLS)\s+/, "");
}

// Kosong = semua kelas diizinkan. Perbandingan memakai bentuk yang sudah diseragamkan.
export function classAllowed(allowedClasses, kelas) {
  const list = String(allowedClasses || "")
    .split(",")
    .map((s) => rapikanKelas(s))
    .filter(Boolean);
  if (list.length === 0) return true;
  return list.includes(rapikanKelas(kelas));
}

const SECRET_KEYS = new Set(["kunci", "pembahasan", "kunci_jawaban", "jawaban_benar", "answer", "explanation"]);
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

// Buang semua field rahasia dari satu butir soal sebelum dikirim ke siswa
export function sanitizeItem(item) {
  const out = {};
  for (const [k, v] of Object.entries(item || {})) {
    if (!SECRET_KEYS.has(k)) out[k] = v;
  }
  return out;
}

// Metadata paket yang aman dilihat siapa saja (tanpa pin_akses dan tanpa kunci)
export function publicMeta(id, a) {
  const meta = {
    id,
    aktif: Boolean(a.aktif),
    tipe: a.tipe || "",
    mapel: a.mapel || "",
    kelas: a.kelas || "",
    semester: a.semester || "",
    owner_username: a.owner_username || "",
    owner_name: a.owner_name || "",
    owner_sekolah: a.owner_sekolah || "",
    start_time: a.start_time || "",
    end_time: a.end_time || "",
    allowed_classes: a.allowed_classes || "",
    one_attempt: Boolean(a.one_attempt),
    has_pin: Boolean(a.pin_akses),
    jumlah_soal: Array.isArray(a.items) ? a.items.length : 0,
  };
  // Paket kisi_kisi berisi daftar indikator (tanpa kunci jawaban) yang memang dibutuhkan klien
  if (a.tipe === "kisi_kisi") meta.items = a.items || [];
  return meta;
}

// Rapikan jawaban dari klien: hanya indeks valid, tipe data yang dikenal, panjang dibatasi
export function cleanAnswers(raw, count) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (let i = 0; i < count; i++) {
    const v = raw[i] ?? raw[String(i)];
    if (typeof v === "string") {
      const s = v.slice(0, 500);
      if (s !== "") out[i] = s;
    } else if (typeof v === "number" && Number.isFinite(v)) {
      out[i] = v;
    } else if (Array.isArray(v)) {
      const arr = v.slice(0, 12).map(Number).filter((n) => Number.isFinite(n));
      if (arr.length) out[i] = arr;
    }
  }
  return out;
}

function formatOptionText(q, val) {
  if (val === undefined || val === null || val === "") return "(Kosong)";
  if (q.tipe === "pg" && Array.isArray(q.opsi)) {
    const idx = Number(val);
    return q.opsi[idx] ? `${LETTERS[idx] || idx + 1}. ${q.opsi[idx]}` : String(val);
  }
  if (q.tipe === "pg_kompleks" && Array.isArray(val) && Array.isArray(q.opsi)) {
    return val.map((i) => (q.opsi[Number(i)] ? `${LETTERS[Number(i)]}. ${q.opsi[Number(i)]}` : i)).join("; ");
  }
  if (q.tipe === "menjodohkan" && Array.isArray(q.opsi)) {
    const strVal = String(val).trim();
    const letterMatch = strVal.toUpperCase().match(/^([A-Z])(?:\s*-\s*(.*))?$/);
    if (letterMatch) {
      const letter = letterMatch[1];
      const idx = LETTERS.indexOf(letter);
      if (idx > -1 && q.opsi[idx]) {
        const optClean = String(q.opsi[idx]).replace(/^[A-Z]\s*[\.\-\)]\s*/i, "");
        return `${letter} - ${optClean}`;
      }
    }
    const foundIdx = q.opsi.findIndex((o) => String(o).toLowerCase() === strVal.toLowerCase());
    if (foundIdx > -1) return `${LETTERS[foundIdx] || foundIdx + 1} - ${q.opsi[foundIdx]}`;
  }
  return String(val);
}

function extractLetter(q, str) {
  const s = String(str ?? "").trim();
  if (/^\d+$/.test(s)) return LETTERS[Number(s)] || s;
  const m = s.toUpperCase().match(/^([A-Z])(?:\b|\s*[\.\-\)])/);
  if (m) return m[1];
  if (Array.isArray(q.opsi)) {
    const norm = s.toLowerCase();
    const idx = q.opsi.findIndex((o) => {
      const clean = String(o).replace(/^[A-Z]\s*[\.\-\)]\s*/i, "").trim().toLowerCase();
      return clean === norm || String(o).trim().toLowerCase() === norm;
    });
    if (idx > -1) return LETTERS[idx] || String(idx + 1);
  }
  return s.toUpperCase();
}

export function isAnswerCorrect(q, ans) {
  if (q.tipe === "pg") {
    return ans !== undefined && Number(ans) === Number(q.kunci);
  }
  if (q.tipe === "pg_kompleks") {
    const kunciArr = Array.isArray(q.kunci) ? q.kunci.map(Number).sort() : [];
    const ansArr = Array.isArray(ans) ? ans.map(Number).sort() : [];
    return JSON.stringify(kunciArr) === JSON.stringify(ansArr);
  }
  if (q.tipe === "benar_salah") {
    return String(ans || "").toLowerCase() === String(q.kunci || "").toLowerCase();
  }
  if (q.tipe === "menjodohkan") {
    const k = extractLetter(q, q.kunci);
    const a = extractLetter(q, ans);
    return Boolean(a) && a === k;
  }
  if (q.tipe === "isian") {
    const normAns = String(ans ?? "").trim().toLowerCase().replace(/\s+/g, " ");
    const normKey = String(q.kunci ?? "").trim().toLowerCase().replace(/\s+/g, " ");
    return Boolean(normAns) && normAns === normKey;
  }
  return false;
}

// Nilai seluruh jawaban dengan kunci dari server. Hasilnya berbentuk sama dengan yang disimpan klien dulu.
export function gradeSubmission(items, answers) {
  const count = items.length;
  const maxPerQuestion = count > 0 ? 100 / count : 0;
  let totalPoint = 0;
  const detail = [];

  items.forEach((q, idx) => {
    const ans = answers[idx];
    const correct = isAnswerCorrect(q, ans);
    if (correct) totalPoint += maxPerQuestion;
    detail.push({
      no: idx + 1,
      pertanyaan: q.pertanyaan ?? "",
      jawaban_siswa: formatOptionText(q, ans),
      kunci: formatOptionText(q, q.kunci),
      pembahasan: q.pembahasan || "",
      benar: correct,
    });
  });

  return { skor: Math.round(totalPoint * 10) / 10, detail };
}
