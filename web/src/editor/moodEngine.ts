import type {
  Blueprint,
  EditorialMood,
  TasteProfile,
  WeatherData,
} from "../schema/blueprint";

export interface ResolvedMoodContext {
  selectedMood: EditorialMood;
  effectiveMood: Exclude<EditorialMood, "auto">;
  label: string;
  editorNote: string;
  promptDirective: string;
  tempoHint: string;
  timeBucket: "early_morning" | "morning" | "midday" | "evening" | "nightcap";
}

export const MOOD_OPTIONS: Array<{
  id: EditorialMood;
  icon: string;
  label: string;
  shortDesc: string;
}> = [
  {
    id: "auto",
    icon: "✨",
    label: "Auto",
    shortDesc: "Adapts to your time, weather & reading tempo",
  },
  {
    id: "sharp_brief",
    icon: "☕",
    label: "Sharp & Brief",
    shortDesc: "Busy morning — punchy numbers, zero fluff",
  },
  {
    id: "deep_curious",
    icon: "🔬",
    label: "Deep & Curious",
    shortDesc: "High focus — papers, mechanisms & technical depth",
  },
  {
    id: "calm_reflective",
    icon: "🌿",
    label: "Calm & Reflective",
    shortDesc: "Unhurried narrative, perspective, less drama",
  },
  {
    id: "contrarian_bold",
    icon: "⚡",
    label: "Contrarian & Bold",
    shortDesc: "Podcast clashes, bold bets & outside-bubble takes",
  },
];

function detectReadingTempo(tasteProfile?: TasteProfile | null): {
  tempo: "skimming" | "balanced" | "deep_reading";
  avgDwellSec: number;
  sampleCount: number;
} {
  const recent = (tasteProfile?.read_history || []).slice(-12);
  const dwells = recent
    .map((r) => r.dwell_ms)
    .filter((d): d is number => typeof d === "number" && d >= 1000);
  if (dwells.length < 3) {
    return { tempo: "balanced", avgDwellSec: 0, sampleCount: dwells.length };
  }
  const avgSec = Math.round(dwells.reduce((s, d) => s + d, 0) / dwells.length / 1000);
  if (avgSec <= 14) return { tempo: "skimming", avgDwellSec: avgSec, sampleCount: dwells.length };
  if (avgSec >= 40) return { tempo: "deep_reading", avgDwellSec: avgSec, sampleCount: dwells.length };
  return { tempo: "balanced", avgDwellSec: avgSec, sampleCount: dwells.length };
}

/**
 * Computes a deeply personal, 100% client-side editorial mood & pacing directive
 * from time of day, weekday/weekend, local weather, reading tempo, and optional user mood tap.
 */
export function resolveEditorialMood(
  blueprint: Blueprint,
  options?: {
    tasteProfile?: TasteProfile | null;
    weather?: WeatherData | null;
    now?: Date;
  }
): ResolvedMoodContext {
  const now = options?.now ?? new Date();
  const hour = now.getHours();
  const day = now.getDay(); // 0=Sun, 6=Sat
  const isWeekend = day === 0 || day === 6;
  const isMonday = day === 1;
  const isFriday = day === 5;

  const timeBucket: ResolvedMoodContext["timeBucket"] =
    hour < 8
      ? "early_morning"
      : hour < 12
        ? "morning"
        : hour < 17
          ? "midday"
          : hour < 21
            ? "evening"
            : "nightcap";

  const weatherCond = (options?.weather?.condition || "").toLowerCase();
  const isCozyWeather =
    weatherCond.includes("rain") ||
    weatherCond.includes("drizzle") ||
    weatherCond.includes("snow") ||
    weatherCond.includes("fog") ||
    weatherCond.includes("storm");

  const { tempo, avgDwellSec } = detectReadingTempo(options?.tasteProfile);
  const selectedMood: EditorialMood = blueprint.editorial.mood || "auto";

  let effectiveMood: Exclude<EditorialMood, "auto">;
  if (selectedMood !== "auto") {
    effectiveMood = selectedMood;
  } else if (isWeekend || timeBucket === "nightcap" || (isCozyWeather && timeBucket === "evening")) {
    effectiveMood = "calm_reflective";
  } else if (tempo === "skimming" || (isMonday && timeBucket === "early_morning")) {
    effectiveMood = "sharp_brief";
  } else if (
    tempo === "deep_reading" ||
    (blueprint.profile.research_depth ?? 40) >= 75 ||
    blueprint.profile.education_level === "phd"
  ) {
    effectiveMood = "deep_curious";
  } else if (isFriday) {
    effectiveMood = "contrarian_bold";
  } else {
    effectiveMood = "sharp_brief";
  }

  const cityShort = options?.weather?.location?.split(",")[0] || blueprint.profile.cities[0]?.name.split(",")[0] || "";
  const timePhrase =
    timeBucket === "early_morning"
      ? "early morning"
      : timeBucket === "morning"
        ? "morning"
        : timeBucket === "midday"
          ? "midday"
          : timeBucket === "evening"
            ? "evening"
            : "late-night";

  const weatherPhrase =
    isCozyWeather && cityShort
      ? ` on a ${weatherCond} ${timePhrase} in ${cityShort}`
      : cityShort
        ? ` this ${timePhrase} in ${cityShort}`
        : ` this ${timePhrase}`;

  const tempoHint =
    tempo === "skimming"
      ? `Reader has been scanning briskly (~${avgDwellSec}s/story) — keep paragraphs ultra-crisp and front-load concrete takeaways.`
      : tempo === "deep_reading"
        ? `Reader has been diving deeply (~${avgDwellSec}s/story) — reward their focus with rich mechanisms, nuances, and primary evidence.`
        : "Balanced editorial pacing — clear thesis first, crisp supporting facts second.";

  const customNote = (blueprint.editorial.editor_note || "").trim();

  const moodMeta: Record<
    Exclude<EditorialMood, "auto">,
    { label: string; editorNote: string; directive: string }
  > = {
    sharp_brief: {
      label: "Sharp & Brief",
      editorNote: `Tight, high-signal pacing${weatherPhrase}.`,
      directive:
        "Mood: SHARP & BRIEF. Write with crisp executive velocity — concrete numbers, decisive phrasing, zero throat-clearing, clear 'so what' impact.",
    },
    deep_curious: {
      label: "Deep & Curious",
      editorNote: `High-focus technical & research depth${weatherPhrase}.`,
      directive:
        "Mood: DEEP & CURIOUS. Lean into mechanisms, peer-reviewed research insights, trade-offs, and first-principles technical analysis.",
    },
    calm_reflective: {
      label: "Calm & Reflective",
      editorNote: `Unhurried, low-noise perspective${weatherPhrase}.`,
      directive:
        "Mood: CALM & REFLECTIVE. Warm, literary, unhurried broadsheet voice — dial down sensationalism/outrage, elevate long-arc trends, science, culture, and thoughtful synthesis.",
    },
    contrarian_bold: {
      label: "Contrarian & Bold",
      editorNote: `Spotlighting sharp debates, bets & blind spots${weatherPhrase}.`,
      directive:
        "Mood: CONTRARIAN & BOLD. Highlight sharpest disagreements, podcast-world controversies, unconventional theses, and strategic inflection points.",
    },
  };

  const chosen = moodMeta[effectiveMood];
  const promptDirective = [
    chosen.directive,
    `Local moment: ${isWeekend ? "Weekend" : "Weekday"} ${timePhrase}${cityShort ? ` in ${cityShort}` : ""}${options?.weather ? ` (${options.weather.current_temp}${options.weather.unit_symbol}, ${options.weather.condition})` : ""}.`,
    tempoHint,
    customNote ? `Reader's personal note to editor (highest priority): "${customNote}"` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    selectedMood,
    effectiveMood,
    label: selectedMood === "auto" ? `Auto · ${chosen.label}` : chosen.label,
    editorNote: customNote ? `${chosen.editorNote} Note active: "${customNote}"` : chosen.editorNote,
    promptDirective,
    tempoHint,
    timeBucket,
  };
}
