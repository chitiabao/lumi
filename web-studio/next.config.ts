import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";

const nextConfig: NextConfig = {
  devIndicators: false,
  allowedDevOrigins: ["127.0.0.1"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default function config(phase: string): NextConfig {
  const desktop = phase === PHASE_PRODUCTION_BUILD && process.env.LUMI_DESKTOP === "1";
  return {
    ...nextConfig,
    ...(desktop && { output: "standalone" }),
    env: { LUMI_DESKTOP: desktop ? "1" : "0" },
  };
}
