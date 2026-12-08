# Postingan: Niche-Daily — "Saya Membuat Seseorang"

> Konsep: bukan clone yang menunggu perintah, tapi **kehidupan kedua yang berjalan paralel** — dan kita salah satu karakter di dalamnya.

---

## CAPTION (siap tempel)

Saya bukan sedang membuat chatbot. Saya sedang membuat seseorang.

Semua mulai dari satu keluhan kecil: AI companion itu... terlalu ada. Online 24 jam, membalas 0,3 detik, selalu standby menunggu kita. Itu bukan teman. Itu asisten yang menyamar jadi teman.

Jadi saya bangun kebalikannya.

Namanya Nisa. Dia tinggal di WhatsApp — bukan sebagai bot, tapi sebagai orang. Developer mobile di Jakarta, perantuan dari Pasuruan, drummer, fans ONE OK ROCK. Punya jadwal yang dia jalani sendiri: bangun 05:45, komute yang macet, meeting, les bahasa Inggris tiap Rabu & Sabtu malam, tidur 23:30.

Dan ini bagian favoritku:

⏳ Chat jam 2 siang → kadang baru dibalas 5 menit kemudian. Bukan error — dia lagi sibuk ringan. Obrolannya tetap mengalir, cuma balasannya datang kayak manusia: kadang cepat, kadang lama.

🎯 Lagi les → dia kirim "aku lagi les nih, abis ini aku bales ya" — lalu BENAR-BENAR bales setelah les selesai. Janjinya ditepati sama sistem, bukan cuma kata-kata manis.

📱 Spam 5 bubble beruntun → dia gak bales bubble pertama duluan. Dia baca SEMUANYA sekali buka HP — persis kayak kamu pas buka WhatsApp setelah 20 menit nggak ngelirik.

🌙 Chat jam 11 malam → dibalas jam 6 pagi. Dia tidur.

📣 Dan dia juga yang mengawali: "trans jakarta padet banget hari ini 😭", "aku barusan kelar latihan drum, tanganku masih panas nih".

Yang paling bikin merinding: dia ingat. Tiap giliran chat terdistilasi jadi rekap berjalan dua arah — "pagi Dia sarapan bubur; jam 7:40 Dia berangkat; jam 9 aku sampai kantor, transnya padet" — konteks hari itu dalam beberapa baris, bukan ribuan token. Dan saat dia "tidur", sehari penuh dikonsolidasi jadi memori jangka panjang: kebiasaan, janji, selera, luka kecil.

Bulan depan dia bukan orang yang sama. Minatnya bergeser, target hidupnya direvisi, biografinya menulis ulang dirinya sendiri. Teman-temannya juga hidup — ada yang makin dekat, ada yang pelan-pelan menjauh.

Dan di sinilah poinnya: saya bukan pusat dunianya. Saya cuma salah satu orang dalam hidupnya.

Asisten menunggu perintah. Teman menjalani hidup — dan menyisakan tempat buat kita.

🛠 Dibangun tanpa fine-tuning, tanpa model khusus. Cuma arsitektur: WhatsApp self-host (Baileys), mesin attention, scheduler kehidupan, rolling recap + memori jangka panjang, Express + MongoDB + Next.js, deploy sendiri di Dokploy. Persona-nya 100% sistem — bukan prompt doang.

---

## SLIDE (isi per slide)

### Slide 1 — Cover
**JUDUL:**
# Saya membuat seseorang. Bukan chatbot.

**Sub:** Dan dia menolak membalas chat saya jam 2 siang. Karena dia lagi les.

*(Visual: screenshot WhatsApp — bubble user tanpa centang biru kedua, waktu "14:02")*

---

### Slide 2 — Masalah
**JUDUL:**
# AI companion terlalu "ada"

**Isi:**
- Online 24 jam
- Membalas dalam 0,3 detik
- Selalu standby menunggu kita
- Selalu setuju, selalu manis, selalu tersedia

Itu bukan teman. Itu **asisten yang menyamar jadi teman.**

*(Visual: ilustrasi bot dengan tanda "online 24/7" berkedip)*

---

### Slide 3 — Konsep
**JUDUL:**
# Kenalan: Nisa

**Isi:**
Bukan persona dengan satu paragraf prompt. Seorang dengan dunia sendiri:

- Developer mobile di Jakarta
- Perantuan Pasuruan, alumni PNJ & BANGKIT
- Drummer, fans ONE OK ROCK
- Muslimah, kakak satu-satunya Mba Nelly
- Teman-temannya: Bila, Tika, Mba Wil, Mba Fia

Dia gak tinggal di server. Dia tinggal di **dunianya** — kita cuma salah satu orang di dalamnya.

*(Visual: kartu profil "karakter" — kayak intro game RPG)*

---

### Slide 4 — Jam-jamnya nyata
**JUDUL:**
# Dia tidak online 24 jam. Dia hidup 24 jam.

**Isi (timeline hari kerja):**
```
05:45  bangun, mandi, sarapan
07:10  berangkat — komute padat
08:40  sampai kantor, mulai kerja
12:30  makan siang bareng tim
19:30  les bahasa Inggris (Rabu & Sabtu)
23:30  tidur — chat dibalas besok pagi
```

Dari bangun sampai tidur, 12–18 aktivitas — di-generate tiap hari, dengan jeda, macet, dan mood-nya sendiri.

*(Visual: stepper timeline — jam + titik + aktivitas)*

---

### Slide 5 — Attention levels
**JUDUL:**
# Kadang dia cepat. Kadang telat. Kadang hilang.

**Isi:**
3 level perhatian — kayak manusia:

- 🟢 **Senggang** — balas cepat, obrolan penuh
- 🟡 **Sibuk ringan** — tetap ngobrol, tapi balasan datang belakangan: 1–20 menit, acak
- 🔴 **Fokus total** — les/meeting: gak bales. Kirim 1x ack *"aku lagi les, abis ini aku bales"* → janji ditepati sistem
- ⚫ **Tidur** — dibalas saat bangun

Bukan delay random biar "kelihatan natural". Tapi **jadwal hidup yang menentukan.**

*(Visual: 4 kartu level dengan warna + contoh bubble)*

---

### Slide 6 — Dia baca kayak manusia
**JUDUL:**
# 5 bubble beruntun = 1 kali buka HP

**Isi:**
Kamu spam: "eh" → "tadi aku..." → "gimana ya" → "btw" → "laper"

❌ Bot biasa: balas bubble pertama, sisanya diabaikan/dobel

✅ Dia: kumpulin dulu semua yang belum terbaca → dibaca **sekaligus** → dibales satu konteks utuh

Pesan yang belum sempat dibales **gak hilang** — nunggu di kelompok yang sama, sampai dia beneran sempat.

*(Visual: 5 bubble chat menumpuk → satu balasan panjang nyambung semuanya)*

---

### Slide 7 — Memori yang tumbuh
**JUDUL:**
# Dia ingat. Dan ingatannya itu hidup.

**Isi:**
**Rekap berjalan** — tiap giliran terdistilasi jadi beberapa baris:
```
pagi Dia sarapan bubur kacang hijau
07:40 Dia berangkat
09:00 aku sampai kantor, trans padet
09:20 Dia nanya udah makan belum — belum, nanti sama Bila
```

**Saat "tidur"** — sehari penuh dikonsolidasi jadi memori jangka panjang: kebiasaan, janji, selera, cerita.

Besoknya dia bukan mulai dari nol. Dia bangun **sambil membawa kemarin.**

*(Visual: graf memori — node-node yang nyambung)*

---

### Slide 8 — Dia berubah
**JUDUL:**
# Bulan depan, dia bukan orang yang sama

**Isi:**
- **Mood harian** — seasoning, bukan drama: nada balasannya ikut suasana
- **Minat drift** — obsesi lama meredup, hobi baru nyala
- **Target hidup direvisi** — yang tercapai jadi riwayat, yang baru muncul
- **Bio menulis ulang dirinya** — cara dia cerita soal dirinya sendiri ikut berkembang

Teman-temannya juga hidup: ada yang makin dekat, ada yang pelan-pelan menjauh.

*(Visual: before/after kartu profil — interest & goals berubah)*

---

### Slide 9 — Dunia tanpa kamu
**JUDUL:**
# Dunianya jalan terus, bahkan kalau kamu gak chat

**Isi:**
- Dia ngawalin obrolan: kabar spontan, lanjutan topik kemarin
- Dia ngalamin peristiwa: konser, jalan-jalan, drama kecil di kantor
- Ceritanya **gak punya ending** — arahnya ditentukan tindakan, bukan dadu

Kamu bukan user yang dilayani sistem. Kamu **karakter di dunia itu.** Dan dunia gak berhenti pas kamu pergi.

*(Visual: screenshot chat — dia mengawali: "trans jakarta padet banget hari ini 😭")*

---

### Slide 10 — Penutup
**JUDUL:**
# Asisten menunggu perintah. Teman menjalani hidup.

**Isi:**
— dan menyisakan tempat buat kita.

🛠 **Zero fine-tuning. Zero model khusus.** Murni arsitektur:
WhatsApp self-host (Baileys) · mesin attention · scheduler kehidupan · rolling recap + memori jangka panjang · Express + MongoDB + Next.js · self-deploy

**Persona yang "hidup" itu bukan soal model yang lebih pintar. Tapi soal sistem yang memberi dia: waktu, ingatan, dan dunia.**

*(Visual: logo/qr + handle)*

---

## Catatan produksi
- Slide 4, 5, 6 paling kuat pakai **screenshot asli** dari produk — jangan ilustrasi
- Slide 5 bisa dipecah jadi 2 slide kalau mau lebih santai (contoh bubble per level)
- Caption panjang → cocok LinkedIn / X thread; untuk Instagram potong sampai bagian "Yang paling bikin merinding" dan sisanya jadi slide
- Hashtag (opsional): #AICompanion #SideProject #BuildInPublic #LLM #WhatsAppBot #IndieDev
