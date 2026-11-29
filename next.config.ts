import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // These packages ship native or WASM binaries and must stay external to the server bundle.
  serverExternalPackages: ["@huggingface/transformers", "onnxruntime-node", "pg"],
};

export default nextConfig;
