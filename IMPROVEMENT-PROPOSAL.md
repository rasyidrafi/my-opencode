# Usulan perbaikan dependensi eksternal dan submodule

Audit dilakukan pada **11 Desember 2026**. Temuan terpenting: ada versi upstream yang lebih baru, beberapa installer tidak memperbarui tool yang sudah ada, dan nomor versi paket Docklike saat ini menyesatkan. Belum ada script yang diubah atau submodule yang ditambahkan sebagai bagian dari audit ini.

Status paket mesin yang disebut di bawah adalah mesin `soy-wb`, bukan otomatis status laptop desktop pengguna.

## Fork dan source yang dimodifikasi

| Dependensi | Yang dipakai repo | Hasil cek upstream dan rekomendasi |
|---|---|---|
| [Docklike](https://github.com/rasyidrafi/xfce4-docklike-plugin) | Rilis fork `c848b9a`, dipasang oleh [desktop:setup](dot_config/desktop/install-taskbar-forks.sh). | Paket bernama `0.5.1+fork`, **tetapi source-nya menyatakan `0.4.3`**. Upstream sudah merilis [0.5.1](https://github.com/xfce-mirror/xfce4-docklike-plugin/releases/tag/xfce4-docklike-plugin-0.5.1). Port perubahan fork ke upstream baru dan perbaiki penomoran paket. Ini pekerjaan yang cukup besar: upstream juga sudah mengganti sistem build ke Meson. |
| [Whisker Menu](https://github.com/rasyidrafi/xfce4-whiskermenu-plugin) | Fork `ad86320`, dengan integrasi pin Docklike dan fallback launcher. | Upstream sudah punya [2.10.1](https://github.com/xfce-mirror/xfce4-whiskermenu-plugin/tags); fork berbeda dari tag tersebut. Perlu port dan tes integrasi bersama Docklike. |
| [Screenshooter](https://github.com/rasyidrafi/xfce4-screenshooter) | Source fork `1.11.1`, dengan perubahan untuk mengingat aksi screenshot. | Upstream sudah punya [1.11.4](https://github.com/xfce-mirror/xfce4-screenshooter/tags). Perlu periksa apakah perubahan kita masih diperlukan, lalu port jika masih perlu. |
| [XFCE Power Manager](https://github.com/rasyidrafi/xfce4-power-manager) | Paket `4.21.1-1+opencode7` dari submodule fork `external/xfce4-power-manager` (basis upstream master `ae06e5f2`); tidak ada lagi patch lokal di repo ini. | Selesai: fitur fork (label profil terbaca, inhibitor ringkas di menu) di-port ke upstream master dan dibangun sebagai paket Debian 13 dengan packaging di fork. Branch lama berbasis 4.20 diabadikan di branch remote `opencode-debian13-4.20.0-opencode6-archive`. |
| [Power Profiles Daemon](https://github.com/rasyidrafi/power-profiles-daemon) | Debian `0.30-1.1+opencode1`, plus [patch lokal](dot_config/desktop/power-patches/power-profiles-daemon.patch). | Tag upstream terbaru yang ditemukan adalah [0.30](https://gitlab.freedesktop.org/upower/power-profiles-daemon/-/tags), sama dengan versi dasar paket. |
| [Inbook X2 Audio](https://github.com/rasyidrafi/inbook-x2-audio) | Rilis `v1.0.0`, hanya untuk laptop dan kernel `6.12.118+deb13-amd64` yang cocok. | Tidak ada rilis fork yang lebih baru. Ini memodifikasi source Linux dan harus dibangun serta diuji untuk ABI kernel yang berbeda; tidak aman memilih rilis terbaru tanpa mencocokkan kernel. Kandidat submodule, bukan alasan untuk memasukkan seluruh repo kernel. |

Perbandingan GitHub menunjukkan selisih commit yang besar untuk sebagian fork karena riwayatnya bercabang. Angka itu **bukan bukti bahwa setiap commit belum diterapkan**; perlu review perubahan saat port. Khusus Whisker, dua commit terbaru pada branch utama upstream dibanding branch fork saat ini adalah pembaruan terjemahan, meskipun perbandingan dengan tag rilis tetap perlu ditinjau.

## Versi hardcoded di luar Mise

| Item | Keadaan dan versi lebih baru |
|---|---|
| Paket tiga fork taskbar | Version, tag, dan SHA-256 dipin di [installer](dot_config/desktop/install-taskbar-forks.sh). Versi fork terbaru yang ditemukan saat audit sesuai dengan yang dipin. |
| Paket power | Source fork submodule (XFCE Power Manager) dan Debian (power-profiles-daemon); versi custom, tag, dan checksum dipin di [build](dot_config/desktop/power-patches/build-debian-packages.sh) dan [installer](dot_config/desktop/power-patches/install-debian-packages.sh). Installer mempertahankan paket yang lebih baru. |
| XApp Status Plugin | [Setup](dot_config/desktop/setup.sh) memakai paket distro yang minimal `0.3.7`, atau fallback Mint **0.4.1**. Mint saat audit menyediakan **0.4.7**. Simulasi APT pada `soy-wb` berhasil, tetapi perilaku plugin tersebut belum diuji. Setup tidak meng-upgrade `0.4.1` hanya karena `0.4.7` tersedia. |
| Mint `nm-applet` | [Script](dot_config/desktop/configure-network-applet.sh) mengekstrak binary dari `1.34.0+mint3`, yang masih merupakan paket `network-manager-gnome` terbaru yang ditemukan pada direktori Mint tersebut. Binary dikelola terpisah dari paket Debian. |
| Inbook Audio | [Script](dot_config/desktop/install-inbook-audio.sh) mematok rilis dan ABI kernel. Pin ini harus tetap mempertimbangkan kecocokan kernel. |
| Tema, wallpaper, font | [Mint assets](dot_config/chrome-remote-desktop/mint-assets.sh) mematok arsip tema, `mint-artwork 1.9.3`, dan commit Google Fonts. Mint sudah menyediakan `mint-artwork 2.0.1`; perlu cek wallpaper yang digunakan masih tersedia sebelum mengganti. |
| Selkies checksum lama | [SHA256SUMS](dot_config/selkies/SHA256SUMS) masih mencantumkan `2.2.1`, tetapi [setup](dot_config/selkies/setup.sh) tidak membacanya: script sudah menemukan rilis terbaru **2.3.0** dan digest asset melalui GitHub. File checksum lama tampaknya tidak lagi dipakai. |

## Tool tanpa pin yang juga bisa tetap tertinggal

- [code-server:setup](dot_config/code-server/setup.mjs), [t3code:setup](dot_config/t3code/setup.mjs), dan [cua:setup](dot_config/cua/startup.sh) menggunakan installer resmi jika binary belum ada, tetapi tidak memeriksa pembaruan ketika sudah terpasang. Rilis code-server terbaru yang ditemukan adalah `v4.150.0`; belum dibandingkan dengan setiap mesin.
- [mpv:setup](dot_config/mpv/setup.mjs) mengambil ModernZ terbaru saat instalasi/perbaikan, tetapi keluar lebih awal bila file sudah ada. ModernZ terbaru yang ditemukan `v0.3.3`. Pengaturan ModernZ pengguna juga harus tetap dipertahankan saat update.
- `gcloud:setup`, `azcli:setup`, Docker, Chrome, Chrome Remote Desktop, dan banyak paket XFCE memakai paket distro atau installer resmi tanpa pin versi eksplisit, tetapi umumnya setup hanya memasang yang belum ada atau memakai `--no-upgrade`. Update yang sudah terpasang saat ini bergantung pada mekanisme paket masing-masing.
- `dsh:setup` memperbarui DSH melalui npm, tetapi [bridge ACP](dot_config/dsh/setup.mjs) tidak diperbarui bila profil sudah dianggap terkonfigurasi.
- `agy:setup`, `zcode:setup`, dan `selkies:setup` sudah menemukan versi terbaru dan membandingkannya dengan instalasi. `muse:setup` menjalankan installer resmi setiap kali. Codex dan OpenCode sudah menggunakan pemeriksaan npm.

## Usulan submodule dan urutan kerja

Enam repo pada tabel pertama adalah kandidat submodule, dengan commit submodule menunjuk source yang benar-benar dipakai untuk membuat rilis. Untuk dua paket power, perlu memilih **satu source of truth**: saat ini ada fork *dan* patch di repo ini, sedangkan builder mengambil source Debian lalu menerapkan patch lokal. Mengubahnya menjadi submodule tanpa menyelesaikan duplikasi itu belum membuat build lebih jelas.

1. Port dan uji Docklike ke upstream terbaru, lalu Whisker dan Screenshooter; terbitkan paket baru dengan nomor versi yang mencerminkan source.
2. Tambahkan submodule untuk keenam repo, perbarui aturan `.chezmoiignore`, dan tentukan bagaimana clone/CI menginisialisasi submodule.
3. Buat pemeriksaan rilis untuk paket fork berdasarkan **asset, distro, arsitektur, versi dan checksum**. Pertahankan kemampuan memasang rilis terverifikasi; `latest` saja tidak menjamin paket cocok.
4. Tambahkan pemeriksaan update untuk code-server, T3 Code, Cua, ModernZ dan bridge DSH; untuk paket distro, tentukan apakah `setup` memang harus meng-upgrade atau hanya melaporkan update.

Sebagai catatan khusus `soy-wb`, saat diperiksa mesin itu masih memiliki Docklike `22a56a1` dan XApp `0.3.6`; audit ini tidak memasang atau memperbarui paket di sana.
