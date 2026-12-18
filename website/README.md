# travel-receipt.com marketing site

Static site for the apex domain `https://travel-receipt.com`.

## Contents

- `/` — short product landing
- `/privacy-policy` and `/privacy-policy/` — Privacy Policy

## Deploy (Cloudflare Pages)

Project name: `travel-receipt` (Direct Upload; not the Expo app `ttr-travel`).

```bash
./workers/receipt-upload/node_modules/.bin/wrangler pages deploy website \
  --project-name travel-receipt \
  --branch main \
  --commit-dirty=true
```

Production preview host: `https://travel-receipt.pages.dev`

Custom domains `travel-receipt.com` and `www.travel-receipt.com` are registered on the Pages project. They require DNS CNAMEs in the Cloudflare zone (same account) pointing at `travel-receipt.pages.dev` (proxied).
