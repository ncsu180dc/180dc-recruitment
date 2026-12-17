# 180DC NC State recruitment

The club's recruitment app. Applications still come in through Google Forms and candidates book interviews on Google Calendar. This app pulls both together so exec can review, rate and rank everyone in one place, like the old master spreadsheet but shared and repeatable every semester.

- **Import:** download the Google Form responses as a CSV and drop the file in. Everyone becomes a candidate. Re-import whenever new responses come in: people are updated, never duplicated, and their votes, ratings and decisions are kept.
- **Google Calendar sync:** when a candidate books a slot on your booking page, a small Google Apps Script sends it to the app within 10 minutes. The app matches the booking to the candidate by email (or by name) and adds it to the Interviews tab with the time and room. Cancelled bookings drop off and rescheduled ones move. Any booking it can't match is listed so someone can pick who it is.
- **Evaluation:** this mirrors the spreadsheet.
  - Application review: each exec or shadow leaves a vote and a comment.
  - Round 1 and Round 2 mastersheets: exec, shadow, rating out of 10, comments and advocates per interview.
  - Rankings: final score = behavioral × 0.6 + case × 0.4.
  - Final selection, with client teams.

The data lives in Supabase and the site is hosted on GitHub Pages. Both are free at our size.

## How a cycle runs

1. **Settings:** create the cycle (teams, weights, calendar settings and CSV column choices carry over) and set it to **Active**.
2. **Import:** after applications close, or as often as you like while they're open, download the form CSV and import it. If Consultant and DCP use separate forms, import each file and pick its track.
3. **Blind screening:** on the **Screening** tab, an admin ticks who's reviewing (exec, plus shadows in fall) and clicks **Assign**. Each applicant gets 2 different reviewers, split evenly. Everyone works through their own queue, seeing only "Applicant #017" and the answers (no name, email, year, graduation date or resume), and votes Green, Yellow or Red. The Results list sorts by votes; invite all Green + Green in one click, cut Red + Red, and discuss the mixed ones. After each new import, click Assign again and only the new applicants are handed out.
4. **Round 1:** send invites with your Google Calendar booking link. The Outbox drafts them, or send them yourself. Bookings appear under **Interviews** on their own. Assign the exec and shadow, then enter the rating, comments and advocates.
5. **Round 2** works the same way with the case booking page. **Rankings** sorts by final score.
6. **Final list:** set Accepted, Waitlist, No reply or Declined, assign client teams, and copy email lists.
7. **Next semester:** create a new cycle and set it to Active; the old one is archived automatically. Past cycles stay in the Cycle menu.

Stages move on their own: Applied → Round 1 → Round 2 → Offer pending → Member, or Cut at app / R1 / R2, Waitlist, No reply or Declined.

---

## One-time setup (about 30 minutes)

You need a GitHub account, a Supabase account (sign in with GitHub) and the Google account that owns your booking pages (probably the club Gmail).

### 1. Put the code on GitHub
1. Create a new repository, e.g. `180dc-recruitment`, and upload everything in this folder (or `git push` it).
2. In the repo, go to **Settings → Pages → Build and deployment → Source: GitHub Actions**. The included workflow publishes the `web/` folder on every push to `main`.
3. Your site will be at `https://YOUR-USERNAME.github.io/180dc-recruitment`.

### 2. Create the Supabase project
1. At supabase.com, click **New project** (free tier, region US East).
2. **SQL Editor → New query:** paste all of `supabase/migrations/001_schema.sql` and click **Run**. Then do the same with `supabase/migrations/002_screening.sql` (blind screening).
3. Optional: in a new query, paste `fall_2026.sql` and run it. It's sent separately and is **not** in this repo. It loads Fall '26 as an archived cycle: 85 applicants, interviews, ratings, decisions and teams.
   - That file holds applicants' names, emails, answers and interview comments. Never commit it: GitHub Pages repos are usually public. Run it once, then delete your copy. `.gitignore` already blocks `supabase/seed/`.
4. **Make yourself the first admin.** Run this with your own name and email:
   ```sql
   insert into members (name, email, role) values ('Saad', 'smshaik2@ncsu.edu', 'admin')
   on conflict (email) do update set role = 'admin';
   ```
   If you loaded Fall '26, a "Saad" row already exists without an email. Run this instead:
   `update members set email = 'smshaik2@ncsu.edu', role = 'admin' where name = 'Saad';`

### 3. Connect the site to Supabase
1. In Supabase, open **Project Settings → API** and copy the **Project URL** and the **anon public** key.
2. Put them in `web/config.js` and push.
   - The anon key is meant to be public. Row level security means it can't read any applicant data. The only thing it can do on its own is sync calendar bookings, and only with the secret from step 5.

### 4. Sign-in emails
1. **Authentication → URL Configuration:** set **Site URL** to your GitHub Pages address, and add the same address under **Redirect URLs**.
2. **Authentication → SMTP Settings:** turn on custom SMTP with the club Gmail: host `smtp.gmail.com`, port `465`, username = the Gmail address, password = a Gmail **app password**. Supabase's built-in mailer only sends a few sign-in emails an hour, which isn't enough for a team.
   - To make an app password: Google Account → Security → 2-Step Verification (must be on) → App passwords.

### 5. Google Calendar sync
1. **Booking pages.** In Google Calendar, signed in as the club account, create an appointment schedule for each round: **Create → Appointment schedule**.
   - Put the round in the title, e.g. **"180DC Round 1 Interview"** and **"180DC Round 2 Case Interview"**. The app only picks up events whose title contains those words; you can change the words in Settings.
   - Put the room in the **location** so it shows up on the interview.
   - In the booking form settings, keep **email** required (it's on by default). Tell candidates to book with the email they applied with; the invite emails already say so.
2. In the app, go to **Settings → Google Calendar**:
   - Paste each schedule's booking page link. These go into the invite emails.
   - Set the cycle to **Active**.
   - Click **Show sync secret** and copy it.
3. Go to **script.google.com**, signed in as the same Google account, and create a **New project**. Paste in `google/CalendarSync.gs`, then fill in the four settings at the top: Supabase URL, anon key, sync secret, and the calendar (leave it as `primary` for the account's main calendar).
4. Choose **setup** in the function menu and click **Run**. Approve the permissions. It syncs right away, then every 10 minutes. **Settings → Sync status** in the app shows the last run.

More than one calendar? If each interviewer has their own booking page, run the script from each person's account, or share their calendars with the club account and list them in `CALENDAR_IDS`. If an interviewer's email is on the roster, they're filled in as the exec for interviews booked on their calendar.

### 6. Candidate emails (optional: the Outbox)
Logging a decision drafts the matching email in the **Outbox** (invite with booking link, decline, offer, waitlist). Nothing sends without approval. You can skip all of this and send emails yourself. To send from the club Gmail through the app, deploy the `send-email` Edge Function:

**With the Supabase CLI** (`npm i -g supabase`):
```bash
supabase login
supabase link --project-ref YOUR-PROJECT-REF
supabase secrets set GMAIL_USER=180dcncsu@gmail.com GMAIL_APP_PASSWORD="abcd efgh ijkl mnop" FROM_NAME="180 Degrees Consulting NC State"
supabase functions deploy send-email
```
**Or in the dashboard:** go to Edge Functions → Deploy a new function → Via editor, name it `send-email`, and paste `supabase/functions/send-email/index.ts`. Then add the same three secrets under Edge Functions → Secrets.

Emails go out when someone clicks **Send now**. To send approved emails every 10 minutes instead, follow the steps at the top of `supabase/optional/auto_send.sql`.

### 7. Add the rest of exec
Sign in at your site and go to **Settings → Roster**. Add each person's name and NC State email, and give them a role:
- **admin:** can change cycles, settings and the roster.
- **exec** or **shadow:** can do everything else.

They sign in with a one-time email link. There are no passwords.

---

## Importing: what the app expects
- **Any Google Forms CSV works.** The app guesses what each column is (name, NC State email, year, major, timestamp and so on), and every question becomes part of the application. You can change any guess before importing, and your choices are remembered for next time.
- **NC State email is the key.** It's how re-imports find existing people and how calendar bookings are matched, so keep an "NC State Email" question on the form. Rows without an email are listed and skipped.
- **Someone submitted twice?** Their latest response is used.
- **Columns you added in the responses sheet** (Exec Vote, Exec Comment, Final Say) are skipped by default. Votes now live in the app.

## Matching calendar bookings
- A booking is matched by the booker's email: their NC State email first, then the other email on their application, then their first and last name.
- If nothing matches, it shows under **Interviews → bookings we couldn't match**. Pick the candidate, or mark it as not an interview. Imports also retry the match on their own, so booking before you import is fine.
- **Rescheduled** in Google Calendar: the interview time updates. **Cancelled:** the interview disappears, unless someone already wrote a rating or comments, in which case it's kept.
- Interviews can also be added by hand, from the Interviews tab or a candidate's page.

## Who can see what
- **The public:** nothing. There are no public pages.
- **The calendar script:** can only send bookings, and only with the sync secret. Admins can make a new secret in Settings; if you do, update the script.
- **Signed-in roster members:** can see and edit candidates, interviews and emails. Each person can only write or edit their own review.
- **Admins:** can also manage cycles, settings and the roster.
- **Anyone else who signs in:** sees nothing.

## Changing things later
- **Teams, weights, booking links and calendar title words:** Settings (admins).
- **Email wording:** Settings → Email templates. Placeholders: `{{First}} {{Name}} {{Track}} {{Team}} {{Cycle}} {{Club}} {{R1BookingLink}} {{R2BookingLink}}`.
- **Time zone:** `TIME_ZONE` in `web/config.js` and `time_zone` in `app_settings`.
- **Code layout:** there's no build step; edit and push.
  - `web/js/admin.js`: the app's screens.
  - `web/js/importer.js`: CSV reading and column guessing.
  - `google/CalendarSync.gs`: the calendar script.
  - `supabase/migrations/001_schema.sql`: database structure, stage rules, scoring, matching and security.

## Notes on the Fall '26 import
- Ratings typed as "7/10" had turned into dates in the old Google Sheet. They were converted back to numbers.
- Reviewer name typos ("Olivver", "zuneira") were merged.
- Two Round 2 scores in the old sheet used 55/45 weights. The app uses the cycle's weights (60/40) for everyone. Decisions are unchanged.
- Rushil Black advanced past Round 1 but has no Round 2 result in the old sheet, so he shows in Round 2.
- Fall '26 exec are on the roster without emails, so their names show on old interviews. Add emails for anyone who should sign in.
