# GP Interiors — Admin Panel Setup

- **Local Admin URL:** `http://127.0.0.1:5501/admin.html`
- **Live Admin URL:** `https://gpinterior.in/admin.html` (or `https://<username>.github.io/<repo>/admin.html`)
- **Email:** `gpinterior@admin.com`
- **Password:** `admin`

## Publishing Globally (GitHub Pages / All Devices)
Because this is a pure static JSON website (`data/reels.json` & `data/gallery.json`), edits without GitHub connected are saved only in your current browser (`Browser Only`).

To publish Updates & Gallery photos live for **all visitors, phones, and browsers**:
1. Click **Connect GitHub** in the top bar of `admin.html`.
2. Enter your GitHub `owner/repo`, branch (`main`), and a GitHub Personal Access Token (Fine-grained token with **Contents: Read and Write** permission on this repository).
3. Click **Connect & Sync** — from then on, every Add, Upload, Edit, Hide, Reorder, or Delete commits directly to your GitHub repository automatically.
