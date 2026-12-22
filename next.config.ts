import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
      {source:"/api/:path*",headers:[{key:"Content-Security-Policy",value:"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"}]},
      ...["/api/:path*","/auth/:path*","/workspace/:path*","/portal/:path*","/issued/:path*","/sign-in","/request"].map(source=>({
        source,headers:[{key:"X-Robots-Tag",value:"noindex, nofollow"}],
      })),
    ];
  },
};

export default config;
