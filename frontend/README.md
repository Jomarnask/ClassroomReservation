# PUP-CRS Frontend

Static frontend for the PUP Canlalay Campus Classroom & Facility Reservation System. It is plain HTML, CSS and vanilla JavaScript, styled with the Tailwind CDN, and uses the Supabase JS v2 client (loaded from a CDN) for sign-in. Pages that have been moved to the PHP API use the small client in `assets/js/api.js`. There is no bundler.

## Pages

| Page | Who can use it | What it does | Data source |
|---|---|---|---|
| `index.html` | everyone | Landing page with links to log in and sign up. | none |
| `signup.html` | everyone | Create an account. Students use an `@iskolarngbayan.pup.edu.ph` webmail, faculty and admins an `@pup.edu.ph` webmail. | Supabase |
| `login.html` | everyone | Sign in. Pending, declined and deactivated accounts get a clear message, with a link to Forgot Password. | Supabase |
| `forgot-password.html` | everyone | Request an 8-digit password reset code via PUP Webmail with a 60s resend cooldown. | Supabase |
| `reset-password.html` | everyone | Verify the 8-digit OTP code, set a new password, and record the `PASSWORD_RESET` audit log. | Supabase + PHP API |
| `terms.html` | everyone | Terms of classroom governance. | none |
| `dashboard.html` | all signed-in roles | Role-based home page with quick cancellation (with remarks) for approved reservations and scheduled classes. | Supabase + PHP API |
| `profile.html` | all signed-in roles | View and edit your profile details. | Supabase |
| `browse-rooms.html` | all signed-in roles | Room directory and Today/Tomorrow timetable. Scheduled classes are auto-reserved; Students and Faculty can cancel approved reservations and class sessions with remarks directly from timetable cards. | PHP API (rooms, reservations, schedules, taken slots); Supabase for the faculty dropdown and faculty timetable view |
| `my-reservations.html` | students | Tabs: All, Scheduled Classes, Pending, Approved, Rejected / Cancelled. Cancel reservations or upcoming class sessions with remarks. | PHP API |
| `schedule.html` | faculty only (others are redirected) | Weekly view of auto-reserved classes and tagged student requests, with cancel actions (with remarks) for approved reservations and class sessions. | PHP API (`/api/faculty/schedule`) |
| `all-reservations.html` | admin | Pending, Approved, and Declined & Cancelled requests. Approve or decline with remarks. | PHP API |
| `room-management.html` | admin | Edit a room's number, name, type and active status. | PHP API |
| `user-approvals.html` | admin | Approve, reject, deactivate and reactivate accounts. | PHP API |
| `schedule-manager.html` | admin | Assign and manage recurring weekly class schedules, review and approve/decline pending reservations, view timetable grid with mobile-responsive Day-by-Day tabs and card stack. | PHP API (`/api/schedules`, `/api/rooms`, `/api/reservations`, `/api/users`) |
| `logs.html` | admin | System-wide audit logs with category filtering, search, and pagination. | PHP API (`/api/audit-logs`) |

The pages that read the PHP API need the API running and an API URL in `config.js`.

---

## Local setup

**1. Create `config.js`.** It is generated or copied locally and is listed in `.gitignore`. Choose one way:

*Copy the template (simplest):*

```bash
copy config-template.js config.js      # macOS/Linux: cp config-template.js config.js
```

Open `config.js` and replace `YOUR_SUPABASE_URL_HERE` and `YOUR_SUPABASE_PUBLISHABLE_KEY_HERE`. The template already creates `window.supabaseClient` and sets `window.API_BASE_URL` to `http://localhost:8000`.

*Generate it with the build script:*

```powershell
# PowerShell
$env:SUPABASE_URL = "https://<project-ref>.supabase.co"
$env:SUPABASE_PUBLISHABLE_KEY = "<publishable key>"
node build.js
```

```bash
# macOS/Linux
SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... node build.js
```

`build.js` stops with an error if either Supabase value is missing. `API_BASE_URL` is optional locally and defaults to `http://localhost:8000`.

**2. Start the API** from the `backend` folder (see `backend/README.md`):

```bash
php -S 127.0.0.1:8000 -t public public/index.php
```

**3. Open the site with Live Server** (VS Code extension) at `http://127.0.0.1:5500/frontend/login.html`. The page's origin must be in the backend's `CORS_ALLOWED_ORIGINS`; `127.0.0.1` and `localhost` are different origins. Opening the files directly from disk does not work.

---

## Configuration

| Value | Where it comes from | Description |
|---|---|---|
| `SUPABASE_URL` | environment variable or `config.js` | Your Supabase project URL. |
| `SUPABASE_PUBLISHABLE_KEY` | environment variable or `config.js` | The **publishable** key only. Never put a secret or database password in the frontend. |
| `API_BASE_URL` | environment variable or `config.js` | Base URL of the PHP API, for example `http://localhost:8000` locally or `https://<service>.onrender.com` in production. |

`config.js` defines `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `window.supabaseClient` and `window.API_BASE_URL`. In production, `build.js` writes this file from environment variables.

---

## Calling the PHP API

`assets/js/api.js` adds a global `api` object. It reads the current Supabase session (refreshing an expired token), sends `Authorization: Bearer <token>`, and returns the `data` field of the response. On failure it throws an `Error` with the API's `message` and the HTTP `status`.

**Script order matters.** In every page that uses the API:

```html
<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
<script src="config.js"></script>
<script src="assets/js/crs-modal.js"></script>
<script src="assets/js/api.js"></script>
<script src="assets/js/your-page-script.js"></script>
```

```js
const rooms = await api.rooms.list();
const mine = await api.reservations.list({ mine: true });

try {
  await api.reservations.create({
    room_id: 17,
    faculty_id: facultyId,
    subject: 'Capstone consultation',
    reservation_date: '2026-11-12',
    start_time: '13:00',
    end_time: '15:00',
  });
} catch (err) {
  console.error(err.status, err.message);
}
```

Available helpers:
- `api.rooms` (`list`, `get`, `create`, `update`, `takenSlots`)
- `api.reservations` (`list`, `get`, `create`, `decide`, `cancel(id, remarks)`, `bookingWindow`, `createAdmin`)
- `api.schedules` (`list`, `get`, `create`, `update`, `remove`, `cancelSession`)
- `api.users` (`list`, `setStatus`)
- `api.faculty` (`list`, `schedule`)
- `api.auditLogs` (`list`, `logPasswordReset`)
- `api.notifications` (`list`, `markAllRead`, `markRead`)
- `api.admin` (`dashboard`)
- `api.request(path, options)` for generic HTTP requests

Endpoint details are in `backend/README.md`.

Sign-in, the sign-in guard on each page, the profile page and some dropdowns still call Supabase directly.

---

## Custom Modal and Confirmation Dialogs (`assets/js/crs-modal.js`)

All standard browser `alert()` and `confirm()` dialogs are replaced with `crsModal` and `crsConfirm`. The system matches the PUP-CRS maroon and gold institutional branding, includes backdrop blur, entrance animations, and full keyboard accessibility (<kbd>Enter</kbd> to confirm, <kbd>Escape</kbd> to cancel).

```javascript
// 1. Alerts & Notices
await crsModal('Your details have been saved.', { type: 'success', title: 'Success' });
crsModal.success('Profile updated.');
crsModal.error('Failed to update room.');
crsModal.warning('Account status is pending.');

// 2. Asynchronous Confirmation Dialogs
const ok = await crsConfirm('Are you sure you want to cancel this reservation request?', {
  title: 'Cancel Reservation',
  type: 'warning',
  confirmText: 'Yes, Cancel Request',
  cancelText: 'Keep Request',
  danger: true // styles confirm button with crimson red
});
if (!ok) return;
// 3. Cancellation Prompt with Optional Remarks
const res = await crsCancelPrompt('Cancel this approved reservation?', {
  title: 'Cancel Reservation',
  confirmText: 'Yes, Cancel',
  cancelText: 'Keep'
});
if (!res) return; // res.remarks contains the entered text
```

`crs-modal.js` also provides a safety net by redirecting native `window.alert` calls to `crsModal` and auto-loads through `api.js` if omitted.

---

## Deployment (Vercel)

1. Import the repository and set the **Root Directory** to `frontend`.
2. Set the build command to `node build.js` and the output directory to `.`.
3. Add these environment variables:
   - `SUPABASE_URL`
   - `SUPABASE_PUBLISHABLE_KEY`
   - `API_BASE_URL` (the `https` URL of the Render service). On Vercel the build stops if it is missing, so the site never points at `localhost`.
4. In Supabase, add the Vercel URL to the allowed redirect URLs (Authentication settings).
5. In Render, add the Vercel URL to `CORS_ALLOWED_ORIGINS`.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `api is not defined` | `api.js` is missing from the page, or it is loaded after the page script. Check the script order above and hard-refresh with `Ctrl+Shift+R`. |
| "Cannot reach the server at ..." | The API is not running, or `API_BASE_URL` is wrong. |
| Red CORS error in the console | Add the page's exact origin to `CORS_ALLOWED_ORIGINS` and restart the API. |
| `Supabase client is not initialised` or `supabaseClient` is undefined | `config.js` is missing or was copied from an old template. Re-create it as described above. |
| 401 errors | The session expired. Sign out and sign in again. |
| Changes do not show | Hard-refresh. Live Server only serves saved files. |

---

## Known issues and to-do

- Add an "add room" form (and a floor field) to Room Management.
- Split the large inline `<script>` blocks in some pages into separate files, and show a friendly error banner for failed requests instead of `console.error` only.
- Additional UI/UX: dark mode, loading skeletons, empty states, pagination and keyboard accessibility. Schedule Manager is now fully responsive for mobile screens.