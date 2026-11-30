import { GoogleGenerativeAI } from "@google/generative-ai";
import mammoth from "mammoth";

export const config = {
  api: {
    bodyParser: {
      sizeLimit: "10mb",
    },
  },
};

function parseCleanJSON(text) {
  const cleaned = text.replace(/^```json\s*/i, "").replace(/```\s*$/i, "").trim();
  return JSON.parse(cleaned);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "GEMINI_API_KEY belum dipasang di Vercel Environment Variables." });
  }

  try {
    const { action, fileBase64, fileName, mimeType, rawText, uploadCategory, kisiList } = req.body;
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      model: "gemini-3.8-flash",
      generationConfig: { responseMimeType: "application/json" },
    });

    // 1. EKSTRAK TEKS / HTML DARI FILE (.docx / .pdf / teks)
    let extractedContent = rawText || "";
    let pdfPart = null;

    if (fileBase64) {
      const buffer = Buffer.from(fileBase64, "base64");
      if (fileName && fileName.toLowerCase().endsWith(".docx")) {
        // Menggunakan convertToHtml agar warna teks merah (kunci jawaban) tetap terbaca!
        const result = await mammoth.convertToHtml({
          buffer,
          styleMap: [
            "r[color='FF0000'] => span.kunci-merah:fresh",
            "b => strong",
          ],
        });
        extractedContent = result.value;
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

    // 2. AKSI: PARSE UPLOAD (KISI-KISI ATAU SOAL SIAP PAKAI)
    if (action === "parse_upload") {
      if (uploadCategory === "kisi_kisi") {
        const prompt = `Kamu adalah pakar evaluasi pendidikan Indonesia. Analisa dokumen kisi-kisi berikut dan deteksi otomatis mata pelajaran, jenjang/kelas, serta kategori semester/tes.
Ekstrak setiap indikator soal ke dalam JSON dengan format persis berikut:
{
  "mapel": "Nama Mata Pelajaran",
  "kelas": "Kelas & Jenjang (misal: Kelas II SD/MI atau Kelas X SMK)",
  "semester": "Semester / Jenis Tes (misal: SAS Ganjil)",
  "indikator": [
    {
      "no": 1,
      "materi": "Nama materi",
      "indikator": "Bunyi indikator soal lengkap",
      "level": "C1 / C2 / C3",
      "tipe": "pg | pg_kompleks | benar_salah | isian",
      "butuh_gambar": true
    }
  ]
}
Nama file: ${fileName || "input_teks"}
Konten dokumen:
${extractedContent}`;

        const parts = pdfPart ? [prompt, pdfPart] : [prompt];
        const result = await model.generateContent(parts);
        return res.status(200).json(parseCleanJSON(result.response.text()));
      }

      if (uploadCategory === "soal_tetap") {
        const prompt = `Kamu adalah pakar ekstraksi naskah ujian. Ekstrak SELURUH soal beserta kunci jawaban dari dokumen berikut.
PERHATIAN PENTING:
1. Pada dokumen HTML dari Word, opsi jawaban yang diberi warna merah (misal style="color:#ff0000" atau tag merah atau ditebalkan khusus) adalah KUNCI JAWABAN.
2. Jika kunci jawaban diletakkan di tabel bagian bawah dokumen (seperti pada soal Benar/Salah atau Menjodohkan), cocokan dengan nomor soal yang sesuai!
3. Identifikasi tipe tiap soal secara akurat:
   - "pg": Pilihan Ganda biasa (1 jawaban benar, simpan kunci dalam index angka 0=A, 1=B, 2=C, 3=D, 4=E).
   - "pg_kompleks": Pilihan Ganda Kompleks (lebih dari 1 jawaban benar, simpan kunci dalam array index angka, misal [0, 2, 4]).
   - "benar_salah": Pernyataan Benar atau Salah (kunci: "Benar" atau "Salah").
   - "menjodohkan": Soal menjodohkan (opsi berisi daftar pilihan Kolom B, kunci berisi huruf/teks pasangan yang benar).
   - "isian": Isian singkat (kunci berisi teks jawaban singkat).

Kembalikan HANYA JSON dengan struktur berikut:
{
  "mapel": "Nama Mata Pelajaran (tebak dari nama file atau isi soal)",
  "kelas": "Kelas & Jenjang (misal: Kelas X SMK)",
  "semester": "Semester / Jenis Tes",
  "soal": [
    {
      "id": 1,
      "tipe": "pg | pg_kompleks | benar_salah | menjodohkan | isian",
      "pertanyaan": "Teks pertanyaan lengkap",
      "opsi": ["Teks opsi A", "Teks opsi B", "..."],
      "kunci": 0,
      "pembahasan": "Penjelasan singkat mengapa jawaban tersebut benar"
    }
  ]
}
Nama file: ${fileName || "naskah_soal"}
Konten dokumen:
${extractedContent}`;

        const parts = pdfPart ? [prompt, pdfPart] : [prompt];
        const result = await model.generateContent(parts);
        return res.status(200).json(parseCleanJSON(result.response.text()));
      }
    }

    // 3. AKSI: GENERATE SOAL BARU DARI KISI-KISI
    if (action === "generate_from_kisi") {
      const prompt = `Buatkan paket soal baru yang segar, variatif, dan tidak monoton berdasarkan daftar indikator kisi-kisi berikut.
Gunakan bahasa yang sesuai dengan jenjang kelasnya. Jika indikator menyebutkan gambar (seperti bangun datar, balok satuan, posisi benda, pola gambar), buatkan kode SVG sederhana yang bersih dan jelas (lebar max 280px, tinggi max 160px) pada field "svg".

Kembalikan HANYA JSON dengan format:
{
  "soal": [
    {
      "id": 1,
      "tipe": "pg | pg_kompleks | benar_salah | isian",
      "pertanyaan": "Teks soal baru",
      "svg": "<svg ...>...</svg> atau kosongkan string jika tidak butuh gambar",
      "opsi": ["Opsi A", "Opsi B", "Opsi C", "Opsi D"],
      "kunci": 0,
      "pembahasan": "Pembahasan singkat"
    }
  ]
}
Data Kisi-Kisi:
${JSON.stringify(kisiList)}`;

      const result = await model.generateContent(prompt);
      return res.status(200).json(parseCleanJSON(result.response.text()));
    }

    return res.status(400).json({ error: "Aksi tidak dikenali." });
  } catch (err) {
    console.error("AI Error:", err);
    return res.status(500).json({ error: "Gagal memproses AI: " + err.message });
  }
}
