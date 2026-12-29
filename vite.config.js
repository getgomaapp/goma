// GitHub Pages serves static HTML. Install the policy before any resource tags.
// Vite's development server needs its own style injection and HMR connection.
const policy = [
  "default-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "script-src 'self' https://accounts.google.com/gsi/client",
  "script-src-attr 'none'",
  "style-src 'self' https://accounts.google.com/gsi/style",
  "img-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-src https://accounts.google.com/gsi/",
  "connect-src 'self' https://accounts.google.com/gsi/ https://openidconnect.googleapis.com/v1/userinfo https://www.googleapis.com/drive/v3/ https://www.googleapis.com/upload/drive/v3/",
].join("; ");

export default {
  plugins: [
    {
      name: "goma-browser-policy",
      apply: "build",
      transformIndexHtml() {
        return [
          {
            tag: "meta",
            attrs: { "http-equiv": "Content-Security-Policy", content: policy },
            injectTo: "head-prepend",
          },
        ];
      },
    },
  ],
  base: "./",
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
};
