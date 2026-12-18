# The iOS Shortcut

The Shortcut reads the last 7 days of Zepp data from Apple Health and POSTs it to `/api/ingest`. Resending overlapping days is harmless: the server replaces each Metric's rows inside the window, so a missed day fills itself in on the next run.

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

- Every date must be ISO 8601 **with** its offset. In Shortcuts use *Format Date → ISO 8601* with *Include ISO 8601 Time* on.
- Sleep `stage` can be the value Shortcuts shows (`In Bed`, `Asleep`, `Core`, `Deep`, `REM`, `Awake`); the server normalises it.
- A Metric you leave out or send as an empty list is left untouched on the server.
- Workouts: if the *Source is Zepp* filter returns nothing for workouts, send all workouts with a `source` field; the server keeps only Zepp's.

## Building it

Create a new Shortcut called **Sync Health**.

1. **Date** → *Adjust Date*: Current Date, subtract 7 days. Then *Get Start of Day*. Name it `WindowStart`.
2. **Current Date**. Name it `Now`.
3. For each Metric (Steps, Heart Rate, Sleep Analysis, Workouts):
   1. *Find Health Samples* where **Type** is the Metric, **Start Date** is after `WindowStart`, **Source** is *Zepp*. Sort by Start Date, no limit.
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

Duplicate the Shortcut as **Backfill Health**, and replace step 1 with a fixed start date and step 2 with that date plus one month. Run it once per month of history, oldest first. Keep each run to about a month: the server accepts request bodies up to about 4.5 MB.

## Testing locally

```bash
pnpm dev
curl -X POST http://localhost:3000/api/ingest \
  -H "Authorization: Bearer $INGEST_TOKEN" -H "Content-Type: application/json" \
  --data @tests/fixtures/batch-v1.json
```

Expected response: `{"batchId":1,"accepted":{"steps":3,"heartRate":4,"sleep":6,"workouts":1},"skipped":{"steps":0,"heartRate":0,"sleep":0,"workouts":1}}`.
