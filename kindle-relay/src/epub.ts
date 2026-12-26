import { resolveCitations } from "./compiler.js";
import type { Edition, EditionArticle, EditionSection } from "./types.js";
import { safeHttpUrl } from "./validate.js";

// Strip forbidden XML 1.0 control characters and non-characters
const XML_CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffe\uffff]/g;

function stripLoneSurrogates(str: string): string {
  let out = "";
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += str[i] + str[i + 1];
        i += 1;
      }
      // else drop lone high surrogate
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // drop lone low surrogate
    } else {
      out += str[i];
    }
  }
  return out;
}

export function escapeXml(val: unknown): string {
  return stripLoneSurrogates(String(val ?? ""))
    .replace(XML_CTRL_RE, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const EPUB_CSS = `
body {
  font-family: "Bookerly", Georgia, "Palatino Linotype", serif;
  font-size: 0.96em;
  line-height: 1.4;
  margin: 0;
  padding: 0.4em;
  color: #000000;
}
a { color: #000000; text-decoration: none; }
a.ul { text-decoration: underline; }
.page-break { page-break-before: always; }
.nav-bar {
  width: 100%;
  border-collapse: collapse;
  border-bottom: 1.5px solid #000000;
  margin-bottom: 0.5em;
  font-family: Helvetica, Arial, sans-serif;
  font-size: 0.72em;
  font-weight: bold;
  text-transform: uppercase;
}
.nav-right { text-align: right; }
.masthead {
  border-top: 3px solid #000000;
  border-bottom: 1.5px solid #000000;
  padding: 0.35em 0;
  margin-bottom: 0.5em;
  text-align: center;
}
.m-title { font-size: 1.45em; font-weight: bold; letter-spacing: 0.05em; margin: 0; }
.m-date {
  font-family: Helvetica, Arial, sans-serif;
  font-size: 0.72em;
  font-weight: bold;
  text-transform: uppercase;
  margin: 0.2em 0 0 0;
}
.verify-box {
  border: 2.5px solid #000000;
  padding: 0.55em;
  margin: 0.5em 0 0.7em 0;
  text-align: center;
}
.verify-code {
  font-family: "Courier New", Courier, monospace;
  font-size: 1.65em;
  font-weight: bold;
  letter-spacing: 0.18em;
  margin: 0.25em 0;
}
.kicker {
  font-family: Helvetica, Arial, sans-serif;
  font-size: 0.72em;
  font-weight: bold;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  margin: 0 0 0.2em 0;
}
.badge {
  display: inline-block;
  border: 1px solid #000000;
  padding: 0.05em 0.3em;
  font-family: Helvetica, Arial, sans-serif;
  font-size: 0.68em;
  font-weight: bold;
  text-transform: uppercase;
  margin-right: 0.3em;
}
.headline { font-size: 1.25em; font-weight: bold; line-height: 1.18; margin: 0 0 0.35em 0; }
.body-p { margin: 0 0 0.55em 0; text-align: justify; }
.why-box {
  border-left: 3px solid #000000;
  padding-left: 0.55em;
  margin: 0.35em 0 0.5em 0;
  font-family: Helvetica, Arial, sans-serif;
  font-size: 0.78em;
}
.grid-table { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 0.4em; }
.grid-cell { width: 50%; border: 1.5px solid #000000; vertical-align: top; padding: 0.45em; }
.card-title { font-weight: bold; font-size: 0.96em; margin: 0.15em 0 0.25em 0; }
.card-hook { font-size: 0.84em; margin: 0; }
.info-box { border: 1.5px solid #000000; padding: 0.45em; margin-bottom: 0.45em; font-size: 0.86em; }
.cite-ref { font-family: Helvetica, Arial, sans-serif; font-size: 0.78em; font-weight: bold; text-decoration: underline; }
.sources-cited { margin-top: 0.7em; border-top: 1px solid #000000; padding-top: 0.4em; font-size: 0.78em; }
.footer-note { margin-top: 0.9em; border-top: 1px solid #000000; padding-top: 0.35em; font-family: Helvetica, Arial, sans-serif; font-size: 0.7em; }
`;

export interface BuildEpubOptions {
  verifyCode?: string;
  readerId?: string;
  /** Distinguishes verification doc vs scheduled daily vs manual send-now so Kindle never deduplicates/overwrites them */
  mode?: "verify" | "daily" | "manual";
  /** Optional unique delivery ID (used for manual send-now editions on the same date) */
  deliveryId?: string;
  unsubscribeUrl?: string;
  now?: Date;
}

function safeSlug(raw: string): string {
  const cleaned = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return cleaned || "section";
}

function xhtmlWrap(title: string, body: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeXml(title)}</title>
  <link rel="stylesheet" type="text/css" href="style.css" />
</head>
<body>
${body}
</body>
</html>`;
}

function renderCitedHtml(
  paragraphs: string[],
  edition: Edition,
  currentSlug?: string
): { bodyHtml: string; sourcesHtml: string } {
  const { paragraphs: parsed, references } = resolveCitations(paragraphs, edition, currentSlug);

  const bodyHtml = parsed
    .map((p) => {
      const inner = p.segments
        .map((seg) => {
          if (seg.type === "text") return escapeXml(seg.text);
          const targetSlug = safeSlug(seg.slug || "");
          const curSlug = currentSlug ? safeSlug(currentSlug) : "";
          const href =
            curSlug && curSlug === targetSlug
              ? `#art-${seg.index}`
              : `sec_${escapeXml(targetSlug)}.xhtml#art-${seg.index}`;
          return ` <a class="cite-ref" href="${href}">${escapeXml(seg.text)}</a>`;
        })
        .join("");
      return `<p class="body-p">${inner.trim()}</p>`;
    })
    .join("\n");

  const sourcesHtml =
    references.length > 0
      ? `<div class="sources-cited">
          <p class="kicker">Sources Cited</p>
          ${references
            .map((r) => {
              const targetSlug = safeSlug(r.slug);
              const curSlug = currentSlug ? safeSlug(currentSlug) : "";
              const href =
                curSlug && curSlug === targetSlug
                  ? `#art-${r.index}`
                  : `sec_${escapeXml(targetSlug)}.xhtml#art-${r.index}`;
              return `<p>[${r.citeNum}] <a class="ul" href="${href}">${escapeXml(r.article.box_headline)}</a> &#8212; ${escapeXml(r.article.source)}</p>`;
            })
            .join("\n")}
        </div>`
      : "";

  return { bodyHtml, sourcesHtml };
}

function renderFrontXhtml(edition: Edition, options: BuildEpubOptions): string {
  const { bodyHtml, sourcesHtml } = renderCitedHtml(edition.editors_brief.paragraphs || [], edition);
  const verifyBanner = options.verifyCode
    ? `<div class="verify-box">
  <p class="kicker">Kindle Delivery Verification Code</p>
  <p class="verify-code">${escapeXml(options.verifyCode)}</p>
  <p class="card-hook">Enter this 6-digit code in Morning Gazette to confirm your Kindle received this test edition and activate automatic daily delivery.</p>
</div>`
    : "";

  const safeUnsub = safeHttpUrl(options.unsubscribeUrl);
  const footer = safeUnsub
    ? `<div class="footer-note">Delivered automatically by Morning Gazette Kindle Relay. <a class="ul" href="${escapeXml(safeUnsub)}">Unsubscribe</a></div>`
    : "";

  const body = `
<table class="nav-bar"><tr>
  <td>${escapeXml(edition.edition_label)}</td>
  <td class="nav-right"><a class="ul" href="p2_hub.xhtml">Sections Hub &#8594;</a></td>
</tr></table>
<div class="masthead">
  <p class="m-title">${escapeXml(edition.title.toUpperCase())}</p>
  <p class="m-date">${escapeXml(edition.date_display)} &#183; ${escapeXml(edition.motto)}</p>
</div>
${verifyBanner}
<p class="kicker">Front Page Editorial Morning Summary</p>
<h1 class="headline">${escapeXml(edition.editors_brief.headline)}</h1>
${bodyHtml}
${sourcesHtml}
${footer}
`;
  return xhtmlWrap(`${edition.title} - Front Page`, body);
}

function renderHubXhtml(edition: Edition): string {
  const weatherLine = edition.weather
    ? `<p><strong>${escapeXml(edition.weather.location)}:</strong> ${edition.weather.current_temp}&#176;${escapeXml(edition.weather.unit_symbol)} (${escapeXml(edition.weather.condition)}, H ${edition.weather.high}&#176; / L ${edition.weather.low}&#176;)</p>`
    : "";
  const secWeatherLine = edition.secondary_weather
    ? `<p><strong>${escapeXml(edition.secondary_weather.location)}:</strong> ${edition.secondary_weather.current_temp}&#176;${escapeXml(edition.secondary_weather.unit_symbol)} (${escapeXml(edition.secondary_weather.condition)})</p>`
    : "";
  const marketsLine =
    edition.stock_quotes.length > 0
      ? `<p><strong>Watchlist:</strong> ${edition.stock_quotes
          .map((q) => {
            const detail = q.price && q.price !== "--" ? ` ${q.price}${q.change_pct ? ` (${q.change_pct})` : ""}` : "";
            return escapeXml(`${q.symbol}${detail}`);
          })
          .join(" &#183; ")}</p>`
      : "";

  const secs = edition.sections.filter((s) => s.kind === "news");
  const rows: string[] = [];
  for (let i = 0; i < secs.length; i += 2) {
    const left = secs[i];
    const right = secs[i + 1];
    const renderCell = (sec?: EditionSection) => {
      if (!sec) return `<td class="grid-cell"></td>`;
      const slug = safeSlug(sec.slug);
      return `<td class="grid-cell">
        <a href="sec_${escapeXml(slug)}.xhtml">
          <p class="kicker">${escapeXml(sec.articles.length)} Stories</p>
          <p class="card-title">${escapeXml(sec.title)}</p>
          <p class="card-hook">${escapeXml(sec.hub_teaser)}</p>
        </a>
      </td>`;
    };
    rows.push(`<tr>${renderCell(left)}${renderCell(right)}</tr>`);
  }

  const infoContent = `${weatherLine}${secWeatherLine}${marketsLine}`;
  const infoBox = infoContent ? `<div class="info-box">${infoContent}</div>` : "";

  const body = `
<table class="nav-bar"><tr>
  <td><a class="ul" href="p1_front.xhtml">&#8592; Front Page</a></td>
  <td class="nav-right">Weather, Watchlist &amp; Sections</td>
</tr></table>
${infoBox}
<p class="kicker">Today&#39;s Sections</p>
<table class="grid-table">
  ${rows.join("\n")}
</table>
`;
  return xhtmlWrap(`${edition.title} - Sections Hub`, body);
}

function renderArticleTags(art: EditionArticle): string {
  const tags: string[] = [];
  if (art.is_outside_bubble) tags.push(`<span class="badge">Outside Your Bubble</span>`);
  if (art.content_type === "podcast_brief") tags.push(`<span class="badge">Podcast Brief</span>`);
  if (art.is_wire_only) tags.push(`<span class="badge">Wire</span>`);
  return tags.join(" ");
}

function renderSectionXhtml(edition: Edition, sec: EditionSection): string {
  const { bodyHtml: edBody, sourcesHtml: edSources } = renderCitedHtml(
    sec.editorial_paragraphs || [],
    edition,
    sec.slug
  );

  const storyRows: string[] = [];
  for (let i = 0; i < sec.articles.length; i += 2) {
    const left = sec.articles[i];
    const right = sec.articles[i + 1];
    const renderStoryCell = (art?: EditionArticle) => {
      if (!art) return `<td class="grid-cell"></td>`;
      return `<td class="grid-cell">
        <a href="#art-${art.index}">
          <p class="kicker">${renderArticleTags(art)} ${escapeXml(art.source)}</p>
          <p class="card-title">${art.index}. ${escapeXml(art.box_headline)}</p>
          <p class="card-hook">${escapeXml(art.short_hook)}</p>
        </a>
      </td>`;
    };
    storyRows.push(`<tr>${renderStoryCell(left)}${renderStoryCell(right)}</tr>`);
  }

  const briefs = sec.articles
    .map((art) => {
      let detailHtml = "";
      if (art.content_type === "podcast_brief" && art.podcast_brief) {
        const pb = art.podcast_brief;
        const safeJump = safeHttpUrl(pb.jump_url);
        detailHtml = `
          <p class="body-p"><strong>Guest &amp; Credibility:</strong> ${escapeXml(pb.credibility)}</p>
          ${pb.takeaways.map((t) => `<p class="body-p">&#8226; ${escapeXml(t)}</p>`).join("\n")}
          <p class="body-p"><em>&quot;${escapeXml(pb.verbatim_quote)}&quot;</em></p>
          ${safeJump ? `<p class="body-p"><a class="ul" href="${escapeXml(safeJump)}">${escapeXml(pb.timestamp_label)}</a></p>` : ""}
        `;
      } else {
        detailHtml = art.summary_paragraphs
          .map((p) => `<p class="body-p">${escapeXml(p)}</p>`)
          .join("\n");
        if (art.why_it_matters) {
          detailHtml += `\n<p class="why-box"><strong>Why it matters:</strong> ${escapeXml(art.why_it_matters)}</p>`;
        }
      }

      const safeArtUrl = safeHttpUrl(art.url);
      return `
      <div class="page-break" id="art-${art.index}">
        <table class="nav-bar"><tr>
          <td><a class="ul" href="#stories-grid">&#8592; ${escapeXml(sec.title)} Grid</a></td>
          <td class="nav-right"><a class="ul" href="p2_hub.xhtml">Hub</a></td>
        </tr></table>
        <p class="kicker">${renderArticleTags(art)} ${escapeXml(art.source)}</p>
        <h2 class="headline">${escapeXml(art.title)}</h2>
        <p class="why-box"><strong>Why selected:</strong> ${escapeXml(art.why_selected)}</p>
        ${detailHtml}
        ${
          safeArtUrl
            ? `<p class="kicker">Original link: <a class="ul" href="${escapeXml(safeArtUrl)}">${escapeXml(art.source || "Open Source")}</a></p>`
            : ""
        }
      </div>`;
    })
    .join("\n");

  const body = `
<table class="nav-bar"><tr>
  <td><a class="ul" href="p2_hub.xhtml">&#8592; Sections Hub</a></td>
  <td class="nav-right"><a class="ul" href="#stories-grid">Stories Grid &#8594;</a></td>
</tr></table>
<p class="kicker">${escapeXml(sec.title)} &#8212; Section Editorial</p>
<h1 class="headline">${escapeXml(sec.editorial_headline)}</h1>
${edBody}
${edSources}

<div class="page-break" id="stories-grid">
  <table class="nav-bar"><tr>
    <td><a class="ul" href="p2_hub.xhtml">&#8592; Hub</a></td>
    <td class="nav-right">${escapeXml(sec.title)} (${sec.articles.length} Stories)</td>
  </tr></table>
  <table class="grid-table">
    ${storyRows.join("\n")}
  </table>
</div>

${briefs}
`;

  return xhtmlWrap(`${edition.title} - ${sec.title}`, body);
}

// =============================================================================
// Zero-dependency Pure-TS STORED ZIP + IEEE CRC-32 Builder
// Guarantees `mimetype` is Entry 0, uncompressed (method 0), extra_len=0,
// matching EPUB 3 OCF 3.2 and running in <1ms on Cloudflare Workers Free Tier.
// =============================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

export interface StoredZipEntry {
  name: string;
  data: Uint8Array;
  utf8Flag?: boolean;
}

export function buildStoredZipBytes(
  entries: StoredZipEntry[],
  now = new Date()
): Uint8Array {
  const encoder = new TextEncoder();
  const { dosTime, dosDate } = toDosTimeDate(now);

  interface Prepared {
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc: number;
    flags: number;
    localOffset: number;
  }

  const prepared: Prepared[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const flags = entry.utf8Flag === false ? 0x0000 : 0x0800;
    prepared.push({
      nameBytes,
      data: entry.data,
      crc: crc32(entry.data),
      flags,
      localOffset: offset,
    });
    offset += 30 + nameBytes.length + entry.data.length;
  }

  const cdStartOffset = offset;
  let cdSize = 0;
  for (const item of prepared) {
    cdSize += 46 + item.nameBytes.length;
  }

  const totalSize = cdStartOffset + cdSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // 1. Local file headers + file payloads
  for (const item of prepared) {
    let p = item.localOffset;
    view.setUint32(p, 0x04034b50, true); p += 4; // Local file header signature
    view.setUint16(p, 20, true); p += 2;         // Version needed (2.0)
    view.setUint16(p, item.flags, true); p += 2; // General purpose bit flag
    view.setUint16(p, 0, true); p += 2;          // Compression method: 0 = STORE
    view.setUint16(p, dosTime, true); p += 2;    // Last mod time
    view.setUint16(p, dosDate, true); p += 2;    // Last mod date
    view.setUint32(p, item.crc, true); p += 4;   // CRC-32
    view.setUint32(p, item.data.length, true); p += 4; // Compressed size
    view.setUint32(p, item.data.length, true); p += 4; // Uncompressed size
    view.setUint16(p, item.nameBytes.length, true); p += 2; // File name length
    view.setUint16(p, 0, true); p += 2;          // Extra field length = 0
    out.set(item.nameBytes, p); p += item.nameBytes.length;
    out.set(item.data, p);
  }

  // 2. Central directory file headers
  let cdPos = cdStartOffset;
  for (const item of prepared) {
    view.setUint32(cdPos, 0x02014b50, true); cdPos += 4; // Central directory signature
    view.setUint16(cdPos, 20, true); cdPos += 2;         // Version made by
    view.setUint16(cdPos, 20, true); cdPos += 2;         // Version needed
    view.setUint16(cdPos, item.flags, true); cdPos += 2; // Flags
    view.setUint16(cdPos, 0, true); cdPos += 2;          // Compression: STORE
    view.setUint16(cdPos, dosTime, true); cdPos += 2;    // Mod time
    view.setUint16(cdPos, dosDate, true); cdPos += 2;    // Mod date
    view.setUint32(cdPos, item.crc, true); cdPos += 4;   // CRC-32
    view.setUint32(cdPos, item.data.length, true); cdPos += 4; // Compressed size
    view.setUint32(cdPos, item.data.length, true); cdPos += 4; // Uncompressed size
    view.setUint16(cdPos, item.nameBytes.length, true); cdPos += 2; // Name length
    view.setUint16(cdPos, 0, true); cdPos += 2;          // Extra length
    view.setUint16(cdPos, 0, true); cdPos += 2;          // Comment length
    view.setUint16(cdPos, 0, true); cdPos += 2;          // Disk number start
    view.setUint16(cdPos, 0, true); cdPos += 2;          // Internal attrs
    view.setUint32(cdPos, 0, true); cdPos += 4;          // External attrs
    view.setUint32(cdPos, item.localOffset, true); cdPos += 4; // Local header offset
    out.set(item.nameBytes, cdPos); cdPos += item.nameBytes.length;
  }

  // 3. End of central directory record (EOCD)
  view.setUint32(cdPos, 0x06054b50, true); cdPos += 4;
  view.setUint16(cdPos, 0, true); cdPos += 2; // Disk number
  view.setUint16(cdPos, 0, true); cdPos += 2; // CD start disk
  view.setUint16(cdPos, prepared.length, true); cdPos += 2;
  view.setUint16(cdPos, prepared.length, true); cdPos += 2;
  view.setUint32(cdPos, cdSize, true); cdPos += 4;
  view.setUint32(cdPos, cdStartOffset, true); cdPos += 4;
  view.setUint16(cdPos, 0, true);

  return out;
}

export function buildEpubFiles(
  edition: Edition,
  options: BuildEpubOptions = {}
): Map<string, string> {
  const cleanReader = String(edition.reader_name || "").trim();
  const readerSlug = cleanReader
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const readerIdSlug = (options.readerId || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 12);
  const modeSlug = options.mode || (options.verifyCode ? "verify" : "daily");
  const deliverySlug = (options.deliveryId || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 12);
  const idSuffix = [readerSlug, readerIdSlug, modeSlug, deliverySlug]
    .filter(Boolean)
    .join("-");
  const bookId = idSuffix
    ? `urn:uuid:morning-gazette-${edition.date}-${idSuffix}`
    : `urn:uuid:morning-gazette-${edition.date}`;

  const modeLabel = options.verifyCode ? " Verification" : "";
  const docTitle =
    cleanReader && cleanReader.toLowerCase() !== "reader"
      ? `${edition.title} — ${cleanReader}${modeLabel} (${edition.date})`
      : `${edition.title}${modeLabel} (${edition.date})`;

  const modifiedIso = (options.now ?? new Date()).toISOString().replace(/\.\d{3}Z$/, "Z");
  const newsSections = edition.sections
    .filter((s) => s.kind === "news")
    .map((s) => ({ ...s, slug: safeSlug(s.slug) }));

  const files = new Map<string, string>();
  files.set("mimetype", "application/epub+zip");

  files.set(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`
  );

  files.set("OEBPS/style.css", EPUB_CSS);
  files.set("OEBPS/p1_front.xhtml", renderFrontXhtml(edition, options));
  files.set("OEBPS/p2_hub.xhtml", renderHubXhtml(edition));

  for (const sec of newsSections) {
    files.set(`OEBPS/sec_${sec.slug}.xhtml`, renderSectionXhtml(edition, sec));
  }

  const navItems = [
    `<li><a href="p1_front.xhtml">Front Page Editorial</a></li>`,
    `<li><a href="p2_hub.xhtml">Weather, Watchlist &amp; Sections Hub</a></li>`,
    ...newsSections.map(
      (s) => `<li><a href="sec_${escapeXml(s.slug)}.xhtml">${escapeXml(s.title)}</a></li>`
    ),
  ].join("\n      ");

  files.set(
    "OEBPS/nav.xhtml",
    `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
<head>
  <meta charset="utf-8" />
  <title>Contents</title>
  <link rel="stylesheet" type="text/css" href="style.css" />
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Contents</h1>
    <ol>
      ${navItems}
    </ol>
  </nav>
</body>
</html>`
  );

  const navPoints = [
    { id: "p1", label: "Front Page Editorial", src: "p1_front.xhtml" },
    { id: "p2", label: "Sections Hub", src: "p2_hub.xhtml" },
    ...newsSections.map((s) => ({
      id: `sec_${s.slug}`,
      label: s.title,
      src: `sec_${s.slug}.xhtml`,
    })),
  ]
    .map(
      (pt, i) => `    <navPoint id="${escapeXml(pt.id)}" playOrder="${i + 1}">
      <navLabel><text>${escapeXml(pt.label)}</text></navLabel>
      <content src="${escapeXml(pt.src)}" />
    </navPoint>`
    )
    .join("\n");

  files.set(
    "OEBPS/toc.ncx",
    `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeXml(bookId)}" />
    <meta name="dtb:depth" content="1" />
    <meta name="dtb:totalPageCount" content="0" />
    <meta name="dtb:maxPageNumber" content="0" />
  </head>
  <docTitle><text>${escapeXml(docTitle)}</text></docTitle>
  <navMap>
${navPoints}
  </navMap>
</ncx>`
  );

  const manifestEntries = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />`,
    `<item id="css" href="style.css" media-type="text/css" />`,
    `<item id="p1_front" href="p1_front.xhtml" media-type="application/xhtml+xml" />`,
    `<item id="p2_hub" href="p2_hub.xhtml" media-type="application/xhtml+xml" />`,
    ...newsSections.map(
      (s) =>
        `<item id="sec_${escapeXml(s.slug)}" href="sec_${escapeXml(s.slug)}.xhtml" media-type="application/xhtml+xml" />`
    ),
  ].join("\n    ");

  const spineEntries = [
    `<itemref idref="p1_front" />`,
    `<itemref idref="p2_hub" />`,
    ...newsSections.map((s) => `<itemref idref="sec_${escapeXml(s.slug)}" />`),
  ].join("\n    ");

  files.set(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="BookId">${escapeXml(bookId)}</dc:identifier>
    <dc:title>${escapeXml(docTitle)}</dc:title>
    <dc:creator>${escapeXml(edition.reader_name || "Morning Gazette")}</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">${escapeXml(modifiedIso)}</meta>
  </metadata>
  <manifest>
    ${manifestEntries}
  </manifest>
  <spine toc="ncx">
    ${spineEntries}
  </spine>
</package>`
  );

  return files;
}

export function buildEpubBytes(
  edition: Edition,
  options: BuildEpubOptions = {}
): Uint8Array {
  const encoder = new TextEncoder();
  const files = buildEpubFiles(edition, options);
  const entries: StoredZipEntry[] = [];
  for (const [name, content] of files.entries()) {
    entries.push({
      name,
      data: encoder.encode(content),
      utf8Flag: name !== "mimetype",
    });
  }
  return buildStoredZipBytes(entries, options.now ?? new Date());
}
