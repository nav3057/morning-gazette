const STORAGE_URL_KEY = "mg_target_url";
let lastAnalysis = null;
let activeGazetteTabId = null;

function getSafeTargetUrl(raw) {
  try {
    const u = new URL((raw || "").trim());
    if (u.protocol === "http:" || u.protocol === "https:") {
      return u.origin + u.pathname;
    }
  } catch {
    // ignore
  }
  return "https://nav3057.github.io/morning-gazette/";
}

function appendCheckChips(container, wrapEl, items, datasetKey, prefix = "") {
  container.innerHTML = "";
  if (items && items.length) {
    wrapEl.classList.remove("hidden");
    for (const item of items) {
      const val = typeof item === "string" ? item : item.val;
      const text = typeof item === "string" ? `${prefix}${item}` : item.label;
      const lbl = document.createElement("label");
      lbl.className = "chip-toggle";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = true;
      cb.dataset[datasetKey] = val;
      lbl.appendChild(cb);
      lbl.appendChild(document.createTextNode(text));
      container.appendChild(lbl);
    }
  } else {
    wrapEl.classList.add("hidden");
  }
}

function renderResults(res) {
  const receipt = document.getElementById("receipt");
  const resultsEl = document.getElementById("results");
  const domainsList = document.getElementById("domains-list");

  receipt.textContent = `Scanned ${res.scanned} items · Used ${res.kept} public visits · Stripped ${res.filtered} private/auth/banking URLs. Zero raw URLs will be sent.`;

  domainsList.innerHTML = "";
  if (!res.domains.length) {
    resultsEl.classList.add("hidden");
    receipt.textContent += " No matching editorial topics found in this window — try 90 days.";
    return;
  }

  for (const dom of res.domains) {
    const lbl = document.createElement("label");
    lbl.className = "chip-toggle";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = true;
    cb.dataset.domainId = dom.id;
    lbl.appendChild(cb);
    lbl.appendChild(document.createTextNode(`${dom.label} (${dom.count})`));
    domainsList.appendChild(lbl);
  }

  appendCheckChips(
    document.getElementById("entities-list"),
    document.getElementById("entities-wrap"),
    res.boost_entities,
    "entity"
  );
  appendCheckChips(
    document.getElementById("cities-list"),
    document.getElementById("cities-wrap"),
    (res.cities || []).map((c) => ({ val: c.name, label: `📍 ${c.name}` })),
    "cityName"
  );
  appendCheckChips(
    document.getElementById("alma-list"),
    document.getElementById("alma-wrap"),
    res.alma_mater || [],
    "almaMater",
    "🎓 "
  );
  appendCheckChips(
    document.getElementById("inst-list"),
    document.getElementById("inst-wrap"),
    res.past_institutions || [],
    "institution",
    "🏢 "
  );

  resultsEl.classList.remove("hidden");
}

function runScan() {
  const days = Number(document.getElementById("days-select").value || 30);
  const startTime = Date.now() - days * 24 * 60 * 60 * 1000;
  const receipt = document.getElementById("receipt");
  receipt.textContent = `Scanning last ${days} days locally…`;

  chrome.history.search({ text: "", startTime, maxResults: 3000 }, (items) => {
    lastAnalysis = window.GazetteHistoryAnalyzer.analyzeChromeHistoryItems(items || []);
    renderResults(lastAnalysis);
  });
}

document.addEventListener("DOMContentLoaded", () => {
  const urlInput = document.getElementById("target-url");
  const savedUrl = localStorage.getItem(STORAGE_URL_KEY);
  if (savedUrl) urlInput.value = savedUrl;

  // Auto-detect if user clicked the extension while already on Morning Gazette (localhost, LAN IP, or hosted)
  if (chrome.tabs && chrome.tabs.query) {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const cur = tabs && tabs[0];
      if (cur && cur.url) {
        const isGazetteTab =
          /morning-gazette/i.test(cur.url) ||
          /:\s*4173(\/|$)/.test(cur.url) ||
          /morning gazette/i.test(cur.title || "");
        if (isGazetteTab) {
          const clean = getSafeTargetUrl(cur.url);
          urlInput.value = clean;
          activeGazetteTabId = cur.id;
          localStorage.setItem(STORAGE_URL_KEY, clean);
        }
      }
    });
  }

  urlInput.addEventListener("change", () => {
    localStorage.setItem(STORAGE_URL_KEY, getSafeTargetUrl(urlInput.value));
    activeGazetteTabId = null;
  });

  document.getElementById("rescan-btn").addEventListener("click", runScan);
  document.getElementById("days-select").addEventListener("change", runScan);

  document.getElementById("send-btn").addEventListener("click", () => {
    if (!lastAnalysis) return;
    const targetBase = getSafeTargetUrl(urlInput.value);
    localStorage.setItem(STORAGE_URL_KEY, targetBase);

    const checkedDomains = new Set(
      Array.from(document.querySelectorAll("input[data-domain-id]:checked")).map(
        (el) => el.dataset.domainId
      )
    );
    const checkedEntities = Array.from(
      document.querySelectorAll("input[data-entity]:checked")
    ).map((el) => el.dataset.entity);
    const checkedCities = new Set(
      Array.from(document.querySelectorAll("input[data-city-name]:checked")).map(
        (el) => el.dataset.cityName
      )
    );
    const checkedAlma = Array.from(
      document.querySelectorAll("input[data-alma-mater]:checked")
    ).map((el) => el.dataset.almaMater);
    const checkedInsts = Array.from(
      document.querySelectorAll("input[data-institution]:checked")
    ).map((el) => el.dataset.institution);

    const payload = {
      v: 1,
      source: "chrome_extension",
      scanned: lastAnalysis.scanned,
      kept: lastAnalysis.kept,
      filtered: lastAnalysis.filtered,
      domains: lastAnalysis.domains
        .filter((d) => checkedDomains.has(d.id))
        .map(({ id, score, count }) => ({ id, score, count })),
      boost_entities: checkedEntities,
      tickers: lastAnalysis.tickers,
      cities: lastAnalysis.cities.filter((c) => checkedCities.has(c.name)),
      alma_mater: checkedAlma,
      past_institutions: checkedInsts,
    };

    const encoded = window.GazetteHistoryAnalyzer.encodeProfilePayload(payload);
    const destUrl = `${targetBase}#history_profile=${encoded}`;

    // If user is already on Morning Gazette, update that exact tab seamlessly!
    if (activeGazetteTabId !== null && chrome.tabs && chrome.tabs.update) {
      chrome.tabs.update(activeGazetteTabId, { url: destUrl }, () => window.close());
    } else {
      chrome.tabs.create({ url: destUrl });
    }
  });

  runScan();
});
