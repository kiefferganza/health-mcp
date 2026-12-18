# The iOS Shortcut

The Shortcut reads the last 7 days of Zepp data from Apple Health and POSTs it to `/api/ingest`. Resending overlapping days is harmless: the server replaces each Metric's rows inside the window, so a missed day fills itself in on the next run.

Heart rate is the exception. Seven days of it stalls the phone, so the heart-rate step asks only for the last 2 days, sorted latest first, limited to 1500 samples. The server replaces stored heart rate only from the earliest heart-rate sample in the upload onward, so older stored heart rate is kept even though the upload's window says 7 days. At one reading a minute, 1500 samples is about a day, so run the Shortcut at least daily or heart-rate gaps stay unfilled.

Check [spike-findings.md](spike-findings.md) (Task 0) first: it records whether sleep stages and workouts come through from Zepp on your phone.

## Payload

```json
{
  "schemaVersion": 1,
  "sentAt": "2026-12-18T07:30:00+08:00",
  "window": { "start": "2026-12-11T00:00:00+08:00", "end": "2026-12-18T07:30:00+08:00" },
  "steps":     [{ "start": "...", "end": "...", "value": 412 }],
  "heartRate": [{ "start": "...", "value": 64 }],
  "sleep":     [{ "start": "...", "end": "...", "stage": "Deep" }],
  "workouts":  [{ "start": "...", "end": "...", "type": "Running", "durationSec": 1800,
                  "activeEnergyKcal": 310, "distanceM": 5000, "source": "Zepp" }]
}
```

- Instead of a list of objects, a Metric can be an object of `|`-joined columns, which is what the ready-made Shortcut sends because it is much faster than a Repeat loop:
  `"steps": { "start": "t1|t2", "end": "t1|t2", "value": "412|380" }`. Columns of different lengths are rejected for that Metric (counted as skipped). Numbers may use the phone's locale formatting (`1,234`, `64,5`).
- Every date must be ISO 8601 **with** its offset. In Shortcuts use *Format Date → ISO 8601* with *Include ISO 8601 Time* on.
- Sleep `stage` can be the value Shortcuts shows (`In Bed`, `Asleep`, `Core`, `Deep`, `REM`, `Awake`); the server normalises it.
- A Metric you leave out or send as an empty list is left untouched on the server.
- Workouts: if the *Source is Zepp* filter returns nothing for workouts, send all workouts with a `source` field; the server keeps only Zepp's.

## Ready-made file

`shortcut/build_shortcut.py` generates this Shortcut; the signed file is `shortcut/Sync Health.shortcut` (committed; it holds only placeholders for the token and the ingest URL, and you can rebuild it with the commands below). It sends steps, heart rate and sleep without looping over samples: for each field it joins every sample's value with `|` in one Combine Text action, and the server pairs the columns back up (`schemaVersion` 2, below). Workouts are left out until the Task 0 spike confirms how Zepp workouts appear in Find Health Samples; the server leaves workouts untouched when the list is missing.

```bash
/usr/bin/python3 shortcut/build_shortcut.py --out /tmp/unsigned.shortcut
shortcuts sign --mode anyone --input /tmp/unsigned.shortcut --output "shortcut/Sync Health.shortcut"
```

On import, the iPhone asks for your `INGEST_TOKEN` and your ingest URL (`https://<your-app>.vercel.app/api/ingest`). After importing, open the Shortcut and check each *Find Health Samples* action shows **Type is ...**, **Start Date is in the last 7 days** (2 days for heart rate, which is also sorted latest first with a limit of 1500) and, for steps and heart rate, **Source is Zepp**; if the Source row is blank, pick Zepp from its list. The sleep action has no Source row: Shortcuts reports no source for sleep samples, so "Source is Zepp" returns nothing. Sleep from other apps (for example an iPhone sleep schedule) is therefore sent too.

## Building it by hand

Create a new Shortcut called **Sync Health**.

1. **Date** → *Adjust Date*: Current Date, subtract 7 days. Then *Get Start of Day*. Name it `WindowStart`.
2. **Current Date**. Name it `Now`.
3. For each Metric (Steps, Heart Rate, Sleep Analysis, Workouts):
   1. *Find Health Samples* where **Type** is the Metric, **Start Date** is after `WindowStart`, **Source** is *Zepp*. Sort by Start Date, no limit. (The server replaces only samples strictly after the window start, matching this filter.)
   2. *Repeat with Each* sample:
      - *Format Date* the sample's Start Date (ISO 8601, include time) and, for everything except heart rate, its End Date.
      - *Dictionary* with the keys from the payload above. Values: the formatted dates; for steps and heart rate the sample's **Value** as a Number; for sleep the sample's **Value** as Text; for workouts the type, Duration (in seconds), Active Energy, Distance (metres), and Source.
   3. The Repeat's output is a list of dictionaries. Name it `StepsList`, `HeartRateList`, `SleepList`, `WorkoutsList`.
4. *Dictionary* for the payload: `schemaVersion` (Number 1), `sentAt` (formatted `Now`), `window` (Dictionary with formatted `WindowStart` and `Now`), and the four lists as Array values.
5. *Get Contents of URL*:
   - URL: `https://<your-app>.vercel.app/api/ingest`
   - Method: POST
   - Headers: `Authorization` = `Bearer <INGEST_TOKEN>`
   - Request Body: File → the payload Dictionary (sends JSON). If your iOS version has *Request Body: JSON*, add one field per key instead.
6. *Show Notification* with the result (it contains `accepted` and `skipped` counts), or turn this off once it's stable.

Run it by hand once and check the notification: `accepted` counts above zero and small `skipped` counts.

## Automation

*Shortcuts → Automation → New → App → Zepp → Is Closed → Run Immediately → Sync Health.* iOS can't read Health data while the phone is locked, and the phone is always unlocked when you close Zepp. If Task 0 shows this trigger is unreliable, use *Time of Day* (e.g. 21:00) and accept that a run fails if the phone is locked; the next run's 7-day window covers it.

## Backfill

Duplicate the Shortcut as **Backfill Health** and change three things:

1. Step 1: `WindowStart` is a fixed date you pick (start of a day).
2. Step 2: instead of the current date, `WindowEnd` is `WindowStart` plus 14 days. Use `WindowEnd` wherever the daily Shortcut uses `Now` (in `sentAt` and in `window.end`).
3. Step 3.1: the filter is **Start Date is between `WindowStart` and `WindowEnd`**. Without the upper bound, every sample from `WindowStart` to today is sent, which is far too much.

Run it once per two weeks of history, oldest first. Two weeks of per-minute heart rate plus steps is about 2 MB; the server accepts request bodies up to about 4.5 MB, so a full month can be rejected.

## Testing locally

```bash
pnpm dev
curl -X POST http://localhost:3000/api/ingest \
  -H "Authorization: Bearer $INGEST_TOKEN" -H "Content-Type: application/json" \
  --data @tests/fixtures/batch-v1.json
```

Expected response: `{"batchId":1,"accepted":{"steps":3,"heartRate":4,"sleep":6,"workouts":1},"skipped":{"steps":0,"heartRate":0,"sleep":0,"workouts":1}}`.
