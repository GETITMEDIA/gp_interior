# GP Interiors Pondy — Static JSON Instagram Updates (Reels & Posts)

Pure static **HTML5 + CSS3 + Vanilla JS + `data/reels.json`** — no Node.js server required.

## Admin Panel URL & Login
- **Local Server (VS Code Live Server):**
  - Open: `http://127.0.0.1:5501/admin/` (or `http://localhost:<PORT>/admin/`)
- **Live Hosting (e.g., `gpinterior.in`):**
  - Open: `https://gpinterior.in/admin/`
- **Admin Email:** `gpinterior@admin.com`
- **Admin Password:** `admin`
  *(Use **Update Admin Password** inside `/admin` to rotate credentials anytime and replace `admin/admin-access.json`.)*

## How It Works
1. Open `/admin/` and sign in with `gpinterior@admin.com` and password `admin`.
2. Paste any **Instagram Reel/Post**, **Facebook**, **YouTube**, or **website URL** and click **Save & Publish** — the exact URL is preserved and opens cleanly when visitors click its card on Updates.
   - **Newest-First Ordering:** Every newly added Reel or Post is inserted at `#1` (`sortOrder: 1`, top of the list and Updates page), pushing older items down (`#2`, `#3`...), even when multiple items share the same date (`createdAt` timestamp tracks exact order). Drag-and-drop or `▲` / `▼` reorders cleanly anytime.
   - Changes sync immediately to `/updates/` / `update.html` in your browser preview.
   - On desktop Chrome/Edge, click **Connect & Auto-Save `data/reels.json`** once to automatically overwrite the real `data/reels.json` file on disk every time you save/edit/delete/reorder. Or click **Download `reels.json`** to upload into `data/reels.json` on your web server.
4. On `/updates/` (`update.html`), visitors see:
   - Mixed Instagram-style grid (`All` tab by default, showing both Posts and Reels in exact upload order)
   - Filter buttons: **All**, **Reels**, **Posts**
   - Responsive columns: Desktop `3`, Tablet `2`, Mobile `1`.

## Server-Level Production Protection
Enable Hostinger **Password Protect Directories** for `/admin/`, or rename [admin/.htaccess.example](admin/.htaccess.example) to `.htaccess` with an `.htpasswd` file outside `public_html`.
