<?php

namespace App\Services;

use App\Auth\AuthenticatedUser;
use App\Database\Database;
use App\Http\ApiException;
use App\Repositories\ReservationRepository;
use DateTimeImmutable;
use PDO;
use PDOException;
use Throwable;

class ReservationService
{
    // Same operating hours the booking timetable uses (07:00 - 21:00).
    private const OPEN_MINUTES = 7 * 60;
    private const CLOSE_MINUTES = 21 * 60;

    private const MAX_RANGE_DAYS = 92;

    // A new request must start at least this many minutes from now (2 hours).
    private const MIN_LEAD_MINUTES = 120;

    // Most system-triggered emails one request may send (each email takes a moment).
    private const MAX_SYSTEM_EMAILS = 20;

    private ReservationRepository $repository;
    private EmailService $mailer;

    // Set while an action runs: did the database reject or cancel OTHER people's
    // reservations too (auto-cancel, competing requests, admin override)?
    private bool $needsEmailFollowUp = false;
    private ?string $emailStamp = null;
    /** @var int[] reservations that already get their own email (the one the admin decided) */
    private array $emailSkipIds = [];

    public function __construct(?ReservationRepository $repository = null, ?EmailService $mailer = null)
    {
        $this->repository = $repository ?? new ReservationRepository();
        $this->mailer = $mailer ?? new EmailService();
    }

    // ------------------------------------------------------------------
    // Queries
    // ------------------------------------------------------------------

    /**
     * Row Level Security decides what the caller sees: admins see everything,
     * students see their own, faculty see reservations they are tagged in.
     */
    public function list(AuthenticatedUser $user, array $filters = []): array
    {
        return $this->run($user, function (PDO $pdo) use ($user, $filters) {
            $this->assertActiveAccount($pdo, $user);

            // "mine" = reservations I requested, plus bookings an admin made for my class
            if (!empty($filters['mine'])) {
                $filters['mine_user_id'] = $user->getId();
            }
            unset($filters['mine']);

            return $this->repository->findAll($pdo, $filters);
        });
    }

    public function get(AuthenticatedUser $user, int $reservationId): array
    {
        return $this->run($user, function (PDO $pdo) use ($user, $reservationId) {
            $this->assertActiveAccount($pdo, $user);

            $reservation = $this->repository->findById($pdo, $reservationId);

            // RLS hides other people's rows, so "not visible" and "not found" look the same.
            if (!$reservation) {
                throw new ApiException('Reservation not found.', 404);
            }

            return $reservation;
        });
    }

    public function takenSlots(AuthenticatedUser $user, int $roomId, mixed $from, mixed $to): array
    {
        [$from, $to] = $this->validateRange($from, $to);

        return $this->run($user, function (PDO $pdo) use ($user, $roomId, $from, $to) {
            $this->assertActiveAccount($pdo, $user);

            return $this->repository->takenSlots($pdo, $roomId, $from, $to);
        });
    }

    public function roomsAvailability(AuthenticatedUser $user, ?string $date): array
    {
        $targetDate = ($date !== null && trim($date) !== '')
            ? $this->parseDate($date, 'date')
            : (new DateTimeImmutable('today'))->format('Y-m-d');

        return $this->run($user, function (PDO $pdo) use ($user, $targetDate) {
            $this->assertActiveAccount($pdo, $user);

            return $this->repository->allRoomsApprovedSlots($pdo, $targetDate);
        });
    }

    // ------------------------------------------------------------------
    // Commands
    // ------------------------------------------------------------------

    public function create(AuthenticatedUser $user, array $input): array
    {
        $data = $this->validateCreate($input);

        return $this->run($user, function (PDO $pdo) use ($user, $data) {
            $access = $this->repository->findUserAccess($pdo, $user->getId());

            if (!$access
                || $access['role'] !== 'student'
                || $access['account_status'] !== 'active') {
                throw new ApiException('Only active students can submit reservation requests.', 403);
            }

            $room = $this->repository->findRoomState($pdo, $data['room_id']);

            if (!$room) {
                throw new ApiException('Room not found.', 404);
            }

            if (!$room['is_active']) {
                throw new ApiException('This room is not available for reservations.', 409);
            }

            if (!$this->repository->isActiveFaculty($pdo, $data['faculty_id'])) {
                throw new ApiException('The selected faculty member is not available.', 422);
            }

            $this->assertNoConflicts($pdo, $user, $data);

            // The database function blocks slots that belong to another class and
            // auto-approves slots that belong to the student's own class.
            $outcome = $this->repository->createStudentReservation($pdo, $data);

            return $this->repository->findById($pdo, (int) $outcome['reservation_id']);
        });
    }

    /**
     * Allows an active student to edit/reschedule their own pending or approved
     * reservation (non-class-booking) by cancelling the old request and creating
     * the updated one atomically inside the same transaction.
     */
    public function update(AuthenticatedUser $user, int $reservationId, array $input): array
    {
        $data = $this->validateCreate($input);

        return $this->run($user, function (PDO $pdo) use ($user, $reservationId, $data) {
            $access = $this->repository->findUserAccess($pdo, $user->getId());

            if (!$access
                || $access['role'] !== 'student'
                || $access['account_status'] !== 'active') {
                throw new ApiException('Only active students can edit reservations.', 403);
            }

            $existing = $this->repository->findById($pdo, $reservationId);

            if (!$existing) {
                throw new ApiException('Reservation not found.', 404);
            }

            if ((string) ($existing['student_id'] ?? '') !== $user->getId() || !empty($existing['class_booking'])) {
                throw new ApiException('You can only edit your own reservations.', 403);
            }

            $status = strtolower((string) ($existing['status'] ?? ''));
            if ($status !== 'pending') {
                throw new ApiException('Only pending reservations can be edited.', 409);
            }

            $now = new DateTimeImmutable('now');
            $endsAt = new DateTimeImmutable(($existing['reservation_date'] ?? '') . ' ' . ($existing['end_time'] ?? '00:00:00'));
            if ($endsAt <= $now) {
                throw new ApiException('Past reservations cannot be edited.', 409);
            }

            $room = $this->repository->findRoomState($pdo, $data['room_id']);

            if (!$room) {
                throw new ApiException('Room not found.', 404);
            }

            if (!$room['is_active']) {
                throw new ApiException('This room is not available for reservations.', 409);
            }

            if (!$this->repository->isActiveFaculty($pdo, $data['faculty_id'])) {
                throw new ApiException('The selected faculty member is not available.', 422);
            }

            // Cancel the previous reservation first inside this transaction so
            // rescheduling into an overlapping time slot doesn't self-conflict.
            $this->repository->cancel($pdo, $reservationId, 'Rescheduled by student.');

            $this->assertNoConflicts($pdo, $user, $data);

            $outcome = $this->repository->createStudentReservation($pdo, $data);

            return $this->repository->findById($pdo, (int) $outcome['reservation_id']);
        });
    }

    /** Active faculty members (for the "tag a faculty" dropdown). */
    public function activeFaculty(AuthenticatedUser $user): array
    {
        return $this->run($user, function (PDO $pdo) use ($user) {
            $this->assertActiveAccount($pdo, $user);

            return $this->repository->findActiveFaculty($pdo);
        });
    }

    /**
     * Admin books a room directly: approved at once (no approval step).
     * Pending student requests that overlap it are rejected automatically.
     * The 2-hour lead time does not apply to admins, but the past is still blocked.
     */
    public function createAsAdmin(AuthenticatedUser $user, array $input): array
    {
        $data = $this->validateCreate($input, true);

        return $this->run($user, function (PDO $pdo) use ($user, $data) {
            $access = $this->repository->findUserAccess($pdo, $user->getId());

            if (!$access
                || $access['role'] !== 'admin'
                || $access['account_status'] !== 'active') {
                throw new ApiException('Administrator access required.', 403);
            }

            $room = $this->repository->findRoomState($pdo, $data['room_id']);

            if (!$room) {
                throw new ApiException('Room not found.', 404);
            }

            if (!$room['is_active']) {
                throw new ApiException('This room is not available for reservations.', 409);
            }

            if (!$this->repository->isActiveFaculty($pdo, $data['faculty_id'])) {
                throw new ApiException('The selected faculty member is not available.', 422);
            }

            $adminApproved = $this->repository->findApprovedAdminOverlap(
                $pdo,
                $data['room_id'],
                $data['reservation_date'],
                $data['start_time'],
                $data['end_time']
            );

            if ($adminApproved) {
                throw new ApiException(
                    'This time overlaps an approved administrator booking ('
                    . $this->shortTime($adminApproved['start_time']) . ' - ' . $this->shortTime($adminApproved['end_time']) . ').',
                    409
                );
            }

            $outcome = $this->repository->createAdminReservation($pdo, $data);

            $autoRejected = (int) ($outcome['auto_rejected_competing_count'] ?? 0);
            $overridden = (int) ($outcome['overridden_approved_count'] ?? 0);

            if ($autoRejected > 0 || $overridden > 0) {
                $this->needsEmailFollowUp = true;
            }

            return [
                'reservation' => $this->repository->findById($pdo, (int) $outcome['reservation_id']),
                'auto_rejected_competing_count' => $autoRejected,
                'overridden_approved_count' => $overridden,
            ];
        });
    }

    /**
     * What the booking timetable may offer today and tomorrow.
     * Sunday is never bookable: on Saturday tomorrow (Sunday) is disabled,
     * on Sunday today is disabled and bookings start from Monday.
     */
    public function bookingWindow(?DateTimeImmutable $now = null): array
    {
        $now = $now ?? new DateTimeImmutable('now');
        $today = $now->setTime(0, 0);

        $days = [];

        foreach ([0 => 'Today', 1 => 'Tomorrow'] as $offset => $label) {
            $date = $today->modify('+' . $offset . ' day');
            $isSunday = (int) $date->format('N') === 7;

            $days[] = [
                'date' => $date->format('Y-m-d'),
                'day_name' => $date->format('l'),
                'label' => $label,
                'bookable' => !$isSunday,
                'reason' => $isSunday ? 'Sunday is closed. Reservations are Monday to Saturday only.' : null,
            ];
        }

        $first = $today;

        while ((int) $first->format('N') === 7) {
            $first = $first->modify('+1 day');
        }

        return [
            'today' => $today->format('Y-m-d'),
            'first_bookable_date' => $first->format('Y-m-d'),
            'operating_days' => ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
            'days' => $days,
        ];
    }

    /** Admin approves or rejects a pending reservation. */
    public function decide(AuthenticatedUser $user, int $reservationId, array $input): array
    {
        $decision = $this->validateDecision($input);

        $outcome = $this->run($user, function (PDO $pdo) use ($user, $reservationId, $decision) {
            $access = $this->repository->findUserAccess($pdo, $user->getId());

            if (!$access
                || $access['role'] !== 'admin'
                || $access['account_status'] !== 'active') {
                throw new ApiException('Administrator access required.', 403);
            }

            $result = $this->repository->decide(
                $pdo,
                $reservationId,
                $decision['approve'],
                $decision['reason']
            );

            // The decided reservation gets its own email below; competing requests that
            // the database auto-rejected get theirs from emailSideEffects().
            $this->emailSkipIds[] = $reservationId;

            if ((int) ($result['auto_rejected_competing_count'] ?? 0) > 0) {
                $this->needsEmailFollowUp = true;
            }

            return [
                'reservation' => $this->repository->findById($pdo, $reservationId),
                'result' => $result,
            ];
        });

        // The decision is already saved at this point. Sending the email can never undo it.
        $this->emailDecision($outcome['reservation'] ?? null);

        return $outcome;
    }

    /** The owner, matching-section student (class booking), tagged faculty, or admin cancels a pending or approved reservation. */
    public function cancel(AuthenticatedUser $user, int $reservationId, ?string $remarks = null): array
    {
        $cleanRemarks = $remarks !== null ? trim($remarks) : '';
        if ($cleanRemarks === '') {
            throw new ApiException('Cancellation remarks are required.', 422);
        }
        if (mb_strlen($cleanRemarks) > 500) {
            throw new ApiException('Cancellation remarks must not exceed 500 characters.', 422);
        }

        $actorRole = '';

        $reservation = $this->run($user, function (PDO $pdo) use ($user, $reservationId, $cleanRemarks, &$actorRole) {
            $this->assertActiveAccount($pdo, $user);

            $access = $this->repository->findUserAccess($pdo, $user->getId());
            $actorRole = strtolower((string) ($access['role'] ?? ''));

            $existing = $this->repository->findById($pdo, $reservationId);
            if (!$existing) {
                throw new ApiException('Reservation not found.', 404);
            }

            $now = new DateTimeImmutable('now');
            $endsAt = new DateTimeImmutable(($existing['reservation_date'] ?? '') . ' ' . ($existing['end_time'] ?? '00:00:00'));
            if ($endsAt <= $now) {
                throw new ApiException('Past reservations cannot be cancelled.', 409);
            }

            if ($actorRole === 'student' && strtolower((string) ($existing['status'] ?? '')) !== 'pending') {
                throw new ApiException('Students can only cancel pending reservations.', 403);
            }

            $this->repository->cancel($pdo, $reservationId, $cleanRemarks);

            return $this->repository->findById($pdo, $reservationId);
        });

        // Email the student when an admin or faculty cancels their reservation
        if ($actorRole === 'admin' || $actorRole === 'faculty') {
            $this->emailCancellation($reservation, $user->getId());
        }

        return $reservation;
    }

    // ------------------------------------------------------------------
    // Emails (sent after the change is saved; a failed email never undoes it)
    // ------------------------------------------------------------------

    /** Approved or declined by an admin -> email the student who asked. */
    private function emailDecision(?array $reservation): void
    {
        if (!$reservation || ($reservation['student_role'] ?? '') !== 'student') {
            return; // admin bookings (made for a class) have no student to email
        }

        try {
            if (($reservation['status'] ?? '') === 'approved') {
                $this->mailer->sendReservationApproved($reservation);
            } elseif (($reservation['status'] ?? '') === 'rejected') {
                $this->mailer->sendReservationDeclined($reservation);
            }
        } catch (Throwable $e) {
            error_log('[Email] ' . $e->getMessage());
        }
    }

    /** Cancelled by an admin or faculty -> email the student whose reservation it was. */
    private function emailCancellation(?array $reservation, string $actorId): void
    {
        if (!$reservation
            || ($reservation['status'] ?? '') !== 'cancelled'
            || ($reservation['student_role'] ?? '') !== 'student'
            || (string) ($reservation['student_id'] ?? '') === $actorId) {
            return;
        }

        $reason = trim((string) ($reservation['cancellation_remarks'] ?? $reservation['admin_remarks'] ?? ''));

        try {
            $this->mailer->sendReservationCancelled($reservation, $reason !== '' ? $reason : null);
        } catch (Throwable $e) {
            error_log('[Email] ' . $e->getMessage());
        }
    }

    // ------------------------------------------------------------------
    // Booking rules
    // ------------------------------------------------------------------

    private function assertNoConflicts(PDO $pdo, AuthenticatedUser $user, array $data): void
    {
        // Class-schedule rules (other class = blocked, own class = auto-approved)
        // are applied by public.create_student_reservation() in the database.

        $approved = $this->repository->findApprovedOverlap(
            $pdo,
            $data['room_id'],
            $data['reservation_date'],
            $data['start_time'],
            $data['end_time']
        );

        if ($approved) {
            throw new ApiException(
                'This time overlaps an approved reservation ('
                . $this->shortTime($approved['start_time']) . ' - ' . $this->shortTime($approved['end_time']) . ').',
                409
            );
        }

        $pending = $this->repository->findOwnPendingOverlap(
            $pdo,
            $user->getId(),
            $data['room_id'],
            $data['reservation_date'],
            $data['start_time'],
            $data['end_time']
        );

        if ($pending) {
            throw new ApiException(
                'You already have a pending request for this time ('
                . $this->shortTime($pending['start_time']) . ' - ' . $this->shortTime($pending['end_time']) . ').',
                409
            );
        }
    }

    private function assertActiveAccount(PDO $pdo, AuthenticatedUser $user): void
    {
        $access = $this->repository->findUserAccess($pdo, $user->getId());

        if (!$access || $access['account_status'] !== 'active') {
            throw new ApiException('Your account is inactive.', 403);
        }
    }

    // ------------------------------------------------------------------
    // Input validation
    // ------------------------------------------------------------------

    private function validateCreate(array $input, bool $asAdmin = false): array
    {
        $allowed = ['room_id', 'faculty_id', 'subject', 'reservation_date', 'start_time', 'end_time'];

        // Only an admin booking is assigned to a class (students cannot choose one)
        if ($asAdmin) {
            array_push($allowed, 'program_course', 'year_level', 'section');
        }

        $unknown = array_diff(array_keys($input), $allowed);

        if (!empty($unknown)) {
            throw new ApiException('Invalid fields: ' . implode(', ', $unknown), 422);
        }

        $roomId = filter_var($input['room_id'] ?? null, FILTER_VALIDATE_INT);

        if ($roomId === false || $roomId < 1) {
            throw new ApiException('A valid room_id is required.', 422);
        }

        $facultyId = trim((string) ($input['faculty_id'] ?? ''));

        if (!$this->isUuid($facultyId)) {
            throw new ApiException('A valid faculty_id is required.', 422);
        }

        $subject = trim((string) ($input['subject'] ?? ''));

        if ($subject === '' || mb_strlen($subject) > 150) {
            throw new ApiException('Subject is required and must not exceed 150 characters.', 422);
        }

        $program = null;
        $yearLevel = null;
        $section = null;

        if ($asAdmin) {
            $program = trim((string) ($input['program_course'] ?? ''));

            if ($program === '' || mb_strlen($program) > 50) {
                throw new ApiException('The student program is required (max 50 characters).', 422);
            }

            $yearLevel = filter_var($input['year_level'] ?? null, FILTER_VALIDATE_INT);

            if ($yearLevel === false || $yearLevel < 1 || $yearLevel > 6) {
                throw new ApiException('The year level must be a number from 1 to 6.', 422);
            }

            $section = filter_var($input['section'] ?? null, FILTER_VALIDATE_INT);

            if ($section === false || $section < 1 || $section > 99) {
                throw new ApiException('The section must be a number from 1 to 99.', 422);
            }
        }

        $date = $this->parseDate($input['reservation_date'] ?? null, 'reservation_date');

        if ((int) (new DateTimeImmutable($date))->format('N') === 7) {
            throw new ApiException('Reservations are available Monday to Saturday only.', 422);
        }

        $start = $this->parseTime($input['start_time'] ?? null, 'start_time');
        $end = $this->parseTime($input['end_time'] ?? null, 'end_time');

        $startMinutes = $this->minutes($start);
        $endMinutes = $this->minutes($end);

        if ($startMinutes >= $endMinutes) {
            throw new ApiException('Start time must be earlier than end time.', 422);
        }

        if ($startMinutes < self::OPEN_MINUTES || $endMinutes > self::CLOSE_MINUTES) {
            throw new ApiException('Reservations are only allowed between 07:00 and 21:00.', 422);
        }

        // "Now" in Philippine time (bootstrap.php sets the timezone), cut to the minute
        $now = new DateTimeImmutable('now');
        $now = $now->setTime((int) $now->format('G'), (int) $now->format('i'), 0);

        if ($date < $now->format('Y-m-d')) {
            throw new ApiException('You cannot reserve a room for a past date.', 422);
        }

        $startsAt = new DateTimeImmutable($date . ' ' . $start);

        if ($asAdmin) {
            // Admins may book right away: only the past is blocked
            if ($startsAt < $now) {
                throw new ApiException('The start time has already passed. Choose a time from now on.', 422);
            }
        } else {
            // Lead time: the start must be at least 2 hours from now
            $earliest = $now->modify('+' . self::MIN_LEAD_MINUTES . ' minutes');

            if ($startsAt < $earliest) {
                throw new ApiException(
                    'Reservations must be requested at least 2 hours before the start time. '
                    . 'The earliest start right now is ' . $earliest->format('M j, g:i A') . '.',
                    422
                );
            }
        }

        $data = [
            'room_id' => $roomId,
            'faculty_id' => strtolower($facultyId),
            'subject' => $subject,
            'reservation_date' => $date,
            'start_time' => $start,
            'end_time' => $end,
        ];

        if ($asAdmin) {
            $data['program_course'] = $program;
            $data['year_level'] = $yearLevel;
            $data['section'] = $section;
        }

        return $data;
    }

    private function validateDecision(array $input): array
    {
        $unknown = array_diff(array_keys($input), ['approve', 'reason']);

        if (!empty($unknown)) {
            throw new ApiException('Invalid fields: ' . implode(', ', $unknown), 422);
        }

        if (!array_key_exists('approve', $input) || !is_bool($input['approve'])) {
            throw new ApiException('approve must be true or false.', 422);
        }

        $reason = null;

        if (isset($input['reason'])) {
            $reason = trim((string) $input['reason']);

            if (mb_strlen($reason) > 500) {
                throw new ApiException('Reason must not exceed 500 characters.', 422);
            }

            if ($reason === '') {
                $reason = null;
            }
        }

        return ['approve' => $input['approve'], 'reason' => $reason];
    }

    /** Validates the date range used by the taken-slots endpoint. */
    private function validateRange(mixed $from, mixed $to): array
    {
        $fromDate = $this->parseDate($from, 'from');
        $toDate = $this->parseDate($to, 'to');

        if ($fromDate > $toDate) {
            throw new ApiException('"from" must not be later than "to".', 422);
        }

        $days = (new DateTimeImmutable($fromDate))->diff(new DateTimeImmutable($toDate))->days;

        if ($days > self::MAX_RANGE_DAYS) {
            throw new ApiException('The date range cannot exceed ' . self::MAX_RANGE_DAYS . ' days.', 422);
        }

        return [$fromDate, $toDate];
    }

    private function parseDate(mixed $value, string $field): string
    {
        $text = trim((string) $value);
        $date = DateTimeImmutable::createFromFormat('!Y-m-d', $text);

        if (!$date || $date->format('Y-m-d') !== $text) {
            throw new ApiException($field . ' must be a valid date in YYYY-MM-DD format.', 422);
        }

        return $text;
    }

    private function parseTime(mixed $value, string $field): string
    {
        $text = trim((string) $value);

        if (!preg_match('/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/', $text, $m)) {
            throw new ApiException($field . ' must be a valid time in HH:MM format.', 422);
        }

        return $m[1] . ':' . $m[2] . ':' . ($m[3] ?? '00');
    }

    private function minutes(string $time): int
    {
        [$h, $m] = array_map('intval', explode(':', $time));

        return $h * 60 + $m;
    }

    private function shortTime(string $time): string
    {
        return substr($time, 0, 5);
    }

    private function isUuid(string $value): bool
    {
        return (bool) preg_match(
            '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i',
            $value
        );
    }

    // ------------------------------------------------------------------
    // Database error translation
    // ------------------------------------------------------------------

    private function run(AuthenticatedUser $user, callable $callback): mixed
    {
        $this->needsEmailFollowUp = false;
        $this->emailStamp = null;
        $this->emailSkipIds = [];

        try {
            $result = Database::runInUserContext($user, function (PDO $pdo) use ($callback) {
                // Pending requests that reached 1 hour before their start time are
                // cancelled first, so every action below sees up-to-date statuses
                // (an admin can no longer approve a request that is already overdue).
                $this->expireStalePending($pdo);

                $result = $callback($pdo);

                // Remember when this transaction started: every row it changed carries
                // that exact time in responded_at, which is how we find them afterwards.
                if ($this->needsEmailFollowUp) {
                    try {
                        $this->emailStamp = $this->repository->transactionTimestamp($pdo);
                    } catch (Throwable $e) {
                        error_log('[Email] ' . $e->getMessage());
                    }
                }

                return $result;
            });
        } catch (PDOException $e) {
            throw $this->translate($e);
        }

        // Everything is saved now. Sending emails can never undo it.
        $this->emailSideEffects();

        return $result;
    }

    /**
     * Emails the students whose reservations the database changed on its own during
     * the action that just finished (see needsEmailFollowUp). Never throws.
     */
    private function emailSideEffects(): void
    {
        if ($this->emailStamp === null) {
            return;
        }

        try {
            $rows = $this->repository->findChangesForEmail(Database::getConnection(), $this->emailStamp);
            $sent = 0;

            foreach ($rows as $row) {
                if (in_array((int) $row['reservation_id'], $this->emailSkipIds, true)) {
                    continue;
                }

                if ($sent >= self::MAX_SYSTEM_EMAILS) {
                    error_log('[Email] Stopped after ' . self::MAX_SYSTEM_EMAILS . ' system emails in one request.');
                    break;
                }

                $sent++;
                $this->mailer->sendReservationSystemChange($row);
            }
        } catch (Throwable $e) {
            error_log('[Email] ' . $e->getMessage());
        }
    }

    /**
     * Runs the auto-cancel. If it ever fails, the error is logged and the person's
     * own action still goes ahead (the savepoint keeps the transaction usable).
     */
    private function expireStalePending(PDO $pdo): void
    {
        try {
            $pdo->exec('SAVEPOINT crs_expire_pending');
            $cancelled = $this->repository->expireStalePending($pdo);
            $pdo->exec('RELEASE SAVEPOINT crs_expire_pending');

            // Someone's pending request was auto-cancelled: they must be emailed afterwards.
            if ($cancelled > 0) {
                $this->needsEmailFollowUp = true;
            }
        } catch (Throwable $e) {
            error_log('[Auto-cancel] ' . $e->getMessage());

            try {
                $pdo->exec('ROLLBACK TO SAVEPOINT crs_expire_pending');
            } catch (Throwable $ignored) {
                // nothing more we can do; the caller's own query will report real problems
            }
        }
    }

    /**
     * Turns raw PostgreSQL errors (including the messages raised by
     * decide_reservation / cancel_reservation) into clean API errors.
     */
    private function translate(PDOException $e): Throwable
    {
        $state = (string) ($e->errorInfo[0] ?? $e->getCode());
        $raw = (string) ($e->errorInfo[2] ?? $e->getMessage());

        if ($state === 'P0001') {
            $message = $raw;

            if (preg_match('/ERROR:\s+(.+?)(?:\R\s*CONTEXT:|$)/s', $raw, $m)) {
                $message = trim($m[1]);
            }

            if (preg_match('/unauthorized|only active|only admin/i', $message)) {
                return new ApiException($message, 403);
            }

            if (preg_match('/not found/i', $message)) {
                return new ApiException($message, 404);
            }

            return new ApiException($message, 409);
        }

        if ($state === '23P01') {
            return new ApiException('This time overlaps an approved reservation for the room.', 409);
        }

        if ($state === '42501') {
            return new ApiException('You do not have permission to do this.', 403);
        }

        if ($state === '23503' || $state === '23514') {
            return new ApiException('The reservation data is invalid.', 422);
        }

        return $e;
    }
}