-- 1. Wake Render up at 3:58 AM PH time (19:58 UTC, Sun–Fri UTC = Mon–Sat PH)
SELECT cron.schedule(
    'pup-crs-warmup-358am',
    '58 19 * * 0-5',
    $$
    SELECT net.http_get(
        url := 'https://be-pup-crs.onrender.com/api/health',
        timeout_milliseconds := 60000
    );
    $$
);

-- 2. Send daily faculty emails at 4:00 AM PH time (20:00 UTC, Sun–Fri UTC = Mon–Sat PH)
SELECT cron.schedule(
    'pup-crs-faculty-email-4am',
    '0 20 * * 0-5',
    $$
    SELECT net.http_post(
        url := 'https://be-pup-crs.onrender.com/api/cron/faculty-daily-schedule',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'X-Cron-Secret', 'YOUR_CRON_SECRET'
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 60000
    );
    $$
);

-- 3. Safety retry at 4:02 AM PH time (skips anyone already emailed at 4:00 AM)
SELECT cron.schedule(
    'pup-crs-faculty-email-402am-retry',
    '2 20 * * 0-5',
    $$
    SELECT net.http_post(
        url := 'https://be-pup-crs.onrender.com/api/cron/faculty-daily-schedule',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'X-Cron-Secret', 'YOUR_CRON_SECRET'
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 60000
    );
    $$
);