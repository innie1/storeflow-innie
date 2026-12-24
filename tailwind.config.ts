import type { Config } from "tailwindcss";
import tailwindcssAnimate from "tailwindcss-animate";

export default {
  darkMode: ["class"],
  content: ["./pages/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  prefix: "",
  theme: {
    container: {
      center: true,
      padding: "1rem",
      screens: {
        "2xl": "1200px",
      },
    },
    extend: {
      fontFamily: {
        mono: ["Inter", "sans-serif"],
        display: ["Inter", "sans-serif"],
      },
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        gold: {
          DEFAULT: "hsl(var(--gold))",
          dim: "hsl(var(--gold-dim))",
          glow: "hsl(var(--gold-glow))",
        },
        yellow: {
          500: "hsl(var(--gold))",
          600: "hsl(var(--gold-dim))",
          400: "hsl(var(--gold-glow))",
        },
        surface: {
          1: "hsl(var(--surface-1))",
          2: "hsl(var(--surface-2))",
          3: "hsl(var(--surface-3))",
        },
        success: "hsl(var(--success))",
        warning: "hsl(var(--warning))",
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        "fade-in": {
          from: { opacity: "0", transform: "translateY(8px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        "peek-in": { "0%": { transform: "translateX(115%) rotate(8deg)" }, "70%": { transform: "translateX(-4%) rotate(-3deg)" }, "85%": { transform: "translateX(1%) rotate(1deg)" }, "100%": { transform: "translateX(0) rotate(0)" } },
        "peek-out": { from: { transform: "translateX(0)", opacity: "1" }, to: { transform: "translateX(115%)", opacity: "0" } },
        "bubble-pop": { "0%, 35%": { transform: "scale(0.6)", opacity: "0" }, "70%": { transform: "scale(1.04)", opacity: "1" }, "100%": { transform: "scale(1)", opacity: "1" } },
        "slide-up": {
          from: { opacity: "0", transform: "translateY(20px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        "pulse-gold": {
          "0%, 100%": { boxShadow: "0 0 0 0 hsl(45 90% 61% / 0.4)" },
          "50%": { boxShadow: "0 0 0 8px hsl(45 90% 61% / 0)" },
        },
        "voice-ring": {
          "0%": { transform: "scale(1)", opacity: "1" },
          "80%": { transform: "scale(2.2)", opacity: "0" },
          "100%": { transform: "scale(2.2)", opacity: "0" },
        },
        "mic-pop": {
          "0%, 100%": { transform: "scale(1)" },
          "50%": { transform: "scale(1.12)" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "fade-in": "fade-in 0.3s ease-out",
        "slide-up": "slide-up 0.4s ease-out",
        "peek-in": "peek-in 0.65s cubic-bezier(0.22, 1, 0.36, 1)",
        "peek-out": "peek-out 0.35s ease-in forwards",
        "bubble-pop": "bubble-pop 0.7s ease-out",
        "pulse-gold": "pulse-gold 2s infinite",
        "voice-ring": "voice-ring 1.4s ease-out infinite",
        "mic-pop": "mic-pop 0.6s ease-in-out infinite",
      },
    },
  },
  plugins: [tailwindcssAnimate],
} satisfies Config;
