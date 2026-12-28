# Run the whole website on your Mac

```bash
npm install      # first time only
npm run local
```

Then open http://localhost:3000. No accounts, API keys or internet services are needed. Press Ctrl+C to stop.

Needs macOS 14 or newer, Node 22.13 or newer, and Apple's command line tools (`xcode-select --install`).

| Live site uses | On your Mac |
| --- | --- |
| Supabase (orders, reviews, photos) | A database file and a photo folder in `.local-data/` |
| PhotoRoom (background removal) | Apple's built-in Vision framework |
| AWS Rekognition (face check) | Apple's built-in Vision framework |
| Stripe (payments) | A pretend payment page. No money moves. Only shown when a price is above $0 |
| Resend (email) | An inbox at http://localhost:54321/inbox. Nothing is really sent |
| Google Places (store finder) | Sample stores, clearly labelled. Not real shops |
| Scheduled jobs | Same as live: failed emails retry every 5 minutes, photos are deleted 48 hours after an order |

**Admin page:** http://localhost:3000/admin. The password is `adminPassword` in `.local-data/secrets.json`, or your own `ADMIN_PASSWORD` if you set one in `.env.local`.

**Using a real service:** fill in all of its keys in `.env.local` and restart. Only that service changes; the startup message shows which ones are real.

**Starting fresh:** stop the site and delete the `.local-data` folder. This erases all local orders, photos and emails.

**Privacy:** both servers accept connections from this Mac only, and `.local-data/` is ignored by git.

**Other ports:** `PORT=3001 LOCAL_SERVICES_PORT=54322 npm run local`
