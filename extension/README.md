# Morning Gazette — Private History Sync (Chrome Extension)

A tiny, open-source Manifest V3 Chrome extension that scans your recent browsing history **100% locally inside your browser**, strips banking/auth/email/shopping/localhost URLs, and sends **only an anonymized interest, location, alma mater & institution summary** to your Morning Gazette tab.

### Privacy Guarantees
- Requests **only** `history` + `activeTab` (no `<all_urls>`, no background scripts, no analytics, no remote servers).
- Only runs when you click the extension icon.
- **Zero raw URLs** ever leave the extension popup — only compact aggregated domain scores, focus entities, locations, alma mater, and institution names are passed via `#history_profile=...`.
- Automatically detects if you are already viewing Morning Gazette (on `localhost`, LAN IP like `192.168.0.20:4173`, or hosted) and updates that tab in place!

### Install Once (20 Seconds)
1. Open `chrome://extensions` in Chrome, Brave, or Arc.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped `morning-gazette-chrome-extension/` (or repo `extension/`) folder.
4. Click the extension icon, review/uncheck anything you like, and click **Send Interests to Morning Gazette →**.
