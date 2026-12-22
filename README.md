# rick.exe — ASCII Studio

Client-side Image & Video ASCII Art Studio + Python CLI (`ascii_media.py`).

## Keeping the Repo Private + Website Public
1. Create a **Private** repository on GitHub (e.g. `ascii-studio`) and push the files in this folder:
   ```bash
   git init
   git add .
   git commit -m "Initial commit"
   git branch -M main
   git remote add origin https://github.com/riCk97306/<your-private-repo>.git
   git push -u origin main
   ```
2. **To publish the website publicly from a Private repo**:
   - **Option A (GitHub Pro / Team / Enterprise)**: Go to **Settings → Pages → Build and deployment → Source: GitHub Actions** (uses `.github/workflows/pages.yml`), then set Pages visibility to **Public**.
   - **Option B (Free — Cloudflare Pages or Vercel)**: Connect your **Private** GitHub repo directly in Cloudflare Pages or Vercel (zero build command, output directory `/`) and it publishes a free public `https://` site automatically while keeping your code private.
