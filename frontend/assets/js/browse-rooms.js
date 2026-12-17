/**
 * PUP Canlalay Campus CRS - Browse Rooms & Today/Tomorrow Timetable Controller
 *
 * Connected to Supabase (run supabase_reservations.sql first):
 * - Rooms:            public.rooms
 * - Reservations:     public.room_reservations (RLS)
 * - Busy slots:       rpc get_taken_slots   (times + status only, no names/subjects)
 * - Faculty dropdown: rpc list_active_faculty
 * - Cancel:           rpc cancel_reservation (student, own, pending only)
 *
 * Rules shown in the UI:
 * - Only students can reserve. Admin / faculty can browse only.
 * - A slot with other students' PENDING requests shows as yellow "In Process",
 *   but a student can still request it. The admin approves only one; the rest
 *   are auto-rejected by the database.
 * - APPROVED slots are red / occupied and cannot be requested.
 * - Regular class schedules (blue) will come from room_schedules later.
 */

(() => {
  'use strict';

  // ── Supabase client: reuse the one from config.js (no hardcoded keys here) ──
  const client = (typeof supabaseClient !== 'undefined') ? supabaseClient : window.supabaseClient;

  // ── Constants & Helpers ─────────────────────────────────────────────────
  const ICONS = {
    'Library': '📚',
    'Campus Library': '📚',
    'Reading Room': '📖',
    'Prayers Room': '🕌',
    'Sports Dev Office': '🏅'
  };

  const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  function goToLogin() {
    window.location.replace('login.html');
  }

  function iconFor(r) {
    return ICONS[r.number] || ICONS[r.name] || '';
  }

  function isFacility(r) {
    return !!iconFor(r);
  }

  function displayName(r) {
    return r.name || (r.number ? 'Room ' + r.number : 'Unnamed Room');
  }

  function roomTypeLabel(v) {
    const map = {
      lecture: 'Lecture Room',
      laboratory: 'Laboratory',
      office: 'Office',
      'stock room': 'Stock Room',
      other: 'Other'
    };
    return map[v] || v || 'Lecture Room';
  }

  function floorMeta(n) {
    if (!n) return { name: 'Unassigned', sub: 'No floor set' };
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    const suffix = s[(v - 20) % 10] || s[v] || s[0];
    return {
      name: n + suffix + ' Floor',
      sub: n === 1 ? 'Ground Level' : 'Level ' + n
    };
  }

  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  // ── Time Conversion Utilities ───────────────────────────────────────────
  // '08:30 AM' -> 510
  function timeToMinutes(timeStr) {
    if (!timeStr) return 0;
    const parts = timeStr.trim().split(' ');
    if (parts.length < 2) return 0;
    const [time, modifier] = parts;
    let [hours, minutes] = time.split(':').map(Number);
    if (modifier === 'PM' && hours !== 12) hours += 12;
    if (modifier === 'AM' && hours === 12) hours = 0;
    return hours * 60 + (minutes || 0);
  }

  // 510 -> '08:30 AM'
  function minutesToTime(mins) {
    let hours = Math.floor(mins / 60);
    const minutes = mins % 60;
    const modifier = hours >= 12 ? 'PM' : 'AM';
    if (hours > 12) hours -= 12;
    if (hours === 0) hours = 12;
    const hStr = hours < 10 ? '0' + hours : String(hours);
    const mStr = minutes < 10 ? '0' + minutes : String(minutes);
    return `${hStr}:${mStr} ${modifier}`;
  }

  // '08:30:00' (database TIME) -> 510
  function sqlTimeToMinutes(t) {
    const [h, m] = String(t || '0:0').split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  }

  // "BS of Information Technology (BSIT)", 3, 1 -> "BSIT 3-1"
  function formatStudentSection(u) {
    if (!u) return '';
    let code = u.program_course || '';
    const m = code.match(/\(([^)]+)\)/);
    if (m) code = m[1];
    if (u.year_level && u.section) return `${code} ${u.year_level}-${u.section}`.trim();
    return code;
  }

  // '08:30 AM' -> '08:30:00' (database TIME)
  function toSqlTime(label) {
    const mins = timeToMinutes(label);
    const h = String(Math.floor(mins / 60)).padStart(2, '0');
    const m = String(mins % 60).padStart(2, '0');
    return `${h}:${m}:00`;
  }

  // A request must start at least 2 hours from now (the server enforces this too)
  const MIN_LEAD_MINUTES = 120;

  function getTodayString() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getCurrentMinutes() {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  }

  function getTodayAndTomorrowDates() {
    const dates = [];
    const now = new Date();
    for (let i = 0; i < 2; i++) {
      const d = new Date(now);
      d.setDate(now.getDate() + i);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const dayIndex = d.getDay();
      const dayName = DAY_NAMES[dayIndex === 0 ? 6 : dayIndex - 1];
      const labelPrefix = i === 0 ? 'Today' : 'Tomorrow';
      dates.push({
        dateStr: `${y}-${m}-${day}`,
        dayName: dayName,
        closed: dayName === 'Sunday',   // no classes or reservations on Sunday
        labelPrefix: labelPrefix,
        shortDate: `${labelPrefix} • ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
      });
    }
    return dates;
  }

  // ── Global State ────────────────────────────────────────────────────────
  const state = {
    user: null,
    profile: null,
    role: 'Student',
    canReserve: false,          // only students can reserve
    rooms: [],
    byId: {},
    selectedRoom: null,
    editingReservationId: null,
    availDate: '',
    availStart: '',
    availEnd: '',
    allSchedules: [],
    dayApprovedSlots: {},
    facultyTaggedSlots: {},
    classSchedules: [],         // BLUE cards: will come from room_schedules later
    reservations: [],           // reservations of the selected room (today & tomorrow)
    facultyMap: {},             // faculty user_id -> full name
    submitting: false,
    toastTimer: null,
    mobileDayIndex: 0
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
    }, 4500);
  }

  // ── Auth Guard: signed in + profile exists + account active ──────────────
  // Any active user (student, faculty, admin) may view this page.
  async function guard() {
    if (!client || !client.auth) return goToLogin();

    const { data: { session }, error } = await client.auth.getSession();
    if (error || !session || !session.user) return goToLogin();

    const { data: profile, error: profileError } = await client
      .from('users')
      .select('user_id, full_name, last_name, first_name, middle_name, suffix, role, account_status')
      .eq('user_id', session.user.id)
      .maybeSingle();

    if (profileError || !profile || String(profile.account_status).toLowerCase() !== 'active') {
      try { await client.auth.signOut(); } catch (e) { /* ignore */ }
      return goToLogin();
    }

    state.user = session.user;
    state.profile = profile;
    state.role = normalizeRole(profile.role);
    state.canReserve = state.role === 'Student';

    const facLegend = document.getElementById('facultyLegendItem');
    if (facLegend) facLegend.classList.toggle('hidden', state.role !== 'Faculty');

    initProfileUI();
    renderNavbar(state.role);
    document.body.style.visibility = 'visible';
    return true;
  }

  function initProfileUI() {
    const name = window.formatPersonName ? window.formatPersonName(state.profile, 'User') : (state.profile?.full_name || 'User');
    const email = state.user?.email || '';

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
        signOutBtn.disabled = true;
        if (client && client.auth) {
          try { await client.auth.signOut(); } catch (e) { /* ignore */ }
        }
        localStorage.removeItem('user_role');
        localStorage.removeItem('pup_user');
        localStorage.removeItem('demoRole');
        goToLogin();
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
        <a href="browse-rooms.html" class="pup-nav-item active">Browse Rooms</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="all-reservations.html" class="pup-nav-item">All Reservations</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="user-approvals.html" class="pup-nav-item">User Approvals</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="logs.html" class="pup-nav-item">Logs</a>
      `;
    } else if (role === 'Faculty') {
      nav.innerHTML = `
        <a href="dashboard.html" class="pup-nav-item">Dashboard</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="browse-rooms.html" class="pup-nav-item active">Browse Rooms</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="schedule.html" class="pup-nav-item">Schedule</a>
      `;
    } else {
      nav.innerHTML = `
        <a href="dashboard.html" class="pup-nav-item">Dashboard</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="browse-rooms.html" class="pup-nav-item active">Browse Rooms</a>
        <span class="nav-separator text-white/50 font-light select-none">|</span>
        <a href="my-reservations.html" class="pup-nav-item">My Reservations</a>
      `;
    }
  }

  // ── Load Rooms (database only) ──────────────────────────────────────────
  async function loadRooms() {
    const floorsEl = document.getElementById('floors');

    let data;
    try {
      data = await api.rooms.list();
    } catch (error) {
      console.error('Load rooms failed:', error);
      // Only display the error placeholder if we do not already have rooms rendered
      if ((!state.rooms || state.rooms.length === 0) && floorsEl) {
        floorsEl.innerHTML = `<div class="muted" style="padding:16px">Could not load rooms: ${esc(error.message)}</div>`;
      }
      return;
    }

    // same order as before: by floor, then room id
    data = (data || []).slice().sort((a, b) => ((a.floor ?? 0) - (b.floor ?? 0)) || (a.room_id - b.room_id));

    state.rooms = data.map(r => ({
      id: r.room_id,
      number: r.room_number || '',
      name: r.room_name || '',
      floor: r.floor ?? 0,
      roomType: r.room_type || 'other',
      active: r.is_active !== false
    }));

    state.byId = {};
    state.rooms.forEach(r => {
      state.byId[String(r.id)] = r;
      if (r.number) state.byId[String(r.number)] = r;
    });

    if (state.rooms.length === 0) {
      if (floorsEl) floorsEl.innerHTML = '<div class="muted" style="padding:16px">No rooms found in the database.</div>';
      const totalEl = document.getElementById('totalRooms');
      if (totalEl) totalEl.textContent = 'Total: 0 Rooms';
      return;
    }

    renderFloors();
  }

  // ── Realtime Subscription for Room, Schedule & Reservation Changes ─────────
  let roomRealtimeChannel = null;
  let roomRealtimeTimer = null;
  let timetableRealtimeTimer = null;

  async function handleRoomsUpdate() {
    await loadRooms();
    await loadDirectoryAvailability();

    if (state.selectedRoom) {
      const updated = state.byId[String(state.selectedRoom.id)];
      if (!updated) {
        closeReservationModal();
        closeTimetablePanel();
        state.selectedRoom = null;
        showToast('The classroom you were viewing has been removed.');
        return;
      }

      const wasActive = state.selectedRoom.active;
      state.selectedRoom = updated;

      const ttOverlay = document.getElementById('timetableOverlay');
      const isTtOpen = ttOverlay && !ttOverlay.classList.contains('hidden');

      if (isTtOpen) {
        if (wasActive && !updated.active) {
          closeReservationModal();
          showToast(`${displayName(updated)} was marked inactive and is unavailable.`);
        }
        renderWeeklyTimetable();
      }
    }
  }

  function scheduleRoomsUpdate() {
    clearTimeout(roomRealtimeTimer);
    roomRealtimeTimer = setTimeout(() => {
      handleRoomsUpdate();
    }, 300);
  }

  function scheduleTimetableRefresh() {
    clearTimeout(timetableRealtimeTimer);
    timetableRealtimeTimer = setTimeout(async () => {
      if (!state.selectedRoom || !state.selectedRoom.active) {
        await loadDirectoryAvailability();
        return;
      }
      const ttOverlay = document.getElementById('timetableOverlay');
      if (!ttOverlay || ttOverlay.classList.contains('hidden')) {
        await loadDirectoryAvailability();
        return;
      }

      await refreshReservations();
      renderWeeklyTimetable();

      // Re-validate open reservation form without clearing user inputs
      const resOverlay = document.getElementById('reservationOverlay');
      if (resOverlay && !resOverlay.hidden) {
        validateReservationForm();
      }
    }, 350);
  }

  function initRoomRealtimeSubscription() {
    if (!client || !client.channel) return;

    if (roomRealtimeChannel) {
      try { client.removeChannel(roomRealtimeChannel); } catch (e) { /* ignore */ }
      roomRealtimeChannel = null;
    }

    try {
      roomRealtimeChannel = client
        .channel('public:rooms')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'rooms' },
          () => {
            scheduleRoomsUpdate();
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'room_schedules' },
          () => {
            scheduleTimetableRefresh();
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'schedule_cancellations' },
          () => {
            scheduleTimetableRefresh();
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'room_reservations' },
          () => {
            scheduleTimetableRefresh();
          }
        )
        .subscribe((status, err) => {
          if (status === 'CHANNEL_ERROR') {
            console.warn('[Realtime] Channel error on browse-rooms subscription:', err);
          }
        });
    } catch (err) {
      console.warn('[Realtime] Failed to initialize room realtime channel:', err);
    }
  }

  // ── Faculty dropdown (real faculty from the database) ───────────────────
  async function loadFacultyList() {
    const facultySel = document.getElementById('resFaculty');
    if (!client || !facultySel) return;

    // remove any hardcoded options, keep only the placeholder
    facultySel.innerHTML = '<option value="" disabled selected>-- Select Faculty Professor --</option>';

    const { data, error } = await client.rpc('list_active_faculty');
    if (error) {
      console.error('Faculty list failed:', error);
      showToast('Could not load the faculty list: ' + error.message);
      return;
    }

    state.facultyMap = {};
    (data || []).forEach(u => {
      const dName = window.formatPersonName ? window.formatPersonName(u.full_name) : u.full_name;
      state.facultyMap[u.user_id] = dName;
      const opt = document.createElement('option');
      opt.value = u.user_id;          // the tagged faculty's user_id is what gets saved
      opt.textContent = dName;
      facultySel.appendChild(opt);
    });

    if (!data || data.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.disabled = true;
      opt.textContent = 'No active faculty available yet';
      facultySel.appendChild(opt);
    }
  }

  // ── Load reservations for the selected room (today & tomorrow) ───────────
  // Two sources:
  //  1. room_reservations (RLS): full details of MY requests (admin: all; faculty: tagged)
  //  2. get_taken_slots: other students' busy slots, TIMES + STATUS only
  // Recurring weekly classes of the room (BLUE cards). The API already limits
  // faculty to the classes tagged to their own account.
  async function loadClassSchedules(room) {
    try {
      const rows = await api.schedules.list({ room_id: room.id });
      state.classSchedules = (rows || []).map(c => {
        const startMinutes = sqlTimeToMinutes(c.start_time);
        const endMinutes = sqlTimeToMinutes(c.end_time);
        return {
          scheduleId: c.schedule_id,
          roomId: c.room_id,
          day: c.day_of_week,
          startMinutes,
          endMinutes,
          start: minutesToTime(startMinutes),
          end: minutesToTime(endMinutes),
          subject: c.subject_title,
          code: c.subject_code || '',
          section: c.course_section || '',
          faculty: (c.faculty_name ? (window.formatPersonName ? window.formatPersonName(c.faculty_name) : c.faculty_name) : '') || state.facultyMap[c.faculty_id] || '',
          facultyId: c.faculty_id || '',
          isMyClass: c.is_my_class === true,
          cancellations: Array.isArray(c.cancellations) ? c.cancellations : []
        };
      });
    } catch (err) {
      console.warn('Could not load class schedules:', err);
      state.classSchedules = [];
    }
  }

  async function loadReservationsForRoom(room) {
    await loadClassSchedules(room);

    const days = getTodayAndTomorrowDates();
    const from = days[0].dateStr;
    const to = days[1].dateStr;

    // Faculty: see ONLY reservations of this room where this faculty is tagged,
    // with the student's name and year & section.
    if (state.role === 'Faculty') {
      try {
        const { data, error } = await client.rpc('get_room_timetable_for_faculty', {
          p_room_id: room.id, p_from: from, p_to: to, p_faculty_id: state.user?.id
        });
        if (error) throw error;

        state.reservations = (data || []).map(r => {
          const startMinutes = sqlTimeToMinutes(r.start_time);
          const endMinutes = sqlTimeToMinutes(r.end_time);
          return {
            id: r.reservation_id,
            roomId: room.id,
            date: r.reservation_date,
            startMinutes,
            endMinutes,
            start: minutesToTime(startMinutes),
            end: minutesToTime(endMinutes),
            status: r.status,
            subject: r.subject,
            faculty: state.facultyMap[r.faculty_id] || 'Tagged faculty',
        facultyId: r.faculty_id || '',
            requester: window.formatPersonName ? window.formatPersonName(r.student_name, 'Student') : (r.student_name || 'Student'),
            requesterSection: formatStudentSection(r),
            mine: false,
            taggedToMe: true,
            detail: true
          };
        });
        return;
      } catch (err) {
        console.warn('get_room_timetable_for_faculty failed, falling back to tagged query:', err);
        const { data: visibleData, error: visibleErr } = await client
          .from('room_reservations')
          .select('reservation_id, room_id, student_id, faculty_id, subject, reservation_date, start_time, end_time, status')
          .eq('room_id', room.id)
          .eq('faculty_id', state.user?.id)
          .gte('reservation_date', from)
          .lte('reservation_date', to)
          .in('status', ['pending', 'approved']);

        if (visibleErr) throw visibleErr;

        state.reservations = (visibleData || []).map(r => {
          const startMinutes = sqlTimeToMinutes(r.start_time);
          const endMinutes = sqlTimeToMinutes(r.end_time);
          return {
            id: r.reservation_id,
            roomId: r.room_id,
            date: r.reservation_date,
            startMinutes,
            endMinutes,
            start: minutesToTime(startMinutes),
            end: minutesToTime(endMinutes),
            status: r.status,
            subject: r.subject,
            faculty: state.facultyMap[r.faculty_id] || 'Tagged faculty',
        facultyId: r.faculty_id || '',
            requester: 'Student',
            requesterSection: '',
            mine: false,
            taggedToMe: true,
            detail: true
          };
        });
        return;
      }
    }

    // Both calls go through the PHP API
    const [allVisible, takenRows] = await Promise.all([
      api.reservations.list({ room_id: room.id, date_from: from, date_to: to, limit: 500 }),
      api.rooms.takenSlots(room.id, from, to)
    ]);

    // only pending and approved requests block the timetable
    const visibleRows = (allVisible || []).filter(r => r.status === 'pending' || r.status === 'approved');

    const withDetails = visibleRows.map(r => {
      const mine = r.student_id === state.user.id;
      const startMinutes = sqlTimeToMinutes(r.start_time);
      const endMinutes = sqlTimeToMinutes(r.end_time);
      return {
        id: r.reservation_id,
        roomId: r.room_id,
        date: r.reservation_date,
        startMinutes,
        endMinutes,
        start: minutesToTime(startMinutes),
        end: minutesToTime(endMinutes),
        status: r.status,
        subject: r.subject,
        faculty: state.facultyMap[r.faculty_id] || 'Tagged faculty',
        facultyId: r.faculty_id || '',
        requester: mine ? (state.profile?.full_name || 'You') : 'Student',
        mine,
        classBooking: r.class_booking === true,
        detail: true
      };
    });

    const knownIds = new Set(withDetails.map(r => r.id));

    // taken slots carry no reservation id, so also skip a slot that matches one we already show in detail
    const slotKey = (date, startMin, endMin, status) => `${date}|${startMin}|${endMin}|${status}`;
    const knownSlots = new Set(withDetails.map(r => slotKey(r.date, r.startMinutes, r.endMinutes, r.status)));

    const timesOnly = (takenRows || [])
      .filter(t => !knownIds.has(t.reservation_id) &&
        !knownSlots.has(slotKey(t.reservation_date, sqlTimeToMinutes(t.start_time), sqlTimeToMinutes(t.end_time), t.status)))
      .map(t => {
        const startMinutes = sqlTimeToMinutes(t.start_time);
        const endMinutes = sqlTimeToMinutes(t.end_time);
        return {
          id: t.reservation_id,
          roomId: room.id,
          date: t.reservation_date,
          startMinutes,
          endMinutes,
          start: minutesToTime(startMinutes),
          end: minutesToTime(endMinutes),
          status: t.status,
          mine: false,
          detail: false
        };
      });

    state.reservations = [...withDetails, ...timesOnly];
  }

  async function refreshReservations() {
    if (!state.selectedRoom) return;
    try {
      await loadReservationsForRoom(state.selectedRoom);
    } catch (e) {
      console.error('Load reservations failed:', e);
      state.reservations = [];
      showToast('Could not load reservations: ' + (e.message || e));
    }
    loadDirectoryAvailability().catch(() => {});
  }

  function populateAvailabilityFilterControls() {
    const dateSel = document.getElementById('availDateFilter');
    const startSel = document.getElementById('availStartFilter');
    const endSel = document.getElementById('availEndFilter');
    if (!dateSel || !startSel || !endSel) return;

    const dates = getTodayAndTomorrowDates();
    const prevDate = state.availDate;
    dateSel.innerHTML = '';
    dates.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d.dateStr;
      opt.textContent = `${d.dayName} • ${d.shortDate}${d.closed ? ' - Closed' : ''}`;
      dateSel.appendChild(opt);
    });

    if (prevDate && dates.some(d => d.dateStr === prevDate)) {
      state.availDate = prevDate;
    } else {
      const firstOpen = dates.find(d => !d.closed);
      state.availDate = firstOpen ? firstOpen.dateStr : dates[0].dateStr;
    }
    dateSel.value = state.availDate;

    if (startSel.options.length <= 1) {
      for (let m = 7 * 60; m < 21 * 60; m += 30) {
        const t = minutesToTime(m);
        const opt = document.createElement('option');
        opt.value = t;
        opt.textContent = t;
        startSel.appendChild(opt);
      }
    }
    if (endSel.options.length <= 1) {
      for (let m = 7 * 60 + 30; m <= 21 * 60; m += 30) {
        const t = minutesToTime(m);
        const opt = document.createElement('option');
        opt.value = t;
        opt.textContent = t;
        endSel.appendChild(opt);
      }
    }
  }

  async function loadDirectoryAvailability() {
    if (!state.availDate) return;
    try {
      const [slots, schedules, facultyResRows] = await Promise.all([
        api.rooms.availability(state.availDate).catch(() => []),
        api.schedules.list().catch(() => state.allSchedules),
        state.role === 'Faculty'
          ? api.reservations.list({ date_from: state.availDate, date_to: state.availDate }).catch(() => [])
          : Promise.resolve([])
      ]);

      const grouped = {};
      (slots || []).forEach(s => {
        const key = String(s.room_id);
        if (!grouped[key]) grouped[key] = [];
        grouped[key].push({
          startMinutes: sqlTimeToMinutes(s.start_time),
          endMinutes: sqlTimeToMinutes(s.end_time)
        });
      });

      const facGrouped = {};
      (facultyResRows || []).forEach(r => {
        const st = String(r.status || '').toLowerCase();
        if (st !== 'pending' && st !== 'approved') return;
        const key = String(r.room_id);
        if (!facGrouped[key]) facGrouped[key] = [];
        facGrouped[key].push({
          startMinutes: sqlTimeToMinutes(r.start_time),
          endMinutes: sqlTimeToMinutes(r.end_time),
          status: st
        });
      });

      state.dayApprovedSlots = grouped;
      state.facultyTaggedSlots = facGrouped;
      state.allSchedules = Array.isArray(schedules) ? schedules : [];
    } catch (err) {
      console.error('Could not load directory availability:', err);
    }
    renderFloors();
  }

  function getFacultyOwnScheduleForRoom(r) {
    if (state.role !== 'Faculty' || !r || !r.active) {
      return { hasOwn: false, hasClass: false, hasTagged: false };
    }

    const dateStr = state.availDate || getTodayString();
    const dObj = new Date(dateStr + 'T00:00:00');
    const dayIdx = dObj.getDay();
    if (isNaN(dayIdx) || dayIdx === 0) {
      return { hasOwn: false, hasClass: false, hasTagged: false };
    }

    const dayName = DAY_NAMES[dayIdx - 1];
    const hasTimeFilter = !!(state.availStart && state.availEnd && timeToMinutes(state.availEnd) > timeToMinutes(state.availStart));
    const sMins = hasTimeFilter ? timeToMinutes(state.availStart) : 0;
    const eMins = hasTimeFilter ? timeToMinutes(state.availEnd) : 24 * 60;

    const hasClass = (state.allSchedules || []).some(c => {
      if (String(c.room_id) !== String(r.id)) return false;
      if (String(c.day_of_week || '').toLowerCase() !== dayName.toLowerCase()) return false;
      const isCancelled = (c.cancellations || []).some(x => String(x.cancelled_date).slice(0, 10) === dateStr);
      if (isCancelled) return false;
      if (!hasTimeFilter) return true;
      const cs = sqlTimeToMinutes(c.start_time);
      const ce = sqlTimeToMinutes(c.end_time);
      return cs < eMins && ce > sMins;
    });

    const hasTagged = (state.facultyTaggedSlots[String(r.id)] || []).some(res => {
      if (!hasTimeFilter) return true;
      return res.startMinutes < eMins && res.endMinutes > sMins;
    });

    return { hasOwn: hasClass || hasTagged, hasClass, hasTagged };
  }

  function getRoomAvailabilityForFilter(r) {
    if (!r.active) {
      return { status: 'inactive', reason: 'Inactive (Disabled by Admin)' };
    }

    const dateStr = state.availDate || getTodayString();
    const dObj = new Date(dateStr + 'T00:00:00');
    const dayIdx = dObj.getDay();
    if (isNaN(dayIdx) || dayIdx === 0) {
      return { status: 'full', reason: 'Closed on Sundays' };
    }

    const dayName = DAY_NAMES[dayIdx - 1];
    const blocking = [...(state.dayApprovedSlots[String(r.id)] || [])];

    (state.allSchedules || []).forEach(c => {
      if (String(c.room_id) !== String(r.id)) return;
      if (String(c.day_of_week || '').toLowerCase() !== dayName.toLowerCase()) return;
      const isCancelled = (c.cancellations || []).some(x => String(x.cancelled_date).slice(0, 10) === dateStr);
      if (isCancelled) return;
      blocking.push({
        startMinutes: sqlTimeToMinutes(c.start_time),
        endMinutes: sqlTimeToMinutes(c.end_time)
      });
    });

    const todayStr = getTodayString();
    let earliestBookable = 7 * 60;
    if (dateStr === todayStr) {
      earliestBookable = getCurrentMinutes() + MIN_LEAD_MINUTES;
    }

    if (state.availStart && state.availEnd) {
      const sMins = timeToMinutes(state.availStart);
      const eMins = timeToMinutes(state.availEnd);
      if (eMins > sMins) {
        if (sMins < earliestBookable) {
          return { status: 'occupied', reason: 'Unavailable (past 2-hour lead time)' };
        }
        const hasConflict = blocking.some(b => b.startMinutes < eMins && b.endMinutes > sMins);
        if (hasConflict) {
          return { status: 'occupied', reason: 'Occupied during selected time' };
        }
        return { status: 'available', reason: 'Available for selected time' };
      }
    }

    const firstSlot = Math.max(7 * 60, Math.ceil(earliestBookable / 30) * 30);
    for (let m = firstSlot; m <= 21 * 60 - 30; m += 30) {
      const slotFree = !blocking.some(b => b.startMinutes < (m + 30) && b.endMinutes > m);
      if (slotFree) {
        return { status: 'available', reason: 'Available' };
      }
    }

    return { status: 'full', reason: 'Fully Booked for this day' };
  }

  // ── Render Floor Manager Directory ───────────────────────────────────
  function renderFloors() {
    const floorFilter = document.getElementById('floorFilter')?.value || 'all';
    const search = (document.getElementById('roomSearchInput')?.value || '').toLowerCase().trim();
    const floorsEl = document.getElementById('floors');
    if (!floorsEl) return;

    floorsEl.innerHTML = '';

    const matchingRooms = state.rooms.filter(r => {
      const matchFloor = floorFilter === 'all' || String(r.floor) === floorFilter;
      const matchSearch = !search ||
        displayName(r).toLowerCase().includes(search) ||
        String(r.number).toLowerCase().includes(search) ||
        String(r.roomType).toLowerCase().includes(search);
      return matchFloor && matchSearch;
    });

    const totalEl = document.getElementById('totalRooms');
    if (totalEl) totalEl.textContent = 'Total: ' + matchingRooms.length + ' Rooms';

    let availableCount = 0;
    let facultyOwnCount = 0;
    const availById = {};
    const facOwnById = {};
    matchingRooms.forEach(r => {
      const av = getRoomAvailabilityForFilter(r);
      const fo = getFacultyOwnScheduleForRoom(r);
      availById[String(r.id)] = av;
      facOwnById[String(r.id)] = fo;
      if (av.status === 'available') availableCount++;
      if (fo.hasOwn) facultyOwnCount++;
    });

    const statusSummaryEl = document.getElementById('availFilterStatus');
    if (statusSummaryEl) {
      const timePart = (state.availStart && state.availEnd && timeToMinutes(state.availEnd) > timeToMinutes(state.availStart))
        ? ` (${state.availStart} – ${state.availEnd})`
        : '';
      const facPart = (state.role === 'Faculty' && facultyOwnCount > 0)
        ? ` • ${facultyOwnCount} with your schedule`
        : '';
      statusSummaryEl.textContent = `${availableCount} of ${matchingRooms.length} rooms available${timePart}${facPart}`;
    }

    if (matchingRooms.length === 0) {
      floorsEl.innerHTML = `
        <div class="col-span-full p-8 text-center bg-gray-50 rounded-[12px] border border-gray-200 text-gray-500">
          <p class="font-semibold text-sm">No classrooms found matching your filters.</p>
        </div>
      `;
      return;
    }

    const floorNums = [...new Set(matchingRooms.map(r => r.floor))].sort((a, b) => a - b);
    floorsEl.style.gridTemplateColumns = floorNums.length === 1 ? 'minmax(0, 480px)' : '';

    floorNums.forEach(n => {
      const meta = floorMeta(n);
      const floorRooms = matchingRooms.filter(r => r.floor === n);
      const floorAvailCount = floorRooms.filter(r => (availById[String(r.id)] || getRoomAvailabilityForFilter(r)).status === 'available').length;

      const col = document.createElement('div');
      col.className = 'floor';
      col.innerHTML = `
        <div class="floor-head">
          <div>
            <strong>${esc(meta.name)}</strong>
            <small>${esc(meta.sub)} (${floorAvailCount}/${floorRooms.length} available rooms)</small>
          </div>
          <span class="lvl">L${n}</span>
        </div>
        <div class="room-grid"></div>
      `;

      const grid = col.querySelector('.room-grid');
      floorRooms.forEach(r => {
        const b = document.createElement('button');
        b.type = 'button';
        const avail = availById[String(r.id)] || getRoomAvailabilityForFilter(r);
        const facOwn = facOwnById[String(r.id)] || getFacultyOwnScheduleForRoom(r);
        const isFacultyMine = facOwn.hasOwn;
        const isAvail = avail.status === 'available';
        const isDisabled = !r.active || (avail.status === 'full' && !isFacultyMine);
        const isSel = !isDisabled && state.selectedRoom && (String(state.selectedRoom.id) === String(r.id) || String(state.selectedRoom.number) === String(r.number));
        b.className = 'room' + (isFacility(r) ? ' facility' : '') + (isFacultyMine ? ' faculty-mine-card' : '') + (isSel ? ' selected' : '') + (r.active && !isAvail && !isDisabled && !isFacultyMine ? ' opacity-65' : '');
        b.dataset.id = String(r.id);
        b.dataset.number = String(r.number);
        b.dataset.gma = isFacultyMine ? 'faculty-mine' : (isAvail ? 'full' : 'not available');

        if (isDisabled) {
          // Admin-inactive or fully booked rooms are shown but cannot be opened or reserved
          b.disabled = true;
          b.title = `${displayName(r)}\nFloor: ${meta.name}\nStatus: ${avail.reason}`;
        } else if (isFacultyMine) {
          const ownLabel = [facOwn.hasClass ? 'Assigned Class' : '', facOwn.hasTagged ? 'Tagged Reservation' : ''].filter(Boolean).join(' & ');
          b.title = `${displayName(r)}\nFloor: ${meta.name}\nYour Schedule: ${ownLabel}\nStatus: ${avail.reason}\n\nClick to view timetable panel`;
          b.addEventListener('click', () => selectRoom(r));
        } else {
          b.title = `${displayName(r)}\nFloor: ${meta.name}\nStatus: ${avail.reason}\n\nClick to view timetable panel`;
          b.addEventListener('click', () => selectRoom(r));
        }

        const icon = iconFor(r) ? `<span class="fi" aria-hidden="true">${iconFor(r)}</span>` : '';
        const text = displayName(r);

        b.innerHTML = `${icon}<span>${esc(text)}</span><span class="badge" aria-hidden="true"></span>`;
        grid.appendChild(b);
      });

      floorsEl.appendChild(col);
    });
  }

  // ── Select Room & Launch Timetable Panel ─────────────────────────────────
  async function selectRoom(r) {
    if (!r || !r.active) return;
    if (getRoomAvailabilityForFilter(r).status === 'full' && !getFacultyOwnScheduleForRoom(r).hasOwn) return;
    state.selectedRoom = r;
    state.mobileDayIndex = 0;

    document.querySelectorAll('.room').forEach(btn => {
      const matches = btn.dataset.id === String(r.id) || btn.dataset.number === String(r.number);
      btn.classList.toggle('selected', matches);
    });

    await refreshReservations();
    renderWeeklyTimetable();
    openTimetablePanel();
  }

  function openTimetablePanel() {
    const overlay = document.getElementById('timetableOverlay');
    if (!overlay) return;
    overlay.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  function closeTimetablePanel() {
    const overlay = document.getElementById('timetableOverlay');
    if (!overlay) return;
    overlay.classList.add('hidden');

    const resOverlay = document.getElementById('reservationOverlay');
    if (resOverlay && resOverlay.hidden) {
      document.body.style.overflow = '';
    }
  }

  // ── Card builders ───────────────────────────────────────────────────────
  function cardFrame(cls, top, height) {
    const card = document.createElement('div');
    card.className = 'schedule-card ' + cls;
    card.style.top = `${top}px`;
    card.style.height = `${height}px`;
    return card;
  }

  // A reservation counts as BLOCKING (no green slot, cannot be requested) when:
  // it is APPROVED, or it is MY OWN pending request. Other students' pending
  // requests do NOT block: they show as yellow but the slot can still be requested.
  // ── AFTER (Fixes green/yellow scroll flickering) ─────────────────────────
  function isBlocking(item) {
    if (item.isClassSchedule) return true;
    if (item.status === 'approved' || item.status === 'pending') return true;
    return false;
  }

  function buildReservationCard(item, top, height, dayInfo) {
    const isApproved = item.status === 'approved';
    const card = cardFrame(isApproved ? 'occupied' : 'pending', top, height);
    const canRequestThisSlot = !isApproved && !item.mine && state.canReserve;

    let title, meta, badge;

    if (item.detail) {
      title = item.subject || 'Room Reservation';
            meta = `
        <div>Faculty: ${esc(item.faculty || 'Unassigned')}</div>
        <div class="text-gray-500 mt-0.5">Applicant: ${esc(item.mine ? 'You' : item.requester)}</div>
        ${item.requesterSection ? `<div class="text-gray-500">Year &amp; Section: ${esc(item.requesterSection)}</div>` : ''}`;
      badge = isApproved ? 'Approved / Occupied' : (item.mine ? 'Your request - Pending approval' : 'Pending approval');
    } else {
      title = isApproved ? 'Occupied' : 'In Process';
      meta = isApproved
        ? '<div>Reserved</div>'
        : '<div>Requested by another student.</div>' + (state.canReserve ? '<div class="mt-0.5 font-semibold">You can still request this time.</div>' : '');
      badge = isApproved ? 'Approved / Occupied' : 'In Process (Pending)';
    }

    const titleColor = isApproved ? 'text-[#880000]' : 'text-[#b45309]';
    const timeColor = isApproved ? 'text-[#b91c1c]' : 'text-[#d97706]';
    const badgeClass = isApproved ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800';

    const todayStr = getTodayString();
    const isUpcoming = item.date > todayStr || (item.date === todayStr && item.endMinutes > getCurrentMinutes());
    const canCancelPending = state.role === 'Student' && item.mine && item.status === 'pending' && isUpcoming;
    const canCancelApproved = isApproved && isUpcoming && (state.role === 'Faculty' && item.taggedToMe);
    const canEdit = state.role === 'Student' && item.mine && !item.classBooking && item.status === 'pending' && isUpcoming;

    let actionBtns = '';
    if (canEdit || canCancelPending || canCancelApproved) {
      actionBtns = '<div class="mt-1 flex items-center gap-1 flex-wrap">' +
        (canEdit ? `<button type="button" data-edit-id="${item.id}" class="text-[10px] font-bold px-2 py-0.5 rounded bg-white border border-blue-300 text-blue-700 hover:bg-blue-50">Edit</button>` : '') +
        ((canCancelPending || canCancelApproved) ? `<button type="button" data-cancel-id="${item.id}" class="text-[10px] font-bold px-2 py-0.5 rounded bg-white border border-red-300 text-red-700 hover:bg-red-50">Cancel</button>` : '') +
        '</div>';
    }

    card.innerHTML = `
      <div class="card-top-bar"></div>
      <div class="card-title ${titleColor}">${esc(title)}</div>
      <div class="card-time ${timeColor}">${esc(item.start)} – ${esc(item.end)}</div>
      <div class="card-meta">
        ${meta}
        <div class="mt-1">
          <span class="inline-block text-[9.5px] font-bold px-1.5 py-0.5 rounded ${badgeClass}">${esc(badge)}</span>
        </div>
        ${actionBtns}
      </div>
    `;

    const editBtn = card.querySelector('[data-edit-id]');
    if (editBtn) {
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openEditReservationModal(item);
      });
    }

    const cancel = card.querySelector('[data-cancel-id]');
    if (cancel) {
      cancel.addEventListener('click', (e) => {
        e.stopPropagation();
        if (canCancelApproved) {
          cancelApprovedReservation(item);
        } else {
          cancelMyReservation(item.id);
        }
      });
    }

    card.addEventListener('click', (e) => {
      e.stopPropagation();
      openSlotDetailsModal(item, {
        isClass: false,
        dateStr: item.date,
        badgeText: badge,
        titleText: title,
        canRequestThisSlot,
        canEdit,
        canCancelPending,
        canCancelApproved
      });
    });

    return card;
  }

  // ── Mobile Day Tab Switcher Logic ─────────────────────────────────────────
  function updateMobileDayTabs(activeDays) {
    if (!activeDays || activeDays.length < 2) return;
    const tab0 = document.getElementById('ttTabDay0');
    const tab1 = document.getElementById('ttTabDay1');
    const p0 = document.getElementById('ttTabDay0Prefix');
    const n0 = document.getElementById('ttTabDay0Name');
    const p1 = document.getElementById('ttTabDay1Prefix');
    const n1 = document.getElementById('ttTabDay1Name');

    const day0Date = activeDays[0].shortDate.includes('• ') ? activeDays[0].shortDate.split('• ')[1] : activeDays[0].shortDate;
    const day1Date = activeDays[1].shortDate.includes('• ') ? activeDays[1].shortDate.split('• ')[1] : activeDays[1].shortDate;

    if (p0) p0.textContent = activeDays[0].labelPrefix;
    if (n0) n0.textContent = `${activeDays[0].dayName} (${day0Date})${activeDays[0].closed ? ' • Closed' : ''}`;
    if (p1) p1.textContent = activeDays[1].labelPrefix;
    if (n1) n1.textContent = `${activeDays[1].dayName} (${day1Date})${activeDays[1].closed ? ' • Closed' : ''}`;

    if (tab0 && tab1) {
      const is0 = state.mobileDayIndex === 0;
      tab0.className = 'tt-day-tab flex-1 py-2 px-3 text-xs font-bold rounded-md transition text-center ' +
        (is0 ? 'bg-[#880000] text-white shadow-sm' : 'text-gray-600 hover:text-gray-900');
      tab1.className = 'tt-day-tab flex-1 py-2 px-3 text-xs font-bold rounded-md transition text-center ' +
        (!is0 ? 'bg-[#880000] text-white shadow-sm' : 'text-gray-600 hover:text-gray-900');
    }
  }

  function setMobileDayIndex(idx) {
    state.mobileDayIndex = idx;
    const activeDays = getTodayAndTomorrowDates();
    updateMobileDayTabs(activeDays);
    document.querySelectorAll('#timetableDaysHeader .day-header-col').forEach(el => {
      el.classList.toggle('mobile-hidden-day', Number(el.dataset.dayIndex) !== idx);
    });
    document.querySelectorAll('#timetableGridBody .day-column').forEach(el => {
      el.classList.toggle('mobile-hidden-day', Number(el.dataset.dayIndex) !== idx);
    });
  }

  // ── Render Today & Tomorrow Room Timetable Overlay ───────────────────────
  function renderWeeklyTimetable() {
    const r = state.selectedRoom;
    if (!r) return;

    const floorData = floorMeta(r.floor);

    const headerTitle = document.getElementById('ttPanelHeaderTitle');
    if (headerTitle) headerTitle.textContent = `${displayName(r)} — Timetable & Reservation`;

    const floorBadge = document.getElementById('ttFloorBadge');
    if (floorBadge) floorBadge.textContent = floorData.name;

    const statusBadge = document.getElementById('ttStatusBadge');
    if (statusBadge) {
      if (r.active) {
        statusBadge.className = 'text-[10px] font-bold text-emerald-800 bg-emerald-50 px-2.5 py-0.5 rounded border border-emerald-200 flex items-center gap-1.5';
        statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-emerald-500"></span> Active';
      } else {
        statusBadge.className = 'text-[10px] font-bold text-rose-800 bg-rose-50 px-2.5 py-0.5 rounded border border-rose-200 flex items-center gap-1.5';
        statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-rose-500"></span> Inactive';
      }
    }

    // Only students can reserve: hide the Reserve button for admin / faculty, or if room is inactive
    const btnReserve = document.getElementById('btnReserveTime');
    if (btnReserve) {
      btnReserve.classList.toggle('hidden', !state.canReserve || !r.active);
      btnReserve.disabled = !r.active;
    }

    const titleEl = document.getElementById('ttRoomTitle');
    if (titleEl) titleEl.textContent = displayName(r);

    const metaEl = document.getElementById('ttRoomMeta');
    if (metaEl) {
      metaEl.textContent = `${floorData.name} (${floorData.sub})`;
    }

    const activeDays = getTodayAndTomorrowDates();
    updateMobileDayTabs(activeDays);

    const weekLabel = document.getElementById('ttWeekRangeLabel');
    if (weekLabel) {
      weekLabel.textContent = `Schedule: ${activeDays[0].shortDate} & ${activeDays[1].shortDate}`;
    }

    const headersContainer = document.getElementById('timetableDaysHeader');
    if (headersContainer) {
      headersContainer.innerHTML = activeDays.map((wd, idx) => `
        <div class="day-header-col p-2.5 sm:p-3 border-r border-gray-200 ${idx === 1 ? 'border-r-0' : ''} ${wd.closed ? 'bg-gray-100 opacity-60' : 'bg-red-50/50'} ${state.mobileDayIndex !== idx ? 'mobile-hidden-day' : ''}" data-day-index="${idx}">
          <div class="font-extrabold text-xs uppercase tracking-wider ${wd.closed ? 'text-gray-500' : 'text-[#880000]'}">${wd.labelPrefix} (${wd.dayName})</div>
          <div class="text-[11px] text-gray-600 font-bold mt-0.5">${wd.shortDate.split('• ')[1]}${wd.closed ? ' • Closed' : ''}</div>
        </div>
      `).join('');
    }

    const timeAxis = document.getElementById('timeAxisLabels');
    if (timeAxis) {
      let labelsHtml = '';
      for (let h = 7; h <= 21; h++) {
        const mins = h * 60;
        labelsHtml += `<div class="time-slot-label">${minutesToTime(mins)}</div>`;
      }
      timeAxis.innerHTML = labelsHtml;
    }

    const gridBody = document.getElementById('timetableGridBody');
    if (!gridBody) return;

    gridBody.innerHTML = '';

    const startBoundary = 7 * 60;   // 07:00 AM
    const endBoundary = 21 * 60;    // 09:00 PM

    activeDays.forEach((wd, dayIdx) => {
      const colEl = document.createElement('div');
      colEl.className = 'day-column' + (state.mobileDayIndex !== dayIdx ? ' mobile-hidden-day' : '');
      colEl.dataset.dayIndex = String(dayIdx);

      let linesHtml = '';
      for (let h = 7; h < 21; h++) {
        linesHtml += `<div class="grid-hour-line" data-hour="${h}"></div>`;
      }
      colEl.innerHTML = linesHtml;

      // Sunday: disabled and grayed out (no schedules, no reservations)
      if (wd.closed) {
        colEl.style.background = '#f3f4f6';
        colEl.style.opacity = '0.6';
        colEl.style.cursor = 'not-allowed';
        colEl.title = 'Closed on Sundays. Reservations are Monday to Saturday only.';
        gridBody.appendChild(colEl);
        return;
      }

      // 1. Regular class schedules (BLUE) from the Schedule Manager (skip dates cancelled by student/faculty)
      const dayClasses = state.classSchedules.filter(c => {
        const matchRoom = String(c.roomId) === String(r.id) || String(c.roomId) === String(r.number);
        const matchDay = c.day && c.day.toLowerCase() === wd.dayName.toLowerCase();
        const isCancelled = (c.cancellations || []).some(x => String(x.cancelled_date).slice(0, 10) === wd.dateStr);
        return matchRoom && matchDay && !isCancelled;
      }).map(c => ({ ...c, isClassSchedule: true }));

      // 2. Reservations from the database for this room and date
      const dayReservations = state.reservations.filter(b =>
        String(b.roomId) === String(r.id) && b.date === wd.dateStr
      ).map(b => ({ ...b, isClassSchedule: false }));

      const allEvents = [...dayClasses, ...dayReservations];
      allEvents.sort((a, b) => {
        const aStart = a.startMinutes ?? timeToMinutes(a.start);
        const bStart = b.startMinutes ?? timeToMinutes(b.start);
        return aStart - bStart;
      });

      // Green "available" gaps are computed from BLOCKING items only
      // (class, approved, my own pending). Other students' pending requests
      // do not block, so they are drawn on top of the green slot.
      if (r.active) {
        const blockers = allEvents.filter(isBlocking);
        let currentPointer = startBoundary;
        blockers.forEach(item => {
          const iStart = item.startMinutes ?? timeToMinutes(item.start);
          const iEnd = item.endMinutes ?? timeToMinutes(item.end);
          if (iStart > currentPointer) {
            renderAvailableSlot(colEl, currentPointer, iStart, wd.dateStr);
          }
          currentPointer = Math.max(currentPointer, iEnd);
        });
        if (currentPointer < endBoundary) {
          renderAvailableSlot(colEl, currentPointer, endBoundary, wd.dateStr);
        }
      }

      // Event cards are drawn after the green slots so they sit on top
      allEvents.forEach(item => {
        const iStart = item.startMinutes ?? timeToMinutes(item.start);
        const iEnd = item.endMinutes ?? timeToMinutes(item.end);

        const visualStart = Math.max(iStart, startBoundary);
        const visualEnd = Math.min(iEnd, endBoundary);
        if (visualEnd <= visualStart) return;

        const top = visualStart - startBoundary;
        const height = Math.max((visualEnd - visualStart) - 4, 38);

        let card;

        if (item.isClassSchedule) {
          const canCancelClass = state.role === 'Faculty' && item.facultyId && item.facultyId === state.user?.id;
          // BLUE: regular class (auto-reserved)
          card = cardFrame('class-schedule', top, height);
          card.innerHTML = `
            <div class="card-top-bar"></div>
            <div class="card-title text-[#1d4ed8]">${esc(item.subject)}</div>
            <div class="card-time text-[#2563eb]">${esc(item.start)} – ${esc(item.end)}</div>
            <div class="card-meta">
              <div class="font-bold text-[#1e40af]">${esc(item.section || '')}</div>
              <div class="text-gray-600 mt-0.5">Prof. ${esc(item.faculty || 'Unassigned')}</div>
              <div class="mt-1 flex items-center justify-between gap-1 flex-wrap">
                <span class="inline-block text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-blue-100 text-blue-800">
                  Scheduled Class (Admin)
                </span>
                ${canCancelClass ? `<button type="button" data-cancel-class="${item.scheduleId}" class="text-[10px] font-bold px-2 py-0.5 rounded bg-white border border-red-300 text-red-700 hover:bg-red-50">Cancel Class</button>` : ''}
              </div>
            </div>
          `;
          const cancelClsBtn = card.querySelector('[data-cancel-class]');
          if (cancelClsBtn) {
            cancelClsBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              cancelClassSessionOnTimetable(item, wd.dateStr);
            });
          }
          card.addEventListener('click', (e) => {
            e.stopPropagation();
            openSlotDetailsModal(item, {
              isClass: true,
              dateStr: wd.dateStr,
              badgeText: 'Scheduled Class (Admin)',
              titleText: item.subject || 'Scheduled Class',
              canCancelClass
            });
          });
        } else {
          card = buildReservationCard(item, top, height, wd);
        }

        colEl.appendChild(card);
      });

      gridBody.appendChild(colEl);
    });
  }

  // ── Render Green Available Slot Block (hides past hours today) ───────────
  function renderAvailableSlot(container, startMin, endMin, dateStr) {
    const todayStr = getTodayString();
    const now = new Date();
    const currentMins = now.getHours() * 60 + now.getMinutes();

    // Earliest start allowed today: now + 2 hours
    const earliestMins = currentMins + MIN_LEAD_MINUTES;

    // Do not show slots that end before the earliest allowed start today
    if (dateStr === todayStr && endMin <= earliestMins) {
      return;
    }

    // Clip slot start to the next 30-minute mark after the earliest allowed start
    let effectiveStartMin = startMin;
    if (dateStr === todayStr && startMin < earliestMins) {
      effectiveStartMin = Math.ceil(earliestMins / 30) * 30;
    }

    if (endMin - effectiveStartMin < 30) return;

    const startBoundary = 7 * 60;
    const top = effectiveStartMin - startBoundary;
    const height = (endMin - effectiveStartMin) - 4;

    const slotCard = document.createElement('div');
    slotCard.className = 'schedule-card available';
    slotCard.style.top = `${top}px`;
    slotCard.style.height = `${height}px`;

    const startStr = minutesToTime(effectiveStartMin);
    const endStr = minutesToTime(endMin);

    slotCard.innerHTML = `
      <div class="card-top-bar"></div>
      <div class="card-title text-emerald-800 flex items-center justify-between">
        <span>Available Time</span>
        <span class="text-[10px] font-bold px-1.5 py-0.2 bg-emerald-100 text-emerald-800 rounded">Open</span>
      </div>
      <div class="card-time text-emerald-700">${startStr} – ${endStr}</div>
      <div class="card-meta text-emerald-900/80">
        ${state.canReserve
          ? '<div>Click to Reserve this time slot</div><div class="text-[10px] font-semibold text-emerald-700 mt-1 flex items-center gap-1"><span>+ Reserve Slot</span></div>'
          : '<div>Open for student reservations</div>'}
      </div>
    `;

    if (state.canReserve) {
      slotCard.addEventListener('click', () => {
        const preferredEndMin = Math.min(effectiveStartMin + 60, endMin);
        openReservationModal(startStr, minutesToTime(preferredEndMin), dateStr);
      });
    } else {
      slotCard.style.cursor = 'default';
    }

    container.appendChild(slotCard);
  }

  // ── Populate Start & End 30-min Interval Dropdowns ───────────────────────
  function populateTimeDropdowns() {
    const startSel = document.getElementById('resStart');
    const endSel = document.getElementById('resEnd');
    if (!startSel || !endSel) return;

    startSel.innerHTML = '';
    endSel.innerHTML = '';

    const startM = 7 * 60;
    const endM = 21 * 60;
    const step = 30;

    for (let m = startM; m < endM; m += step) {
      const timeStr = minutesToTime(m);
      const opt = document.createElement('option');
      opt.value = timeStr;
      opt.textContent = timeStr;
      startSel.appendChild(opt);
    }

    for (let m = startM + step; m <= endM; m += step) {
      const timeStr = minutesToTime(m);
      const opt = document.createElement('option');
      opt.value = timeStr;
      opt.textContent = timeStr;
      endSel.appendChild(opt);
    }
  }

  // ── Open Reservation Modal Panel (students only, today & tomorrow) ───────
  function openReservationModal(preferredStart, preferredEnd, preferredDate) {
    const r = state.selectedRoom;
    if (!r) return;

    if (!state.canReserve) {
      showToast('Only students can reserve rooms.');
      return;
    }

    if (!r.active) {
      showToast(`${displayName(r)} is inactive and cannot be reserved.`);
      return;
    }

    const overlay = document.getElementById('reservationOverlay');
    if (!overlay) return;

    state.editingReservationId = null;

    const modalTitle = document.getElementById('modalTitle');
    if (modalTitle) modalTitle.textContent = `Reserve a Time - ${displayName(r)}`;

    const confirmBtn = document.getElementById('btnConfirmReservation');
    if (confirmBtn) confirmBtn.textContent = '➤ Confirm & Submit Reservation';

    const roomNameEl = document.getElementById('modalRoomName');
    if (roomNameEl) roomNameEl.textContent = displayName(r);

    const roomFloorEl = document.getElementById('modalRoomFloor');
    if (roomFloorEl) roomFloorEl.textContent = `${floorMeta(r.floor).name} • ${roomTypeLabel(r.roomType)}`;

    const dates = getTodayAndTomorrowDates();
    const dateInput = document.getElementById('resDate');
    if (dateInput) {
      dateInput.min = dates[0].dateStr; // Today
      dateInput.max = dates[1].dateStr; // Tomorrow
      const firstOpen = dates.find(d => !d.closed);
      dateInput.value = preferredDate || (firstOpen ? firstOpen.dateStr : dates[0].dateStr);
    }

    const startSel = document.getElementById('resStart');
    const endSel = document.getElementById('resEnd');

    if (startSel) {
      if (preferredStart && [...startSel.options].some(o => o.value === preferredStart)) {
        startSel.value = preferredStart;
      } else {
        startSel.value = '08:00 AM';
      }
    }

    if (endSel) {
      if (preferredEnd && [...endSel.options].some(o => o.value === preferredEnd)) {
        endSel.value = preferredEnd;
      } else {
        const sMin = timeToMinutes(startSel.value);
        const eMin = Math.min(sMin + 60, 21 * 60);
        endSel.value = minutesToTime(eMin);
      }
    }

    const subjInput = document.getElementById('resSubject');
    if (subjInput) subjInput.value = '';

    // Start with the faculty field unlocked and empty; validateReservationForm() locks it
    // again when the chosen time is inside the student's own class.
    facultyLock.manualValue = '';
    syncFacultyField(null);
    const facultySel = document.getElementById('resFaculty');
    if (facultySel) facultySel.value = '';

    validateReservationForm();

    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    if (subjInput) subjInput.focus();
  }

  function closeReservationModal() {
    const overlay = document.getElementById('reservationOverlay');
    if (!overlay) return;
    overlay.hidden = true;
    state.editingReservationId = null;

    const ttOverlay = document.getElementById('timetableOverlay');
    if (ttOverlay && ttOverlay.classList.contains('hidden')) {
      document.body.style.overflow = '';
    }
  }

  function openEditReservationModal(item) {
    if (!item || !state.canReserve) return;
    const r = state.selectedRoom;
    if (!r) return;

    const overlay = document.getElementById('reservationOverlay');
    if (!overlay) return;

    state.editingReservationId = item.id;

    const modalTitle = document.getElementById('modalTitle');
    if (modalTitle) modalTitle.textContent = `Edit Reservation - ${displayName(r)}`;

    const confirmBtn = document.getElementById('btnConfirmReservation');
    if (confirmBtn) confirmBtn.textContent = '➤ Save Reservation Changes';

    const roomNameEl = document.getElementById('modalRoomName');
    if (roomNameEl) roomNameEl.textContent = displayName(r);

    const roomFloorEl = document.getElementById('modalRoomFloor');
    if (roomFloorEl) roomFloorEl.textContent = `${floorMeta(r.floor).name} • ${roomTypeLabel(r.roomType)}`;

    const dates = getTodayAndTomorrowDates();
    const dateInput = document.getElementById('resDate');
    if (dateInput) {
      dateInput.min = dates[0].dateStr;
      dateInput.max = dates[1].dateStr;
      dateInput.value = item.date;
    }

    const startSel = document.getElementById('resStart');
    const endSel = document.getElementById('resEnd');
    if (startSel && [...startSel.options].some(o => o.value === item.start)) {
      startSel.value = item.start;
    }
    if (endSel && [...endSel.options].some(o => o.value === item.end)) {
      endSel.value = item.end;
    }

    const subjInput = document.getElementById('resSubject');
    if (subjInput) subjInput.value = item.subject || '';

    facultyLock.manualValue = item.facultyId || '';
    syncFacultyField(null);
    const facultySel = document.getElementById('resFaculty');
    if (facultySel && item.facultyId && [...facultySel.options].some(o => o.value === item.facultyId)) {
      facultySel.value = item.facultyId;
    }

    validateReservationForm();

    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    if (subjInput) subjInput.focus();
  }

  // ── Class teacher (assigned by the Admin) ───────────────────────────────
  // When the chosen time overlaps the student's own class, that class's teacher is
  // filled in and the field is locked. The database applies the same rule, so a
  // changed form cannot tag someone else.
  const facultyLock = { manualValue: '' };   // what the student picked before the lock

  function findOwnClassFaculty(r, dateVal, sMins, eMins) {
    if (!r || !dateVal || eMins <= sMins) return null;

    const dayIndex = new Date(dateVal + 'T00:00:00').getDay();
    if (isNaN(dayIndex) || dayIndex === 0) return null;   // Sunday is closed
    const dayName = DAY_NAMES[dayIndex - 1];

    const own = state.classSchedules
      .filter(c => c.isMyClass && c.facultyId
        && (String(c.roomId) === String(r.id) || String(c.roomId) === String(r.number))
        && c.day && c.day.toLowerCase() === dayName.toLowerCase()
        && !(c.cancellations || []).some(x => String(x.cancelled_date).slice(0, 10) === dateVal)
        && (c.startMinutes ?? timeToMinutes(c.start)) < eMins
        && (c.endMinutes ?? timeToMinutes(c.end)) > sMins)
      .sort((a, b) => (a.startMinutes ?? timeToMinutes(a.start)) - (b.startMinutes ?? timeToMinutes(b.start)));

    return own.length ? own[0] : null;
  }

  function syncFacultyField(ownClass) {
    const sel = document.getElementById('resFaculty');
    if (!sel) return;

    let hint = document.getElementById('resFacultyHint');
    if (!hint) {
      hint = document.createElement('p');
      hint.id = 'resFacultyHint';
      hint.className = 'mt-1 text-[11px] text-gray-500';
      hint.hidden = true;
      sel.insertAdjacentElement('afterend', hint);
    }

    // Only lock when that teacher is in the dropdown (an inactive teacher is not)
    const canLock = !!ownClass && [...sel.options].some(o => o.value === ownClass.facultyId);

    if (canLock) {
      if (!sel.disabled) facultyLock.manualValue = sel.value;   // remember the student's own pick
      sel.value = ownClass.facultyId;
      sel.disabled = true;
      sel.classList.add('bg-gray-100', 'cursor-not-allowed');
      hint.textContent = 'Assigned by the Admin for your class schedule. You cannot change it.';
      hint.hidden = false;
    } else if (sel.disabled) {
      sel.disabled = false;
      sel.classList.remove('bg-gray-100', 'cursor-not-allowed');
      sel.value = facultyLock.manualValue || '';
      hint.hidden = true;
    }
  }

  // ── Live Validation ─────────────────────────────────────────────────────
  // The database re-checks everything; this only gives instant feedback.
  function validateReservationForm() {
    const r = state.selectedRoom;
    const alertBox = document.getElementById('resAlertBox');
    const dateVal = document.getElementById('resDate')?.value;
    const startVal = document.getElementById('resStart')?.value;
    const endVal = document.getElementById('resEnd')?.value;
    const submitBtn = document.getElementById('btnConfirmReservation');

    if (!alertBox || !r) return true;

    const sMins = timeToMinutes(startVal);
    const eMins = timeToMinutes(endVal);

    // Own class time: the teacher assigned by the Admin is filled in and locked
    syncFacultyField(findOwnClassFaculty(r, dateVal, sMins, eMins));

    const dates = getTodayAndTomorrowDates();
    const todayStr = dates[0].dateStr;
    const tomorrowStr = dates[1].dateStr;
    const now = new Date();
    const currentMins = now.getHours() * 60 + now.getMinutes();

    let type = 'ok';
    let msg = 'Selected slot is clear. Your request will be sent to the Admin for approval.';
    let isValid = true;

    if (!state.canReserve) {
      type = 'bad';
      msg = 'Only students can reserve rooms.';
      isValid = false;
    } else if (!r.active) {
      type = 'bad';
      msg = 'This room is inactive and cannot be reserved.';
      isValid = false;
    } else if (!dateVal) {
      type = 'bad';
      msg = 'Reservation date is required.';
      isValid = false;
    } else if (dateVal < todayStr) {
      type = 'bad';
      msg = 'Invalid Date: You cannot reserve room slots for past dates.';
      isValid = false;
    } else if (dateVal > tomorrowStr) {
      type = 'bad';
      msg = 'Reservations are only allowed for today and tomorrow.';
      isValid = false;
    } else if (new Date(dateVal + 'T00:00:00').getDay() === 0) {
      type = 'bad';
      msg = 'Sunday is closed. Reservations are available Monday to Saturday only.';
      isValid = false;
    } else if (dateVal === todayStr && sMins < currentMins + MIN_LEAD_MINUTES) {
      type = 'bad';
      const earliest = currentMins + MIN_LEAD_MINUTES;
      msg = earliest >= 21 * 60
        ? 'Too late for today: reservations must be requested at least 2 hours before the start time.'
        : 'Too late: reservations must be requested at least 2 hours before the start time. Earliest start today is ' + minutesToTime(earliest) + '.';
      isValid = false;
    } else if (eMins <= sMins) {
      type = 'bad';
      msg = 'Invalid Time: Reservation End must be later than Reservation Start.';
      isValid = false;
    } else {
      const dObj = new Date(dateVal + 'T00:00:00');
      const dayIndex = dObj.getDay();
      const dayName = DAY_NAMES[dayIndex === 0 ? 6 : dayIndex - 1];

      // 1. Regular class (BLUE) — any uncancelled scheduled class reserves the slot
      const classConflict = state.classSchedules.find(c => {
        const matchRoom = String(c.roomId) === String(r.id) || String(c.roomId) === String(r.number);
        const matchDay = c.day && c.day.toLowerCase() === dayName.toLowerCase();
        const isCancelled = (c.cancellations || []).some(x => String(x.cancelled_date).slice(0, 10) === dateVal);
        if (!matchRoom || !matchDay || isCancelled) return false;
        const cStart = c.startMinutes ?? timeToMinutes(c.start);
        const cEnd = c.endMinutes ?? timeToMinutes(c.end);
        return cStart < eMins && cEnd > sMins;
      });

      // 2. Reservations of this room on that date that overlap the chosen time
      const overlapping = state.reservations.filter(b =>
        String(b.roomId) === String(r.id) &&
        b.date === dateVal &&
        b.startMinutes < eMins &&
        b.endMinutes > sMins &&
        (!state.editingReservationId || String(b.id) !== String(state.editingReservationId))
      );

      const approved = overlapping.find(b => b.status === 'approved');
      const myPending = overlapping.find(b => b.status === 'pending' && b.mine);
      const othersPending = overlapping.filter(b => b.status === 'pending' && !b.mine);

      if (classConflict) {
        type = 'bad';
        if (classConflict.isMyClass) {
          msg = `Already Auto-Reserved: this slot is automatically reserved for your class schedule ("${classConflict.subject}", ${classConflict.start} – ${classConflict.end}). No manual reservation is needed.`;
        } else {
          msg = `Class Schedule Conflict: this slot is reserved for ${classConflict.section || 'another class'} ("${classConflict.subject}", ${classConflict.start} – ${classConflict.end}).`;
        }
        isValid = false;
      } else if (approved) {
        type = 'bad';
        msg = `This time overlaps an approved reservation (${approved.start} – ${approved.end}).`;
        isValid = false;
      } else if (myPending) {
        type = 'bad';
        msg = `You already have a pending request for this time (${myPending.start} – ${myPending.end}).`;
        isValid = false;
      } else if (othersPending.length > 0) {
        type = 'warn';
        msg = 'Other students already have pending requests for this time. You can still request it, but the Admin approves only one request.';
      }
    }

    alertBox.className = `alert ${type} p-2.5 rounded-[6px] text-xs border font-medium`;
    alertBox.textContent = (type === 'ok' ? '✔ ' : type === 'warn' ? '⚠ ' : '✖ ') + msg;

    if (submitBtn) {
      submitBtn.disabled = !isValid || state.submitting;
      submitBtn.classList.toggle('opacity-50', !isValid || state.submitting);
      submitBtn.classList.toggle('cursor-not-allowed', !isValid || state.submitting);
    }

    return isValid;
  }

  // ── Submit: create the reservation through the PHP API (status starts as 'pending') ──
  async function handleReservationSubmit(e) {
    e.preventDefault();
    if (state.submitting) return;

    const r = state.selectedRoom;
    if (!r) return;

    const dateVal = document.getElementById('resDate')?.value;
    const startVal = document.getElementById('resStart')?.value;
    const endVal = document.getElementById('resEnd')?.value;
    const facultyVal = document.getElementById('resFaculty')?.value;
    const subjectVal = document.getElementById('resSubject')?.value.trim();

    if (!dateVal || !startVal || !endVal || !facultyVal || !subjectVal) {
      showToast('Please complete all required fields.');
      return;
    }

    if (!validateReservationForm()) {
      showToast('Cannot submit: Please resolve the highlighted problem.');
      return;
    }

    state.submitting = true;
    validateReservationForm();

    let error = null;
    let saved = null;
    const isEdit = !!state.editingReservationId;
    const payload = {
      room_id: r.id,
      faculty_id: facultyVal,
      subject: subjectVal.slice(0, 150),
      reservation_date: dateVal,
      start_time: toSqlTime(startVal),
      end_time: toSqlTime(endVal)
    };
    try {
      saved = isEdit
        ? await api.reservations.update(state.editingReservationId, payload)
        : await api.reservations.create(payload);
    } catch (err) {
      error = err;
    }

    state.submitting = false;

    if (error) {
      console.error('Reservation request failed:', error);
      showToast(error.message || 'Could not submit the reservation.');
      validateReservationForm();
      return;
    }

    await refreshReservations();
    renderWeeklyTimetable();
    closeReservationModal();
    if (isEdit) {
      showToast(saved && saved.status === 'approved'
        ? 'Reservation updated and approved automatically for your class schedule.'
        : 'Reservation updated! Your rescheduled request is now Pending.');
    } else {
      showToast(saved && saved.status === 'approved'
        ? 'Reservation approved automatically: the slot belongs to your class schedule.'
        : 'Reservation request submitted! It is now Pending until the Admin decides.');
    }
  }

  // ── Cancel my own pending request ───────────────────────────────────────
  async function cancelMyReservation(id) {
    const promptRes = window.crsCancelPrompt
      ? await window.crsCancelPrompt('Cancel this pending reservation request?', {
          title: 'Cancel Reservation',
          confirmText: 'Yes, Cancel Request',
          cancelText: 'Keep Request'
        })
      : null;
    if (!promptRes) return;

    try {
      await api.reservations.cancel(id, promptRes.remarks);
    } catch (error) {
      console.error('Cancel failed:', error);
      showToast(error.message || 'Could not cancel the request.');
      return;
    }

    await refreshReservations();
    renderWeeklyTimetable();
    showToast('Your pending request was cancelled.');
  }

  // ── Cancel approved reservation with optional remarks ───────────────────
  async function cancelApprovedReservation(item) {
    const label = `${item.subject || 'Reservation'} (${item.start} – ${item.end})`;
    const promptRes = window.crsCancelPrompt
      ? await window.crsCancelPrompt(`Cancel approved reservation "${label}"?`, {
          title: 'Cancel Approved Reservation',
          confirmText: 'Yes, Cancel Reservation',
          cancelText: 'Keep Reservation'
        })
      : (confirm(`Cancel approved reservation "${label}"?`) ? { remarks: '' } : null);
    if (!promptRes) return;

    try {
      await api.reservations.cancel(item.id, promptRes.remarks);
    } catch (error) {
      console.error('Cancel failed:', error);
      showToast(error.message || 'Could not cancel this reservation.');
      return;
    }

    await refreshReservations();
    renderWeeklyTimetable();
    showToast('Approved reservation cancelled.');
  }

  // ── Cancel scheduled class session for specific timetable date ──────────
  async function cancelClassSessionOnTimetable(item, dateStr) {
    const dateLabel = new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'
    });
    const promptRes = window.crsCancelPrompt
      ? await window.crsCancelPrompt(
          `Cancel "${item.subject}" (${item.start} – ${item.end}) for ${dateLabel}? Only this date will be freed for other reservations.`,
          {
            title: 'Cancel Scheduled Class Session',
            confirmText: 'Yes, Cancel Session',
            cancelText: 'Keep Session'
          }
        )
      : (confirm(`Cancel "${item.subject}" for ${dateLabel}?`) ? { remarks: '' } : null);
    if (!promptRes) return;

    try {
      await api.schedules.cancelSession(item.scheduleId, { date: dateStr, remarks: promptRes.remarks });
    } catch (error) {
      console.error('Class session cancel failed:', error);
      showToast(error.message || 'Could not cancel this class session.');
      return;
    }

    await refreshReservations();
    renderWeeklyTimetable();
    showToast(`Class session for ${dateLabel} cancelled. The slot is now open.`);
  }

  // ── Slot / Class Details Modal ──────────────────────────────────────────
  function closeSlotDetailsModal() {
    const overlay = document.getElementById('slotDetailsOverlay');
    if (!overlay) return;
    overlay.classList.add('hidden');
    overlay.classList.remove('flex');
  }

  function openSlotDetailsModal(item, opts = {}) {
    const overlay = document.getElementById('slotDetailsOverlay');
    const kindEl = document.getElementById('slotDetailsKind');
    const titleEl = document.getElementById('slotDetailsTitle');
    const bodyEl = document.getElementById('slotDetailsBody');
    const footerEl = document.getElementById('slotDetailsFooter');
    if (!overlay || !bodyEl || !footerEl) return;

    const r = state.selectedRoom;
    const roomLabel = r ? displayName(r) : 'Room';
    const dateStr = opts.dateStr || item.date || '';
    const dateLabel = dateStr
      ? new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
      : (item.day || 'Scheduled');

    if (kindEl) kindEl.textContent = opts.isClass ? 'Scheduled Class' : (opts.badgeText || 'Reservation Details');
    if (titleEl) titleEl.textContent = opts.titleText || item.subject || 'Details';

    const rows = [
      { label: 'Room / Facility', value: roomLabel },
      { label: 'Date & Time', value: `${dateLabel} • ${item.start} – ${item.end}` },
      { label: 'Status', value: opts.badgeText || (item.status ? String(item.status).toUpperCase() : 'Scheduled') }
    ];

    if (opts.isClass) {
      rows.push({ label: 'Section / Class', value: item.section || 'N/A' });
      rows.push({ label: 'Assigned Faculty', value: item.faculty ? `Prof. ${item.faculty}` : 'Unassigned' });
    } else if (item.detail) {
      rows.push({ label: 'Tagged Faculty', value: item.faculty ? `Prof. ${item.faculty}` : 'Unassigned' });
      const reqText = item.requesterSection
        ? `${item.requester || 'Student'} (${item.requesterSection})`
        : (item.requester || 'Student');
      rows.push({ label: 'Requested By', value: reqText });
    }

    bodyEl.innerHTML = `
      <div class="p-3 bg-gray-50 rounded-[8px] border border-gray-200">
        <p class="text-[10px] font-bold uppercase text-gray-500">${opts.isClass ? 'Subject Title' : 'Purpose / Subject'}</p>
        <p class="font-bold text-gray-900 mt-0.5 break-words">${esc(opts.titleText || item.subject || 'N/A')}</p>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        ${rows.map(row => `
          <div class="p-3 bg-gray-50 rounded-[8px] border border-gray-200">
            <p class="text-[10px] font-bold uppercase text-gray-500">${esc(row.label)}</p>
            <p class="font-bold text-gray-800 mt-0.5 break-words">${esc(row.value)}</p>
          </div>
        `).join('')}
      </div>
      ${opts.canRequestThisSlot ? `
        <div class="p-3 bg-amber-50 border border-amber-200 rounded-[8px] text-amber-900 font-medium">
          Another student has a pending request for this slot. You may still request this time; the Admin approves only one request.
        </div>
      ` : ''}
    `;

    footerEl.innerHTML = '';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'w-full sm:w-auto px-4 py-2 text-xs font-bold text-gray-700 bg-white border border-gray-300 hover:bg-gray-100 rounded-[4px] transition text-center';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', closeSlotDetailsModal);
    footerEl.appendChild(closeBtn);

    if (opts.canRequestThisSlot) {
      const reqBtn = document.createElement('button');
      reqBtn.type = 'button';
      reqBtn.className = 'w-full sm:w-auto px-4 py-2 text-xs font-bold bg-[#880000] hover:bg-[#5c0000] text-white rounded-[4px] shadow transition text-center';
      reqBtn.textContent = 'Request This Time';
      reqBtn.addEventListener('click', () => {
        closeSlotDetailsModal();
        openReservationModal(item.start, item.end, item.date);
      });
      footerEl.appendChild(reqBtn);
    }

    if (opts.canEdit) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'w-full sm:w-auto px-4 py-2 text-xs font-bold text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-[4px] transition text-center';
      editBtn.textContent = 'Edit Reservation';
      editBtn.addEventListener('click', () => {
        closeSlotDetailsModal();
        openEditReservationModal(item);
      });
      footerEl.appendChild(editBtn);
    }

    if (opts.canCancelPending || opts.canCancelApproved) {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'w-full sm:w-auto px-4 py-2 text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-[4px] transition text-center';
      cancelBtn.textContent = 'Cancel Reservation';
      cancelBtn.addEventListener('click', () => {
        closeSlotDetailsModal();
        if (opts.canCancelApproved) {
          cancelApprovedReservation(item);
        } else {
          cancelMyReservation(item.id);
        }
      });
      footerEl.appendChild(cancelBtn);
    }

    if (opts.canCancelClass) {
      const cancelClsBtn = document.createElement('button');
      cancelClsBtn.type = 'button';
      cancelClsBtn.className = 'w-full sm:w-auto px-4 py-2 text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-[4px] transition text-center';
      cancelClsBtn.textContent = 'Cancel Class';
      cancelClsBtn.addEventListener('click', () => {
        closeSlotDetailsModal();
        cancelClassSessionOnTimetable(item, dateStr);
      });
      footerEl.appendChild(cancelClsBtn);
    }

    overlay.classList.remove('hidden');
    overlay.classList.add('flex');
  }

  // ── Event Wireup ────────────────────────────────────────────────────────
  function wireEvents() {
    const floorFilter = document.getElementById('floorFilter');
    if (floorFilter) {
      floorFilter.addEventListener('change', renderFloors);
    }

    const searchInput = document.getElementById('roomSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', renderFloors);
    }

    const btnCloseTT = document.getElementById('btnCloseTimetablePanel');
    if (btnCloseTT) {
      btnCloseTT.addEventListener('click', closeTimetablePanel);
    }

    const tab0 = document.getElementById('ttTabDay0');
    if (tab0) {
      tab0.addEventListener('click', () => setMobileDayIndex(0));
    }

    const tab1 = document.getElementById('ttTabDay1');
    if (tab1) {
      tab1.addEventListener('click', () => setMobileDayIndex(1));
    }

    const ttOverlay = document.getElementById('timetableOverlay');
    if (ttOverlay) {
      ttOverlay.addEventListener('mousedown', (e) => {
        if (e.target === ttOverlay) closeTimetablePanel();
      });
    }

    const availDateEl = document.getElementById('availDateFilter');
    const availStartEl = document.getElementById('availStartFilter');
    const availEndEl = document.getElementById('availEndFilter');
    const btnClearTimeFilter = document.getElementById('btnClearTimeFilter');

    if (availDateEl) {
      availDateEl.addEventListener('change', () => {
        state.availDate = availDateEl.value;
        loadDirectoryAvailability();
      });
    }
    if (availStartEl) {
      availStartEl.addEventListener('change', () => {
        state.availStart = availStartEl.value;
        if (state.availStart && availEndEl) {
          const sMins = timeToMinutes(state.availStart);
          const eMins = state.availEnd ? timeToMinutes(state.availEnd) : 0;
          if (!state.availEnd || eMins <= sMins) {
            state.availEnd = minutesToTime(Math.min(sMins + 60, 21 * 60));
            availEndEl.value = state.availEnd;
          }
        } else if (!state.availStart && availEndEl) {
          state.availEnd = '';
          availEndEl.value = '';
        }
        renderFloors();
      });
    }
    if (availEndEl) {
      availEndEl.addEventListener('change', () => {
        state.availEnd = availEndEl.value;
        renderFloors();
      });
    }
    if (btnClearTimeFilter) {
      btnClearTimeFilter.addEventListener('click', () => {
        state.availStart = '';
        state.availEnd = '';
        if (availStartEl) availStartEl.value = '';
        if (availEndEl) availEndEl.value = '';
        renderFloors();
      });
    }

    const btnReserve = document.getElementById('btnReserveTime');
    if (btnReserve) {
      btnReserve.addEventListener('click', () => {
        const prefDate = state.availDate || getTodayString();
        const prefStart = state.availStart || '08:00 AM';
        const prefEnd = (state.availStart && state.availEnd && timeToMinutes(state.availEnd) > timeToMinutes(state.availStart))
          ? state.availEnd
          : '10:00 AM';
        openReservationModal(prefStart, prefEnd, prefDate);
      });
    }

    const btnCloseModal = document.getElementById('btnCloseReserveModal');
    if (btnCloseModal) {
      btnCloseModal.addEventListener('click', closeReservationModal);
    }

    const btnCancel = document.getElementById('btnCancelReservation');
    if (btnCancel) {
      btnCancel.addEventListener('click', closeReservationModal);
    }

    const resOverlay = document.getElementById('reservationOverlay');
    if (resOverlay) {
      resOverlay.addEventListener('mousedown', (e) => {
        if (e.target === resOverlay) closeReservationModal();
      });
    }

    const btnCloseSlotDetails = document.getElementById('btnCloseSlotDetails');
    const btnDismissSlotDetails = document.getElementById('btnDismissSlotDetails');
    const slotDetailsOverlay = document.getElementById('slotDetailsOverlay');
    if (btnCloseSlotDetails) btnCloseSlotDetails.addEventListener('click', closeSlotDetailsModal);
    if (btnDismissSlotDetails) btnDismissSlotDetails.addEventListener('click', closeSlotDetailsModal);
    if (slotDetailsOverlay) {
      slotDetailsOverlay.addEventListener('mousedown', (e) => {
        if (e.target === slotDetailsOverlay) closeSlotDetailsModal();
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (slotDetailsOverlay && !slotDetailsOverlay.classList.contains('hidden')) {
          closeSlotDetailsModal();
        } else if (resOverlay && !resOverlay.hidden) {
          closeReservationModal();
        } else if (ttOverlay && !ttOverlay.classList.contains('hidden')) {
          closeTimetablePanel();
        }
      }
    });

    const resDate = document.getElementById('resDate');
    const resStart = document.getElementById('resStart');
    const resEnd = document.getElementById('resEnd');
    const resSubject = document.getElementById('resSubject');
    const resFaculty = document.getElementById('resFaculty');

    [resDate, resStart, resEnd, resSubject, resFaculty].forEach(el => {
      if (el) {
        el.addEventListener('input', validateReservationForm);
        el.addEventListener('change', validateReservationForm);
      }
    });

    if (resStart && resEnd) {
      resStart.addEventListener('change', () => {
        const sMins = timeToMinutes(resStart.value);
        const eMins = timeToMinutes(resEnd.value);
        if (eMins <= sMins) {
          const newEnd = Math.min(sMins + 60, 21 * 60);
          resEnd.value = minutesToTime(newEnd);
        }
        validateReservationForm();
      });
    }

    const form = document.getElementById('reservationForm');
    if (form) {
      form.addEventListener('submit', handleReservationSubmit);
    }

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
  }

  // ── Global Boot ─────────────────────────────────────────────────────────
  async function init() {
    try {
      const ok = await guard();
      if (!ok) return; // guard already redirected to login

      // remove old demo data left in this browser by earlier versions
      ['crs_custom_reservations', 'crs_room_class_schedules'].forEach(k => {
        try { localStorage.removeItem(k); } catch (e) { /* ignore */ }
      });

      populateTimeDropdowns();
      populateAvailabilityFilterControls();
      wireEvents();
      await loadRooms();
      await loadDirectoryAvailability();
      await loadFacultyList();
      initRoomRealtimeSubscription();

      // Periodic sync for time-based lead-time rollovers & cross-user RLS approvals
      setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        populateAvailabilityFilterControls();
        const ttOverlay = document.getElementById('timetableOverlay');
        if (state.selectedRoom && state.selectedRoom.active && ttOverlay && !ttOverlay.classList.contains('hidden')) {
          refreshReservations().then(() => renderWeeklyTimetable()).catch(() => {});
        } else {
          loadDirectoryAvailability();
        }
      }, 30000);
    } catch (err) {
      console.error('Browse rooms initialization error:', err);
      goToLogin(); // fail closed
    }
  }

  if (client && client.auth) {
    client.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT') {
        if (roomRealtimeChannel) {
          try { client.removeChannel(roomRealtimeChannel); } catch (e) { /* ignore */ }
          roomRealtimeChannel = null;
        }
        goToLogin();
      }
    });
  }

  window.addEventListener('beforeunload', () => {
    if (client && roomRealtimeChannel) {
      try { client.removeChannel(roomRealtimeChannel); } catch (e) { /* ignore */ }
      roomRealtimeChannel = null;
    }
  });

  // Re-sync rooms when returning to the tab (safety net for sleep/background drops)
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') {
      await handleRoomsUpdate();
      if (state.selectedRoom && state.selectedRoom.active) {
        const ttOverlay = document.getElementById('timetableOverlay');
        if (ttOverlay && !ttOverlay.classList.contains('hidden')) {
          await refreshReservations();
          renderWeeklyTimetable();
        }
      }
    }
  });

  window.addEventListener('focus', async () => {
    if (document.visibilityState === 'visible') {
      await handleRoomsUpdate();
    }
  });

  window.addEventListener('pageshow', (e) => {
    if (e.persisted) window.location.reload();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();