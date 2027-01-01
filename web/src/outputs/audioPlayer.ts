import type { AudioStyle, Edition } from "../schema/blueprint";
import { generateGeminiAudio, type SpeechTurnInput } from "../engine/geminiClient";

function cleanSpokenText(raw: string): string {
  return (raw || "")
    .replace(/\[\[[^\[\]]+\]\]/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`#]+/g, "")
    .replace(/\bTSMC\b/g, "T S M C")
    .replace(/\bEUV\b/g, "E U V")
    .replace(/\bYoY\b/g, "year over year")
    .replace(/°F/g, " degrees Fahrenheit")
    .replace(/°C/g, " degrees Celsius")
    .replace(/\s+/g, " ")
    .trim();
}

export function compileMorningAudioScript(
  edition: Edition,
  style: Exclude<AudioStyle, "none"> = "executive_5m"
): { scriptText: string; turns: SpeechTurnInput[]; estimatedMinutes: number } {
  const turns: SpeechTurnInput[] = [];
  const cleanTitle = (edition.title || "Morning Gazette").replace(/^the\s+/i, "");
  const safeReaderName =
    edition.reader_name && !/^reader$/i.test(edition.reader_name.trim())
      ? edition.reader_name.trim()
      : "";
  const salutation = safeReaderName ? `Good morning, ${safeReaderName}.` : "Good morning.";
  const greeting =
    style === "cozy_5m"
      ? `${salutation} Settle in with your coffee for ${edition.title}, ${edition.date_display}.`
      : `${salutation} Here is your ${cleanTitle} briefing for ${edition.date_display}.`;

  const weatherLine = edition.weather
    ? `In ${edition.weather.location}, it is ${edition.weather.current_temp} degrees with ${edition.weather.condition.toLowerCase()}, heading to a high of ${edition.weather.high}.`
    : "";

  turns.push({
    speaker: "Anchor",
    style: style === "cozy_5m" ? "warm, calm morning radio" : "crisp BBC morning news anchor",
    text: cleanSpokenText([greeting, weatherLine].filter(Boolean).join(" ")),
  });

  const frontText = cleanSpokenText((edition.editors_brief.paragraphs || []).join(" "));
  if (frontText) {
    turns.push({
      speaker: "Anchor",
      style: "authoritative editorial summary",
      text: frontText,
    });
  }

  const newsSections = (edition.sections || []).filter((s) => s.kind === "news");
  for (const sec of newsSections) {
    const lead = sec.articles[0];
    if (!lead) continue;

    if (style === "deep_dive_10m") {
      turns.push({
        speaker: "Anchor",
        text: cleanSpokenText(`Turning to ${sec.title}: ${lead.title}, reported by ${lead.source}. ${lead.short_hook}`),
      });
      const detail = lead.summary_paragraphs.slice(0, 2).join(" ");
      const outside = sec.articles.find((a) => a.is_outside_bubble);
      const analystLine = [
        detail,
        outside && outside.uid !== lead.uid
          ? `And for an outside-your-bubble perspective: ${outside.title} from ${outside.source}.`
          : "",
      ]
        .filter(Boolean)
        .join(" ");
      turns.push({
        speaker: "Analyst",
        text: cleanSpokenText(analystLine),
      });
    } else {
      const outside = sec.articles.find((a) => a.is_outside_bubble);
      const secText = [
        `In ${sec.title}: ${lead.title}. ${lead.short_hook}`,
        outside && outside.uid !== lead.uid
          ? `Plus an outside-your-bubble look at ${outside.title}.`
          : "",
      ]
        .filter(Boolean)
        .join(" ");
      turns.push({
        speaker: "Anchor",
        text: cleanSpokenText(secText),
      });
    }
  }

  turns.push({
    speaker: "Anchor",
    text: "That completes today's Morning Gazette. Have a focused day.",
  });

  const scriptText = turns.map((t) => t.text).join("\n\n");
  const wordCount = scriptText.split(/\s+/).filter(Boolean).length;
  const estimatedMinutes = Math.max(1, Math.round(wordCount / 150));

  return { scriptText, turns, estimatedMinutes };
}

export async function synthesizeMorningAudioUrl(
  edition: Edition,
  apiKey: string,
  style: Exclude<AudioStyle, "none"> = "executive_5m"
): Promise<{
  blobUrl: string;
  mimeType: string;
  modelUsed: string;
  scriptText: string;
  estimatedMinutes: number;
}> {
  const { scriptText, turns, estimatedMinutes } = compileMorningAudioScript(edition, style);
  const voice = style === "cozy_5m" ? "Aoede" : "Kore";
  const result = await generateGeminiAudio(apiKey, turns, {
    voice,
    cohostVoice: "Puck",
    multiSpeaker: style === "deep_dive_10m",
  });

  const copy = new Uint8Array(result.audioBytes.byteLength);
  copy.set(result.audioBytes);
  const blob = new Blob([copy.buffer], { type: result.mimeType || "audio/wav" });
  const blobUrl = URL.createObjectURL(blob);

  return {
    blobUrl,
    mimeType: result.mimeType,
    modelUsed: result.modelUsed,
    scriptText,
    estimatedMinutes,
  };
}

/**
 * 100% Free, Zero-Key, On-Device Browser Speech Synthesis (runs strictly on the user's own hardware).
 */
export function isLocalSpeechSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
}

function pickPreferredVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (!voices.length) return null;
  const preferredNames = [
    "Samantha", "Daniel", "Karen", "Moira", "Alex",
    "Google US English", "Google UK English Male", "Google UK English Female",
    "Microsoft Aria", "Microsoft Guy", "Microsoft Jenny",
  ];
  for (const name of preferredNames) {
    const hit = voices.find((v) => v.name.includes(name) && v.lang.startsWith("en"));
    if (hit) return hit;
  }
  return voices.find((v) => v.lang.startsWith("en") && v.localService) || voices.find((v) => v.lang.startsWith("en")) || voices[0];
}

export function startLocalBrowserSpeech(
  scriptText: string,
  options?: {
    rate?: number;
    onEnd?: () => void;
    onError?: (msg: string) => void;
  }
): { stop: () => void } {
  if (!isLocalSpeechSupported()) {
    options?.onError?.("Your browser does not support local speech synthesis.");
    return { stop: () => {} };
  }
  const synth = window.speechSynthesis;
  synth.cancel();

  // Split into sentence chunks (~240 chars) so Chrome/Safari never silently stalls on long utterances
  const sentences = scriptText
    .replace(/\n+/g, ". ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let buf = "";
  for (const s of sentences) {
    if ((buf + " " + s).length > 240 && buf) {
      chunks.push(buf.trim());
      buf = s;
    } else {
      buf = buf ? `${buf} ${s}` : s;
    }
  }
  if (buf.trim()) chunks.push(buf.trim());

  let stopped = false;
  const voice = pickPreferredVoice(synth.getVoices());
  const rate = options?.rate ?? 1.05;

  const speakIndex = (idx: number) => {
    if (stopped) return;
    if (idx >= chunks.length) {
      options?.onEnd?.();
      return;
    }
    const utt = new SpeechSynthesisUtterance(chunks[idx]);
    if (voice) utt.voice = voice;
    utt.rate = rate;
    utt.pitch = 1.0;
    utt.onend = () => speakIndex(idx + 1);
    utt.onerror = () => {
      if (!stopped) options?.onEnd?.();
    };
    synth.speak(utt);
  };

  speakIndex(0);

  return {
    stop: () => {
      stopped = true;
      synth.cancel();
    },
  };
}
