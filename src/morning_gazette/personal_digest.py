"""Personal Dashboard: Daily Gmail Inbox Digest via Antigravity Gmail OAuth CLI (or IMAP fallback).

Covers:
  1. Last 48h Primary + Updates + Offers (key messages, filtering OTPs/security codes).
  2. Active Orders & Package Tracking (Amazon, UPS, FedEx, DHL, USPS, etc.).
  3. USPS Informed Delivery with Gemini Vision analysis of attached mailpiece images.
  4. Pending & Important items from the last 2 weeks (newer_than:14d).
"""

from __future__ import annotations

import base64
import datetime as dt
import email
import html
import imaplib
import json
import os
import re
import shutil
import subprocess
import tempfile
from email.header import decode_header
from pathlib import Path
from typing import Any

from .config import GazetteConfig
from .llm_editor import _call_gemini_json, _clip_words

_SENSITIVE_RE = re.compile(
    r"(one[- ]time|otp|verification code|security code|2fa|two[- ]factor|password reset|"
    r"sign[- ]in code|login code|passcode|confirm your email|magic link|security alert|"
    r"new sign-in|verify your send to kindle)",
    re.IGNORECASE,
)


def _decode_hdr(value: str | None) -> str:
    if not value:
        return ""
    parts = decode_header(value)
    out: list[str] = []
    for raw, enc in parts:
        if isinstance(raw, bytes):
            out.append(raw.decode(enc or "utf-8", errors="replace"))
        else:
            out.append(str(raw))
    return re.sub(r"\s+", " ", "".join(out)).strip()


def _extract_plain_snippet(msg: email.message.Message, max_chars: int = 320) -> str:
    body = ""
    if msg.is_multipart():
        for part in msg.walk():
            if part.get_content_type() == "text/plain" and "attachment" not in str(part.get("Content-Disposition") or "").lower():
                payload = part.get_payload(decode=True)
                if payload:
                    body = payload.decode(part.get_content_charset() or "utf-8", errors="replace")
                    break
    else:
        payload = msg.get_payload(decode=True)
        if payload:
            body = payload.decode(msg.get_content_charset() or "utf-8", errors="replace")
    body = re.sub(r"https?://\S+", "", body)
    body = re.sub(r"\s+", " ", body).strip()
    return body[:max_chars]


def _extract_b64_text(payload: dict[str, Any], max_chars: int = 320) -> str:
    """Extract plain text snippet from Gmail API message payload."""
    def _decode_part(data: str) -> str:
        try:
            padded = data + "=" * (-len(data) % 4)
            raw = base64.urlsafe_b64decode(padded.encode("ascii"))
            txt = raw.decode("utf-8", errors="replace")
            txt = re.sub(r"https?://\S+", "", txt)
            return re.sub(r"\s+", " ", txt).strip()
        except Exception:
            return ""

    if payload.get("mimeType") == "text/plain" and (payload.get("body") or {}).get("data"):
        return _decode_part(payload["body"]["data"])[:max_chars]
    for part in payload.get("parts") or []:
        if part.get("mimeType") == "text/plain" and (part.get("body") or {}).get("data"):
            txt = _decode_part(part["body"]["data"])
            if txt:
                return txt[:max_chars]
        for sub in part.get("parts") or []:
            if sub.get("mimeType") == "text/plain" and (sub.get("body") or {}).get("data"):
                txt = _decode_part(sub["body"]["data"])
                if txt:
                    return txt[:max_chars]
    return ""


def _run_gmail_json(gmail_address: str, args: list[str], timeout: int = 25) -> Any:
    gmail_bin = shutil.which("gmail")
    if not gmail_bin or not gmail_address:
        return None
    env = dict(os.environ)
    env["AGY_ACCOUNT"] = gmail_address
    try:
        res = subprocess.run(
            [gmail_bin, *args],
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
        if res.returncode != 0 or not res.stdout.strip():
            return None
        return json.loads(res.stdout)
    except Exception as exc:
        print(f"  [personal_digest] gmail CLI error ({args[:3]} for {gmail_address}): {exc}")
        return None


def _query_gmail_cli(
    gmail_address: str,
    query: str,
    max_emails: int = 12,
    bucket: str = "primary",
) -> list[dict[str, str]]:
    """Run a single Gmail readonly search+read query and return normalized, sanitized email dicts."""
    raw_msgs = _run_gmail_json(
        gmail_address,
        ["readonly", "read", query, "--max", str(max_emails), "--json"],
    )
    if not isinstance(raw_msgs, list):
        return []

    items: list[dict[str, str]] = []
    for m in raw_msgs:
        if not isinstance(m, dict):
            continue
        payload = m.get("payload") or {}
        hdrs = {h.get("name", "").lower(): h.get("value", "") for h in (payload.get("headers") or [])}
        sender = hdrs.get("from", "").strip()
        subject = hdrs.get("subject", "").strip()
        date_hdr = hdrs.get("date", "").strip()
        snippet = html.unescape(str(m.get("snippet") or "")).strip()
        body_txt = _extract_b64_text(payload, max_chars=240)
        text = body_txt if len(body_txt) > len(snippet) else snippet
        if not subject and not text:
            continue
        if _SENSITIVE_RE.search(subject) or _SENSITIVE_RE.search(text):
            continue
        items.append(
            {
                "id": str(m.get("id") or ""),
                "bucket": bucket,
                "from": sender[:75],
                "subject": subject[:140],
                "date": date_hdr[:32],
                "snippet": text[:240],
            }
        )
    return items


def _collect_image_parts(payload: dict[str, Any]) -> list[dict[str, Any]]:
    """Recursively collect image attachments from a Gmail message payload."""
    found: list[dict[str, Any]] = []

    def _walk(part: dict[str, Any]) -> None:
        mime = (part.get("mimeType") or "").lower()
        body = part.get("body") or {}
        att_id = body.get("attachmentId")
        size = int(body.get("size") or 0)
        fname = str(part.get("filename") or "")
        if mime.startswith("image/") and att_id and size >= 4500:
            found.append({"mime": mime, "filename": fname, "att_id": att_id, "size": size})
        for sub in part.get("parts") or []:
            _walk(sub)

    _walk(payload)
    # Prioritize numeric-prefix scanned physical mailpieces (e.g., 1824475884-023.jpg) before mailer promos
    found.sort(key=lambda x: (0 if re.match(r"^\d+", x["filename"]) else 1, -x["size"]))
    return found


def fetch_and_analyze_usps(
    config: GazetteConfig,
    gmail_address: str,
    reader_name: str,
) -> dict[str, Any] | None:
    """Find the latest USPS Informed Delivery email (last 4 days), download mailpiece images, and analyze with Gemini Vision."""
    gmail_bin = shutil.which("gmail")
    if not gmail_bin or not gmail_address:
        return None

    msgs = _run_gmail_json(
        gmail_address,
        ["readonly", "search", 'from:USPSInformeddelivery newer_than:4d', "--max", "1", "--json"],
    )
    if not isinstance(msgs, list) or not msgs:
        return None

    msg_id = str(msgs[0].get("id") or "")
    if not msg_id:
        return None

    full_msg = _run_gmail_json(gmail_address, ["readonly", "get", msg_id, "--json"])
    if not isinstance(full_msg, dict):
        return None

    payload = full_msg.get("payload") or {}
    hdrs = {h.get("name", "").lower(): h.get("value", "") for h in (payload.get("headers") or [])}
    subject = hdrs.get("subject", "USPS Informed Delivery")
    date_hdr = hdrs.get("date", "")
    plain_text = _extract_b64_text(payload, max_chars=900)
    img_parts = _collect_image_parts(payload)[:6]

    env = dict(os.environ)
    env["AGY_ACCOUNT"] = gmail_address
    image_blobs: list[tuple[str, str, bytes]] = []

    with tempfile.TemporaryDirectory(prefix="usps_mail_") as tmpdir:
        for idx, part in enumerate(img_parts, 1):
            out_path = Path(tmpdir) / f"mail_{idx}_{re.sub(r'[^A-Za-z0-9._-]', '_', part['filename'] or 'img.jpg')}"
            res = subprocess.run(
                [gmail_bin, "readonly", "download-attachment", msg_id, part["att_id"], str(out_path)],
                env=env,
                capture_output=True,
                text=True,
                timeout=20,
                check=False,
            )
            if res.returncode == 0 and out_path.exists() and out_path.stat().st_size > 2000:
                image_blobs.append((part["filename"], part["mime"], out_path.read_bytes()))

    if not image_blobs and not plain_text:
        return None

    try:
        from google.genai import types

        contents: list[Any] = [
            f"""You are inspecting a USPS Informed Delivery email for {reader_name}.
Email Subject: {subject}
Email Date: {date_hdr}
Email Text: {plain_text}

Attached are {len(image_blobs)} image(s) from the USPS email (scanned physical envelopes and/or mailer previews).
For EVERY image, read the return address, sender logo/name, recipient name, and any visible text on the envelope or flyer.
Classify each piece as Important (bank, bill, tax, government, medical, insurance, personal, package) or Promo/Flyer.
Never invent text that isn't visible.

Return ONLY valid JSON:
{{
  "digest_date": "e.g., Tue, Dec 22",
  "summary": "2-3 sentence overview of what to expect from USPS (important letters, packages, and promo mail).",
  "pieces": [
    {{
      "sender": "Sender name or organization",
      "category": "Important | Bill/Financial | Government | Package | Promo/Flyer",
      "details": "What this mailpiece appears to be and whether any action is likely needed."
    }}
  ]
}}"""
        ]
        for fname, mime, blob in image_blobs:
            contents.append(f"Image file: {fname}")
            contents.append(types.Part.from_bytes(data=blob, mime_type=mime))

        vision_data = _call_gemini_json(config, contents)
        vision_data["image_count"] = len(image_blobs)
        vision_data["email_subject"] = subject
        vision_data["email_date"] = date_hdr
        print(f"  [personal_digest] Analyzed {len(image_blobs)} USPS image(s) for {reader_name}: {subject}")
        return vision_data
    except Exception as exc:
        print(f"  [personal_digest] USPS vision analysis skipped for {reader_name}: {exc}")
        return {
            "digest_date": date_hdr[:22],
            "summary": f"USPS Informed Delivery received ({subject}) with {len(image_blobs)} attached mailpiece image(s).",
            "pieces": [],
            "image_count": len(image_blobs),
            "email_subject": subject,
        }


def fetch_recent_emails_imap(gmail_address: str, app_password: str, max_emails: int = 25) -> list[dict[str, str]]:
    """Fallback: fetch last ~48h inbox emails via Gmail IMAP (when App Password is set in .env)."""
    if not gmail_address or not app_password:
        return []
    since_str = (dt.date.today() - dt.timedelta(days=2)).strftime("%d-%b-%Y")
    items: list[dict[str, str]] = []
    try:
        with imaplib.IMAP4_SSL("imap.gmail.com", 993) as imap:
            imap.login(gmail_address, app_password)
            imap.select("INBOX", readonly=True)
            status, data = imap.uid("search", None, "X-GM-RAW", '"(category:primary OR category:updates) newer_than:2d"')
            if status != "OK" or not data or not data[0]:
                status, data = imap.uid("search", None, f"(SINCE {since_str})")
            uids = (data[0].split() if (status == "OK" and data and data[0]) else [])[-max_emails:]
            for uid in reversed(uids):
                st, msg_data = imap.uid("fetch", uid, "(RFC822.PEEK)")
                if st != "OK" or not msg_data or not isinstance(msg_data[0], tuple):
                    continue
                msg = email.message_from_bytes(msg_data[0][1])
                sender = _decode_hdr(msg.get("From"))
                subject = _decode_hdr(msg.get("Subject"))
                date_hdr = _decode_hdr(msg.get("Date"))
                snippet = _extract_plain_snippet(msg, max_chars=240)
                if _SENSITIVE_RE.search(subject) or _SENSITIVE_RE.search(snippet):
                    continue
                items.append(
                    {
                        "bucket": "primary",
                        "from": sender[:75],
                        "subject": subject[:140],
                        "date": date_hdr[:32],
                        "snippet": snippet,
                    }
                )
    except Exception as exc:
        print(f"  [personal_digest] IMAP fetch skipped for {gmail_address}: {exc}")
    return items


def _dedupe_emails(lists: list[list[dict[str, str]]]) -> list[dict[str, str]]:
    seen_ids: set[str] = set()
    out: list[dict[str, str]] = []
    for lst in lists:
        for em in lst:
            eid = em.get("id") or f"{em.get('subject')}|{em.get('date')}"
            if eid in seen_ids:
                continue
            seen_ids.add(eid)
            out.append({k: v for k, v in em.items() if k != "id"})
    return out


def build_personal_dashboard_section(
    config: GazetteConfig,
    reader_cfg: dict[str, Any],
    date_display: str,
) -> dict[str, Any] | None:
    """Build a reader's private 'Personal Dashboard' section covering Primary, Updates/Offers, Orders, USPS Vision & 14-day Pending."""
    reader_name = reader_cfg.get("name", "Reader")
    gmail_addr = (reader_cfg.get("gmail_address") or "").strip()
    pw_env = (reader_cfg.get("gmail_app_password_env") or "").strip()
    app_pw = os.getenv(pw_env, "").strip() if pw_env else ""

    if not gmail_addr:
        return None

    primary_48h = _query_gmail_cli(gmail_addr, "category:primary newer_than:2d", max_emails=12, bucket="primary_48h")
    updates_offers_48h = _query_gmail_cli(
        gmail_addr,
        "(category:updates OR category:promotions) newer_than:2d -from:USPSInformeddelivery",
        max_emails=14,
        bucket="updates_offers_48h",
    )
    orders_7d = _query_gmail_cli(
        gmail_addr,
        '(amazon OR shipped OR delivered OR "out for delivery" OR "order confirmed" OR tracking OR UPS OR FedEx OR DHL) newer_than:7d -from:USPSInformeddelivery',
        max_emails=12,
        bucket="orders_tracking_7d",
    )
    pending_14d = _query_gmail_cli(
        gmail_addr,
        "category:primary newer_than:14d older_than:2d",
        max_emails=14,
        bucket="pending_last_2_weeks",
    )

    usps_report = fetch_and_analyze_usps(config, gmail_addr, reader_name)

    all_emails = _dedupe_emails([primary_48h, orders_7d, updates_offers_48h, pending_14d])
    if not all_emails and app_pw:
        all_emails = fetch_recent_emails_imap(gmail_addr, app_pw, max_emails=20)

    if not all_emails and not usps_report:
        return {
            "slug": "personal_dashboard",
            "title": f"{reader_name}'s Personal",
            "subtitle": f"Daily Gmail, Orders & USPS digest ({gmail_addr})",
            "hub_teaser": "Your inbox, orders, and USPS queue are all clear — no urgent items.",
            "editorial_headline": f"{reader_name}'s Morning Inbox: All Clear",
            "editorial_paragraphs": [
                f"No urgent messages, active orders, or USPS mailpieces were found in {gmail_addr}."
            ],
            "kind": "news",
            "articles": [],
        }

    prompt = f"""You are {reader_name}'s private executive assistant building their Personal Dashboard for The Morning Gazette on {date_display} (account: {gmail_addr}).
NEVER include OTPs, verification codes, security alerts, or account numbers. Be crisp, factual, and genuinely useful.

1) RECENT EMAILS BY BUCKET ({len(all_emails)} messages):
{json.dumps(all_emails, ensure_ascii=False)}

2) USPS INFORMED DELIVERY IMAGE ANALYSIS:
{json.dumps(usps_report or {"note": "No USPS Informed Delivery email in the last 4 days."}, ensure_ascii=False)}

Return ONLY valid JSON:
{{
  "hub_teaser": "16-22 word summary of today's top inbox action, active orders/USPS mail, and 2-week pending radar for the Page 2 2x3 Hub box.",
  "editorial_headline": "Crisp 5-8 word headline for {reader_name}'s Personal Morning Brief.",
  "editorial_paragraphs": [
    "Paragraph 1 (60-80 words): Primary Inbox & Action Items (last 48h) — key messages, replies needed, or immediate updates.",
    "Paragraph 2 (65-85 words): Orders, Deliveries & USPS Mail — summarize Amazon/carrier shipments and deliveries plus what to expect from USPS Informed Delivery (specifically calling out what the analyzed mailpiece images show).",
    "Paragraph 3 (55-75 words): Key Updates & Offers — distill only the genuinely useful messages from Updates & Promotions (e.g., job alerts, financial newsletters, notable deals/discounts) and skip junk.",
    "Paragraph 4 (65-85 words): Last 2 Weeks Pending & Radar — highlight anything important, unresolved, upcoming, or pending from the past 14 days (bills, appointments, renewals, tasks, travel, or follow-ups)."
  ],
  "items": [
    {{
      "category": "USPS Mail | Orders & Tracking | 2-Week Pending | Updates & Offers | Action Required",
      "box_headline": "Tight 5-9 word title (fits 2-3 lines in a 2x3 box)",
      "box_hook": "15-21 word crisp takeaway (fits 3-4 lines in a 2x3 box)",
      "source": "Sender or Category",
      "one_pager_paragraphs": [
        "Paragraph 1 (80-115 words): Detailed, factual breakdown (dates, item names, senders, amounts, or USPS envelope details).",
        "Paragraph 2 (55-85 words): Clear next step, what to watch for, or summary of remaining items in this category."
      ]
    }}
  ]
}}
Include up to 6 `items` covering: (1) USPS Informed Delivery mailpiece breakdown (if present), (2) Orders & Deliveries (Amazon/carriers), (3) 2-Week Pending & Important Radar, (4) Key Updates & Offers highlights, plus top Primary/Action items so the 2x3 grid is rich and complete."""

    try:
        data = _call_gemini_json(config, prompt)
    except Exception as exc:
        print(f"  [personal_digest] Gemini inbox summary failed ({exc}); using clean fallback.")
        data = {}

    articles = []
    for idx, it in enumerate((data.get("items") or [])[:6], 1):
        paras = [str(p).strip() for p in (it.get("one_pager_paragraphs") or []) if str(p).strip()]
        articles.append(
            {
                "index": idx,
                "uid": f"personal-{idx}",
                "title": it.get("box_headline") or f"Inbox Item #{idx}",
                "box_headline": _clip_words(it.get("box_headline") or "", 11),
                "source": f"{it.get('category', 'Inbox')} · {it.get('source', '')}".strip(" ·"),
                "url": "",
                "resolved_url": "",
                "short_hook": _clip_words(it.get("box_hook") or "", 24),
                "summary_paragraphs": paras or [it.get("box_hook", "")],
                "reader_paragraphs": paras,
                "word_count": sum(len(p.split()) for p in paras),
            }
        )

    if not articles:
        for idx, em in enumerate(all_emails[:6], 1):
            articles.append(
                {
                    "index": idx,
                    "uid": f"personal-{idx}",
                    "title": em["subject"],
                    "box_headline": _clip_words(em["subject"], 11),
                    "source": em["from"][:32],
                    "url": "",
                    "resolved_url": "",
                    "short_hook": _clip_words(em["snippet"], 22),
                    "summary_paragraphs": [em["snippet"] or em["subject"]],
                    "reader_paragraphs": [em["snippet"]],
                    "word_count": len((em["snippet"] or "").split()),
                }
            )

    ed_paras = [str(p).strip() for p in (data.get("editorial_paragraphs") or []) if str(p).strip()]
    return {
        "slug": "personal_dashboard",
        "title": f"{reader_name}'s Personal",
        "subtitle": f"Gmail, Updates/Offers, Orders, USPS & 14-day Pending ({gmail_addr})",
        "hub_teaser": _clip_words(
            data.get("hub_teaser") or f"Inbox, orders, USPS mail & 14-day radar distilled into {len(articles)} cards.",
            24,
        ),
        "editorial_headline": data.get("editorial_headline") or f"{reader_name}'s Personal Morning Brief",
        "editorial_paragraphs": ed_paras or [f"Summarized {len(all_emails)} recent messages from {gmail_addr}."],
        "kind": "news",
        "articles": articles,
    }
