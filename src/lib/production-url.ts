// 本番のアドレス。LINE の知らせに付けるリンクなどの土台にする。
//
// 2026-12 に Vercel（houkago-day-service-app-kotti.vercel.app）から Cloudflare Workers の
// 会社のドメインのサブドメインへ移した（docs/cloudflare-migration.md）。
// 名前を変えるときは、ここと wrangler.jsonc の routes、vercel.json の redirects、
// scripts/cf.mjs の PRODUCTION_APP_URL、.env.cloudflare-production の NEXT_PUBLIC_APP_URL をそろえる。
export const PRODUCTION_APP_URL = 'https://houkago.plus-one-naruse.com'
