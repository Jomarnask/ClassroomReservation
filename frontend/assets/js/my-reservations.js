/**
 * PUP Canlalay Campus CRS - My Reservations Controller
 * Reservations are loaded and cancelled through the PHP API (api.js).
 * Supabase is still used for login and the user profile.
 */

(() => {
  'use strict';

  // ── Supabase Client Resolution ──────────────────────────────────────────
  // Use the shared client from config.js. If it is missing, build one from the
  // SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY values in config.js. There is no
  // hard-coded project: if neither exists, client stays null.
  const client = (typeof window !== 'undefined' && window.supabaseClient)
    ? window.supabaseClient
    : ((typeof window !== 'undefined' && window.supabase && window.supabase.createClient
        && typeof SUPABASE_URL !== 'undefined' && typeof SUPABASE_PUBLISHABLE_KEY !== 'undefined')
        ? window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY)
        : null);

  // ── Global State ────────────────────────────────────────────────────────
  const state = {
    user: null,
    profile: null,
    role: 'Student',
    reservations: [],
    classes: [],
    rooms: [],
    faculty: [],
    editingReservation: null,
    submittingEdit: false,
    activeFilter: 'all',
    searchQuery: '',
    toastTimer: null,
    loading: false
  };

  function normalizeRole(raw) {
    if (!raw) return 'Student';
    const r = String(raw).trim().toLowerCase();
    if (r === 'admin' || r === 'super admin' || r === 'superadmin') return 'Admin';
    if (r === 'faculty') return 'Faculty';
    return 'Student';
  }

  function initials(name) {
    return (String(name || '').replace(/[^A-Za-z\s,]/g, '').split(/[\s,]+/).filter(Boolean)
      .slice(0, 2).map(w => w[0].toUpperCase()).join('')) || 'PU';
  }

  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function showToast(msg) {
    const toast = document.getElementById('brToast');
    const msgEl = document.getElementById('brToastMsg');
    if (!toast || !msgEl) return;
    msgEl.textContent = msg;
    toast.classList.remove('translate-y-12', 'opacity-0');
    toast.classList.add('translate-y-0', 'opacity-100');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      toast.classList.add('translate-y-12', 'opacity-0');
      toast.classList.remove('translate-y-0', 'opacity-100');
    }, 4000);
  }

  // ── Formatting Helpers ──────────────────────────────────────────────────
  // '13:00:00' -> '01:00 PM'
  function formatTime(t) {
    if (!t) return '';
    const [hh, mm] = String(t).split(':');
    let h = parseInt(hh, 10);
    if (isNaN(h)) return String(t);
    const suffix = h >= 12 ? 'PM' : 'AM';
    h = h % 12;
    if (h === 0) h = 12;
    return String(h).padStart(2, '0') + ':' + (mm || '00') + ' ' + suffix;
  }

  // 12 -> 'RES-0012'
  function formatRefId(num) {
    return 'RES-' + String(num).padStart(4, '0');
  }

  // 'BS of Information Technology (BSIT)', 3, 1 -> 'BSIT 3-1'
  function classText(program, year, section) {
    const m = String(program || '').match(/\(([^)]+)\)\s*$/);
    const code = m ? m[1] : String(program || '');
    return (code + (year != null && year !== '' ? ` ${year}-${section != null && section !== '' ? section : '?'}` : '')).trim();
  }

  function facultyLabel(name) {
    return name ? 'Prof. ' + name : 'Unassigned';
  }

  const WEEKDAY_NUM = { monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6, sunday: 7 };

  function nextDateForClass(dayOfWeek, endTimeRaw) {
    const target = WEEKDAY_NUM[String(dayOfWeek || '').toLowerCase()];
    if (!target || target === 7) return null;

    const now = new Date();
    const todayYmd = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
    const [hh, mm] = now.toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Manila', hour12: false, hour: '2-digit', minute: '2-digit'
    }).split(':').map(Number);
    const nowMins = hh * 60 + mm;

    const endMatch = /^(\d{1,2}):(\d{2})/.exec(String(endTimeRaw || ''));
    const endMins = endMatch ? parseInt(endMatch[1], 10) * 60 + parseInt(endMatch[2], 10) : 24 * 60;

    for (let offset = 0; offset <= 7; offset++) {
      const d = new Date(todayYmd + 'T00:00:00');
      d.setDate(d.getDate() + offset);
      const weekday = d.getDay() || 7;
      if (weekday !== target) continue;
      if (offset === 0 && nowMins >= endMins) continue;
      return d.toLocaleDateString('en-CA');
    }
    return null;
  }

  // Soonest class first: compare the next date, then the start time.
  // Classes with no next date (for example Sunday) go to the bottom.
  function compareClassesSoonestFirst(a, b) {
    const key = c => (c.date || '9999-12-31') + ' ' + String(c.startRaw || '').slice(0, 5);
    return key(a).localeCompare(key(b)) || (a.dbId - b.dbId);
  }

  // "All" filter: reservations and classes mixed, soonest date and time first.
  // Reservations that already finished go to the bottom (most recent first).
  // Classes with no next date (for example Sunday) sit just above those.
  function sortAllSoonestFirst(items) {
    const nowDate = new Date();
    const todayYmd = nowDate.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
    const [nh, nm] = nowDate.toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Manila', hour12: false, hour: '2-digit', minute: '2-digit'
    }).split(':').map(Number);
    const nowMins = nh * 60 + nm;

    const mins = t => {
      const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
      return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : 0;
    };
    const key = r => r.date + ' ' + String(r.startRaw || '').slice(0, 5);
    const byTypeThenId = (a, b) =>
      (a.itemType === b.itemType ? 0 : (a.itemType === 'class' ? 1 : -1)) || (a.dbId - b.dbId);
    const isPast = r => r.itemType !== 'class' && r.date
      && (r.date < todayYmd || (r.date === todayYmd && mins(r.endRaw) <= nowMins));

    const upcoming = items.filter(r => r.date && !isPast(r))
      .sort((a, b) => key(a).localeCompare(key(b)) || byTypeThenId(a, b));
    const noDate = items.filter(r => !r.date).sort(byTypeThenId);
    const past = items.filter(isPast)
      .sort((a, b) => key(b).localeCompare(key(a)) || byTypeThenId(b, a));

    return upcoming.concat(noDate, past);
  }

  // ── Load Data From PHP API ──────────────────────────────────────────────
  async function loadReservations() {
    if (!client || !state.user) return;

    state.loading = true;
    renderTable();

    try {
      const p = state.profile || {};
      const canLoadClasses = !!(p.program_course && p.year_level && p.section);

      const [resRows, clsRows] = await Promise.all([
        api.reservations.list({ mine: true }),
        canLoadClasses
          ? api.schedules.list({
              program_course: p.program_course,
              year_level: p.year_level,
              section: p.section
            }).catch(() => [])
          : Promise.resolve([])
      ]);

      // Convert API rows into the shape the table already uses
      state.reservations = (resRows || []).map(r => {
        const status = String(r.status || '').toLowerCase();
        return {
          id: formatRefId(r.reservation_id),
          dbId: r.reservation_id,
          itemType: 'reservation',
          roomDbId: r.room_id,
          roomId: r.room_number || String(r.room_id),
          roomName: r.room_name || ('Room ' + (r.room_number || r.room_id)),
          date: r.reservation_date,
          start: formatTime(r.start_time),
          startRaw: r.start_time,
          end: formatTime(r.end_time),
          endRaw: r.end_time,
          subject: r.subject,
          facultyId: r.faculty_id || '',
          faculty: r.faculty_name ? (window.formatPersonName ? window.formatPersonName(r.faculty_name) : r.faculty_name) : '',
          classBooking: r.class_booking === true,
          classLabel: r.class_booking === true ? classText(r.program_course, r.year_level, r.section) : '',
          status: status,
          rejectionReason: r.cancellation_remarks || r.admin_remarks || '',
          createdAt: r.created_at
        };
      });

      state.classes = (clsRows || []).map(c => {
        const nextDate = nextDateForClass(c.day_of_week, c.end_time);
        const cancellations = Array.isArray(c.cancellations) ? c.cancellations : [];
        const cancelHit = nextDate
          ? cancellations.find(x => String(x.cancelled_date).slice(0, 10) === nextDate)
          : null;

        return {
          id: 'SCH-' + String(c.schedule_id).padStart(4, '0'),
          dbId: c.schedule_id,
          itemType: 'class',
          roomId: c.room_number || String(c.room_id),
          roomName: c.room_name || ('Room ' + (c.room_number || c.room_id)),
          day: c.day_of_week,
          date: nextDate,
          start: formatTime(c.start_time),
          startRaw: c.start_time,
          end: formatTime(c.end_time),
          subject: c.subject_title || '',
          faculty: c.faculty_name ? (window.formatPersonName ? window.formatPersonName(c.faculty_name) : c.faculty_name) : '',
          classLabel: c.course_section || classText(c.program_course, c.year_level, c.section),
          status: cancelHit ? 'cancelled' : 'scheduled',
          isCancelledNext: !!cancelHit,
          rejectionReason: cancelHit ? (cancelHit.remarks || '') : ''
        };
      });

      // Show the soonest upcoming class on top
      state.classes.sort(compareClassesSoonestFirst);
    } catch (err) {
      console.error('Failed to load reservations:', err);
      state.reservations = [];
      state.classes = [];
      showToast('Could not load your reservations. Please refresh the page.');
    } finally {
      state.loading = false;
      renderStats();
      renderTable();
    }
  }

  // ── Auth Guard & Header Nav ─────────────────────────────────────────────
  async function guard() {
    if (!client || !client.auth) {
      window.location.replace('login.html');
      return false;
    }

    let sessionUser = null;
    let userProfile = null;

    try {
      const { data: { session }, error } = await client.auth.getSession();
      if (!error && session && session.user) {
        sessionUser = session.user;

        const { data: profile } = await client
          .from('users')
          .select('user_id, full_name, last_name, first_name, middle_name, suffix, role, account_status, program_course, year_level, section')
          .eq('user_id', session.user.id)
          .maybeSingle();

        if (profile && String(profile.account_status).toLowerCase() === 'active') {
          userProfile = profile;
        }
      }
    } catch (err) {
      console.warn('Supabase session check error:', err);
    }

    // No valid session or inactive account -> back to login
    if (!sessionUser || !userProfile) {
      window.location.replace('login.html');
      return false;
    }

    state.user = sessionUser;
    state.profile = userProfile;
    state.role = normalizeRole(userProfile.role);

    initProfileUI();
    renderNavbar(state.role);
    document.body.style.visibility = 'visible';
    return true;
  }

  function initProfileUI() {
    const name = window.formatPersonName ? window.formatPersonName(state.profile, 'Student') : (state.profile?.full_name || 'Student');
    const email = state.user?.email || (state.role.toLowerCase() + '@pup.edu.ph');

    const avatarEl = document.getElementById('brAvatarText');
    if (avatarEl) avatarEl.textContent = window.formatPersonInitials ? window.formatPersonInitials(state.profile) : initials(name);

    const nameEl = document.getElementById('brProfileName');
    if (nameEl) nameEl.textContent = name;

    const emailEl = document.getElementById('brProfileEmail');
    if (emailEl) emailEl.textContent = email;

    const roleBadge = document.getElementById('brProfileRoleBadge');
    if (roleBadge) roleBadge.textContent = 'Role: ' + state.role;

    const menuBtn = document.getElementById('brProfileMenuBtn');
    const dropdown = document.getElementById('brProfileDropdown');
    const signOutBtn = document.getElementById('brBtnSignOut');
    const mobileToggle = document.getElementById('mobileNavToggle');

    if (menuBtn && dropdown) {
      menuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (mobileToggle) mobileToggle.checked = false;
        dropdown.classList.toggle('hidden');
      });
      document.addEventListener('click', (e) => {
        dropdown.classList.add('hidden');
        if (mobileToggle && !e.target.closest('#brNavLinks') && !e.target.closest('.mobile-menu-button') && !e.target.closest('#mobileNavToggle')) {
          mobileToggle.checked = false;
        }
      });
    }

    if (mobileToggle) {
      mobileToggle.addEventListener('change', () => {
        if (mobileToggle.checked && dropdown) {
          dropdown.classList.add('hidden');
        }
      });
    }

    if (signOutBtn) {
      signOutBtn.addEventListener('click', async () => {
        if (client && client.auth) {
          try { await client.auth.signOut(); } catch (e) {}
        }
        localStorage.removeItem('user_role');
        localStorage.removeItem('pup_user');
        localStorage.removeItem('demoRole');
        window.location.replace('login.html');
      });
    }
  }

  function renderNavbar(role) {
    const nav = document.getElementById('brNavLinks');
    if (!nav) return;

    if (role === 'Admin') {
      nav.innerHTML = `
        <a href="dashboard.html" class="pup-nav-item">Dashboard</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="room-management.html" class="pup-nav-item">Room Management</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="schedule-manager.html" class="pup-nav-item">Schedule Manager</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="browse-rooms.html" class="pup-nav-item">Browse Rooms</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="all-reservations.html" class="pup-nav-item">All Reservations</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="user-approvals.html" class="pup-nav-item">User Approvals</a>
      `;
    } else {
      nav.innerHTML = `
        <a href="dashboard.html" class="pup-nav-item">Dashboard</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="browse-rooms.html" class="pup-nav-item">Browse Rooms</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="my-reservations.html" class="pup-nav-item active">My Reservations</a>
      `;
    }
  }

  // ── Render Stats Counters ────────────────────────────────────────────────
  function renderStats() {
    const totalEl = document.getElementById('statTotalCount');
    const apprEl = document.getElementById('statApprovedCount');
    const pendEl = document.getElementById('statPendingCount');
    const rejEl = document.getElementById('statRejectedCount');

    const total = state.reservations.length;
    const approved = state.reservations.filter(r => String(r.status).toLowerCase() === 'approved').length;
    const pending = state.reservations.filter(r => String(r.status).toLowerCase() === 'pending').length;
    const rejected = state.reservations.filter(r => ['rejected', 'cancelled'].includes(String(r.status).toLowerCase())).length;

    if (totalEl) totalEl.textContent = total;
    if (apprEl) apprEl.textContent = approved;
    if (pendEl) pendEl.textContent = pending;
    if (rejEl) rejEl.textContent = rejected;
  }

  // ── Render Reservations Table ───────────────────────────────────────────
  function renderTable() {
    const tbody = document.getElementById('reservationsTableBody');
    const mobileList = document.getElementById('reservationsMobileList');
    const emptyState = document.getElementById('emptyState');
    if (!tbody) return;

    tbody.innerHTML = '';
    if (mobileList) mobileList.innerHTML = '';

    // Loading row (first load only, while nothing is shown yet)
    if (state.loading && state.reservations.length === 0) {
      emptyState?.classList.add('hidden');
      tbody.innerHTML = '<tr><td colspan="7" class="py-10 text-center text-gray-500 font-medium">Loading your reservations...</td></tr>';
      if (mobileList) {
        mobileList.innerHTML = '<div class="py-10 px-4 text-center text-xs text-gray-500 font-medium">Loading your reservations...</div>';
      }
      return;
    }

    const query = state.searchQuery.toLowerCase().trim();
    const filter = state.activeFilter;

    const pool = filter === 'classes'
      ? state.classes
      : (filter === 'all' ? [...state.reservations, ...state.classes] : state.reservations);

    const filtered = (filter === 'all' ? sortAllSoonestFirst(pool) : pool).filter(r => {
      const status = String(r.status).toLowerCase();

      // Status Filter
      if (filter === 'pending' && status !== 'pending') return false;
      if (filter === 'approved' && status !== 'approved') return false;
      if (filter === 'rejected' && !['rejected', 'cancelled'].includes(status)) return false;

      // Search Query
      if (query) {
        const matchesRef = String(r.id || '').toLowerCase().includes(query);
        const matchesRoom = String(r.roomName || r.roomId || '').toLowerCase().includes(query);
        const matchesSubj = String(r.subject || '').toLowerCase().includes(query);
        const matchesFac = String(r.faculty || '').toLowerCase().includes(query);
        return matchesRef || matchesRoom || matchesSubj || matchesFac;
      }

      return true;
    });

    if (filtered.length === 0) {
      emptyState?.classList.remove('hidden');
      return;
    } else {
      emptyState?.classList.add('hidden');
    }

    filtered.forEach(r => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-gray-50/80 transition';

      const status = String(r.status).toLowerCase();
      let statusBadge = '';

      if (r.itemType === 'class' && status === 'scheduled') {
        statusBadge = '<span class="px-2.5 py-1 rounded-[6px] text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1 bg-blue-50 text-blue-700 border border-blue-200"><span class="w-1.5 h-1.5 rounded-full bg-blue-500"></span> Auto-Reserved Class</span>';
      } else if (r.itemType === 'class' && status === 'cancelled') {
        statusBadge = '<span class="status-badge-cancelled px-2.5 py-1 rounded-[6px] text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-slate-400"></span> Session Cancelled</span>';
      } else if (status === 'approved') {
        statusBadge = '<span class="status-badge-approved px-2.5 py-1 rounded-[6px] text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Approved</span>';
      } else if (status === 'pending') {
        statusBadge = '<span class="status-badge-pending px-2.5 py-1 rounded-[6px] text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span> Pending</span>';
      } else if (status === 'rejected') {
        statusBadge = '<span class="status-badge-rejected px-2.5 py-1 rounded-[6px] text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span> Rejected</span>';
      } else {
        statusBadge = '<span class="status-badge-cancelled px-2.5 py-1 rounded-[6px] text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-slate-400"></span> Cancelled</span>';
      }

      const nowDate = new Date();
      const todayYmd = nowDate.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
      const [nh, nm] = nowDate.toLocaleTimeString('en-GB', {
        timeZone: 'Asia/Manila', hour12: false, hour: '2-digit', minute: '2-digit'
      }).split(':').map(Number);
      const nowMins = nh * 60 + nm;
      const endMatch = /^(\d{1,2}):(\d{2})/.exec(String(r.endRaw || ''));
      const endMins = endMatch ? parseInt(endMatch[1], 10) * 60 + parseInt(endMatch[2], 10) : 0;
      const isUpcoming = !!r.date && (r.date > todayYmd || (r.date === todayYmd && endMins > nowMins));

      const dateStr = r.date ? new Date(r.date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Scheduled';
      const canEditReservation = state.role === 'Student' && r.itemType !== 'class' && !r.classBooking && status === 'pending' && isUpcoming;
      const canCancelReservation = r.itemType !== 'class' && !r.classBooking && isUpcoming
        && (state.role === 'Student' ? status === 'pending' : (status === 'pending' || status === 'approved'));
      const canCancelClass = state.role === 'Faculty' && r.itemType === 'class' && !r.isCancelledNext && !!r.date;

      const pencilIcon = '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>';
      const cancelIcon = '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M6 18L18 6M6 6l12 12"/></svg>';

      const actionButtonsHtml = `
        <button type="button" class="btn-view-details px-2.5 py-1 text-[11px] font-bold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-[5px] transition" data-id="${esc(r.id)}">
          Details
        </button>
        ${canEditReservation ? `
          <button type="button" class="btn-edit-req p-1.5 text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-[5px] transition inline-flex items-center justify-center" data-id="${esc(r.id)}" title="Edit Reservation" aria-label="Edit Reservation">
            ${pencilIcon}
          </button>
        ` : ''}
        ${canCancelReservation ? `
          <button type="button" class="btn-cancel-req p-1.5 text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-[5px] transition inline-flex items-center justify-center" data-id="${esc(r.id)}" title="Cancel Reservation" aria-label="Cancel Reservation">
            ${cancelIcon}
          </button>
        ` : ''}
        ${canCancelClass ? `
          <button type="button" class="btn-cancel-class p-1.5 text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-[5px] transition inline-flex items-center justify-center" data-id="${esc(r.id)}" title="Cancel Class" aria-label="Cancel Class">
            ${cancelIcon}
          </button>
        ` : ''}
      `;

      tr.innerHTML = `
        <td class="py-4 px-4 sm:px-6 font-extrabold text-[#880000]">${esc(r.id)}</td>
        <td class="py-4 px-4">
          <div class="font-bold text-gray-900">${esc(r.roomName)}</div>
          <div class="text-[11px] text-gray-500">Room No.: ${esc(r.roomId)}</div>
        </td>
        <td class="py-4 px-4">
          <div class="font-semibold text-gray-900">${r.itemType === 'class' ? esc('Weekly (' + r.day + ') • ' + dateStr) : esc(dateStr)}</div>
          <div class="text-[11px] text-gray-500 font-medium">${esc(r.start)} – ${esc(r.end)}</div>
        </td>
        <td class="py-4 px-4 max-w-xs">
          <div class="font-bold text-gray-900 truncate">${esc(r.subject || 'N/A')}</div>
          ${r.itemType === 'class' ? `<div class="mt-0.5 inline-block text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">Scheduled Class${r.classLabel ? ' (' + esc(r.classLabel) + ')' : ''}</div>` : ''}
          ${r.classBooking ? `<div class="mt-0.5 inline-block text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">Booked for your class${r.classLabel ? ' (' + esc(r.classLabel) + ')' : ''} by Admin</div>` : ''}
        </td>
        <td class="py-4 px-4 font-medium text-gray-800">
          ${esc(facultyLabel(r.faculty))}
        </td>
        <td class="py-4 px-4">${statusBadge}</td>
        <td class="py-4 px-4 sm:px-6 text-right">
          <div class="inline-flex items-center justify-end gap-1.5 flex-nowrap">
            ${actionButtonsHtml}
          </div>
        </td>
      `;

      tbody.appendChild(tr);

      if (mobileList) {
        const card = document.createElement('div');
        card.className = 'p-4 space-y-2.5 bg-white hover:bg-gray-50/70 transition text-xs';
        card.innerHTML = `
          <div class="flex items-center justify-between gap-2">
            <span class="font-extrabold text-[#880000]">${esc(r.id)}</span>
            ${statusBadge}
          </div>
          <div>
            <p class="font-bold text-gray-900 text-sm">${esc(r.subject || 'N/A')}</p>
            <p class="text-[11px] text-gray-600 mt-0.5">${esc(r.roomName)} (Room ${esc(r.roomId)})</p>
            ${r.itemType === 'class' ? `<div class="mt-1 inline-block text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">Scheduled Class${r.classLabel ? ' (' + esc(r.classLabel) + ')' : ''}</div>` : ''}
            ${r.classBooking ? `<div class="mt-1 inline-block text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">Booked for your class${r.classLabel ? ' (' + esc(r.classLabel) + ')' : ''} by Admin</div>` : ''}
          </div>
          <div class="grid grid-cols-2 gap-2 pt-1 text-[11px] text-gray-600">
            <div>
              <span class="block text-[10px] uppercase font-bold text-gray-400">Schedule</span>
              <span class="font-semibold text-gray-800">${r.itemType === 'class' ? esc('Weekly (' + r.day + ') • ' + dateStr) : esc(dateStr)}</span>
              <span class="block">${esc(r.start)} – ${esc(r.end)}</span>
            </div>
            <div>
              <span class="block text-[10px] uppercase font-bold text-gray-400">Professor</span>
              <span class="font-semibold text-gray-800">${esc(facultyLabel(r.faculty))}</span>
            </div>
          </div>
          <div class="pt-2 border-t border-gray-100 flex items-center justify-end gap-1.5">
            ${actionButtonsHtml}
          </div>
        `;
        mobileList.appendChild(card);
      }
    });

    // Wire Details Buttons
    document.querySelectorAll('.btn-view-details').forEach(btn => {
      btn.addEventListener('click', () => openDetailsModal(btn.dataset.id));
    });

    // Wire Edit & Cancel Buttons
    document.querySelectorAll('.btn-edit-req').forEach(btn => {
      btn.addEventListener('click', () => openEditModal(btn.dataset.id));
    });
    document.querySelectorAll('.btn-cancel-req').forEach(btn => {
      btn.addEventListener('click', () => cancelReservation(btn.dataset.id));
    });
    document.querySelectorAll('.btn-cancel-class').forEach(btn => {
      btn.addEventListener('click', () => cancelClassSession(btn.dataset.id));
    });
  }

  // ── Open Details Modal ──────────────────────────────────────────────────
  function openDetailsModal(id) {
    const r = [...state.reservations, ...state.classes].find(item => String(item.id) === String(id));
    if (!r) return;

    const overlay = document.getElementById('detailsOverlay');
    const modalRef = document.getElementById('modalRefId');
    const body = document.getElementById('detailsModalBody');

    if (!overlay || !body) return;

    if (modalRef) modalRef.textContent = `${r.itemType === 'class' ? 'Class Schedule' : 'Reservation'} Details — ${r.id}`;

    const dateStr = r.date ? new Date(r.date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : 'Scheduled';

    const statusLower = String(r.status).toLowerCase();
    const statusColor = statusLower === 'approved' ? 'text-emerald-700' : (statusLower === 'pending' ? 'text-amber-700' : (statusLower === 'scheduled' ? 'text-blue-700' : 'text-rose-700'));
    const remarksLabel = statusLower === 'cancelled' ? 'Cancellation Remarks' : 'Admin Remarks';

    body.innerHTML = `
      <div class="p-3 bg-gray-50 rounded-[8px] border border-gray-200 space-y-1">
        <p class="text-[10px] font-bold uppercase text-gray-500 tracking-wider">Target Room</p>
        <p class="font-extrabold text-sm text-gray-900">${esc(r.roomName)}</p>
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div class="p-3 bg-gray-50 rounded-[8px] border border-gray-200">
          <p class="text-[10px] font-bold uppercase text-gray-500">Date</p>
          <p class="font-bold text-gray-800 mt-0.5">${esc(dateStr)}</p>
        </div>
        <div class="p-3 bg-gray-50 rounded-[8px] border border-gray-200">
          <p class="text-[10px] font-bold uppercase text-gray-500">Time Slot</p>
          <p class="font-bold text-gray-800 mt-0.5">${esc(r.start)} – ${esc(r.end)}</p>
        </div>
      </div>

      <div class="p-3 bg-gray-50 rounded-[8px] border border-gray-200">
        <p class="text-[10px] font-bold uppercase text-gray-500">Purpose / Subject</p>
        <p class="font-bold text-gray-900 mt-0.5">${esc(r.subject || 'N/A')}</p>
      </div>

      ${r.classBooking ? `
        <div class="p-3 bg-blue-50 rounded-[8px] border border-blue-200">
          <p class="text-[10px] font-bold uppercase text-blue-700">Booked For Your Class</p>
          <p class="font-bold text-blue-900 mt-0.5">${esc(r.classLabel || 'Your class')} &bull; booked by the Admin</p>
        </div>
      ` : ''}

      <div class="grid grid-cols-2 gap-3">
        <div class="p-3 bg-gray-50 rounded-[8px] border border-gray-200">
          <p class="text-[10px] font-bold uppercase text-gray-500">Tagged Faculty</p>
          <p class="font-bold text-gray-800 mt-0.5">${esc(facultyLabel(r.faculty))}</p>
        </div>
        <div class="p-3 bg-gray-50 rounded-[8px] border border-gray-200">
          <p class="text-[10px] font-bold uppercase text-gray-500">Current Status</p>
          <p class="font-bold capitalize mt-0.5 ${statusColor}">
            ${esc(r.status)}
          </p>
        </div>
      </div>

      ${r.rejectionReason ? `
        <div class="p-3 bg-rose-50 border border-rose-200 rounded-[8px] text-rose-800">
          <p class="text-[10px] font-bold uppercase">${esc(remarksLabel)}</p>
          <p class="mt-0.5 font-medium">${esc(r.rejectionReason)}</p>
        </div>
      ` : ''}
    `;

    overlay.classList.remove('hidden');
  }

  function closeDetailsModal() {
    const overlay = document.getElementById('detailsOverlay');
    if (overlay) overlay.classList.add('hidden');
  }

  // ── Cancel Reservation With Remarks ─────────────────────────────────────
  async function cancelReservation(id) {
    const r = state.reservations.find(item => String(item.id) === String(id));
    if (!r) return;

    const promptRes = window.crsCancelPrompt
      ? await window.crsCancelPrompt(`Are you sure you want to cancel ${r.status === 'approved' ? 'approved ' : ''}reservation ${r.id}?`, {
          title: 'Cancel Reservation',
          confirmText: 'Yes, Cancel Reservation',
          cancelText: 'Keep Reservation'
        })
      : (confirm(`Are you sure you want to cancel reservation ${r.id}?`) ? { remarks: '' } : null);
    if (!promptRes) return;

    try {
      await api.reservations.cancel(r.dbId, promptRes.remarks);

      showToast(`Reservation ${r.id} has been cancelled.`);
    } catch (err) {
      console.error('Cancel failed:', err);
      showToast(err.message || 'Could not cancel this reservation.');
    }

    // Reload so the list always matches the database
    await loadReservations();
  }

  // ── Cancel Scheduled Class Session For Upcoming Date With Remarks ───────
  async function cancelClassSession(id) {
    const c = state.classes.find(item => String(item.id) === String(id));
    if (!c || !c.date) return;

    const dateLabel = new Date(c.date + 'T00:00:00').toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'
    });

    const promptRes = window.crsCancelPrompt(
      `Cancel "${c.subject}" (${c.roomName}) for ${dateLabel}? Only this date will be released so other users can reserve it.`,
      {
        title: 'Cancel Scheduled Class Session',
        confirmText: 'Yes, Cancel Session',
        cancelText: 'Keep Session'
      }
    );
    const result = await promptRes;
    if (!result) return;

    try {
      await api.schedules.cancelSession(c.dbId, { date: c.date, remarks: result.remarks });
      showToast(`Class session ${c.id} for ${dateLabel} has been cancelled.`);
    } catch (err) {
      console.error('Class session cancel failed:', err);
      showToast(err.message || 'Could not cancel this class session.');
    }

    await loadReservations();
  }

  // ── Wire UI Events ──────────────────────────────────────────────────────
  function wireEvents() {
    // Filter Tabs
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach(b => {
          b.classList.remove('active', 'bg-white', 'text-gray-900', 'shadow-sm');
          b.classList.add('hover:text-gray-900');
        });
        btn.classList.add('active', 'bg-white', 'text-gray-900', 'shadow-sm');
        btn.classList.remove('hover:text-gray-900');

        state.activeFilter = btn.dataset.filter || 'all';
        renderTable();
      });
    });

    // Search Input
    const searchInput = document.getElementById('resSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        state.searchQuery = e.target.value;
        renderTable();
      });
    }

    // Modal Close Triggers
    const btnCloseModal = document.getElementById('btnCloseDetailsModal');
    const btnDismiss = document.getElementById('btnDismissDetails');
    const overlay = document.getElementById('detailsOverlay');

    if (btnCloseModal) btnCloseModal.addEventListener('click', closeDetailsModal);
    if (btnDismiss) btnDismiss.addEventListener('click', closeDetailsModal);

    if (overlay) {
      overlay.addEventListener('mousedown', (e) => {
        if (e.target === overlay) closeDetailsModal();
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeDetailsModal();
        closeEditModal();
      }
    });

    const btnCloseEdit = document.getElementById('btnCloseEditModal');
    const btnCancelEdit = document.getElementById('btnCancelEditRes');
    const editOverlay = document.getElementById('editReservationOverlay');
    const editForm = document.getElementById('editReservationForm');
    if (btnCloseEdit) btnCloseEdit.addEventListener('click', closeEditModal);
    if (btnCancelEdit) btnCancelEdit.addEventListener('click', closeEditModal);
    if (editOverlay) {
      editOverlay.addEventListener('click', (e) => {
        if (e.target === editOverlay) closeEditModal();
      });
    }
    if (editForm) editForm.addEventListener('submit', handleEditSubmit);

    // Toast close button
    const btnCloseToast = document.getElementById('btnCloseToast');
    if (btnCloseToast) {
      btnCloseToast.addEventListener('click', () => {
        const toast = document.getElementById('brToast');
        if (toast) {
          toast.classList.add('translate-y-12', 'opacity-0');
          toast.classList.remove('translate-y-0', 'opacity-100');
        }
      });
    }

    // Refresh the list when the student returns to this tab,
    // so a new approval/decline shows up without a manual reload.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') loadReservations();
    });
  }

  // ── Edit / Reschedule Reservation ───────────────────────────────────────
  function populateEditTimeSelects() {
    const startSel = document.getElementById('editResStart');
    const endSel = document.getElementById('editResEnd');
    if (!startSel || !endSel || startSel.options.length > 0) return;

    for (let m = 7 * 60; m <= 21 * 60; m += 30) {
      const hh = String(Math.floor(m / 60)).padStart(2, '0');
      const mm = String(m % 60).padStart(2, '0');
      const sql = `${hh}:${mm}:00`;
      const label = formatTime(sql);
      if (m < 21 * 60) {
        const opt = document.createElement('option');
        opt.value = sql;
        opt.textContent = label;
        startSel.appendChild(opt);
      }
      if (m > 7 * 60) {
        const opt = document.createElement('option');
        opt.value = sql;
        opt.textContent = label;
        endSel.appendChild(opt);
      }
    }
  }

  async function ensureEditLookups() {
    if (!state.rooms.length) {
      state.rooms = await api.rooms.list({ active: true }).catch(() => []);
    }
    if (!state.faculty.length) {
      state.faculty = await api.faculty.list().catch(() => []);
    }
    const roomSel = document.getElementById('editResRoom');
    if (roomSel && roomSel.options.length === 0) {
      state.rooms.forEach(rm => {
        const opt = document.createElement('option');
        opt.value = rm.room_id;
        opt.textContent = rm.room_name || ('Room ' + rm.room_number);
        roomSel.appendChild(opt);
      });
    }
    const facSel = document.getElementById('editResFaculty');
    if (facSel && facSel.options.length === 0) {
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.disabled = true;
      placeholder.textContent = '-- Select Faculty Professor --';
      facSel.appendChild(placeholder);
      state.faculty.forEach(f => {
        const opt = document.createElement('option');
        opt.value = f.user_id;
        opt.textContent = window.formatPersonName ? window.formatPersonName(f.full_name) : f.full_name;
        facSel.appendChild(opt);
      });
    }
  }

  async function openEditModal(id) {
    const r = state.reservations.find(item => String(item.id) === String(id) || String(item.dbId) === String(id));
    if (!r || r.classBooking) return;

    populateEditTimeSelects();
    await ensureEditLookups();

    const win = await api.bookingWindow().catch(() => null);
    const dateInput = document.getElementById('editResDate');
    if (dateInput && win && Array.isArray(win.days) && win.days.length) {
      const dates = win.days.map(d => d.date).filter(Boolean).sort();
      if (dates.length) {
        dateInput.min = dates[0];
        dateInput.max = dates[dates.length - 1];
      }
    }

    state.editingReservation = r;
    const titleEl = document.getElementById('editModalTitle');
    if (titleEl) titleEl.textContent = `Edit Reservation ${r.id}`;

    const roomSel = document.getElementById('editResRoom');
    if (roomSel && r.roomDbId) roomSel.value = String(r.roomDbId);
    if (dateInput) dateInput.value = r.date || '';

    const startSel = document.getElementById('editResStart');
    const endSel = document.getElementById('editResEnd');
    if (startSel && r.startRaw) startSel.value = r.startRaw.length === 5 ? r.startRaw + ':00' : r.startRaw;
    if (endSel && r.endRaw) endSel.value = r.endRaw.length === 5 ? r.endRaw + ':00' : r.endRaw;

    const facSel = document.getElementById('editResFaculty');
    if (facSel && r.facultyId) facSel.value = r.facultyId;

    const subjInput = document.getElementById('editResSubject');
    if (subjInput) subjInput.value = r.subject || '';

    const overlay = document.getElementById('editReservationOverlay');
    if (overlay) {
      overlay.classList.remove('hidden');
      overlay.classList.add('flex');
      document.body.style.overflow = 'hidden';
    }
  }

  function closeEditModal() {
    const overlay = document.getElementById('editReservationOverlay');
    if (overlay) {
      overlay.classList.add('hidden');
      overlay.classList.remove('flex');
      document.body.style.overflow = '';
    }
    state.editingReservation = null;
  }

  async function handleEditSubmit(e) {
    e.preventDefault();
    if (state.submittingEdit || !state.editingReservation) return;

    const roomId = Number(document.getElementById('editResRoom')?.value);
    const dateVal = document.getElementById('editResDate')?.value;
    const startVal = document.getElementById('editResStart')?.value;
    const endVal = document.getElementById('editResEnd')?.value;
    const facultyId = document.getElementById('editResFaculty')?.value;
    const subject = document.getElementById('editResSubject')?.value.trim();

    if (!roomId || !dateVal || !startVal || !endVal || !facultyId || !subject) {
      showToast('Please complete all required fields.');
      return;
    }

    const saveBtn = document.getElementById('btnSaveEditRes');
    state.submittingEdit = true;
    if (saveBtn) saveBtn.disabled = true;

    try {
      await api.reservations.update(state.editingReservation.dbId, {
        room_id: roomId,
        faculty_id: facultyId,
        subject: subject.slice(0, 150),
        reservation_date: dateVal,
        start_time: startVal,
        end_time: endVal
      });
      closeEditModal();
      showToast('Reservation updated successfully.');
      await loadReservations();
    } catch (err) {
      console.error('Update reservation failed:', err);
      showToast(err.message || 'Could not update reservation.');
    } finally {
      state.submittingEdit = false;
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  // ── Initialization ──────────────────────────────────────────────────────
  async function init() {
    const ok = await guard();
    if (!ok) return;
    wireEvents();
    await loadReservations();

    const editParam = new URLSearchParams(window.location.search).get('edit');
    if (editParam) {
      await openEditModal(editParam);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();