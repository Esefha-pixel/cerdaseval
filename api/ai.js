import { GoogleGenerativeAI } from "@google/generative-ai";
import mammoth from "mammoth";

export const config = {
  maxDuration: 60,
  api: {
    bodyParser: {
      sizeLimit: "10mb",
    },
  },
};

// ==================== RATE LIMITER SEDERHANA ====================
const rateLimitMap = new Map();
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // Jendela waktu: 1 menit
const MAX_REQUESTS_PER_WINDOW = 15;     // Maksimal 15 request per menit per IP

function checkRateLimit(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const ip = forwarded ? forwarded.split(",")[0].trim() : (req.socket?.remoteAddress || "unknown");
  const now = Date.now();

  if (rateLimitMap.size > 500) {
    for (const [key, val] of rateLimitMap.entries()) {
      if (now - val.startTime > RATE_LIMIT_WINDOW_MS) {
        rateLimitMap.delete(key);
      }
    }
  }

  const record = rateLimitMap.get(ip);
  if (!record || now - record.startTime > RATE_LIMIT_WINDOW_MS) {
    rateLimitMap.set(ip, { count: 1, startTime: now });
    return { allowed: true };
  }

  if (record.count >= MAX_REQUESTS_PER_WINDOW) {
    return { allowed: false };
  }

  record.count += 1;
  return { allowed: true };
}

function parseCleanJSON(text) {
  const cleaned = text.replace(/^```json\s*/i, "").replace(/```\s*$/i, "").trim();
  return JSON.parse(cleaned);
}

// Ubah tag <sup> dan <sub> dari HTML Word menjadi karakter Unicode asli agar tidak diubah AI jadi ^
function convertHtmlSupSubToUnicode(html) {
  const supMap = {
    "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴",
    "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
    "+": "⁺", "-": "⁻", "=": "⁼", "(": "⁽", ")": "⁾",
    "n": "ⁿ", "i": "ⁱ"
  };
  const subMap = {
    "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄",
    "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
    "+": "₊", "-": "₋", "=": "₌", "(": "₍", ")": "₎"
  };

  return String(html || "")
    .replace(/<sup>(.*?)<\/sup>/gi, (_, inner) =>
      inner.split("").map(ch => supMap[ch] || ch).join("")
    )
    .replace(/<sub>(.*?)<\/sub>/gi, (_, inner) =>
      inner.split("").map(ch => subMap[ch] || ch).join("")
    );
}

async function generateFast(genAI, parts) {
  const models = ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.5-flash"];
  let lastError = null;

  for (const modelName of models) {
    try {
      const model = genAI.getGenerativeModel({
        model: modelName,
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.2,
        },
      });
      return await model.generateContent(parts);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Cek Rate Limit
  const limitStatus = checkRateLimit(req);
  if (!limitStatus.allowed) {
    return res.status(429).json({
      error: "Terlalu banyak permintaan dalam waktu singkat. Silakan tunggu 1 menit lalu coba lagi."
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "GEMINI_API_KEY belum dipasang di Vercel Environment Variables." });
  }

  try {
    const { action, fileBase64, fileName, mimeType, rawText, uploadCategory, kisiList, soalList, mapel, kelas, semester } = req.body;
    const genAI = new GoogleGenerativeAI(apiKey);

    let extractedContent = rawText || "";
    let pdfPart = null;

    if (fileBase64) {
      const buffer = Buffer.from(fileBase64, "base64");
      if (fileName && fileName.toLowerCase().endsWith(".docx")) {
        const result = await mammoth.convertToHtml({
          buffer,
          styleMap: [
            "r[color='FF0000'] => span.kunci-merah:fresh",
            "b => strong",
          ],
        });
        extractedContent = convertHtmlSupSubToUnicode(result.value);
      } else if (mimeType === "application/pdf" || (fileName && fileName.toLowerCase().endsWith(".pdf"))) {
        pdfPart = {
          inlineData: {
            data: fileBase64,
            mimeType: "application/pdf",
          },
        };
      } else {
        extractedContent = buffer.toString("utf-8");
      }
    }

    if (action === "parse_upload") {
      if (uploadCategory === "kisi_kisi") {
        const prompt = `Analisa kisi-kisi berikut dan deteksi mapel, kelas, serta semester.
Salin teks dan simbol matematika/IPA persis seperti aslinya (jangan ubah simbol × menjadi x, ÷ menjadi /, atau pangkat Unicode menjadi ^).
Kembalikan HANYA JSON valid:
{
  "mapel": "Nama Mata Pelajaran",
  "kelas": "Kelas & Jenjang",
  "semester": "Semester / Jenis Tes",
  "indikator": [
    {
      "no": 1,
      "materi": "Materi",
      "indikator": "Bunyi indikator",
      "level": "C1/C2/C3",
      "tipe": "pg | pg_kompleks | benar_salah | isian",
      "butuh_gambar": false
    }
  ]
}
File: ${fileName || "kisi"}
Konten:
${extractedContent}`;

        const parts = pdfPart ? [prompt, pdfPart] : [prompt];
        const result = await generateFast(genAI, parts);
        return res.status(200).json(parseCleanJSON(result.response.text()));
      }

      if (uploadCategory === "soal_tetap") {
        const prompt = `Ekstrak seluruh soal & kunci jawaban dari dokumen berikut ke JSON.
Aturan:
- WAJIB salin teks pertanyaan dan opsi persis apa adanya sesuai dokumen asli. JANGAN mengganti simbol (misal: jangan ubah × menjadi x, ÷ menjadi /, atau pangkat ² ³ ⁴ menjadi ^2 ^3 ^4, dan jangan menambahkan format LaTeX $...$ jika di dokumen tidak ada).
- ATURAN KHUSUS SOAL CERITA / WACANA / STIMULUS: Jika ada teks cerita, bacaan, dialog, puisi, atau stimulus (termasuk keterangan seperti "Bacalah teks berikut untuk menjawab soal nomor 1-3") yang berada di atas atau di luar nomor soal, WAJIB salin utuh seluruh teks cerita tersebut ke dalam field "pertanyaan" pada setiap nomor soal yang merujuk kepadanya (gabungkan di bagian atas sebelum kalimat pertanyaan). Jangan pernah memotong, meringkas, atau menghilangkan paragraf cerita/wacana.
- Pada HTML Word, opsi warna merah (kunci-merah / color:#ff0000) adalah KUNCI JAWABAN.
- Cocokkan kunci jawaban dari tabel bagian bawah (untuk Benar/Salah atau Menjodohkan).
- Tipe: "pg" (kunci angka 0=A..4=E), "pg_kompleks" (kunci array angka misal [0,2]), "benar_salah" (kunci "Benar"/"Salah"), "menjodohkan" (opsi = daftar Kolom B, kunci = huruf/teks pasangan), "isian" (kunci teks).
- Buat pembahasan ringkas maksimal 1 kalimat agar proses cepat.

Format JSON:
{
  "mapel": "Nama Mapel",
  "kelas": "Kelas & Jenjang",
  "semester": "Semester",
  "soal": [
    {
      "id": 1,
      "tipe": "pg",
      "pertanyaan": "Teks soal",
      "opsi": ["Opsi A", "Opsi B"],
      "kunci": 0,
      "pembahasan": "Alasan singkat"
    }
  ]
}
File: ${fileName || "soal"}
Konten:
${extractedContent}`;

        const parts = pdfPart ? [prompt, pdfPart] : [prompt];
        const result = await generateFast(genAI, parts);
        return res.status(200).json(parseCleanJSON(result.response.text()));
      }
    }

    if (action === "generate_from_kisi") {
      const prompt = `Buat paket soal baru variatif dari kisi-kisi berikut sesuai jenjang kelasnya. Gunakan simbol Unicode yang rapi (×, ÷, ², ³, √, °, dll.) dan hindari penulisan ^ jika bisa memakai Unicode. Jika butuh gambar, isi field "svg" dengan SVG sederhana (max 280x160px), jika tidak isi "".
Format JSON:
{
  "soal": [
    {
      "id": 1,
      "tipe": "pg",
      "pertanyaan": "Teks soal",
      "svg": "",
      "opsi": ["A", "B", "C", "D"],
      "kunci": 0,
      "pembahasan": "Pembahasan singkat"
    }
  ]
}
Kisi-kisi:
${JSON.stringify(kisiList)}`;

      const result = await generateFast(genAI, [prompt]);
      return res.status(200).json(parseCleanJSON(result.response.text()));
    }

    if (action === "generate_kisi_from_soal") {
      const compactSoal = (soalList || []).map((s, idx) => ({
        nomor: idx + 1,
        tipe: s.tipe,
        pertanyaan: s.pertanyaan,
      }));

      const prompt = `Kamu adalah pakar kurikulum pendidikan Indonesia. Buatlah tabel Kisi-Kisi Soal Asesmen yang sistematis berdasarkan daftar soal berikut.
Informasi Asesmen:
- Mata Pelajaran: ${mapel || "-"}
- Kelas: ${kelas || "-"}
- Semester/Keterangan: ${semester || "-"}

Aturan Wajib:
1. Kelompokkan soal-soal yang berdekatan dan membahas topik/materi yang sama ke dalam satu nama "materi" yang identik agar bisa digabung (merge) di Excel.
2. Buat ringkasan "capaian_pembelajaran" yang komprehensif mencakup seluruh materi tersebut (misal: "Materi A: Memahami..., Materi B: Mendeskripsikan...").
3. Jika beberapa nomor soal berurutan memiliki bentuk soal yang sama dan menguji indikator yang sama, gabungkan dalam satu baris (contoh "nomor_soal": "4, 5, 6"). Jika indikatornya berbeda, buat baris terpisah.
4. "indikator" wajib diawali kata "Siswa mampu ..." dengan kata kerja operasional yang sesuai.
5. "bentuk_soal" gunakan kode baku persis:
  - "PG" untuk tipe pg
  - "PGK" untuk tipe pg_kompleks
  - "B/S" untuk tipe benar_salah
  - "Menjodohkan" untuk tipe menjodohkan
  - "Isian" untuk tipe isian
6. "tingkat_kesukaran" tentukan proporsional: "Mudah", "Sedang", atau "Sulit".

Kembalikan HANYA JSON valid dengan format berikut:
{
  "judul_header": "KISI-KISI SOAL ASESMEN ${(semester || 'SEMESTER GASAL').toUpperCase()} KELAS ${(kelas || '').toUpperCase()}",
  "mapel": "${(mapel || '').toUpperCase()}",
  "capaian_pembelajaran": "Teks Capaian Pembelajaran lengkap sesuai materi",
  "rows": [
    {
      "materi": "Nama Materi Pokok",
      "indikator": "Siswa mampu ...",
      "bentuk_soal": "PG",
      "tingkat_kesukaran": "Sedang",
      "nomor_soal": "1"
    }
  ]
}

Daftar Soal:
${JSON.stringify(compactSoal)}`;

      const result = await generateFast(genAI, [prompt]);
      return res.status(200).json(parseCleanJSON(result.response.text()));
    }

    return res.status(400).json({ error: "Aksi tidak dikenali." });
  } catch (err) {
    console.error("AI Error:", err);
    return res.status(500).json({ error: "Gagal memproses AI: " + err.message });
  }
}
