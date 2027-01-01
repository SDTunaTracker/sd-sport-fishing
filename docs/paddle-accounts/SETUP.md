# Paddletracker accounts: switching them on

Paddletracker has its own accounts, separate from Tuna Tracker: its own sign-in, database, photo storage
and sign-in emails. The code is live on the site but hidden. "Sign in" appears only once the backend
below is running. Until then everything works as before, saved on each device.

## What people get

- **Sign in with an email code.** They type their email, get a 6-digit code, and they're in for 180 days on that device. No passwords.
- **This is me** claims a paddler page for their account right away (one account per page). You get an email each time, and can undo it.
- **Edit my page:** a profile photo, a few lines about themselves, home break, boards, and Instagram and Strava links. The photo also shows next to their name in rankings and results.
- **My season** and "This is me" follow them to every device they sign in on.
- **Delete account** removes the account, the photo and the saved season.

You, signed in with your email, see **Recent changes** under Account: every claim, new photo and page edit, with Undo / Remove / Clear.

## Your steps (about 15 minutes, all in the browser)

1. **Turn on R2 (photos).** Cloudflare dashboard → R2 Object Storage → turn it on. It asks for a card on file.
   At this size it's free (the free tier is 10 GB stored; profile photos are about 60 KB each).

2. **Choose how sign-in emails are sent.** Pick one:
   - **Cloudflare Email Sending (simplest).** Needs the Workers Paid plan, **$5 a month**, which includes 3,000 emails a month.
     Dashboard → Workers & Pages → Plans. The deploy job turns on sending for thetunatracker.com by itself.
   - **Resend (free up to 3,000 emails a month, 100 a day).** Make an account at resend.com, add the domain
     thetunatracker.com and add the DNS records it shows in Cloudflare DNS, then create an API key.

3. **Make a Cloudflare API token for the deploy job.** Dashboard → My Profile → API Tokens → Create Token →
   template "Edit Cloudflare Workers", then add **Account → D1 → Edit**, **Account → Workers R2 Storage → Edit**
   and, if you chose Cloudflare Email Sending, **Account → Email Sending → Edit** and **Zone → DNS → Edit** for thetunatracker.com.

4. **Add these GitHub secrets** (github.com/SDTunaTracker/sd-sport-fishing → Settings → Secrets and variables → Actions → New repository secret):
   - `PADDLE_CF_TOKEN`: the token from step 3
   - `PADDLE_CF_ACCOUNT_ID`: your Cloudflare account ID (on the right side of the dashboard's Workers & Pages page)
   - `PADDLE_OWNER_EMAIL`: your email (claim emails and the Recent changes list)
   - `PADDLE_RESEND_KEY`: only if you chose Resend

5. **Tell Claude.** It runs the deploy job ("Paddletracker accounts (deploy)" in GitHub Actions), which creates the
   database and photo bucket, sets a random signing secret, deploys, and checks the site answers. Then it signs in
   on the live site at phone width to check the whole thing.

## Before it goes live: privacy page

The site's privacy page describes Tuna Tracker accounts (Clerk). It needs a Paddletracker section. Proposed text:

> **Paddletracker accounts.** If you sign in to Paddletracker, we keep your email address, what you add to your
> paddler page (photo, about you, home break, boards, Instagram and Strava links), and your My season races.
> Your page details are public on your paddler page. Signing in sets one cookie (pt_sess) that keeps you signed
> in on that device; it isn't used for anything else. Sign-in codes and session cookies are stored only in
> scrambled (hashed) form. We use a scrambled, day-only version of your IP address to limit how many sign-in
> emails can be sent, and delete it after a day. You can delete your account at any time from Account →
> Delete account, which removes your email, page details, photo and saved season.

## For developers

- Worker: `cloudflare-worker/paddle-accounts.js`, config `paddle-accounts-wrangler.toml`, schema `paddle-accounts-schema.sql`.
- Site: `web/paddle-account.jsx` (store + screens), used by `paddle-mode.jsx` (header button), `paddle-races.jsx`
  (My season sync, photos in PrAvatar) and `paddle-paddlers.jsx` (claims, About card).
- Tests: `node --test tests/paddle-accounts/worker.test.mjs`
- Local preview with no Cloudflare account: run the site server on 8765, then
  `node scripts/paddle-accounts-dev-server.mjs` and open http://localhost:8790/sd/paddle. Codes print in that terminal.
