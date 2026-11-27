# GP Interiors Pondy — Static JSON Instagram Updates (Reels & Posts)

Pure static **HTML5 + CSS3 + Vanilla JS + `data/reels.json`** — no Node.js server required.

## Admin Panel URL & Login
- **Local Server (VS Code Live Server / XAMPP / Python):**
  - Open: `http://localhost:<PORT>/admin/` (for example `http://127.0.0.1:5500/admin/`)
- **Live Hosting (e.g., `gpinterior.in`):**
  - Open: `https://gpinterior.in/admin/`
- **Initial Admin Passcode:** `GPInteriors#2026`
  *(Change it anytime from the **Change Admin Passcode** card at the bottom of `/admin` and replace `admin/admin-access.json`.)*

## How It Works
1. Open `/admin/` and unlock with your passcode.
2. Paste any public Instagram **Reel** (`https://www.instagram.com/reel/...`) or **Post** (`https://www.instagram.com/p/...`) URL.
3. Click **Save & Publish**.
   - **Newest-First Ordering:** Every newly added Reel or Post is inserted at `#1` (`sortOrder: 1`, top of the list and Updates page), pushing older items down (`#2`, `#3`...), even when multiple items share the same date (`createdAt` timestamp tracks exact order). Drag-and-drop or `▲` / `▼` reorders cleanly anytime.
   - Changes sync immediately to `/updates/` / `update.html` in your browser preview.
   - On desktop Chrome/Edge, click **Connect & Auto-Save `data/reels.json`** once to automatically overwrite the real `data/reels.json` file on disk every time you save/edit/delete/reorder. Or click **Download `reels.json`** to upload into `data/reels.json` on your web server.
4. On `/updates/` (`update.html`), visitors see:
   - Mixed Instagram-style grid (`All` tab by default, showing both Posts and Reels in exact upload order)
   - Filter buttons: **All**, **Reels**, **Posts**
   - Responsive columns: Desktop `3`, Tablet `2`, Mobile `1`.

## Server-Level Production Protection
Enable Hostinger **Password Protect Directories** for `/admin/`, or rename [admin/.htaccess.example](admin/.htaccess.example) to `.htaccess` with an `.htpasswd` file outside `public_html`.
