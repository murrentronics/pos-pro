import type { Config } from "tailwindcss";
import tailwindcssAnimate from "tailwindcss-animate";

const config: Config = {
  darkMode: ["class"],
  content: [
    "./index.html",
    "./index.capacitor.html",
    "./index.web.html",
    "./index.electron.html",
    "./src/**/*.{ts,tsx,js,jsx}",
  ],
  theme: {
    extend: {
      colors: {
        background:         "var(--background)",
        foreground:         "var(--foreground)",
        card: {
          DEFAULT:          "var(--card)",
          foreground:       "var(--card-foreground)",
        },
        popover: {
          DEFAULT:          "var(--popover)",
          foreground:       "var(--popover-foreground)",
        },
        primary: {
          DEFAULT:          "var(--primary)",
          foreground:       "var(--primary-foreground)",
        },
        secondary: {
          DEFAULT:          "var(--secondary)",
          foreground:       "var(--secondary-foreground)",
        },
        muted: {
          DEFAULT:          "var(--muted)",
          foreground:       "var(--muted-foreground)",
        },
        accent: {
          DEFAULT:          "var(--accent)",
          foreground:       "var(--accent-foreground)",
        },
        destructive: {
          DEFAULT:          "var(--destructive)",
          foreground:       "var(--destructive-foreground)",
        },
        success: {
          DEFAULT:          "var(--success)",
          foreground:       "var(--success-foreground)",
        },
        border:             "var(--border)",
        input:              "var(--input)",
        ring:               "var(--ring)",
      },
      borderRadius: {
        sm:   "calc(var(--radius) - 4px)",
        md:   "calc(var(--radius) - 2px)",
        lg:   "var(--radius)",
        xl:   "calc(var(--radius) + 4px)",
        "2xl":"calc(var(--radius) + 8px)",
      },
      backgroundImage: {
        "gradient-hero": "var(--gradient-hero)",
        "gradient-card": "var(--gradient-card)",
      },
      boxShadow: {
        elegant: "var(--shadow-elegant)",
        glow:    "var(--shadow-glow)",
      },
    },
  },
  plugins: [tailwindcssAnimate],
};

export default config;
