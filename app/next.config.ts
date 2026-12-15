import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // Bundle the sample visits read at runtime.
  outputFileTracingIncludes: {
    "/**/*": ["./test-data/**/*"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
