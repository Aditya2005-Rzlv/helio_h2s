"use client";

// Landing and sign-in. One button signs the visitor in through their organisation; its name, mark
// and colour then follow them onto the title page, the guide and the deck the decision brief
// exports. No password is asked for here: this identifies the organisation, it is not account security.

import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { BRANDS, saveBrand } from "@/lib/next/brand";

const ORG = BRANDS[0];

export default function Login() {
  const [leaving, setLeaving] = useState(false);
  const accent = `#${ORG.accent}`;

  const signIn = () => {
    saveBrand(window.localStorage, ORG.id);
    setLeaving(true);
    // The pulse plays out, then the title page opens.
    window.setTimeout(() => window.location.assign("/welcome"), 700);
  };

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#07080c] px-6 text-white">
      {/* Rings that spread from the centre: the same pulse the map gives when a plan changes. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center">
        {[0, 1, 2].map((i) => (
          <span key={i} className="login-ring absolute rounded-full border" style={{ borderColor: "#FFD24A", animationDelay: `${i * 1.3}s`, animationDuration: leaving ? "0.7s" : "4s" }} />
        ))}
      </div>
      <div className="relative w-full max-w-md text-center">
        <p className="text-[12px] uppercase tracking-[0.45em] text-amber-300">The world engine</p>
        <h1 className="mt-4 font-display text-7xl font-semibold tracking-tight">HELIOS</h1>
        <p className="mx-auto mt-4 max-w-sm text-[15px] leading-relaxed text-white/70">Change a street, a roof or a harvest, and see what happens to people, carbon and money before you spend.</p>
        <button
          type="button"
          onClick={signIn}
          disabled={leaving}
          className="mx-auto mt-10 flex w-full max-w-xs items-center justify-center gap-3 rounded-xl px-5 py-3.5 text-[15px] font-semibold text-black transition hover:brightness-110 disabled:opacity-60"
          style={{ background: accent }}
        >
          {ORG.logo && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={ORG.logo} alt="" className="h-6 w-6 rounded-full bg-black/10" />
          )}
          Sign in with {ORG.name} <ArrowRight size={16} />
        </button>
        <a href="/" className="mt-4 inline-block text-[13px] text-white/50 underline underline-offset-4 hover:text-white/80">
          Continue without signing in
        </a>
      </div>
      <style>{`
        .login-ring { width: 40vmin; height: 40vmin; opacity: 0; animation: login-pulse 4s ease-out infinite; }
        @keyframes login-pulse { 0% { transform: scale(0.4); opacity: 0.55; } 100% { transform: scale(3.2); opacity: 0; } }
        @media (prefers-reduced-motion: reduce) { .login-ring { animation: none; opacity: 0.15; } }
      `}</style>
    </main>
  );
}
