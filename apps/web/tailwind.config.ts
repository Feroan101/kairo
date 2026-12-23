import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "#0b0f14",
        panel: "#121821",
        panel2: "#18212c",
        line: "#263241",
        text: "#e6edf3",
        muted: "#9aa7b4",
        accent: "#7dd3a7",
        danger: "#f87171",
        warn: "#fbbf24",
      },
    },
  },
  plugins: [],
} satisfies Config;
