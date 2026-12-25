import type { NextConfig } from 'next'

const config: NextConfig = {
  // This folder sits inside a bigger repository; keep Next from looking above it.
  turbopack: { root: import.meta.dirname },
  outputFileTracingRoot: import.meta.dirname,
  outputFileTracingIncludes: { '/api/**': ['./content/**'] },
  images: { localPatterns: [{ pathname: '/maps/**' }] },
  poweredByHeader: false,
}
export default config
