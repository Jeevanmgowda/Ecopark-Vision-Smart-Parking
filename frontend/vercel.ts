// API requests stay on the dashboard origin so that session cookies are first-party.
const backend = new URL(process.env.ECOPARK_BACKEND_URL || "about:blank");
if (backend.protocol !== "https:" || backend.href !== backend.origin + "/") {
  throw new Error("Set ECOPARK_BACKEND_URL to the HTTPS origin of the persistent EcoPark service.");
}
export const config = {
  framework: "vite",
  buildCommand: "VITE_ECOPARK_DASHBOARDS=1 npm run build",
  outputDirectory: "dist",
  rewrites: [
    { source: "/local/:path*", destination: backend.origin + "/local/:path*" },
    ...["driver", "staff", "admin", "display"].map((route) => ({
      source: "/" + route, destination: "/index.html",
    })),
  ],
  headers: [{
    source: "/(.*)",
    headers: [
      {key:"X-Content-Type-Options", value:"nosniff"},
      {key:"X-Frame-Options", value:"DENY"},
      {key:"Referrer-Policy", value:"no-referrer"},
      {key:"Permissions-Policy", value:"camera=(self), microphone=(), geolocation=(self)"},
      {key:"Content-Security-Policy", value:"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:"},
    ],
  }],
};
