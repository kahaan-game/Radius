-- One row per device, mode and day. Only a hash of the device id is kept,
-- and these rows are deleted after a few days (see the cron in wrangler.toml).
CREATE TABLE IF NOT EXISTS plays (
  day TEXT NOT NULL,
  mode TEXT NOT NULL,
  device TEXT NOT NULL,
  score INTEGER NOT NULL,
  PRIMARY KEY (day, mode, device)
);

-- The daily histogram: how many players got each total. Kept for good.
CREATE TABLE IF NOT EXISTS hist (
  day TEXT NOT NULL,
  mode TEXT NOT NULL,
  score INTEGER NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, mode, score)
);
