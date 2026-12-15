import type { TranslationKey } from './en'

/** Bahasa Indonesia. Tingkat kunci wajib sama persis dengan `en.ts`. */
export const id = {
  // Aplikasi & metadata
  'app.name': 'AzKeep',
  'app.tagline': 'Tulis sekarang, temukan lagi nanti.',
  'meta.title': 'AzKeep — Tulis sekarang, temukan lagi nanti.',
  'meta.description':
    'Catatan cepat dan checklist pribadi dengan status simpan serta sinkron yang jelas. Open source dengan lisensi MIT.',
  'nav.skip': 'Lompat ke konten',
  'nav.overview': 'Ringkasan',
  'nav.palette': 'Warna',
  'nav.next': 'Berikutnya',
  'nav.phaseBadge': 'Phase 0 · Fondasi',

  // Preferensi
  'theme.label': 'Tema',
  'theme.light': 'Terang',
  'theme.dark': 'Gelap',
  'theme.system': 'Sistem',
  'lang.label': 'Bahasa antarmuka',
  'lang.en': 'EN',
  'lang.id': 'ID',

  // Shell fondasi
  'hero.eyebrow': 'Catatan & checklist pribadi · PWA',
  'hero.title': 'Tulis sekarang, temukan lagi nanti.',
  'hero.lead':
    'Fondasi AzKeep sudah berdiri: kontrak data, batas kuota, dan bahasa visual yang sama dari HP sampai server. Login dan catatan langsung menyusul di Phase 1.',
  'hero.ctaFoundation': 'Lihat yang sudah siap',
  'hero.ctaNext': 'Cakupan Phase 1',
  'hero.visualAria': 'Pratinjau kartu catatan AzKeep di shell fondasi',
  'hero.noteTitle': 'Belanja akhir pekan',
  'hero.item1': 'Biji kopi 250g',
  'hero.item2': 'Susu oat',
  'hero.offlineTitle': 'Offline · hanya baca',
  'hero.syncedTitle': 'Tersinkron ke server',
  'hero.previewTag': 'Contoh status · hadir di Phase 1',
  'hero.googleNote': 'Tidak mengakses Google Keep. Login hanya memakai scope profil dasar (openid, email, profile).',
  'hero.offlineNote': 'Login pertama perlu internet. Saat offline, akun yang sudah punya cache di perangkat ini hanya bisa dibaca.',

  'features.heading': 'Satu fondasi kuat, sebelum fiturnya menyusul',
  'features.stackTitle': 'Satu proyek, satu deploy',
  'features.stackText':
    'TanStack Start merender shell, Hono menangani /api di Cloudflare Worker yang sama, dan D1 plus Cron harian sudah tersambung sejak hari pertama.',
  'features.brandTitle': 'Token desain, bukan tebakan',
  'features.brandText':
    'Brand amber hangat, permukaan terang dan gelap, enam warna catatan, Plus Jakarta Sans, dan JetBrains Mono diambil langsung dari mockup yang disetujui.',
  'features.contractsTitle': 'Batas bersama, lebih sedikit kejutan',
  'features.contractsText':
    'Batas beta, validasi Zod, hitungan kuota UTF-8, dan cek tautan aman ada di satu modul bersama untuk browser dan server.',

  // Palet
  'palette.eyebrow': 'Warna kartu',
  'palette.heading': 'Enam warna yang nyaman di kedua tema',
  'palette.lead': 'Ketuk salah satu warna untuk melihat contoh kartunya. Semua pasangan warna diatur untuk Terang dan Gelap, bukan inversi otomatis.',
  'palette.default': 'Default',
  'palette.sand': 'Pasir',
  'palette.sage': 'Sage',
  'palette.sky': 'Langit',
  'palette.lavender': 'Lavender',
  'palette.rose': 'Mawar',
  'palette.previewTitle': 'Belanja akhir pekan',
  'palette.previewBody': 'Biji kopi 250g · Susu oat · Roti tawar',
  'palette.previewLabel': 'Belanja',
  'palette.selected': 'Warna dipilih: {color}',

  // Kesiapan
  'foundation.eyebrow': 'Progres Phase 0',
  'stats.colorsValue': '6',
  'stats.colorsLabel': 'Warna kartu',
  'stats.languagesValue': 'EN · ID',
  'stats.languagesLabel': 'Bahasa antarmuka',
  'stats.notesValue': '2.000',
  'stats.notesLabel': 'Catatan per akun (beta)',
  'stats.bytesValue': '20 MiB',
  'stats.bytesLabel': 'Data teks terstruktur per akun',
  'foundation.heading': 'Yang sudah siap sekarang',
  'foundation.lead': 'Pemeriksaan singkat dan jujur atas fondasi sebelum login dan sinkronisasi dibangun di atasnya.',
  'foundation.doneTitle': 'Fondasi tersedia',
  'foundation.doneBadge': 'Siap',
  'foundation.nextBadge': 'Phase 1',
  'foundation.done1': 'Repo MIT dengan Bun, TanStack Start, Hono, Tailwind, shadcn/ui, Lucide, dan Zod.',
  'foundation.done2': 'Config Cloudflare Worker dengan binding D1, migrasi awal, dan Cron harian.',
  'foundation.done3': 'Token mockup, font, SVG brand, dan set ikon Lucide sudah diport secara lokal.',
  'foundation.done4': 'Batas beta bersama, schema catatan/checklist/label/ekspor/sync, dan kalkulator kuota UTF-8.',
  'foundation.done5': 'Deteksi tautan aman http/https dan normalisasi teks biasa.',
  'foundation.done6': 'Shell / aktif dengan preferensi Terang, Gelap, Sistem, dan EN/ID.',
  'foundation.nextTitle': 'Berikutnya di Phase 1',
  'foundation.next1': 'Login Google OpenID Connect dengan state, nonce, PKCE ketat, dan isolasi pemilik data.',
  'foundation.next2': 'Buat, ubah, dan hapus wajib online dengan cek revisi serta salinan konflik yang aman.',
  'foundation.next3': 'Cache baca offline per user ID dan draf pemulihan lokal saat koneksi putus.',
  'foundation.next4': 'Uji otomatis auth, sync, dan konflik sebelum UI workspace lengkap.',
  'footer.license': 'AzKeep · open source MIT',
  'footer.note': 'Shell fondasi Phase 0. Tidak ada login palsu atau simulasi simpan di sini: semuanya menyusul bersama implementasi Phase 1 yang sesungguhnya.',

  // Kosakata status sync (dipakai mulai Phase 1)
  'status.saving': 'Menyimpan…',
  'status.synced': 'Tersinkron',
  'status.syncing': 'Menyinkronkan…',
  'status.offlineReadOnly': 'Offline · hanya baca',
  'status.reauthRequired': 'Perlu login ulang',
  'status.saveFailedDraftSaved': 'Gagal menyimpan · draf diamankan',
  'status.conflictSaved': 'Salinan konflik diamankan',

  // Kerangka auth (Phase 1)
  'auth.googleCta': 'Lanjutkan dengan Google',
  'auth.googleScope': 'Hanya scope profil dasar: openid, email, profile. Tanpa akses Keep, Drive, atau Gmail.',
  'auth.firstLoginOnline': 'Login pertama membutuhkan koneksi internet.',
  'auth.cancelledTitle': 'Login dibatalkan',
  'auth.cancelledBody': 'Tidak ada sesi yang dibuat. Silakan coba lagi kapan pun kamu siap.',
  'auth.reauthTitle': 'Login ulang',
  'auth.reauthBody': 'Draf pemulihan tetap di perangkat ini dan tidak pernah dikirim ke akun yang berbeda.',

  // Error & aksi umum
  'error.network': 'Server tidak dapat dijangkau. Draf pemulihan masih aman di perangkat ini.',
  'error.generic': 'Terjadi kendala. Silakan coba lagi.',
  'error.quotaTitle': 'Batas beta tercapai',
  'error.quotaBody': 'Perubahan ini melewati batas beta. Unduh draf sebelum mengosongkan ruang.',
  'notFound.eyebrow': '404',
  'notFound.title': 'Halaman ini belum tersedia',
  'notFound.body': 'Phase 0 baru menghadirkan shell fondasi di /. Catatan, login, dan pengaturan menyusul di fase berikutnya.',
  'notFound.cta': 'Kembali ke fondasi',
  'common.retry': 'Coba lagi',
  'common.downloadJson': 'Unduh JSON',
  'common.copy': 'Salin',
  'common.close': 'Tutup',
} satisfies Record<TranslationKey, string>
