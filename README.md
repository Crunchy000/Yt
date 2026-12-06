# Sift

Your YouTube feed, built from your subscriptions and watch history, with AI-generated videos, Shorts and low-quality content filtered out. It runs entirely in your browser: no server and no account other than a free Google API key. Your data stays in the browser's storage on your device.

## What it does

- **For you**: new videos from the channels you follow, ranked by how much you watch each channel, how recent the video is, and how well it matches what you watch. About 1 in 5 slots go to vetted new channels.
- **Subscriptions**: newest first, with the filters applied.
- **Discover**: channels you don't follow. They come from the channels your subscriptions feature on their pages, from @mentions in your subscriptions' videos, and from searches for your top interests.
- **Filtered**: everything that was hidden and why, with **Show anyway** and **Always allow channel**.
- **Sponsor skipping**: sponsor reads, self-promotion and subscribe reminders inside videos are skipped automatically, using the community [SponsorBlock](https://sponsor.ajay.app/) database. Videos the creator declared as paid promotion are labelled, and can be hidden in Settings. YouTube's own pre-roll ads can't be removed from the embedded player.
- **Why this?** on any video shows the AI check, the quality score and the channel vetting, point by point.

### How AI videos are caught

YouTube's API does not expose its own "altered or synthetic" label for other people's videos, so Sift reads the evidence that *is* available:

| Evidence | Example |
|---|---|
| Uploader statements | "Made with Sora 2", "voiceover generated with ElevenLabs", "(AI Cover)" |
| Hashtags and tags | `#aiart`, `#veo3`, `#aimusic` |
| Channel name and description | "AI Stories Daily", "All videos are created with AI" |
| Channel pattern | most of its recent uploads are marked as AI |
| Script-length descriptions | the whole narration pasted into the description |
| Top comments (new channels) | viewers saying "AI slop", "robot voice", "clickbait" |
| Your own flags | **Flag channel as AI** in any video's menu |

Videos *about* AI (news, reviews, "the problem with AI art") are kept and labelled; turn on **Also hide videos about AI** in Settings to drop those too.

### How new channels are vetted

Before any video from a channel you don't follow is shown, Sift checks it once (about 4–5 quota units) and re-checks monthly: channel age, auto-generated @handle, upload rate (mass-produced long videos), likes relative to views, AI signals across its last 50 uploads, and the top 50 comments on two recent videos. Being featured or mentioned by a channel you follow counts in its favour. Channels you follow are never held to the vetting bar.

## Set up

### 1. Host it

It's static files with no build step. Any HTTPS host works; installing on Android needs HTTPS.

**Cloudflare Pages (free, works with this private repo):** Cloudflare dashboard → Workers & Pages → Create → Pages → Connect to Git → pick this repo and branch → framework preset *None*, build command empty, output directory `/` → Deploy. You get `https://<name>.pages.dev`.

**Netlify** works the same way (Add new site → Import from Git, no build command, publish directory `.`).

**On your computer only:** `node tools/serve.mjs` then open http://localhost:8080.

### 2. Get an API key (free)

1. [Create a Google Cloud project](https://console.cloud.google.com/projectcreate). No billing needed.
2. [Enable YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com).
3. [Credentials](https://console.cloud.google.com/apis/credentials) → Create credentials → API key. Edit it: restrict to **YouTube Data API v3**, and under *Website restrictions* add your site, e.g. `https://<name>.pages.dev/*` (and `http://localhost:8080/*` if you run it locally).
4. Paste the key into Sift.

The free quota is 10,000 units a day plus 100 searches. A refresh costs about one unit per channel that's due a check; channels that post rarely are checked less often. Settings shows today's use.

### 3. Import your subscriptions and history

At [takeout.google.com](https://takeout.google.com/): **Deselect all** → tick **YouTube and YouTube Music** → **All YouTube data included** → keep only *history* and *subscriptions* → (Multiple formats → History: JSON) → export. Pick the downloaded `.zip` in Sift; you don't need to unzip it.

Watch history only comes from Takeout (the API doesn't provide it). Videos you play in Sift are added to your history automatically. You can also paste channel links or @handles instead.

**Optional, Google sign-in:** to import subscriptions and liked videos directly, create an OAuth client ID (*Web application*, authorised JavaScript origin = your site) in the same project, add yourself as a test user on the OAuth consent screen, and paste the client ID in Settings.

### 4. Install on Android

Open your site in Chrome → menu → **Add to Home screen** / **Install app**. It opens full-screen like an app. Videos play in the embedded player; **Open in YouTube** hands off to the YouTube app.

## Development

```
npm test            # unit tests (node:test, no dependencies)
npm run test:e2e    # browser tests against a mock YouTube API (needs Playwright)
```

- `src/core/` pure logic: `ai-detect.js`, `quality.js`, `vetting.js`, `profile.js`, `filter.js`, `rank.js`
- `src/api/youtube.js` API client and quota tracking
- `src/app/` storage, sync pipeline and UI
- `src/import/` Takeout reader (zip, CSV, history JSON/HTML)

## Limits

- Detection is rule-based on text and metadata. Undisclosed, unlabelled AI videos from a channel you follow will get through until you flag the channel.
- YouTube's API gives no dislike counts, channel strikes or verification badges, so these aren't used.
- Data is per browser. Importing on your phone and on your computer means doing it twice.
