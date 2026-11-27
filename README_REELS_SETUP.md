# GP Interiors Pondy — Static JSON Instagram Reels Integration Guide

This project uses a **100% static HTML5 + CSS3 + Vanilla JS + JSON** architecture (`data/reels.json`). There is **no Node.js server or database required**.

## Project Files Added / Updated
- `data/reels.json` — JSON list of Instagram Reels (`id`, `url`, `title`, `description`, `date`, `featured`, `published`)
- `update.html` & `updates/index.html` — Public **Updates** page (`/updates` and `/update.html`) displaying **Featured Reel**, **Latest Reels** (`3` columns desktop, `2` columns tablet, `1` column mobile), lazy-loaded embeds via `IntersectionObserver`, loading/fallback states, and pagination
- `css/reels-updates.css` & `js/reels-updates.js` — Showcase styling and official Instagram `embed.js` loader + fallback renderer
- `admin/index.html`, `admin/admin.css`, `admin/admin.js` — Protected JSON Reels Admin dashboard (`/admin`)
- `admin/admin-access.json` — Salted `PBKDF2-SHA256` passcode hash (zero plaintext password stored in JS/HTML)
- `admin/.htaccess.example` — Ready Apache/Hostinger server-level directory password config template

---

## 1. Running the Project Locally
Because browsers block `fetch('data/reels.json')` over raw `file://` URLs due to CORS security rules, serve the folder over HTTP using any simple static file server:
- **VS Code Live Server**: Right-click `update.html` -> **Open with Live Server**
- **Python static server** (if installed): `python -m http.server 8080`
- **XAMPP / WAMP / Laragon / Apache**: Copy folder to `htdocs` and open `http://localhost/gp_interior/updates/`

Open:
- Public Updates page: `http://localhost:<port>/updates/` or `http://localhost:<port>/update.html`
- Admin Panel: `http://localhost:<port>/admin/`

---

## 2. Opening & Using `/admin`
1. Open `/admin/` in your browser.
2. Enter your admin passcode (initial seeded passcode in `admin/admin-access.json`: `GPInteriors#2026`).
3. **Important — Change the Passcode Immediately Before Deploying Live:**
   - Inside the **Generate New Passcode Hash** card in `/admin`, enter a strong new passcode and click **Generate & Download `admin-access.json`**.
   - Replace `admin/admin-access.json` in your website files with the downloaded file.
4. **Adding a New Reel:**
   - Paste any public Instagram Reel URL (`https://www.instagram.com/reel/REEL_ID/`).
   - Enter Title, Description, Date, Published toggle, and optional Featured toggle.
   - Click **Preview Before Saving** (or **Load Official Embed**) to inspect the card and player first.
   - Click **Add Reel to JSON**.
5. **Managing Existing Reels:**
   - Drag and drop cards or click `▲` / `▼` to reorder.
   - Toggle **Publish / Unpublish**, **★ Featured**, **Edit**, or **Delete** with confirmation.
6. **Saving Changes Back to `data/reels.json`:**
   - **Desktop Chrome / Edge (Recommended):** Click **Connect `data/reels.json`**, select your `data/reels.json` file once, and click **Save to Connected File** — writes changes directly to the real JSON file on disk!
   - **Any Browser / Mobile:** Click **Download `reels.json`** (or **Copy JSON**) and upload the updated `reels.json` file into `data/reels.json` on your hosting.
   - *(Optional draft preview toggle writes to `localStorage` in your own browser only so you can preview `/updates` before uploading `data/reels.json`.)*

---

## 3. Security Setup on Static Hosting (Hostinger / Apache)
1. Static frontend JS alone cannot enforce server secrecy. Enable **Password Protect Directories** inside Hostinger hPanel for the `/admin` folder, **OR** rename `admin/.htaccess.example` to `admin/.htaccess` and generate an `.htpasswd` file stored **outside** `public_html`.
2. This prevents unauthorized visitors from loading `admin/index.html` or `admin/admin-access.json` while keeping the public site fast and static.

---

## 4. Instagram Integration Notes
- Only public Instagram **Reel URLs** (`/reel/...`) on `instagram.com` are accepted.
- Uses Instagram's official embed script (`https://www.instagram.com/embed.js`) loaded **once** and lazy-initialized via `IntersectionObserver`.
- No HTML scraping, video downloading, private APIs, or bypass techniques are used.
- Optional Meta oEmbed note: If you ever migrate to a server-side proxy using Meta's official Graph API `instagram_oembed` endpoint (with an approved Meta App Access Token), store that App Token strictly on a server backend via environment variables — never in frontend files. Currently, Instagram's official `embed.js` handles public embeds without needing API credentials, and private/unavailable/restricted Reels display a safe fallback card linking directly to Instagram.

---

## 5. Deploying Updates
Upload these folders/files to your hosting `public_html`:
- `data/reels.json`
- `update.html`, `updates/index.html`, `css/reels-updates.css`, `js/reels-updates.js`
- `admin/` (plus enable Password Protect Directory in hosting panel)
