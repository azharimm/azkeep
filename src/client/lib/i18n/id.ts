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
  'nav.phaseBadge': 'Phase 1 · Spike data & auth',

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
    'Phase 1 membuktikan alur data dari ujung ke ujung: Google OIDC, sinkron dengan retry idempoten, salinan konflik, cache baca IndexedDB per pengguna, dan draf pemulihan. UI workspace lengkap menyusul di Phase 2.',
  'hero.ctaFoundation': 'Lihat yang sudah siap',
  'hero.ctaNext': 'Yang terverifikasi di Phase 1',
  'hero.visualAria': 'Pratinjau kartu catatan AzKeep di shell fondasi',
  'hero.noteTitle': 'Belanja akhir pekan',
  'hero.item1': 'Biji kopi 250g',
  'hero.item2': 'Susu oat',
  'hero.offlineTitle': 'Offline · hanya baca',
  'hero.syncedTitle': 'Tersinkron ke server',
  'hero.previewTag': 'Contoh status · UI workspace di Phase 2',
  'hero.googleNote': 'Tidak mengakses Google Keep. Login hanya memakai scope profil dasar (openid, email, profile).',
  'hero.offlineNote': 'Login pertama perlu internet. Saat offline, akun yang sudah punya cache di perangkat ini hanya bisa dibaca.',

  'features.heading': 'Inti data teruji, siap untuk workspace',
  'features.stackTitle': 'Satu proyek, satu deploy',
  'features.stackText':
    'TanStack Start merender shell, Hono menangani auth dan sinkron di Worker yang sama, dan D1 menyimpan catatan, sesi, ledger idempotensi, tombstone, serta cron housekeeping harian.',
  'features.brandTitle': 'Token desain, bukan tebakan',
  'features.brandText':
    'Brand amber hangat, permukaan terang dan gelap, enam warna catatan, Plus Jakarta Sans, dan JetBrains Mono diambil langsung dari mockup yang disetujui.',
  'features.contractsTitle': 'Batas bersama, lebih sedikit kejutan',
  'features.contractsText':
    'Batas beta, validasi Zod, hitungan kuota UTF-8, dan cek tautan aman ada di satu modul bersama untuk browser dan server. Test Phase 1 menguji API dan mesin pemulihan klien bersama-sama.',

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
  'foundation.eyebrow': 'Progres Phase 1',
  'stats.colorsValue': '6',
  'stats.colorsLabel': 'Warna kartu',
  'stats.languagesValue': 'EN · ID',
  'stats.languagesLabel': 'Bahasa antarmuka',
  'stats.notesValue': '2.000',
  'stats.notesLabel': 'Catatan per akun (beta)',
  'stats.bytesValue': '20 MiB',
  'stats.bytesLabel': 'Data teks terstruktur per akun',
  'foundation.heading': 'Yang sudah siap sekarang',
  'foundation.lead': 'Pemeriksaan singkat dan jujur atas spike data dan auth; UI workspace lengkap adalah fase berikutnya.',
  'foundation.doneTitle': 'Spike Phase 1 terverifikasi',
  'foundation.doneBadge': 'Teruji',
  'foundation.nextBadge': 'Phase 2',
  'foundation.done1': 'Google OpenID Connect (authorization code + PKCE) dengan identitas issuer/sub, validasi token ketat, rotasi sesi, CSRF, dan rate limit.',
  'foundation.done2': 'Endpoint catatan, checklist, label, dan sinkron dengan idempotensi operation_id, cek base_revision, salinan konflik, dan batas beta.',
  'foundation.done3': 'Tombstone dan retensi 30 hari lewat housekeeping: sampah kedaluwarsa, tombstone, sesi, dan ledger dibersihkan cron harian.',
  'foundation.done4': 'Cache IndexedDB per pengguna (notes_cache, labels_cache, sync_state, recovery_drafts) dengan BroadcastChannel dan pembersihan akun saat logout.',
  'foundation.done5': 'Controller autosave: kunci baca-saja offline, draf pemulihan, cek revisi saat tersambung lagi, penjaga respons basi, dan penanganan salinan konflik.',
  'foundation.done6': 'Test API + klien otomatis untuk F01, F02, F05, F06, F07, F08, dan F13, termasuk idempotensi retry jaringan dan isolasi reauth akun berbeda.',
  'foundation.nextTitle': 'Berikutnya di Phase 2',
  'foundation.next1': 'Layar login dan UI workspace yang tersambung ke API sesi dan catatan Phase 1.',
  'foundation.next2': 'Editor catatan dan checklist dengan autosave ber-debounce, label, pencarian, dan filter.',
  'foundation.next3': 'Permukaan resolusi konflik dan tinjauan draf pemulihan di atas controller klien yang sudah teruji.',
  'foundation.next4': 'Audit copy EN/ID dan aksesibilitas untuk seluruh layar interaktif.',
  'footer.license': 'AzKeep · open source MIT',
  'footer.note': 'Spike data dan auth Phase 1 selesai di level API dan pustaka klien. Tidak ada login palsu atau simulasi simpan di sini: layar login dan workspace sungguhan hadir di Phase 2.',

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
  'notFound.body': 'Phase 1 menghadirkan API auth/sinkron dan pustaka data klien; layar workspace hadir di Phase 2.',
  'notFound.cta': 'Kembali ke ringkasan',
  'common.retry': 'Coba lagi',
  'common.downloadJson': 'Unduh JSON',
  'common.copy': 'Salin',
  'common.close': 'Tutup',
} satisfies Record<TranslationKey, string>
