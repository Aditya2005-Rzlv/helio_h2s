"use client";

// HELIOS — Mission Control connects city models and the India solar hub.
// The Google 3D globe flies between destinations with a cinematic swoop,
// then hands off into each city's specialised module. This is the demo's spine.

import { useState } from "react";
import Link from "next/link";
import DemoTour, { type DemoStep } from "@/components/v2/DemoTour";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowRight, Globe2 } from "lucide-react";
import MissionControlGlobe from "@/components/MissionControlGlobe";
import { CITIES } from "@/lib/cities";

export default function MissionControl() {
  const [activeIndex, setActiveIndex] = useState(0);
  const active = CITIES[activeIndex];

  const selectCity = (i: number) => {
    if (i === activeIndex) return;
    setActiveIndex(i);
  };

  const sgIndex = Math.max(0, CITIES.findIndex((c) => c.code === "SG"));
  const welcome: DemoStep[] = [
    {
      title: "Hi, this is HELIOS",
      criteria: [{ id: "impact", proof: "Theme: <b>Sustainability &amp; Social Impact</b>. Helps cities decide where climate money goes, with carbon, heat, air, water and people in one view." }],
      google: ["Photorealistic 3D Tiles", "Map Tiles API", "Cloud Run"],
      body: "HELIOS is a <b>world engine</b> for climate decisions in Asian cities. It rebuilds real cities from open government and science data, then lets you change them (shade a walkway, add a cycle link, put solar on a roof) and watch carbon, heat, money and people respond.<br><br>We poured our hearts and souls into this, and there is a <i>lot</i> in it. This short tour gets you oriented, then a guided journey takes over: <b>Singapore → Bangkok → Hanoi → Bengaluru</b>, each one driving the real app (about 5–10 minutes; skim if you like, every step is clickable). Press <b>Next</b> (or →).",
    },
    {
      element: '[data-tour="city-rail"]',
      title: "Four cities, four climate levers",
      criteria: [{ id: "impact", proof: "Four real levers: mobility, rooftop solar, EV charging and urban cooling and water, each where it matters most." }, { id: "tech", proof: "One engine behind all four, so it is <b>scalable</b> to new cities and new levers." }],
      body: "<b>Singapore</b>: a full city simulation with AI agents, compliance and finance. <b>Bangkok</b>: building-by-building rooftop solar. <b>Hanoi</b>: where to put EV chargers on a coal-heavy grid. <b>India</b>: urban cooling and water for eight cities. Click a city to fly the globe there.",
    },
    {
      title: "Built on Google, top to bottom",
      criteria: [{ id: "tech", proof: "Google's AI stack end to end: Gemini, Gemma, the Agent Development Kit, Search grounding, Solar API, 3D Tiles, Air Quality and Weather, on Cloud Run." }],
      body: "Every layer of HELIOS runs on Google. <b>Gemini 3.8 Flash on Vertex AI</b> reasons, drafts law and speaks for residents. <b>Agent Development Kit</b> runs our agent teams, with <b>Google Search grounding</b> for live facts. <b>Gemini 3.1 Flash Image</b> paints solar panels onto real roofs. The <b>Solar API</b>, <b>Photorealistic 3D Tiles</b>, <b>Street View</b>, <b>Air Quality</b> and <b>Weather</b> APIs ground every number in the real world. And all of it is served from <b>Cloud Run</b>.<br><br>It even runs <b>offline</b>: the same features work on <b>Gemma 4</b>, Google's open model, running entirely on a laptop. We tested it on an M4 MacBook Pro with 48 GB of memory and it held up well.<br><br>Watch for the Google colour bar on each tour card: it marks where we use them.",
      google: ["Gemini 3.8 Flash", "Gemini 3.1 Flash Image", "Vertex AI", "Agent Development Kit", "Google Search grounding", "Gemma 4 (on-device)", "Solar API", "Photorealistic 3D Tiles", "Maps JavaScript API", "Street View Static API", "Places API", "Air Quality API", "Weather API", "Cloud Run", "Cloud Build"],
    },
    {
      title: "What you're judging, and where you'll see it",
      body: "Every tour card that proves a judging criterion carries a coloured <b>⚖ stamp</b>. The short version:<br><br><b style=\"color:#a78bfa\">Technical Merit &amp; Gen AI · 40%</b>: 11 specialist Google ADK agents, Gemini and Gemma, and a guardrail that traces every number to a tool result. Real data (123,714 buildings, fare-card trips, the census). <b>Scalable</b>: one pipeline, 7 countries, Cloud Run.<br><br><b style=\"color:#34d399\">Problem Alignment &amp; Impact · 25%</b>: Sustainability &amp; Social Impact. Where should a city spend its climate money? Carbon, heat, haze, equity and the law in one answer, ending in a fundable decision, and <b>scalable</b> to 7 countries already.<br><br><b style=\"color:#fbbf24\">Innovation &amp; Creativity · 25%</b>: a world engine, not a chatbot. Plain English becomes a simulated policy; live incidents stress-test it; law runs as code.<br><br><b style=\"color:#38bdf8\">User Experience · 10%</b>: this tour drives the real app for you, then hands you the controls.",
    },
    {
      element: '[data-tour="city-card"]',
      title: "Start in Singapore",
      criteria: [{ id: "ux", proof: "One click from the globe into a living city; the tour drives everything from there." }],
      body: "Singapore is the flagship, and <b>Jurong East</b> is the district we have tuned end to end for this proof of concept. Press <b>Finish</b> to open it; a step-by-step tour of the whole engine starts there, then flies you through the other three countries.",
      before: () => setActiveIndex(sgIndex),
      wait: 900,
    },
  ];

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-bg grain">
      <MissionControlGlobe
        cities={CITIES}
        activeIndex={activeIndex}
      />

      {/* Brand */}
      <div className="absolute top-6 left-6 z-30 pointer-events-none">
        <div className="flex items-center gap-2">
          <Globe2 className="w-5 h-5 text-solar-400" />
          <span className="font-display text-lg text-solar-gradient leading-none">HELIOS</span>
        </div>
        <div className="text-white/55 text-[12px] mt-1">Mission Control</div>
        <div className="text-white/35 text-[11px] mt-0.5 max-w-[240px]">
          Across Asia · local evidence · better climate decisions
        </div>
        <div className="v2 mt-3 w-fit pointer-events-auto" style={{ background: "transparent" }}>
          <DemoTour label="Tour" steps={welcome} autoStart required next={{ href: "/sg", label: "Singapore", to: "SG" }} />
        </div>
      </div>

      {/* Entry stays available while the globe loads or reports an error. */}
      <div data-tour="city-card" className="absolute top-28 left-4 right-4 z-30 sm:top-6 sm:left-auto sm:right-6 sm:w-[340px]">
        <AnimatePresence mode="wait">
          <motion.div
            key={active.code}
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.4 }}
            className="glass rounded-2xl p-4 shadow-panel"
          >
            <div className="flex items-center gap-2">
              <span className="text-xl">{active.flag}</span>
              <div>
                <div className="font-display text-base text-white leading-none">{active.label}</div>
                <div className={`text-[11px] ${active.accent} mt-0.5`}>{active.lever}</div>
              </div>
            </div>
            <p className="text-[12px] text-white/70 mt-3 leading-snug">{active.hook}</p>
            <div className="text-[10.5px] text-white/40 mt-2 leading-snug">✓ {active.proves}</div>
            <AnimatePresence>
                <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.2 }}>
                  <Link
                    href={active.route}
                    className="mt-3 w-full flex items-center justify-center gap-1.5 rounded-lg bg-solar-400/90 hover:bg-solar-400 py-2 text-[12px] font-medium text-black transition-colors"
                  >
                    {active.code === "IN" ? "Explore India cities" : `Enter ${active.label} model`} <ArrowRight size={14} />
                  </Link>
                </motion.div>
            </AnimatePresence>
          </motion.div>
        </AnimatePresence>
      </div>

      {/* City rail */}
      <div className="absolute bottom-6 left-4 right-4 z-30 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:w-max sm:max-w-[calc(100vw-2rem)]">
        <div data-tour="city-rail" className="grid grid-cols-2 sm:flex overflow-x-auto items-center gap-2 p-1.5 rounded-2xl glass shadow-panel">
          {CITIES.map((c, i) => {
            const isActive = i === activeIndex;
            return (
              <button
                key={c.code}
                onClick={() => selectCity(i)}
                aria-pressed={isActive}
                className={`relative shrink-0 px-4 py-2.5 rounded-xl text-left transition-colors ${isActive ? "text-white" : "text-white/55 hover:text-white/85"}`}
              >
                {isActive && (
                  <motion.div
                    layoutId="city-pill"
                    className="absolute inset-0 rounded-xl bg-gradient-to-br from-solar-400/25 to-solar-600/10 border border-solar-400/30"
                    transition={{ type: "spring", stiffness: 380, damping: 30 }}
                  />
                )}
                <span className="relative flex items-center gap-2">
                  <span className="text-base">{c.flag}</span>
                  <span className="flex flex-col leading-tight">
                    <span className="text-[13px] font-medium">{c.label}</span>
                    <span className={`text-[10px] ${isActive ? c.accent : "text-white/40"}`}>{c.lever}</span>
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div
        className="pointer-events-none absolute inset-0 z-[2]"
        style={{ background: "radial-gradient(circle at 50% 45%, transparent 55%, rgba(0,0,0,0.5) 100%)" }}
      />
    </div>
  );
}
