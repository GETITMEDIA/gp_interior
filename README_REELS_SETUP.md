# GP Interiors Pondy — Studio Admin CMS (Updates & Design Gallery)

Pure static **HTML5 + CSS3 + Vanilla JS + JSON (`data/reels.json` & `data/gallery.json`)** — no Node.js server required.

## Admin Panel URL & Login
- **Local Server (VS Code Live Server):**
  - Open: `http://127.0.0.1:5501/admin/` (or `http://localhost:<PORT>/admin/`)
- **Live Hosting (e.g., `gpinterior.in`):**
  - Open: `https://gpinterior.in/admin/`
- **Admin Email:** `gpinterior@admin.com`
- **Admin Password:** `admin`
  *(Rotate credentials anytime inside **Security & Tools** in `/admin/` and replace `admin/admin-access.json`.)*

## Key Capabilities
1. **Updates Feed Manager (`data/reels.json`):**
   - **Strict Post vs Reel Separation:** Choose **Post Only**, **Reel Only**, or **Auto Detect** when adding Instagram links, or upload Poster photos directly into Posts — items strictly stay in their assigned section (`Posts` vs `Reels`) on `update.html` and `/updates/`.
   - Supports Instagram Reels, Instagram Posts, Posters, YouTube, Facebook, and external website URLs — preserving exact URLs without stripping parameters.
   - Newest upload appears at `#1` (top of page). Drag-and-drop or `▲` / `▼` reorders cleanly.
2. **Design Gallery Uploader (`data/gallery.json` & `gallery.html`):**
   - Drag & drop or browse single/multiple `.jpg`, `.png`, or `.webp` photos directly in **Gallery Upload**.
   - Auto-optimizes images, lets you assign interior categories (`Modular Kitchen`, `Wardrobe`, `TV Unit`, `Pooja Room`, `Bedroom`, `Doors & Windows`, `False Ceiling`), edit titles, toggle visibility, and reorder cards.
3. **Publish & Export Center:**
   - **Browser Live Sync:** Edits reflect immediately on `update.html` and `gallery.html` in the same browser.
   - **Connect Site Folder (Chrome/Edge Desktop):** Select the website folder once to auto-save `data/reels.json`, `data/gallery.json`, and newly uploaded images (`images/gallery/` & `images/update_post/`) directly on disk.
   - **Manual Export:** Download `reels.json` or `gallery.json` anytime for hosting upload.

## Server-Level Production Protection
Enable Hostinger **Password Protect Directories** for `/admin/`, or rename [admin/.htaccess.example](admin/.htaccess.example) to `.htaccess` with an `.htpasswd` file outside `public_html`.
