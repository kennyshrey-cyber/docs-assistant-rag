import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // These packages ship native or WASM binaries and must stay external to the server bundle.
  serverExternalPackages: ["@huggingface/transformers", "onnxruntime-node", "pg"],
  // The API routes read the timetable and docs from disk at runtime, so ship them with the functions.
  outputFileTracingIncludes: {
    "/api/**": ["./data/**/*"],
  },
};

export default nextConfig;
