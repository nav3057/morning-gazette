import JSZip from "jszip";
import {
  safeHttpUrl,
  type Edition,
  type EditionArticle,
  type EditionSection,
} from "../schema/blueprint";
import { resolveCitations } from "../engine/pipeline";

const XML_CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g;

function stripLoneSurrogates(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 < input.length) {
        const next = input.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          out += input[i] + input[i + 1];
          i += 1;
        }
      }
    } else if (c < 0xdc00 || c > 0xdfff) {
      out += input[i];
    }
  }
  return out;
}

function esc(val: unknown): string {
  return stripLoneSurrogates(String(val ?? ""))
    .replace(XML_CTRL_RE, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeSlug(raw: string, fallbackIdx: number): string {
  const cleaned = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return cleaned || `section_${fallbackIdx + 1}`;
}

function shortStableHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(36);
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
`;

function xhtmlWrap(title: string, body: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
<head>
  <meta charset="utf-8" />
  <title>${esc(title)}</title>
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
          if (seg.type === "text") return esc(seg.text);
          const href =
            currentSlug && currentSlug === seg.slug
              ? `#art-${seg.index}`
              : `sec_${esc(seg.slug)}.xhtml#art-${seg.index}`;
          return ` <a class="cite-ref" href="${href}">${esc(seg.text)}</a>`;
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
              const href =
                currentSlug && currentSlug === r.slug
                  ? `#art-${r.index}`
                  : `sec_${esc(r.slug)}.xhtml#art-${r.index}`;
              return `<p>[${r.citeNum}] <a class="ul" href="${href}">${esc(r.article.box_headline)}</a> — ${esc(r.article.source)}</p>`;
            })
            .join("\n")}
        </div>`
      : "";

  return { bodyHtml, sourcesHtml };
}

function renderFrontXhtml(edition: Edition): string {
  const { bodyHtml, sourcesHtml } = renderCitedHtml(edition.editors_brief.paragraphs || [], edition);
  const body = `
<table class="nav-bar"><tr>
  <td>${esc(edition.edition_label)}</td>
  <td class="nav-right"><a class="ul" href="p2_hub.xhtml">Sections Hub &#8594;</a></td>
</tr></table>
<div class="masthead">
  <p class="m-title">${esc(edition.title.toUpperCase())}</p>
  <p class="m-date">${esc(edition.date_display)} &#183; ${esc(edition.motto)}</p>
</div>
<p class="kicker">Front Page Editorial Morning Summary</p>
<h1 class="headline">${esc(edition.editors_brief.headline)}</h1>
${bodyHtml}
${sourcesHtml}
`;
  return xhtmlWrap(`${edition.title} — Front Page`, body);
}

function renderHubXhtml(
  edition: Edition,
  slugBySection: Map<EditionSection, string>
): string {
  const weatherLine = edition.weather
    ? `<p><strong>${esc(edition.weather.location)}:</strong> ${edition.weather.current_temp}${esc(edition.weather.unit_symbol)} (${esc(edition.weather.condition)}, H ${edition.weather.high}° / L ${edition.weather.low}°)</p>`
    : "";
  const secWeatherLine = edition.secondary_weather
    ? `<p><strong>${esc(edition.secondary_weather.location)}:</strong> ${edition.secondary_weather.current_temp}${esc(edition.secondary_weather.unit_symbol)} (${esc(edition.secondary_weather.condition)})</p>`
    : "";
  const extraWeatherLines = (edition.extra_weather || [])
    .map(
      (ew) =>
        `<p><strong>${esc(ew.location)}:</strong> ${ew.current_temp}${esc(ew.unit_symbol)} (${esc(ew.condition)})</p>`
    )
    .join("");
  const marketsLine =
    edition.stock_quotes.length > 0
      ? `<p><strong>Watchlist:</strong> ${edition.stock_quotes.map((q) => esc(q.symbol)).join(" &#183; ")}</p>`
      : "";

  const secs = edition.sections.filter((s) => s.kind === "news");
  const rows: string[] = [];
  for (let i = 0; i < secs.length; i += 2) {
    const left = secs[i];
    const right = secs[i + 1];
    const renderCell = (sec?: EditionSection) => {
      if (!sec) return `<td class="grid-cell"></td>`;
      const slug = slugBySection.get(sec) || safeSlug(sec.slug, i);
      return `<td class="grid-cell">
        <a href="sec_${esc(slug)}.xhtml">
          <p class="kicker">${esc(sec.articles.length)} Stories</p>
          <p class="card-title">${esc(sec.title)}</p>
          <p class="card-hook">${esc(sec.hub_teaser)}</p>
        </a>
      </td>`;
    };
    rows.push(`<tr>${renderCell(left)}${renderCell(right)}</tr>`);
  }

  const infoContent = `${weatherLine}${secWeatherLine}${extraWeatherLines}${marketsLine}`;
  const gridHtml =
    rows.length > 0
      ? `<table class="grid-table">\n  ${rows.join("\n")}\n</table>`
      : `<p class="body-p">No sections available in today&#39;s edition.</p>`;

  const body = `
<table class="nav-bar"><tr>
  <td><a class="ul" href="p1_front.xhtml">&#8592; Front Page</a></td>
  <td class="nav-right">Weather, Watchlist &amp; Sections</td>
</tr></table>
${infoContent ? `<div class="info-box">\n  ${infoContent}\n</div>` : ""}
<p class="kicker">Today&#39;s Sections</p>
${gridHtml}
`;
  return xhtmlWrap(`${edition.title} — Sections Hub`, body);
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
          <p class="kicker">${renderArticleTags(art)} ${esc(art.source)}</p>
          <p class="card-title">${art.index}. ${esc(art.box_headline)}</p>
          <p class="card-hook">${esc(art.short_hook)}</p>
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
          <p class="body-p"><strong>Guest &amp; Credibility:</strong> ${esc(pb.credibility)}</p>
          ${pb.takeaways.map((t) => `<p class="body-p">&#8226; ${esc(t)}</p>`).join("\n")}
          <p class="body-p"><em>"${esc(pb.verbatim_quote)}"</em></p>
          ${safeJump ? `<p class="body-p"><a class="ul" href="${esc(safeJump)}">${esc(pb.timestamp_label)}</a></p>` : ""}
        `;
      } else {
        detailHtml = art.summary_paragraphs
          .map((p) => `<p class="body-p">${esc(p)}</p>`)
          .join("\n");
      }

      const safeArtUrl = safeHttpUrl(art.url);
      return `
      <div class="page-break" id="art-${art.index}">
        <table class="nav-bar"><tr>
          <td><a class="ul" href="#stories-grid">&#8592; ${esc(sec.title)} Grid</a></td>
          <td class="nav-right"><a class="ul" href="p2_hub.xhtml">Hub</a></td>
        </tr></table>
        <p class="kicker">${renderArticleTags(art)} ${esc(art.source)}</p>
        <h2 class="headline">${esc(art.title)}</h2>
        <p class="why-box"><strong>Why selected:</strong> ${esc(art.why_selected)}</p>
        ${detailHtml}
        ${
          safeArtUrl
            ? `<p class="kicker">Original link: <a class="ul" href="${esc(safeArtUrl)}">${esc(art.source || "Open Source")}</a></p>`
            : ""
        }
      </div>`;
    })
    .join("\n");

  const storyGridHtml =
    storyRows.length > 0
      ? `<table class="grid-table">\n    ${storyRows.join("\n")}\n  </table>`
      : `<p class="body-p">No fresh stories matched this section today.</p>`;

  const body = `
<table class="nav-bar"><tr>
  <td><a class="ul" href="p2_hub.xhtml">&#8592; Sections Hub</a></td>
  <td class="nav-right"><a class="ul" href="#stories-grid">Stories Grid &#8594;</a></td>
</tr></table>
<p class="kicker">${esc(sec.title)} — Section Editorial</p>
<h1 class="headline">${esc(sec.editorial_headline)}</h1>
${edBody}
${edSources}

<div class="page-break" id="stories-grid">
  <table class="nav-bar"><tr>
    <td><a class="ul" href="p2_hub.xhtml">&#8592; Hub</a></td>
    <td class="nav-right">${esc(sec.title)} (${sec.articles.length} Stories)</td>
  </tr></table>
  ${storyGridHtml}
</div>

${briefs}
`;

  return xhtmlWrap(`${edition.title} — ${sec.title}`, body);
}

export async function buildEpubZip(edition: Edition): Promise<JSZip> {
  const zip = new JSZip();
  const safeDate = (edition.date || "").trim() || new Date().toISOString().slice(0, 10);
  const cleanReader = stripLoneSurrogates(String(edition.reader_name || "")).trim();
  const asciiSlug = cleanReader
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const readerSlug = asciiSlug || (cleanReader ? `r-${shortStableHash(cleanReader)}` : "");
  const bookId = readerSlug
    ? `urn:uuid:morning-gazette-${safeDate}-${readerSlug}`
    : `urn:uuid:morning-gazette-${safeDate}`;
  const docTitle =
    cleanReader && cleanReader.toLowerCase() !== "reader"
      ? `${edition.title} — ${cleanReader} (${safeDate})`
      : `${edition.title} (${safeDate})`;
  const modifiedIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  // 1. Mandatory uncompressed first entry for valid EPUB 3
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });

  // 2. Container
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`
  );

  // Deduplicate & sanitize section slugs so ZIP entry names & OPF/NCX IDs never collide
  const newsSections = edition.sections.filter((s) => s.kind === "news");
  const slugBySection = new Map<EditionSection, string>();
  const usedSlugs = new Set<string>();
  newsSections.forEach((sec, idx) => {
    const base = safeSlug(sec.slug, idx);
    let candidate = base;
    let suffix = 2;
    while (usedSlugs.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    usedSlugs.add(candidate);
    slugBySection.set(sec, candidate);
  });

  // 3. CSS + Content Chapters
  zip.file("OEBPS/style.css", EPUB_CSS);
  zip.file("OEBPS/p1_front.xhtml", renderFrontXhtml(edition));
  zip.file("OEBPS/p2_hub.xhtml", renderHubXhtml(edition, slugBySection));

  for (const sec of newsSections) {
    const slug = slugBySection.get(sec)!;
    zip.file(`OEBPS/sec_${slug}.xhtml`, renderSectionXhtml(edition, sec));
  }

  // 4. nav.xhtml (EPUB 3 navigation)
  const navItems = [
    `<li><a href="p1_front.xhtml">Front Page Editorial</a></li>`,
    `<li><a href="p2_hub.xhtml">Weather, Watchlist &amp; Sections Hub</a></li>`,
    ...newsSections.map((s) => {
      const slug = slugBySection.get(s)!;
      return `<li><a href="sec_${esc(slug)}.xhtml">${esc(s.title || "Section")}</a></li>`;
    }),
  ].join("\n      ");

  zip.file(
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

  // 5. toc.ncx (legacy Kindle / EPUB 2 compatibility)
  const navPoints = [
    { id: "p1", label: "Front Page Editorial", src: "p1_front.xhtml" },
    { id: "p2", label: "Sections Hub", src: "p2_hub.xhtml" },
    ...newsSections.map((s) => {
      const slug = slugBySection.get(s)!;
      return {
        id: `sec_${slug}`,
        label: s.title || "Section",
        src: `sec_${slug}.xhtml`,
      };
    }),
  ]
    .map(
      (pt, i) => `    <navPoint id="${esc(pt.id)}" playOrder="${i + 1}">
      <navLabel><text>${esc(pt.label)}</text></navLabel>
      <content src="${esc(pt.src)}" />
    </navPoint>`
    )
    .join("\n");

  zip.file(
    "OEBPS/toc.ncx",
    `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${esc(bookId)}" />
    <meta name="dtb:depth" content="1" />
  </head>
  <docTitle><text>${esc(docTitle)}</text></docTitle>
  <navMap>
${navPoints}
  </navMap>
</ncx>`
  );

  // 6. content.opf
  const manifestEntries = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />`,
    `<item id="css" href="style.css" media-type="text/css" />`,
    `<item id="p1_front" href="p1_front.xhtml" media-type="application/xhtml+xml" />`,
    `<item id="p2_hub" href="p2_hub.xhtml" media-type="application/xhtml+xml" />`,
    ...newsSections.map((s) => {
      const slug = slugBySection.get(s)!;
      return `<item id="sec_${esc(slug)}" href="sec_${esc(slug)}.xhtml" media-type="application/xhtml+xml" />`;
    }),
  ].join("\n    ");

  const spineEntries = [
    `<itemref idref="p1_front" />`,
    `<itemref idref="p2_hub" />`,
    ...newsSections.map((s) => `<itemref idref="sec_${esc(slugBySection.get(s)!)}" />`),
  ].join("\n    ");

  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="BookId">${esc(bookId)}</dc:identifier>
    <dc:title>${esc(docTitle)}</dc:title>
    <dc:creator>${esc(edition.reader_name)}</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">${esc(modifiedIso)}</meta>
  </metadata>
  <manifest>
    ${manifestEntries}
  </manifest>
  <spine toc="ncx">
    ${spineEntries}
  </spine>
</package>`
  );

  return zip;
}

export async function buildEpubUint8Array(edition: Edition): Promise<Uint8Array> {
  const zip = await buildEpubZip(edition);
  return zip.generateAsync({ type: "uint8array", mimeType: "application/epub+zip" });
}

export async function buildEpubBlob(edition: Edition): Promise<Blob> {
  const zip = await buildEpubZip(edition);
  return zip.generateAsync({ type: "blob", mimeType: "application/epub+zip" });
}

export async function downloadEditionEpub(edition: Edition): Promise<void> {
  const blob = await buildEpubBlob(edition);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `morning-gazette-${edition.date}.epub`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
