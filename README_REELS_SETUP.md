# GP Interiors — Admin Panel Setup (PHP + JSON)

- **Local PHP URL (XAMPP):** `http://localhost/gp_interior/admin.html` (or `C:\xampp\php\php.exe -S 127.0.0.1:8000` -> `http://127.0.0.1:8000/admin.html`)
- **Live Admin URL:** `https://gpinterior.in/admin.html`
- **Email:** `gpinterior@admin.com`
- **Password:** `admin`

## How Storage Works (No Database)
- All data is stored in JSON files (`data/reels.json` and `data/gallery.json`).
- `admin/api.php` handles secure session login, image uploads (`images/update_post/` and `images/gallery/`), and atomic JSON file updates.
- Ensure `data/`, `images/gallery/`, and `images/update_post/` are writable by PHP on your server.

## Navigation
- **Updates:** Add Instagram Reels, Instagram Posts, `8x10` Poster images, Facebook, YouTube, or Social links, and share individual Reel/Post links directly via WhatsApp, Facebook, X, LinkedIn, or Copy.
- **Gallery:** Upload single or multiple interior photos by category, edit, reorder, or hide photos.
- **Live Site:** Positioned directly below Gallery in the sidebar to open the live public website (`index.html`).
