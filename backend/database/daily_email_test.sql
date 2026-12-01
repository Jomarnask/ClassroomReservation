SELECT net.http_post(
    url := 'https://be-pup-crs.onrender.com/api/cron/faculty-daily-schedule',
    headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-Cron-Secret', 'YOUR_CRON_SECRET'
    ),
    body := '{"to": "yourpersonal@gmail.com"}'::jsonb,
    timeout_milliseconds := 60000
);