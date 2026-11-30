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

function parseCleanJSON(text) {
  const cleaned = text.replace(/^```json\s*/i, "").replace(/```\s*$/i, "").trim();
  return JSON.parse(cleaned);
}

async function generateFast(genAI, parts) {
  const models = ["gemini-3.8-flash-lite", "gemini-3.8-flash", "gemini-2.5-flash-lite"];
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

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "GEMINI_API_KEY belum dipasang di Vercel Environment Variables." });
  }

  try {
    const { action, fileBase64, fileName, mimeType, rawText, uploadCategory, kisiList } = req.body;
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

    if (action === "parse_upload") {
      if (uploadCategory === "kisi_kisi") {
        const prompt = `Analisa kisi-kisi berikut dan deteksi mapel, kelas, serta semester.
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
      const prompt = `Buat paket soal baru variatif dari kisi-kisi berikut sesuai jenjang kelasnya. Jika butuh gambar, isi field "svg" dengan SVG sederhana (max 280x160px), jika tidak isi "".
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

    return res.status(400).json({ error: "Aksi tidak dikenali." });
  } catch (err) {
    console.error("AI Error:", err);
    return res.status(500).json({ error: "Gagal memproses AI: " + err.message });
  }
}
