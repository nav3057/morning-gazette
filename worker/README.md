# Morning Gazette — House-Trial AI Proxy (Cloudflare Worker)

Stateless, free-tier Cloudflare Worker that safely sponsors **10 AI calls/user/day** (capped at **200 calls/day globally**) using your `GEMINI_API_KEY` without ever exposing the key to browsers.

## 2-Minute Setup (Once You Create a Free Cloudflare Account)

1. **Create the free KV namespace** (tracks anonymized daily counters):
   ```bash
   cd worker
   npx wrangler login
   npx wrangler kv namespace create MG_QUOTA
   ```
   Copy the returned `id` into `worker/wrangler.toml`.

2. **Add your Gemini API key as a Cloudflare Secret** (never committed):
   ```bash
   npx wrangler secret put GEMINI_API_KEY
   ```

3. **Deploy & connect to GitHub Pages (or your custom domain):**
   ```bash
   npx wrangler deploy
   ```
   Copy the deployed Worker URL (e.g. `https://morning-gazette-ai-proxy.<your-subdomain>.workers.dev`) and add it as a GitHub Repository Variable:
   - `GitHub Repo → Settings → Secrets and variables → Actions → Variables → New repository variable`
   - Name: `VITE_HOUSE_AI_PROXY_URL`
   - Value: your Worker URL

   *(Also add your future custom domain to `ALLOWED_ORIGINS` in `worker/wrangler.toml`.)*
