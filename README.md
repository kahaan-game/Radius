# Radius

A daily geography game. Each day shows one place; you name up to five towns
near it, and score by how close they are. Two modes, **India** and **World**,
in English and Hindi. Mobile first, styled like a printed survey sheet.

- **India:** Indian cities of 100,000 people or more.
- **World:** national capitals and cities of 500,000 or more.
- One sheet a day for everyone, changing at midnight India time.

## How a round works

1. The sheet shows today's target and a blank chart around it.
2. You name up to five places by autocomplete. Any town or village anywhere in
   the GeoNames gazetteer counts, under any of its spellings, including Hindi.
   The target itself, repeats, city sections (GeoNames `PPLX`) and historical
   places are not allowed. Countries and states are not in the list at all.
3. Each place scores by distance from the target:
   - **Cut-off** = the distance from the target to its 50th-nearest place.
   - 100 points within 2% of the cut-off, 0 points at or beyond it, falling
     smoothly in between (a half-cosine). Five places, 500 points in all.
4. The results chart draws contour rings to the cut-off, your picks with their
   distances, and the five closest places you missed.
5. Your total goes, anonymously, to the score counter, which returns your
   percentile for the day. The percentile sets your band:

   | Percentile | Band | Hindi | Colour |
   |---|---|---|---|
   | 95–100 | Polestar | ध्रुवतारा | gold |
   | 80–95 | Cartographer | मानचित्रकार | ink blue |
   | 50–80 | Surveyor | सर्वेक्षक | green |
   | 20–50 | Wayfarer | यात्री | brick |
   | 0–20 | Rambler | घुमक्कड़ | grey |

6. The share card shows the date, mode, band, score and five dots (● 60+,
   ◐ 1–59, ○ 0), never the answers.

Streaks live in the browser. **Practice** replays past sheets without counting
them or touching the streak.

The cut-off depends on how crowded the map is (5 km in Paris, 100+ km in
Rajasthan), so raw scores differ a lot from day to day. The percentile is what
makes days comparable.

## What is in this repository

| Path | What it is |
|---|---|
| `site/` | The game: plain HTML, CSS and JavaScript, no build step |
| `site/config.js` | Score counter address, theme, share address |
| `pipeline/fetch.sh` | Downloads GeoNames and Natural Earth into `.cache/` |
| `pipeline/build.py` | Builds everything in `site/data/` from those files |
| `pipeline/geo.py` | Projection, distances, clipping (matches `site/geo.js`) |
| `data/config.json` | Launch date (`epoch`) and the rules for each mode |
| `data/targets-include.txt` | Extra targets, by GeoNames id |
| `data/targets-exclude.txt` | Places that must never be targets |
| `data/schedule-*.json` | Which target falls on which day (written by the build) |
| `worker/` | The score counter: a Cloudflare Worker with a D1 database |
| `.github/workflows/deploy.yml` | Builds the data and deploys both parts |

`site/data/` is not committed; the workflow builds it on every deploy.

## Deploying

Everything runs on Cloudflare's free tier, deployed by GitHub Actions. You
need to do these steps once; the workflow does the rest.

1. **Cloudflare account.** Sign up at cloudflare.com (free). Open
   *Workers & Pages* once so Cloudflare gives your account a `workers.dev`
   subdomain.
2. **API token.** In Cloudflare, *My Profile → API Tokens → Create Token*.
   Start from the *Edit Cloudflare Workers* template, then add two account
   permissions: **D1: Edit** and **Cloudflare Pages: Edit**. Limit it to your
   account. Copy the token once; Cloudflare does not show it again.
3. **Account id.** On the Cloudflare dashboard home, *Account ID* is shown on
   the right (or under *Workers & Pages*).
4. **GitHub secrets.** In this repository: *Settings → Secrets and variables →
   Actions → New repository secret*:
   - `CLOUDFLARE_API_TOKEN`: the token from step 2
   - `CLOUDFLARE_ACCOUNT_ID`: the id from step 3
   - `RADIUS_SALT` (optional): any long random string; it salts the stored
     device hashes
5. **Run it.** *Actions → Build and deploy → Run workflow*. The run:
   - creates the D1 database `radius` (first time only) and its tables,
   - deploys the Worker `radius-api` and reads its address,
   - downloads GeoNames and Natural Earth and builds the game data,
   - commits any new days added to `data/schedule-*.json`,
   - writes the Worker's address into `site/config.js`,
   - deploys `site/` to the Cloudflare Pages project `radius`.

   The site is then at `https://radius.pages.dev` (or a similar name Cloudflare
   picks if that one is taken; the run's log shows it).
6. **Lock it to your site (recommended).** Under *Settings → Secrets and
   variables → Actions → Variables*, add `RADIUS_SITE_URL` with the site's
   address, for example `https://radius.pages.dev`. The Worker then only
   answers that site, and the share card shows that address. Run the workflow
   again.

Optional variable: `RADIUS_API_BASE`, to point the site at a Worker address of
your own (a custom domain, say) instead of the `workers.dev` one.

The workflow also runs every Monday, which refreshes GeoNames and keeps two
years of days scheduled ahead. Without the Cloudflare secrets it still builds
everything and attaches the finished site to the run as `radius-site`, which
you can download and host anywhere.

If the schedule commit fails with a permissions error, set *Settings → Actions
→ General → Workflow permissions* to *Read and write*.

### Running it on your own computer

```bash
pip install -r pipeline/requirements.txt
bash pipeline/fetch.sh .cache              # about 400 MB, mostly alternate names
python3 pipeline/build.py --geonames .cache/geonames --ne .cache/ne
python3 -m http.server -d site 8000        # then open http://localhost:8000
```

The game works without the score counter: scores, streaks and practice all
save on the device, and only the percentile and band are missing. To run the
Worker locally, `cd worker && npx wrangler dev` (after filling in
`database_id`, or with `--local`), and set `apiBase` in `site/config.js` to its
address.

## Adding or removing targets

Targets come from the rules in `data/config.json`:

```json
"india": { "country": "IN", "minPopulation": 100000, "capitals": false },
"world": { "minPopulation": 500000, "capitals": true }
```

To change a single place, use its GeoNames id: the number in its
`geonames.org/<id>` address (search at geonames.org).

- **Add a target:** put the id on its own line in `data/targets-include.txt`.
  India mode only takes Indian places from this file; World mode takes any.
- **Remove a target:** put the id in `data/targets-exclude.txt`. Use this for
  suburbs that GeoNames lists as cities, duplicates, or places that make a dull
  puzzle.

Text after `#` is a comment, so you can note the name:

```
1259229   # Pune
```

Push the change; the next run rebuilds. **Days already played never change:**
the build keeps today's and tomorrow's targets as they are and only reshuffles
the days after. A removed target disappears from future days; an added one
joins them. To change the order on purpose, edit the arrays in
`data/schedule-india.json` or `data/schedule-world.json` (one id per day from
the `epoch` date) for days after tomorrow.

To change the launch date, edit `epoch` in `data/config.json` before launch
and delete the two schedule files; changing it after launch renumbers every
sheet.

## The two looks

The game ships with two themes from the design mockups:

- `survey` (default): a survey sheet. Spectral and Mukta, Tiro Devanagari
  for Hindi, a double neatline, a scale-bar score and a map-legend share card.
- `chart`: a navigator's chart. Rozha One and IBM Plex Sans Devanagari, a
  solid ink masthead, a protractor dial and a postage-stamp share card.

Set `theme` in `site/config.js`. Anyone can preview the other one by adding
`?theme=chart` (or `?theme=survey`) to the address, and `?lang=hi` opens it in
Hindi.

## Privacy

No accounts, no cookies, no personal data. The browser makes a random device
id and keeps it in local storage with the player's history and streaks. The
Worker stores one row per device, mode and day (device id hashed with a salt)
only to stop double counting, and deletes those rows after three days. What it
keeps is the day's histogram: how many players scored each total.

Scores are worked out in the browser, so the counter cannot check them; a
determined player could send a false total. For a game of this size the
histogram is still a fair guide.

## Data and credits

- Places: [GeoNames](https://www.geonames.org/) `cities1000` and alternate
  names, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  The site credits GeoNames on every screen.
- Coastlines, lakes and rivers: [Natural Earth](https://www.naturalearthdata.com/)
  1:10m, public domain.
- Fonts: Google Fonts (Spectral, Mukta, Tiro Devanagari Hindi, Rozha One,
  IBM Plex Sans Devanagari), SIL Open Font License.

The chart draws no country or state borders, only land, water and rivers, so
it takes no position on disputed boundaries.
